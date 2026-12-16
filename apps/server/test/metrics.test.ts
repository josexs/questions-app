import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { buildApp } from '../src/app.ts';
import type { RoomDoc } from '../src/db/store.ts';
import { getMetricsOverview } from '../src/services/metrics-service.ts';
import { closeTestMongo, makeMongoConfig, makeTestDb, openTestStores } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

const DAY = 86_400_000;
const T0 = Date.parse('2026-03-10T12:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();

function question(id: string, text: string): QuestionCard {
  return {
    id,
    text,
    responseFormat: 'cards',
    mode: 'familiar',
    answers: Array.from({ length: 6 }, (_, i) => ({ id: `${id}-a${i + 1}`, text: `R${i + 1} de ${id}.` })),
    allowFreeText: true,
  };
}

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

/** Juega una partida completa a reloj virtual (estados 100% reales del dominio). */
function playFullMatch(matchId: string, roomId: string, questions: QuestionCard[], startMs: number): MatchState {
  const rng = () => 0.42;
  let t = startMs;
  let s = createMatch({ id: matchId, roomId, config: { ...CFG }, players: PLAYERS });
  questions.forEach((q, qi) => {
    s = qi === 0 ? startMatch(s, { nowMs: t, question: q, rng }) : advanceRound(s, { nowMs: t, question: q });
    const offered = s.rounds[s.currentRoundIndex]!.question.answers;
    PLAYERS.forEach((p, i) => {
      s = submitAnswer(s, { playerId: p.playerId, nowMs: t, kind: 'card', cardId: offered[i % offered.length]!.id });
    });
    t += 16_000;
    s = closeResponses(s, { nowMs: t });
    s = revealAnswers(s, { nowMs: t, rng, anonymousIdFactory: (i) => `anon-${s.currentRoundIndex}-${i}` });
    for (const p of PLAYERS) {
      const roundNow = s.rounds[s.currentRoundIndex]!;
      const target = roundNow.revealOrder.find((r) => roundNow.anonymousToPlayerId[r.anonymousId] !== p.playerId)!;
      s = castVote(s, { voterPlayerId: p.playerId, nowMs: t, anonymousAnswerId: target.anonymousId });
    }
    t += 11_000;
    s = closeVotes(s, { nowMs: t });
    s = resolveRound(s, { nowMs: t });
    t += 4_000;
  });
  return finishMatch(s);
}

function roomDoc(code: string, status: RoomDoc['status'], createdAt: string): RoomDoc {
  return {
    _id: `room-${code}`,
    code,
    status,
    hostPlayerId: 'p1',
    config: { ...CFG },
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
  };
}

async function seedScenario() {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  const db = mongo.db;

  const qA1 = question('qa-1', '¿Pregunta A1?');
  const qA2 = question('qa-2', '¿Pregunta A2?');
  const qB1 = question('qb-1', '¿Pregunta B1?');

  // Sala R1: creada hace 1d, partida completada hace 1d (2 rondas, 3 jug).
  await gameStore.insertRoom(roomDoc('R1', 'finished', iso(T0 - DAY)));
  const m1 = playFullMatch('match-1', 'room-R1', [qA1, qA2], T0 - DAY);
  await gameStore.upsertMatch('room-R1', m1, iso(T0 - DAY));
  await gameStore.insertMatchHistory({ _id: m1.id, roomId: 'room-R1', finishedAt: iso(T0 - DAY), state: m1 });
  // Archivada: el vivo se elimina al archivar (como en rematch).
  await gameStore.deleteMatch('room-R1');

  // Sala R2: creada hace 1d, partida en curso (1 ronda jugada de 2).
  await gameStore.insertRoom(roomDoc('R2', 'in_progress', iso(T0 - DAY)));
  let live = createMatch({ id: 'match-2', roomId: 'room-R2', config: { ...CFG }, players: PLAYERS });
  live = startMatch(live, { nowMs: T0 - DAY, question: qB1, rng: () => 0.1 });
  await gameStore.upsertMatch('room-R2', live, iso(T0 - DAY));

  // Sala R3: creada hace 10d, expirada sin haber jugado nunca.
  await gameStore.insertRoom(roomDoc('R3', 'expired', iso(T0 - 10 * DAY)));

  // Sala R4: creada hace 10d, expirada tras abandonar (partida sin terminar).
  await gameStore.insertRoom(roomDoc('R4', 'expired', iso(T0 - 10 * DAY)));
  let ab = createMatch({ id: 'match-4', roomId: 'room-R4', config: { ...CFG }, players: PLAYERS });
  ab = startMatch(ab, { nowMs: T0 - 10 * DAY, question: qA1, rng: () => 0.7 });
  await gameStore.upsertMatch('room-R4', ab, iso(T0 - 10 * DAY));

  // Sala R5: creada hace 1d, en espera, sin partida.
  await gameStore.insertRoom(roomDoc('R5', 'waiting', iso(T0 - DAY)));

  // Sala R6: creada hace 2d, partida terminada pendiente de archivar
  // (caso real pre-revancha: solo existe el doc vivo, sin historial).
  await gameStore.insertRoom(roomDoc('R6', 'finished', iso(T0 - 2 * DAY)));
  const m6 = playFullMatch('match-6', 'room-R6', [qA1, qA2], T0 - 2 * DAY);
  await gameStore.upsertMatch('room-R6', m6, iso(T0 - 2 * DAY));

  return { mongo, db, qA1 };
}

const window7 = { from: new Date(T0 - 7 * DAY), to: new Date(T0) };

test('salas creadas por periodo', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const week = await getMetricsOverview(ctx.db, window7, '7d', null);
  assert.equal(week.rooms.created, 4); // D1, D2, D3, D6
  assert.equal(week.rooms.createdPrev, null);
  const all = await getMetricsOverview(ctx.db, { from: null, to: new Date(T0) }, 'all', null);
  assert.equal(all.rooms.created, 6);
});

