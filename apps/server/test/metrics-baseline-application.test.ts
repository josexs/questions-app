import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceRound,
  castVote,
  closeResponses,
  closeVotes,
  createMatch,
  finishMatch,
  resolveRound,
  revealAnswers,
  startMatch,
  submitAnswer,
  type MatchState,
  type QuestionCard,
} from '@party/domain';
import type { Db } from 'mongodb';
import type { MongoGameStore, RoomDoc } from '../src/db/store.ts';
import {
  getMetricsOverview,
  resolveMetricsRanges,
  type MetricsOverview,
  type MetricsPeriod,
} from '../src/services/metrics-service.ts';
import { closeTestMongo, makeTestDb, openTestStores } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

const DAY = 86_400_000;
const T0 = Date.parse('2026-06-15T12:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();

const CFG = {
  maxPlayers: 10,
  rounds: 2,
  handSize: 7,
  answerSeconds: 15,
  voteSeconds: 10,
  resultsSeconds: 3,
  mode: 'familiar',
  adultHostConfirmed: false,
} as const;

const PLAYERS = [
  { playerId: 'p1', alias: 'Ana', seat: 0 },
  { playerId: 'p2', alias: 'Beto', seat: 1 },
  { playerId: 'p3', alias: 'Carla', seat: 2 },
];

function question(
  id: string,
  text: string,
  responseFormat: QuestionCard['responseFormat'] = 'cards',
): QuestionCard {
  return {
    id,
    text,
    responseFormat,
    mode: 'familiar',
    answers: Array.from({ length: 6 }, (_, i) => ({ id: `${id}-a${i + 1}`, text: `R${i + 1} de ${id}.` })),
    allowFreeText: true,
  };
}

function playFullMatch(matchId: string, roomId: string, questions: QuestionCard[], startMs: number): MatchState {
  const rng = () => 0.42;
  let t = startMs;
  let s = createMatch({ id: matchId, roomId, config: { ...CFG }, players: PLAYERS });
  questions.forEach((q, qi) => {
    s = qi === 0 ? startMatch(s, { nowMs: t, question: q, rng }) : advanceRound(s, { nowMs: t, question: q });
    const offered = s.rounds[s.currentRoundIndex]!.question.answers;
    PLAYERS.forEach((p, i) => {
      if (q.responseFormat === 'free_text') {
        s = submitAnswer(s, {
          playerId: p.playerId,
          nowMs: t,
          kind: 'free_text',
          text: `Respuesta libre ${i + 1} de ${p.alias}.`,
        });
      } else {
        s = submitAnswer(s, {
          playerId: p.playerId,
          nowMs: t,
          kind: 'card',
          cardId: offered[i % offered.length]!.id,
        });
      }
    });
    t += 16_000;
    s = closeResponses(s, { nowMs: t });
    s = revealAnswers(s, { nowMs: t, rng, anonymousIdFactory: (i) => `anon-${s.currentRoundIndex}-${i}` });
    for (const p of PLAYERS) {
      const roundNow = s.rounds[s.currentRoundIndex]!;
      const target = roundNow.revealOrder.find(
        (r) => roundNow.anonymousToPlayerId[r.anonymousId] !== p.playerId,
      )!;
      s = castVote(s, { voterPlayerId: p.playerId, nowMs: t, anonymousAnswerId: target.anonymousId });
    }
    t += 11_000;
    s = closeVotes(s, { nowMs: t });
    s = resolveRound(s, { nowMs: t });
    t += 4_000;
  });
  return finishMatch(s);
}

function roomDoc(
  code: string,
  status: RoomDoc['status'],
  createdAtMs: number,
  updatedAtMs: number = createdAtMs,
): RoomDoc {
  return {
    _id: `room-${code}`,
    code,
    status,
    hostPlayerId: 'p1',
    config: { ...CFG },
    createdAt: iso(createdAtMs),
    updatedAt: iso(updatedAtMs),
    lastActivityAt: iso(updatedAtMs),
  };
}

async function freshDb(t: test.TestContext): Promise<{
  db: Db;
  mongo: Awaited<ReturnType<typeof openTestStores>>['mongo'];
  gameStore: MongoGameStore;
}> {
  const { uri, dbName } = await makeTestDb();
  const stores = await openTestStores(uri, dbName);
  t.after(async () => { await stores.mongo.close(); });
  return { db: stores.mongo.db, mongo: stores.mongo, gameStore: stores.gameStore };
}

async function overviewFor(
  db: Db,
  period: MetricsPeriod,
  baselineAt: string | null,
  nowMs: number = T0,
): Promise<MetricsOverview> {
  const { current, previous } = resolveMetricsRanges(period, new Date(nowMs), baselineAt);
  return getMetricsOverview(db, current, period, previous, baselineAt);
}

async function insertLiveFinished(
  gameStore: MongoGameStore,
  opts: {
    id: string;
    roomId: string;
    startedAtMs?: number;
    completedAtMs: number;
    updatedAtMs?: number;
    questions: QuestionCard[];
  },
): Promise<MatchState> {
  const state = playFullMatch(opts.id, opts.roomId, opts.questions, opts.startedAtMs ?? opts.completedAtMs);
  await gameStore.upsertMatch(
    opts.roomId,
    state,
    iso(opts.updatedAtMs ?? opts.completedAtMs),
    iso(opts.completedAtMs),
    opts.startedAtMs !== undefined ? iso(opts.startedAtMs) : undefined,
  );
  return state;
}

async function insertLiveInProgress(
  gameStore: MongoGameStore,
  opts: {
    id: string;
    roomId: string;
    startedAtMs: number;
    updatedAtMs?: number;
    question: QuestionCard;
  },
): Promise<MatchState> {
  let state = createMatch({ id: opts.id, roomId: opts.roomId, config: { ...CFG }, players: PLAYERS });
  state = startMatch(state, { nowMs: opts.startedAtMs, question: opts.question, rng: () => 0.1 });
  await gameStore.upsertMatch(
    opts.roomId,
    state,
    iso(opts.updatedAtMs ?? opts.startedAtMs),
    undefined,
    iso(opts.startedAtMs),
  );
  return state;
}

async function insertArchived(
  gameStore: MongoGameStore,
  opts: {
    id: string;
    roomId: string;
    startedAtMs?: number;
    completedAtMs?: number;
    archivedAtMs: number;
    questions: QuestionCard[];
  },
): Promise<MatchState> {
  const state = playFullMatch(opts.id, opts.roomId, opts.questions, opts.startedAtMs ?? opts.completedAtMs ?? opts.archivedAtMs);
  await gameStore.insertMatchHistory({
    _id: opts.id,
    roomId: opts.roomId,
    finishedAt: iso(opts.archivedAtMs),
    ...(opts.startedAtMs !== undefined ? { startedAt: iso(opts.startedAtMs) } : {}),
    ...(opts.completedAtMs !== undefined ? { completedAt: iso(opts.completedAtMs) } : {}),
    state,
  });
  return state;
}

function assertMatchIdentity(m: MetricsOverview): void {
  assert.equal(
    m.matches.startedTotal,
    m.matches.completedTotal + m.matches.abandoned + m.matches.inProgress,
    'startedTotal = completedTotal + abandoned + inProgress',
  );
  assert.equal(
    m.roundsConfigDist.reduce((sum, row) => sum + row.count, 0),
    m.stats.matches,
    'la distribución de rondas suma stats.matches',
  );
}

test('resolveMetricsRanges: ventanas 7/30/90 recortadas por baseline y comparativa completa', () => {
  const now = new Date(T0);

  const baselineNull = resolveMetricsRanges('7d', now);
  assert.equal(baselineNull.current.from?.toISOString(), iso(T0 - 7 * DAY));
  assert.deepEqual(
    baselineNull.previous && {
      from: baselineNull.previous.from?.toISOString(),
      to: baselineNull.previous.to.toISOString(),
    },
    { from: iso(T0 - 14 * DAY), to: iso(T0 - 7 * DAY) },
  );

  for (const [period, days] of [['7d', 7], ['30d', 30], ['90d', 90]] as const) {
    const baselineMs = T0 - (days / 2) * DAY;
    const clipped = resolveMetricsRanges(period, now, iso(baselineMs));
    assert.equal(clipped.current.from?.toISOString(), iso(baselineMs), `${period} recorta el inicio al baseline`);
    assert.equal(clipped.current.to.toISOString(), iso(T0));
    assert.equal(clipped.previous, null, `${period} sin ventana anterior completa`);
  }

  // Ventana anterior parcial (empieza antes del baseline) -> no se compara.
  const partialPrev = resolveMetricsRanges('7d', now, iso(T0 - 14 * DAY + 1));
  assert.equal(partialPrev.current.from?.toISOString(), iso(T0 - 7 * DAY));
  assert.equal(partialPrev.previous, null);

  // Ventana anterior exactamente en el baseline: es completa e inclusiva.
  const exactPrev = resolveMetricsRanges('7d', now, iso(T0 - 14 * DAY));
  assert.equal(exactPrev.current.from?.toISOString(), iso(T0 - 7 * DAY));
  assert.deepEqual(
    exactPrev.previous && {
      from: exactPrev.previous.from?.toISOString(),
      to: exactPrev.previous.to.toISOString(),
    },
    { from: iso(T0 - 14 * DAY), to: iso(T0 - 7 * DAY) },
  );

  // 30d: baseline más antiguo que el inicio actual pero dentro de la ventana previa.
  const midPrev = resolveMetricsRanges('30d', now, iso(T0 - 45 * DAY));
  assert.equal(midPrev.current.from?.toISOString(), iso(T0 - 30 * DAY));
  assert.equal(midPrev.previous, null);

  // 90d: baseline suficientemente antiguo permite ventana previa completa.
  const oldBaseline = resolveMetricsRanges('90d', now, iso(T0 - 200 * DAY));
  assert.equal(oldBaseline.current.from?.toISOString(), iso(T0 - 90 * DAY));
  assert.deepEqual(
    oldBaseline.previous && {
      from: oldBaseline.previous.from?.toISOString(),
      to: oldBaseline.previous.to.toISOString(),
    },
    { from: iso(T0 - 180 * DAY), to: iso(T0 - 90 * DAY) },
  );

  // "Todo" mantiene range.from = null y no tiene ventana previa.
  const all = resolveMetricsRanges('all', now, iso(T0 - 5 * DAY));
  assert.equal(all.current.from, null);
  assert.equal(all.current.to.toISOString(), iso(T0));
  assert.equal(all.previous, null);
});

test('escenario 1: sala antigua + partida antigua + revancha posterior cuenta solo la revancha', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baselineMs = T0 - 5 * DAY;
  const baseline = iso(baselineMs);
  const qOld = [question('old-q1', '¿Vieja 1?'), question('old-q2', '¿Vieja 2?')];
  const qNew = [question('new-q1', '¿Nueva 1?'), question('new-q2', '¿Nueva 2?')];

  await gameStore.insertRoom(roomDoc('OLD', 'finished', T0 - 10 * DAY));
  await insertArchived(gameStore, {
    id: 'match-old',
    roomId: 'room-OLD',
    startedAtMs: T0 - 9 * DAY,
    completedAtMs: T0 - 9 * DAY + 3_600_000,
    archivedAtMs: T0 - 8 * DAY,
    questions: qOld,
  });
  await insertLiveFinished(gameStore, {
    id: 'match-rematch',
    roomId: 'room-OLD',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: T0 - 3 * DAY + 3_600_000,
    questions: qNew,
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.baselineAt, baseline);
  assert.equal(m.range.from, baseline);
  assert.equal(m.previousRange, null);
  assert.equal(m.rooms.created, 0);
  assert.equal(m.rooms.started, 0);
  assert.equal(m.rooms.completed, 0);
  assert.equal(m.matches.startedTotal, 1);
  assert.equal(m.matches.completedTotal, 1);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.matches.abandoned, 0);
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.stats.matches, 1);
  assert.deepEqual(m.topQuestions.map((q) => q.id).sort(), ['new-q1', 'new-q2']);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 1);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.rooms, 0), 0);
  assertMatchIdentity(m);
});

test('escenario 2: sala posterior con varias revanchas cuenta una sala y todas las partidas', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);
  await gameStore.insertRoom(roomDoc('NEW', 'finished', T0 - 4 * DAY));

  await insertArchived(gameStore, {
    id: 'rematch-1',
    roomId: 'room-NEW',
    startedAtMs: T0 - 4 * DAY + 3_600_000,
    completedAtMs: T0 - 4 * DAY + 2 * 3_600_000,
    archivedAtMs: T0 - 4 * DAY + 3 * 3_600_000,
    questions: [question('rm1-q1', '¿RM1 1?'), question('rm1-q2', '¿RM1 2?')],
  });
  await insertArchived(gameStore, {
    id: 'rematch-2',
    roomId: 'room-NEW',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: T0 - 3 * DAY + 2 * 3_600_000,
    archivedAtMs: T0 - 3 * DAY + 3 * 3_600_000,
    questions: [question('rm2-q1', '¿RM2 1?'), question('rm2-q2', '¿RM2 2?')],
  });
  await insertLiveFinished(gameStore, {
    id: 'rematch-3',
    roomId: 'room-NEW',
    startedAtMs: T0 - 2 * DAY,
    completedAtMs: T0 - 2 * DAY + 2 * 3_600_000,
    questions: [question('rm3-q1', '¿RM3 1?'), question('rm3-q2', '¿RM3 2?')],
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 1);
  assert.equal(m.rooms.started, 1);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.rates.roomToStarted, 1);
  assert.equal(m.rates.roomToCompleted, 1);
  assert.equal(m.matches.startedTotal, 3);
  assert.equal(m.matches.completedTotal, 3);
  assert.equal(m.matches.completedInPeriod, 3);
  assert.equal(m.matches.abandoned, 0);
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.stats.matches, 3);
  assert.equal(m.answersSubmitted, 18);
  assert.equal(m.votesCast, 18);
  assert.equal(m.avgRoundsPlayed, 2);
  assert.equal(m.avgPlayers, 3);
  assert.deepEqual(m.roundsConfigDist, [{ rounds: 2, count: 3 }]);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.rooms, 0), 1);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 3);
  assertMatchIdentity(m);
});