test('iniciadas, completadas, abandonadas y expiradas', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  // Iniciadas (global): R1 (historial) + R2, R4 (vivas) + R6 (viva terminada).
  assert.equal(m.matches.startedAll, 4);
  // Completadas: R1 (historial) + R6 (viva terminada sin archivar).
  assert.equal(m.matches.completedAll, 2);
  assert.equal(m.matches.completed, 2);
  // Abandonada: R4 (intento previo, sin completar, sala no en curso).
  assert.equal(m.matches.abandoned, 1);
  // Expiradas: R3 y R4; solo R4 con intento previo.
  assert.equal(m.matches.expired, 2);
  assert.equal(m.matches.expiredWithAttempt, 1);
  // En curso: R2.
  assert.equal(m.matches.inProgress, 1);
  // Tasas.
  assert.equal(m.completionRate, 2 / 4);
  // Cohorte 7d: R1, R2, R5, R6 creadas; R1, R2, R6 iniciadas; R1, R6 completadas.
  assert.equal(m.rooms.started, 3);
  assert.equal(m.rooms.completed, 2);
  assert.equal(m.cohortCompletionRate, 2 / 3);
});

test('medias, distribución de rondas, votos y respuestas', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  // D1, D2: 2 rondas × 3 jug = 6+6 respuestas y votos. Vivas sin envíos.
  assert.equal(m.answersSubmitted, 12);
  assert.equal(m.votesCast, 12);
  assert.equal(m.avgPlayers, 3);
  // Rondas jugadas: 2 (R1) + 1 (R2) + 1 (R4) = 4 en 3 partidas.
  assert.equal(m.avgRoundsPlayed, 6 / 4);
  assert.deepEqual(m.roundsConfigDist, [{ rounds: 2, count: 4 }]);
});

test('top preguntas servidas desde snapshots históricos', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  const top = Object.fromEntries(m.topQuestions.map((q) => [q.id, q.times]));
  // qa-1 en R1 (ronda 1) + R4 (ronda 1) = 2; qa-2 en R1 = 1; qb-1 en R2 = 1.
  assert.equal(top['qa-1'], 3);
  assert.equal(top['qa-2'], 2);
  assert.equal(top['qb-1'], 1);
  assert.equal(m.topQuestions[0]!.id, 'qa-1');
});