test('escenario 3: partida iniciada antes del baseline y finalizada después queda excluida', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baselineMs = T0 - 5 * DAY;
  const baseline = iso(baselineMs);
  await gameStore.insertRoom(roomDoc('PRE', 'finished', T0 - 7 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'match-crossing',
    roomId: 'room-PRE',
    startedAtMs: T0 - 6 * DAY,
    completedAtMs: T0 - 2 * DAY,
    updatedAtMs: T0 - 2 * DAY,
    questions: [question('cross-q1', '¿Cruce 1?'), question('cross-q2', '¿Cruce 2?')],
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 0);
  assert.equal(m.rooms.started, 0);
  assert.equal(m.rooms.completed, 0);
  assert.equal(m.matches.startedTotal, 0);
  assert.equal(m.matches.completedTotal, 0);
  assert.equal(m.matches.completedInPeriod, 0);
  assert.equal(m.matches.abandoned, 0);
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.stats.matches, 0);
  assert.equal(m.avgPlayers, null);
  assert.equal(m.avgRoundsPlayed, null);
  assert.deepEqual(m.roundsConfigDist, []);
  assert.deepEqual(m.topQuestions, []);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 0);
  assertMatchIdentity(m);
});

test('escenario 4: partida posterior archivada conserva atribución temporal y no se duplica', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 10 * DAY);
  const completedMs = T0 - 7 * DAY + 2 * 3_600_000;
  const archivedMs = T0 - 1 * DAY;
  const completedDay = iso(completedMs).slice(0, 10);
  const archivedDay = iso(archivedMs).slice(0, 10);
  assert.notEqual(completedDay, archivedDay);

  await gameStore.insertRoom(roomDoc('ARC', 'finished', T0 - 9 * DAY));
  await insertArchived(gameStore, {
    id: 'match-archived',
    roomId: 'room-ARC',
    startedAtMs: T0 - 8 * DAY,
    completedAtMs: completedMs,
    archivedAtMs: archivedMs,
    questions: [question('arc-q1', '¿Archivada 1?'), question('arc-q2', '¿Archivada 2?')],
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 1);
  assert.equal(m.rooms.started, 1);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.matches.startedTotal, 1);
  assert.equal(m.matches.completedTotal, 1);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.matches.completedUndated, 0);
  assert.equal(m.matches.archivedUndatedInPeriod, 0);
  assert.equal(m.stats.matches, 1);
  assert.deepEqual(m.topQuestions.map((q) => q.id).sort(), ['arc-q1', 'arc-q2']);
  assert.equal(m.evolution.find((d) => d.day === completedDay)?.completed, 1);
  assert.equal(m.evolution.find((d) => d.day === archivedDay)?.completed, 0);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 1);
  assertMatchIdentity(m);
});

test('dedupe con baseline: misma partida lógica en matches y match_history cuenta una vez', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);
  const completedMs = T0 - 3 * DAY + 2 * 3_600_000;
  const archivedMs = T0 - 1 * DAY;
  const completedDay = iso(completedMs).slice(0, 10);
  const archivedDay = iso(archivedMs).slice(0, 10);

  await gameStore.insertRoom(roomDoc('DUP', 'finished', T0 - 4 * DAY));
  const state = await insertLiveFinished(gameStore, {
    id: 'match-dup',
    roomId: 'room-DUP',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: completedMs,
    questions: [question('dup-q1', '¿Dup 1?'), question('dup-q2', '¿Dup 2?')],
  });
  await gameStore.insertMatchHistory({
    _id: state.id,
    roomId: 'room-DUP',
    finishedAt: iso(archivedMs),
    startedAt: iso(T0 - 3 * DAY),
    completedAt: iso(completedMs),
    state,
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 1);
  assert.equal(m.rooms.started, 1);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.matches.startedTotal, 1);
  assert.equal(m.matches.completedTotal, 1);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.matches.abandoned, 0);
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.stats.matches, 1);
  assert.deepEqual(m.roundsConfigDist, [{ rounds: 2, count: 1 }]);
  assert.equal(m.topQuestions.find((q) => q.id === 'dup-q1')?.times, 1);
  assert.equal(m.answersSubmitted, 6);
  assert.equal(m.votesCast, 6);
  assert.equal(m.evolution.find((d) => d.day === completedDay)?.completed, 1);
  assert.equal(m.evolution.find((d) => d.day === archivedDay)?.completed, 0);
  assertMatchIdentity(m);
});

test('escenario 5: sala antigua expirada queda fuera del embudo/stock; su revancha posterior cuenta', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);
  await gameStore.insertRoom(roomDoc('OPD', 'expired', T0 - 10 * DAY, T0 - DAY));
  await insertArchived(gameStore, {
    id: 'match-old-exp',
    roomId: 'room-OPD',
    startedAtMs: T0 - 9 * DAY,
    completedAtMs: T0 - 9 * DAY + 2 * 3_600_000,
    archivedAtMs: T0 - 8 * DAY,
    questions: [question('oexp-q1', '¿Vieja exp 1?'), question('oexp-q2', '¿Vieja exp 2?')],
  });
  await insertLiveInProgress(gameStore, {
    id: 'match-rematch-exp',
    roomId: 'room-OPD',
    startedAtMs: T0 - 2 * DAY,
    updatedAtMs: T0 - 2 * DAY,
    question: question('rexp-q1', '¿Revancha exp?'),
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 0);
  assert.equal(m.rooms.started, 0);
  assert.equal(m.rooms.completed, 0);
  assert.equal(m.rooms.expired, 0);
  assert.equal(m.rooms.expiredNeverStarted, 0);
  assert.equal(m.rooms.expiredCompleted, 0);
  assert.equal(m.rooms.expiredAbandoned, 0);
  assert.equal(m.rooms.expiredWithAttempt, 0);
  assert.equal(m.matches.startedTotal, 1);
  assert.equal(m.matches.completedTotal, 0);
  assert.equal(m.matches.completedInPeriod, 0);
  assert.equal(m.matches.abandoned, 1, 'zombi en sala expirada sigue siendo abandonada');
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.stats.matches, 1);
  assert.deepEqual(m.topQuestions.map((q) => q.id), ['rexp-q1']);
  assertMatchIdentity(m);
});