test('evolución diaria con días vacíos', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  assert.equal(m.evolution.length, 7);
  const withRooms = m.evolution.filter((d) => d.rooms > 0);
  assert.equal(withRooms.length, 2);
  assert.equal(withRooms.map((d) => d.rooms).sort().join(','), '1,3');
  assert.equal(withRooms.reduce((a, d) => a + d.rooms, 0), 4);
  assert.equal(withRooms.reduce((a, d) => a + d.completed, 0), 1);
  assert.ok(m.evolution.filter((d) => d.rooms === 0 && d.completed === 0).length >= 5);
});

test('comparación con el periodo anterior', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(
    ctx.db,
    window7,
    '7d',
    { from: new Date(T0 - 14 * DAY), to: new Date(T0 - 7 * DAY) },
  );
  assert.ok(m.previousRange);
  // Ventana previa: R3,R4 creadas; R4 iniciada; 0 completadas.
  assert.equal(m.rooms.createdPrev, 2);
  assert.equal(m.rooms.startedPrev, 1);
  assert.equal(m.matches.completedPrev, 0);
});

test('base vacía y periodo sin actividad', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  t.after(async () => { await direct.mongo.close(); });
  const m = await getMetricsOverview(direct.mongo.db, window7, '7d', null);
  assert.equal(m.rooms.created, 0);
  assert.equal(m.matches.startedAll, 0);
  assert.equal(m.matches.completedAll, 0);
  assert.equal(m.completionRate, null);
  assert.equal(m.cohortCompletionRate, null);
  assert.equal(m.avgPlayers, null);
  assert.equal(m.evolution.length, 7);
  assert.deepEqual(m.topQuestions, []);
});

test('aislamiento entre bases de datos de test', async (t) => {
  const a = await seedScenario();
  const b = await openTestStores(...(await (async () => { const x = await makeTestDb(); return [x.uri, x.dbName] as const; })()));
  t.after(async () => { await a.mongo.close(); await b.mongo.close(); });
  const ma = await getMetricsOverview(a.db, window7, '7d', null);
  const mb = await getMetricsOverview(b.mongo.db, window7, '7d', null);
  assert.equal(ma.rooms.created, 4);
  assert.equal(mb.rooms.created, 0);
});

function cookieFrom(setCookie: string | string[] | undefined, name: string): string | null {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const line = arr.find((c) => c.startsWith(`${name}=`));
  return line ? line.split(';')[0]! : null;
}

const H = (cookie: string) => ({ cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' });

async function loginAs(
  app: Awaited<ReturnType<typeof buildApp>>['app'],
  username: string,
  password: string,
): Promise<string> {
  const login = await app.inject({
    method: 'POST',
    url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username, password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  assert.ok(cookie);
  return cookie!;
}

test('autorización: 401 sin sesión; editor y owner pueden consultar', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-metrics-auth-'));
  const config = { ...(await makeMongoConfig('test-admin-token')), adminToken: 'test-admin-token' };
  const built = await buildApp(config);
  t.after(async () => {
    await built.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { app, adminAuthService } = built;

  // Sin credenciales: 401.
  const anon = await app.inject({ method: 'GET', url: '/admin/metrics/overview?period=7d' });
  assert.equal(anon.statusCode, 401);

  // Editor y owner autenticados: 200 con la forma esperada.
  await adminAuthService.createUser({ username: 'ed-met', password: 'super-secret-password', role: 'editor' });
  await adminAuthService.createUser({ username: 'ow-met', password: 'super-secret-password', role: 'owner' });
  for (const u of ['ed-met', 'ow-met']) {
    const cookie = await loginAs(app, u, 'super-secret-password');
    const res = await app.inject({ method: 'GET', url: '/admin/metrics/overview?period=7d', headers: H(cookie) });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { period: string; matches: { startedAll: number }; evolution: unknown[]; topQuestions: unknown[] };
    assert.equal(body.period, '7d');
    assert.ok(Array.isArray(body.evolution));
    assert.ok(Array.isArray(body.topQuestions));
  }

  // Periodo inválido: se usa el valor por defecto.
  const cookie = await loginAs(app, 'ow-met', 'super-secret-password');
  const bad = await app.inject({ method: 'GET', url: '/admin/metrics/overview?period=xx', headers: H(cookie) });
  assert.equal(bad.statusCode, 200);
  assert.equal((bad.json() as { period: string }).period, '30d');
});