test('stocks y desgloses coherentes con baseline: expiradas, abandonadas y en curso', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);

  // Expirada antigua con zombi: fuera de stock y del universo de partidas.
  await gameStore.insertRoom(roomDoc('OLD-EXP', 'expired', T0 - 10 * DAY));
  await insertLiveInProgress(gameStore, {
    id: 'old-zombie',
    roomId: 'room-OLD-EXP',
    startedAtMs: T0 - 9 * DAY,
    question: question('oldz-q', '¿Zombi viejo?'),
  });

  await gameStore.insertRoom(roomDoc('E1', 'expired', T0 - 4 * DAY));
  await gameStore.insertRoom(roomDoc('E2', 'expired', T0 - 4 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'e2-finished',
    roomId: 'room-E2',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: T0 - 3 * DAY + 3_600_000,
    questions: [question('e2-q1', '¿E2 1?'), question('e2-q2', '¿E2 2?')],
  });
  await gameStore.insertRoom(roomDoc('E3', 'expired', T0 - 4 * DAY));
  await insertLiveInProgress(gameStore, {
    id: 'e3-zombie',
    roomId: 'room-E3',
    startedAtMs: T0 - 3 * DAY,
    question: question('e3-q', '¿E3 zombi?'),
  });

  await gameStore.insertRoom(roomDoc('IP', 'in_progress', T0 - 4 * DAY));
  await insertLiveInProgress(gameStore, {
    id: 'ip-live',
    roomId: 'room-IP',
    startedAtMs: T0 - 3 * DAY,
    question: question('ip-q', '¿En curso?'),
  });

  await gameStore.insertRoom(roomDoc('ZF', 'finished', T0 - 4 * DAY));
  await insertLiveInProgress(gameStore, {
    id: 'zf-zombie',
    roomId: 'room-ZF',
    startedAtMs: T0 - 3 * DAY,
    question: question('zf-q', '¿Zombi en finished?'),
  });

  const m = await overviewFor(db, '30d', baseline);
  assert.equal(m.rooms.created, 5);
  assert.equal(m.rooms.started, 4);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.rooms.expired, 3);
  assert.equal(m.rooms.expiredNeverStarted, 1);
  assert.equal(m.rooms.expiredCompleted, 1);
  assert.equal(m.rooms.expiredAbandoned, 1);
  assert.equal(m.rooms.expiredWithAttempt, 2);
  assert.equal(
    m.rooms.expiredNeverStarted + m.rooms.expiredCompleted + m.rooms.expiredAbandoned,
    m.rooms.expired,
  );
  assert.equal(m.matches.startedTotal, 4);
  assert.equal(m.matches.completedTotal, 1);
  assert.equal(m.matches.inProgress, 1, 'solo la partida viva en sala in_progress');
  assert.equal(m.matches.abandoned, 2, 'zombis en salas expirada y finished');
  assertMatchIdentity(m);
});

test('documentos legados sin startedAt se excluyen con baseline; limpiar baseline recupera el histórico', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);

  // Sala posterior con documentos legados (sin startedAt) vivos e históricos.
  await gameStore.insertRoom(roomDoc('LEG', 'finished', T0 - 2 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'legacy-live',
    roomId: 'room-LEG',
    completedAtMs: T0 - DAY,
    updatedAtMs: T0 - 2 * DAY,
    questions: [question('leg-q1', '¿Legado vivo 1?'), question('leg-q2', '¿Legado vivo 2?')],
  });
  await insertArchived(gameStore, {
    id: 'legacy-hist',
    roomId: 'room-LEG',
    completedAtMs: T0 - DAY,
    archivedAtMs: T0 - DAY + 3_600_000,
    questions: [question('legh-q1', '¿Legado hist 1?'), question('legh-q2', '¿Legado hist 2?')],
  });

  // Sala y partida antiguas con startedAt válido, pero anteriores al baseline.
  await gameStore.insertRoom(roomDoc('PRE', 'finished', T0 - 20 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'pre-match',
    roomId: 'room-PRE',
    startedAtMs: T0 - 19 * DAY,
    completedAtMs: T0 - 18 * DAY,
    questions: [question('pre-q1', '¿Antigua 1?'), question('pre-q2', '¿Antigua 2?')],
  });

  const filtered = await overviewFor(db, '30d', baseline);
  assert.equal(filtered.baselineAt, baseline);
  assert.equal(filtered.rooms.created, 1, 'solo la sala LEG posterior al baseline');
  assert.equal(filtered.rooms.started, 0);
  assert.equal(filtered.rooms.completed, 0);
  assert.equal(filtered.matches.startedTotal, 0);
  assert.equal(filtered.matches.completedTotal, 0);
  assert.equal(filtered.matches.completedInPeriod, 0);
  assert.equal(filtered.stats.matches, 0);
  assert.deepEqual(filtered.topQuestions, []);
  assert.equal(filtered.evolution.reduce((sum, d) => sum + d.completed, 0), 0);

  // Baseline limpio: se recupera la semántica histórica completa sin filtro.
  const recovered = await overviewFor(db, '30d', null);
  assert.equal(recovered.baselineAt, null);
  assert.equal(recovered.rooms.created, 2);
  assert.equal(recovered.rooms.started, 2);
  assert.equal(recovered.rooms.completed, 2);
  assert.equal(recovered.matches.startedTotal, 3);
  assert.equal(recovered.matches.completedTotal, 3);
  assert.equal(recovered.matches.completedInPeriod, 3);
  assert.equal(recovered.stats.matches, 3);
  assert.ok(recovered.topQuestions.some((q) => q.id === 'pre-q1'));
  assert.ok(recovered.topQuestions.some((q) => q.id === 'leg-q1'));
  assert.ok(recovered.topQuestions.some((q) => q.id === 'legh-q1'));
  assert.ok(recovered.previousRange, 'sin baseline vuelve la ventana previa completa');
  assertMatchIdentity(recovered);
});

test('Todo incluye todo lo posterior al baseline aunque exceda 120 días; la evolución se limita a 120', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baselineMs = T0 - 300 * DAY;
  const baseline = iso(baselineMs);

  // Evento anterior al baseline: excluido.
  await gameStore.insertRoom(roomDoc('BEFORE', 'finished', T0 - 320 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'before-baseline',
    roomId: 'room-BEFORE',
    startedAtMs: T0 - 310 * DAY,
    completedAtMs: T0 - 309 * DAY,
    questions: [question('before-q1', '¿Antes 1?'), question('before-q2', '¿Antes 2?')],
  });

  // Tres partidas posteriores al baseline; dos de ellas con más de 120 días.
  await gameStore.insertRoom(roomDoc('A1', 'finished', T0 - 250 * DAY));
  await insertArchived(gameStore, {
    id: 'all-1',
    roomId: 'room-A1',
    startedAtMs: T0 - 250 * DAY,
    completedAtMs: T0 - 249 * DAY,
    archivedAtMs: T0 - 248 * DAY,
    questions: [question('all1-q1', '¿All 1?'), question('all1-q2', '¿All 2?')],
  });
  await gameStore.insertRoom(roomDoc('A2', 'finished', T0 - 200 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'all-2',
    roomId: 'room-A2',
    startedAtMs: T0 - 200 * DAY,
    completedAtMs: T0 - 199 * DAY,
    questions: [question('all2-q1', '¿All 3?'), question('all2-q2', '¿All 4?')],
  });
  await gameStore.insertRoom(roomDoc('A3', 'finished', T0 - 5 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'all-3',
    roomId: 'room-A3',
    startedAtMs: T0 - 5 * DAY,
    completedAtMs: T0 - 4 * DAY,
    questions: [question('all3-q1', '¿All 5?'), question('all3-q2', '¿All 6?')],
  });

  const range = { from: null, to: new Date(T0) };
  const m = await getMetricsOverview(db, range, 'all', null, baseline);
  assert.equal(m.baselineAt, baseline);
  assert.equal(m.range.from, null);
  assert.equal(m.range.to, iso(T0));
  assert.equal(m.previousRange, null);
  assert.equal(m.rooms.created, 3);
  assert.equal(m.matches.startedTotal, 3);
  assert.equal(m.matches.completedTotal, 3);
  assert.equal(m.matches.completedInPeriod, 3);
  assert.equal(m.matches.completedInPeriodPrev, null);
  assert.equal(m.stats.matches, 3);
  assert.equal(m.answersSubmitted, 18);
  assert.equal(m.votesCast, 18);
  assert.deepEqual(
    m.topQuestions.map((q) => q.id).sort(),
    ['all1-q1', 'all1-q2', 'all2-q1', 'all2-q2', 'all3-q1', 'all3-q2'],
  );
  assert.equal(m.topQuestions.some((q) => q.id.startsWith('before-')), false);
  assert.equal(m.evolution.length, 120, 'la serie visual de Todo se limita a 120 días');
  assert.equal(
    m.evolution[0]?.day,
    iso(T0 - 123 * DAY).slice(0, 10),
    'la serie arranca 119 días antes del último día con actividad (T0 - 4d)',
  );
  assert.equal(m.evolution.some((d) => d.day === iso(T0 - 250 * DAY).slice(0, 10)), false);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.rooms, 0), 1);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 1);
  assertMatchIdentity(m);
});

test('ventana finita recortada al baseline deja comparativas nulas sin usar ventanas parciales', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baselineMs = T0 - 3 * DAY;
  const baseline = iso(baselineMs);

  // Sala dentro de los 7d solicitados pero antes del baseline: excluida.
  await gameStore.insertRoom(roomDoc('CLIP-OLD', 'finished', T0 - 5 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'clip-old-match',
    roomId: 'room-CLIP-OLD',
    startedAtMs: T0 - 4 * DAY,
    completedAtMs: T0 - 2 * DAY,
    questions: [question('clip-old-q1', '¿Clip vieja?'), question('clip-old-q2', '¿Clip vieja 2?')],
  });

  await gameStore.insertRoom(roomDoc('CLIP-NEW', 'finished', T0 - 2 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'clip-new-match',
    roomId: 'room-CLIP-NEW',
    startedAtMs: T0 - DAY,
    completedAtMs: T0 - DAY + 2 * 3_600_000,
    questions: [question('clip-new-q1', '¿Clip nueva?'), question('clip-new-q2', '¿Clip nueva 2?')],
  });

  const m = await overviewFor(db, '7d', baseline);
  assert.equal(m.baselineAt, baseline);
  assert.equal(m.range.from, baseline, 'la ventana 7d se recorta al baseline');
  assert.equal(m.previousRange, null);
  assert.equal(m.rooms.created, 1);
  assert.equal(m.rooms.createdPrev, null);
  assert.equal(m.rooms.started, 1);
  assert.equal(m.rooms.startedPrev, null);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.rooms.completedPrev, null);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.matches.completedInPeriodPrev, null);
  assert.equal(m.stats.matches, 1);
  assert.deepEqual(m.topQuestions.map((q) => q.id).sort(), ['clip-new-q1', 'clip-new-q2']);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.rooms, 0), 1);
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 1);
  assertMatchIdentity(m);
});

test('comparativas disponibles solo con ventana anterior completa posterior al baseline', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baselineMs = T0 - 14 * DAY;
  const baseline = iso(baselineMs);

  await gameStore.insertRoom(roomDoc('PREV', 'finished', T0 - 10 * DAY));
  await insertArchived(gameStore, {
    id: 'prev-match',
    roomId: 'room-PREV',
    startedAtMs: T0 - 10 * DAY,
    completedAtMs: T0 - 9 * DAY,
    archivedAtMs: T0 - 8 * DAY,
    questions: [question('prev-q1', '¿Previa 1?'), question('prev-q2', '¿Previa 2?')],
  });
  await gameStore.insertRoom(roomDoc('CUR', 'finished', T0 - 3 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'cur-match',
    roomId: 'room-CUR',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: T0 - 2 * DAY,
    questions: [question('cur-q1', '¿Actual 1?'), question('cur-q2', '¿Actual 2?')],
  });

  const m = await overviewFor(db, '7d', baseline);
  assert.equal(m.baselineAt, baseline);
  assert.deepEqual(m.range, { from: iso(T0 - 7 * DAY), to: iso(T0) });
  assert.deepEqual(m.previousRange, {
    from: iso(T0 - 14 * DAY),
    to: iso(T0 - 7 * DAY),
  });
  assert.equal(m.rooms.created, 1);
  assert.equal(m.rooms.createdPrev, 1);
  assert.equal(m.rooms.started, 1);
  assert.equal(m.rooms.startedPrev, 1);
  assert.equal(m.rooms.completed, 1);
  assert.equal(m.rooms.completedPrev, 1);
  assert.equal(m.matches.startedTotal, 2);
  assert.equal(m.matches.completedTotal, 2);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.matches.completedInPeriodPrev, 1);
  assert.equal(m.stats.matches, 1, 'stats del periodo actual solo');
  assertMatchIdentity(m);
});

test('distribuciones, medias y rankings excluyen partidas anteriores al baseline', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 5 * DAY);

  // Antiguas: vivo e histórico con startedAt anterior al baseline pero cierre/actividad posteriores.
  await gameStore.insertRoom(roomDoc('DOLD', 'finished', T0 - 10 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'dist-old-live',
    roomId: 'room-DOLD',
    startedAtMs: T0 - 6 * DAY,
    completedAtMs: T0 - 4 * DAY,
    updatedAtMs: T0 - 4 * DAY,
    questions: [question('oldd-q1', '¿Vieja dist 1?'), question('oldd-q2', '¿Vieja dist 2?')],
  });
  await insertArchived(gameStore, {
    id: 'dist-old-hist',
    roomId: 'room-DOLD',
    startedAtMs: T0 - 7 * DAY,
    completedAtMs: T0 - 4 * DAY,
    archivedAtMs: T0 - 3 * DAY,
    questions: [question('oldh-q1', '¿Vieja hist 1?'), question('oldh-q2', '¿Vieja hist 2?')],
  });

  await gameStore.insertRoom(roomDoc('DNEW', 'finished', T0 - 4 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'dist-new',
    roomId: 'room-DNEW',
    startedAtMs: T0 - 3 * DAY,
    completedAtMs: T0 - 2 * DAY,
    questions: [question('newd-q1', '¿Nueva dist 1?'), question('newd-q2', '¿Nueva dist 2?')],
  });

  // "Todo" evita que el recorte de ventana oculte el filtro de población de stats.
  const m = await getMetricsOverview(db, { from: null, to: new Date(T0) }, 'all', null, baseline);
  assert.equal(m.matches.startedTotal, 1);
  assert.equal(m.matches.completedTotal, 1);
  assert.equal(m.matches.completedInPeriod, 1);
  assert.equal(m.stats.matches, 1);
  assert.equal(m.avgPlayers, 3);
  assert.equal(m.avgRoundsPlayed, 2);
  assert.equal(m.answersSubmitted, 6);
  assert.equal(m.votesCast, 6);
  assert.deepEqual(m.roundsConfigDist, [{ rounds: 2, count: 1 }]);
  assert.deepEqual(m.topQuestions.map((q) => q.id).sort(), ['newd-q1', 'newd-q2']);
  for (const oldId of ['oldd-q1', 'oldd-q2', 'oldh-q1', 'oldh-q2']) {
    assert.equal(m.topQuestions.some((q) => q.id === oldId), false);
  }
  assert.equal(m.evolution.reduce((sum, d) => sum + d.completed, 0), 1);
  assertMatchIdentity(m);
});

test('ventana finita: evolución de finalizaciones coincide con completedInPeriod', async (t) => {
  const { db, gameStore } = await freshDb(t);
  const baseline = iso(T0 - 10 * DAY);

  await gameStore.insertRoom(roomDoc('EV1', 'finished', T0 - 6 * DAY));
  await insertLiveFinished(gameStore, {
    id: 'ev-match-1',
    roomId: 'room-EV1',
    startedAtMs: T0 - 6 * DAY,
    completedAtMs: T0 - 5 * DAY,
    questions: [question('ev1-q1', '¿Ev 1?'), question('ev1-q2', '¿Ev 2?')],
  });
  await gameStore.insertRoom(roomDoc('EV2', 'finished', T0 - 4 * DAY));
  await insertArchived(gameStore, {
    id: 'ev-match-2',
    roomId: 'room-EV2',
    startedAtMs: T0 - 4 * DAY,
    completedAtMs: T0 - 3 * DAY,
    archivedAtMs: T0 - 2 * DAY,
    questions: [question('ev2-q1', '¿Ev 3?'), question('ev2-q2', '¿Ev 4?')],
  });

  for (const period of ['7d', '30d', '90d'] as const) {
    const m = await overviewFor(db, period, baseline);
    assert.equal(m.matches.completedInPeriod, 2, period);
    assert.equal(
      m.evolution.reduce((sum, d) => sum + d.completed, 0),
      m.matches.completedInPeriod,
      `${period}: evolución cuadra con completedInPeriod`,
    );
    assert.equal(
      m.evolution.reduce((sum, d) => sum + d.rooms, 0),
      m.rooms.created,
      `${period}: evolución de salas cuadra con rooms.created`,
    );
    assertMatchIdentity(m);
  }
});

test('migración 008_metrics_activity_baseline añade índices aditivos y es idempotente', async (t) => {
  const { uri, dbName } = await makeTestDb();
  let first: Awaited<ReturnType<typeof openTestStores>> | null = await openTestStores(uri, dbName);
  t.after(async () => { if (first) await first.mongo.close(); });

  const matchIndexesFirst = await first.mongo.db.collection('matches').listIndexes().toArray();
  const historyIndexesFirst = await first.mongo.db.collection('match_history').listIndexes().toArray();
  const matchByName = new Map(matchIndexesFirst.map((i) => [i.name, i.key]));
  const historyByName = new Map(historyIndexesFirst.map((i) => [i.name, i.key]));

  assert.deepEqual(matchByName.get('matches_started_updated'), { startedAt: 1, updatedAt: 1 });
  assert.deepEqual(matchByName.get('matches_started_completed'), { startedAt: 1, completedAt: 1 });
  assert.deepEqual(historyByName.get('match_history_started_completed'), {
    startedAt: 1,
    completedAt: 1,
  });
  // Los índices preexistentes siguen intactos (no se eliminan ni modifican).
  assert.deepEqual(matchByName.get('matches_updated_at'), { updatedAt: 1 });
  assert.deepEqual(matchByName.get('matches_completed_at'), { completedAt: 1 });
  assert.deepEqual(historyByName.get('match_history_room'), { roomId: 1, finishedAt: -1 });
  assert.deepEqual(historyByName.get('match_history_completed_at'), { completedAt: 1 });
  assert.ok(await first.mongo.db.collection('schema_migrations').findOne({ _id: '008_metrics_activity_baseline' }));

  await first.mongo.close();
  first = null;
  const second = await openTestStores(uri, dbName);
  t.after(async () => { await second.mongo.close(); });

  const migrationCount = await second.mongo.db
    .collection('schema_migrations')
    .countDocuments({ _id: '008_metrics_activity_baseline' });
  assert.equal(migrationCount, 1);
  assert.equal(
    (await second.mongo.db.collection('matches').listIndexes().toArray()).length,
    matchIndexesFirst.length,
    'reaplicar la migración no duplica índices en matches',
  );
  assert.equal(
    (await second.mongo.db.collection('match_history').listIndexes().toArray()).length,
    historyIndexesFirst.length,
    'reaplicar la migración no duplica índices en match_history',
  );
});
