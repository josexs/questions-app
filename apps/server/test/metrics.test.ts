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
import { classifyQuestionText, getMetricsOverview } from '../src/services/metrics-service.ts';
import { closeTestMongo, makeMongoConfig, makeTestDb, openTestStores } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

const DAY = 86_400_000;
const T0 = Date.parse('2026-03-10T12:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();

function question(id: string, text: string, responseFormat: QuestionCard['responseFormat'] = 'cards'): QuestionCard {
  return {
    id,
    text,
    responseFormat,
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
      if (q.responseFormat === 'free_text') {
        s = submitAnswer(s, { playerId: p.playerId, nowMs: t, kind: 'free_text', text: `Respuesta libre ${i + 1} de ${p.alias}.` });
      } else {
        s = submitAnswer(s, { playerId: p.playerId, nowMs: t, kind: 'card', cardId: offered[i % offered.length]!.id });
      }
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
  await gameStore.upsertMatch('room-R1', m1, iso(T0 - DAY), iso(T0 - DAY));
  await gameStore.insertMatchHistory({
    _id: m1.id,
    roomId: 'room-R1',
    finishedAt: iso(T0 - DAY + 3_600_000),
    completedAt: iso(T0 - DAY),
    state: m1,
  });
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
  await gameStore.upsertMatch('room-R6', m6, iso(T0 - 2 * DAY), iso(T0 - 2 * DAY));

  return { mongo, db, qA1 };
}

const window7 = { from: new Date(T0 - 7 * DAY), to: new Date(T0) };

test('salas creadas por periodo', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const week = await getMetricsOverview(ctx.db, window7, '7d', null);
  assert.equal(week.rooms.created, 4); // R1, R2, R5, R6
  assert.equal(week.rooms.createdPrev, null);
  const all = await getMetricsOverview(ctx.db, { from: null, to: new Date(T0) }, 'all', null);
  assert.equal(all.rooms.created, 6);
});

test('iniciadas, completadas, abandonadas y expiradas', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  // Partidas únicas: R1 (historial) + R2, R4 (vivas) + R6 (viva terminada).
  assert.equal(m.matches.startedTotal, 4);
  // Completadas únicas: match-1 (historial) + match-6 (viva terminada).
  assert.equal(m.matches.completedTotal, 2);
  assert.equal(m.matches.completedInPeriod, 2);
  // Abandonada: R4 (viva in_progress en sala expirada).
  assert.equal(m.matches.abandoned, 1);
  // Expiradas: R3 y R4; R4 con intento abandonado, R3 sin intento.
  assert.equal(m.rooms.expired, 2);
  assert.equal(m.rooms.expiredNeverStarted, 1);
  assert.equal(m.rooms.expiredCompleted, 0);
  assert.equal(m.rooms.expiredAbandoned, 1);
  assert.equal(m.rooms.expiredWithAttempt, 1);
  // En curso: R2.
  assert.equal(m.matches.inProgress, 1);
  // Identidad de estados: iniciadas = completadas + abandonadas + en curso.
  assert.equal(m.matches.startedTotal, m.matches.completedTotal + m.matches.abandoned + m.matches.inProgress);
  // Tasas con denominadores explícitos.
  assert.equal(m.rates.roomToStarted, 3 / 4);
  assert.equal(m.rates.roomToCompleted, 2 / 4);
  assert.equal(m.rates.matchCompletion, 2 / 4);
  // Cohorte 7d: R1, R2, R5, R6 creadas; R1, R2, R6 iniciadas; R1, R6 completadas.
  assert.equal(m.rooms.started, 3);
  assert.equal(m.rooms.completed, 2);
});

test('medias, distribución de rondas, votos y respuestas respetan la ventana', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const week = await getMetricsOverview(ctx.db, window7, '7d', null);
  // Ventana 7d: match-1 (historial) + match-2 + match-6 (vivas actualizadas en ventana).
  // R4 quedó fuera (updatedAt hace 10d). D1, D2: 2 rondas × 3 jug = 6+6; match-2 sin envíos.
  assert.equal(week.stats.matches, 3);
  assert.equal(week.answersSubmitted, 12);
  assert.equal(week.votesCast, 12);
  assert.equal(week.avgPlayers, 3);
  // Rondas jugadas: 2 (match-1) + 1 (match-2) + 2 (match-6) = 5 en 3 partidas.
  assert.equal(week.avgRoundsPlayed, 5 / 3);
  assert.deepEqual(week.roundsConfigDist, [{ rounds: 2, count: 3 }]);
  assert.equal(week.roundsConfigDist.reduce((a, r) => a + r.count, 0), week.stats.matches);

  // Periodo completo: incluye también R4 (4 partidas, 6 rondas jugadas).
  const all = await getMetricsOverview(ctx.db, { from: null, to: new Date(T0) }, 'all', null);
  assert.equal(all.stats.matches, 4);
  assert.equal(all.avgRoundsPlayed, 6 / 4);
  assert.deepEqual(all.roundsConfigDist, [{ rounds: 2, count: 4 }]);
  assert.equal(all.roundsConfigDist.reduce((a, r) => a + r.count, 0), all.stats.matches);
});

test('top preguntas servidas desde snapshots históricos', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const week = await getMetricsOverview(ctx.db, window7, '7d', null);
  const top = Object.fromEntries(week.topQuestions.map((q) => [q.id, q.times]));
  // Ventana: match-1 + match-2 + match-6. qa-1 en match-1 y match-6 = 2; qa-2 = 2; qb-1 = 1.
  assert.equal(top['qa-1'], 2);
  assert.equal(top['qa-2'], 2);
  assert.equal(top['qb-1'], 1);
  assert.equal(week.topQuestions[0]!.id, 'qa-1');
  // Sin huecos: no deben aparecer en plantillas ni incompletas.
  assert.deepEqual(week.templateQuestions, []);
  assert.deepEqual(week.incompleteQuestions, []);

  const all = await getMetricsOverview(ctx.db, { from: null, to: new Date(T0) }, 'all', null);
  const topAll = Object.fromEntries(all.topQuestions.map((q) => [q.id, q.times]));
  assert.equal(topAll['qa-1'], 3); // incluye R4 fuera de la ventana 7d
});

test('evolución diaria con días vacíos cubre todo el rango y cuadra totales', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(ctx.db, window7, '7d', null);
  // El rango [from, to) abarca del 3 al 10 de marzo (ambos parciales): 8 buckets.
  assert.equal(m.evolution.length, 8);
  assert.equal(m.evolution.reduce((a, d) => a + d.rooms, 0), m.rooms.created);
  const completedEvents = m.evolution.reduce((a, d) => a + d.completed, 0);
  assert.equal(completedEvents, m.matches.completedInPeriod);
  assert.equal(completedEvents, 2);
  const withRooms = m.evolution.filter((d) => d.rooms > 0);
  assert.equal(withRooms.length, 2);
  assert.equal(withRooms.map((d) => d.rooms).sort().join(','), '1,3');
  assert.ok(m.evolution.filter((d) => d.rooms === 0 && d.completed === 0).length >= 5);
});

test('comparación con el periodo anterior: cohorte y finalizaciones', async (t) => {
  const ctx = await seedScenario();
  t.after(async () => { await ctx.mongo.close(); });
  const m = await getMetricsOverview(
    ctx.db,
    window7,
    '7d',
    { from: new Date(T0 - 14 * DAY), to: new Date(T0 - 7 * DAY) },
  );
  assert.ok(m.previousRange);
  // Ventana previa: R3,R4 creadas; R4 iniciada sin completar; 0 completadas.
  assert.equal(m.rooms.createdPrev, 2);
  assert.equal(m.rooms.startedPrev, 1);
  assert.equal(m.rooms.completedPrev, 0);
  assert.equal(m.matches.completedInPeriodPrev, 0);
});

test('base vacía y periodo sin actividad', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  t.after(async () => { await direct.mongo.close(); });
  const m = await getMetricsOverview(direct.mongo.db, window7, '7d', null);
  assert.equal(m.rooms.created, 0);
  assert.equal(m.matches.startedTotal, 0);
  assert.equal(m.matches.completedTotal, 0);
  assert.equal(m.matches.completedInPeriod, 0);
  assert.equal(m.matches.completedUndated, 0);
  assert.equal(m.matches.archivedUndatedInPeriod, 0);
  assert.equal(m.matches.abandoned, 0);
  assert.equal(m.matches.inProgress, 0);
  assert.equal(m.rates.roomToStarted, null);
  assert.equal(m.rates.roomToCompleted, null);
  assert.equal(m.rates.matchCompletion, null);
  assert.equal(m.stats.matches, 0);
  assert.equal(m.avgPlayers, null);
  assert.equal(m.avgRoundsPlayed, null);
  assert.deepEqual(m.roundsConfigDist, []);
  assert.ok(m.evolution.length > 0);
  assert.ok(m.evolution.every((d) => d.rooms === 0 && d.completed === 0));
  assert.deepEqual(m.topQuestions, []);
  assert.deepEqual(m.templateQuestions, []);
  assert.deepEqual(m.incompleteQuestions, []);
  // Histórico 'all' en base vacía: sin días que mostrar.
  const allEmpty = await getMetricsOverview(direct.mongo.db, { from: null, to: new Date(T0) }, 'all', null);
  assert.deepEqual(allEmpty.evolution, []);
});

test('no duplica una partida presente en matches y match_history', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;
  await gameStore.insertRoom(roomDoc('DUP', 'finished', iso(T0 - DAY)));
  const m = playFullMatch('match-dup', 'room-DUP', [question('q-1', '¿Uno?'), question('q-2', '¿Dos?')], T0 - DAY);
  await gameStore.upsertMatch('room-DUP', m, iso(T0 - DAY), iso(T0 - DAY));
  // Simula archivado parcial: el mismo match id queda en ambas colecciones.
  await gameStore.insertMatchHistory({
    _id: m.id,
    roomId: 'room-DUP',
    finishedAt: iso(T0 - DAY),
    completedAt: iso(T0 - DAY),
    state: m,
  });

  const res = await getMetricsOverview(db, window7, '7d', null);
  assert.equal(res.matches.startedTotal, 1);
  assert.equal(res.matches.completedTotal, 1);
  assert.equal(res.matches.completedInPeriod, 1);
  assert.equal(res.matches.completedUndated, 0);
  assert.equal(res.matches.archivedUndatedInPeriod, 0);
  assert.equal(res.stats.matches, 1);
  assert.equal(res.roundsConfigDist.reduce((a, r) => a + r.count, 0), 1);
  assert.equal(res.answersSubmitted, 6);
  assert.equal(res.votesCast, 6);
  assert.equal(res.topQuestions.find((q) => q.id === 'q-1')!.times, 1);
  assert.equal(res.evolution.reduce((a, d) => a + d.completed, 0), 1);
});

test('dedupe por state.id conserva el estado si una copia no tiene completedAt', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;
  await gameStore.insertRoom(roomDoc('DUP2', 'finished', iso(T0 - DAY)));
  const m = playFullMatch('match-dup2', 'room-DUP2', [question('q-1', '¿Uno?'), question('q-2', '¿Dos?')], T0 - DAY);
  // Viva con fecha real; copia histórica legada sin completedAt (solo archivo).
  await gameStore.upsertMatch('room-DUP2', m, iso(T0 - DAY), iso(T0 - DAY));
  await gameStore.insertMatchHistory({
    _id: m.id,
    roomId: 'room-DUP2',
    finishedAt: iso(T0 - DAY + 5_000),
    state: m,
  });

  const res = await getMetricsOverview(db, window7, '7d', null);
  assert.equal(res.matches.startedTotal, 1);
  assert.equal(res.matches.completedTotal, 1);
  assert.equal(res.matches.completedInPeriod, 1);
  assert.equal(res.matches.completedUndated, 0);
  assert.equal(res.matches.archivedUndatedInPeriod, 0);
  assert.equal(res.stats.matches, 1);
  assert.equal(res.roundsConfigDist.reduce((a, r) => a + r.count, 0), 1);
  assert.equal(res.evolution.reduce((a, d) => a + d.completed, 0), 1);
});

test('estados actuales y solapamiento entre expiradas, completadas y abandonadas', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;

  // E1: expirada con partida completada.
  await gameStore.insertRoom(roomDoc('E1', 'expired', iso(T0 - 2 * DAY)));
  const e1 = playFullMatch('match-e1', 'room-E1', [question('e1-q1', '¿E1?'), question('e1-q2', '¿E1 bis?')], T0 - 2 * DAY);
  await gameStore.upsertMatch('room-E1', e1, iso(T0 - 2 * DAY));

  // E2: expirada con partida abandonada (in_progress zombi).
  await gameStore.insertRoom(roomDoc('E2', 'expired', iso(T0 - 2 * DAY)));
  let e2 = createMatch({ id: 'match-e2', roomId: 'room-E2', config: { ...CFG }, players: PLAYERS });
  e2 = startMatch(e2, { nowMs: T0 - 2 * DAY, question: question('e2-q1', '¿E2?'), rng: () => 0.2 });
  await gameStore.upsertMatch('room-E2', e2, iso(T0 - 2 * DAY));

  // E3: expirada sin ninguna partida.
  await gameStore.insertRoom(roomDoc('E3', 'expired', iso(T0 - 2 * DAY)));

  // F1: finalizada (no expirada) con partida completada.
  await gameStore.insertRoom(roomDoc('F1', 'finished', iso(T0 - DAY)));
  const f1 = playFullMatch('match-f1', 'room-F1', [question('f1-q1', '¿F1?'), question('f1-q2', '¿F1 bis?')], T0 - DAY);
  await gameStore.upsertMatch('room-F1', f1, iso(T0 - DAY));

  const res = await getMetricsOverview(db, window7, '7d', null);
  assert.equal(res.rooms.expired, 3);
  assert.equal(res.rooms.expiredNeverStarted, 1);
  assert.equal(res.rooms.expiredCompleted, 1);
  assert.equal(res.rooms.expiredAbandoned, 1);
  assert.equal(res.rooms.expiredWithAttempt, 2);
  assert.equal(
    res.rooms.expiredNeverStarted + res.rooms.expiredCompleted + res.rooms.expiredAbandoned,
    res.rooms.expired,
  );
  // Partidas: E1 completada, F1 completada, E2 abandonada (zombi en expirada).
  assert.equal(res.matches.startedTotal, 3);
  assert.equal(res.matches.completedTotal, 2);
  assert.equal(res.matches.abandoned, 1);
  assert.equal(res.matches.inProgress, 0);
  assert.equal(res.matches.startedTotal, res.matches.completedTotal + res.matches.abandoned + res.matches.inProgress);
  // La abandonada es la misma sala expirada E2: solape explícito, sin doble conteo de partida.
  assert.equal(res.rooms.expiredAbandoned, res.matches.abandoned);
});

test('límites temporales: from inclusivo, to exclusivo', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;
  const fromIso = iso(T0 - 7 * DAY);
  const toIso = iso(T0);

  // Incluida: sala creada exactamente en `from`; finalización verificable en `from`.
  await gameStore.insertRoom(roomDoc('IN', 'finished', fromIso));
  const mIn = playFullMatch('match-in', 'room-IN', [question('in-q1', '¿In?'), question('in-q2', '¿In bis?')], T0 - 7 * DAY);
  await gameStore.insertMatchHistory({
    _id: mIn.id,
    roomId: 'room-IN',
    finishedAt: iso(T0 - 2 * DAY),
    completedAt: fromIso,
    state: mIn,
  });

  // Excluida: sala creada exactamente en `to`; viva finalizada en `to`.
  await gameStore.insertRoom(roomDoc('OUT', 'finished', toIso));
  const mOut = playFullMatch('match-out', 'room-OUT', [question('out-q1', '¿Out?'), question('out-q2', '¿Out bis?')], T0);
  await gameStore.upsertMatch('room-OUT', mOut, toIso, toIso);

  // Partida archivada fuera de la ventana (antes de `from`).
  await gameStore.insertRoom(roomDoc('OLD', 'finished', iso(T0 - 20 * DAY)));
  const mOld = playFullMatch('match-old', 'room-OLD', [question('old-q1', '¿Old?'), question('old-q2', '¿Old bis?')], T0 - 20 * DAY);
  await gameStore.insertMatchHistory({
    _id: mOld.id,
    roomId: 'room-OLD',
    finishedAt: iso(T0 - 5 * DAY),
    completedAt: iso(T0 - 20 * DAY),
    state: mOld,
  });

  const res = await getMetricsOverview(db, window7, '7d', null);
  // Cohorte: solo IN (from inclusivo); OUT en `to` queda fuera.
  assert.equal(res.rooms.created, 1);
  assert.equal(res.rooms.started, 1);
  assert.equal(res.rooms.completed, 1);
  // Evento del periodo: solo IN; OUT (to) y OLD (antes de from) quedan fuera.
  assert.equal(res.matches.completedInPeriod, 1);
  // Histórico total sí incluye las tres partidas y las tres completadas.
  assert.equal(res.matches.startedTotal, 3);
  assert.equal(res.matches.completedTotal, 3);
  // Población de stats: solo IN (historial con completedAt en ventana; vivas fuera de ventana no entran).
  assert.equal(res.stats.matches, 1);
  assert.equal(res.roundsConfigDist.reduce((a, r) => a + r.count, 0), 1);
  assert.deepEqual(res.topQuestions.map((q) => q.id).sort(), ['in-q1', 'in-q2']);
});

test('semántica temporal: finishedAt (archivo) no se atribuye como fecha de finalización', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;

  const completedMs = T0 - 3 * DAY;
  const archivedMs = T0 - 2 * 3_600_000; // mismo día que T0, distinto del cierre
  const completedDay = iso(completedMs).slice(0, 10);
  const archivedDay = iso(archivedMs).slice(0, 10);
  const legacyArchiveDay = iso(T0 - DAY).slice(0, 10);

  // ARC: cierre real hace 3d, archivada por revancha hace 2h (fechas distintas).
  await gameStore.insertRoom(roomDoc('ARC', 'finished', iso(T0 - 3 * DAY)));
  const mArc = playFullMatch('match-arc', 'room-ARC', [question('arc-q1', '¿Arc?'), question('arc-q2', '¿Arc bis?')], completedMs);
  await gameStore.insertMatchHistory({
    _id: mArc.id,
    roomId: 'room-ARC',
    finishedAt: iso(archivedMs),
    completedAt: iso(completedMs),
    state: mArc,
  });

  // LEG: historial legado completado sin completedAt (solo fecha de archivo en el periodo).
  await gameStore.insertRoom(roomDoc('LEG', 'finished', iso(T0 - 4 * DAY)));
  const mLeg = playFullMatch('match-leg', 'room-LEG', [question('leg-q1', '¿Leg?'), question('leg-q2', '¿Leg bis?')], T0 - 4 * DAY);
  await gameStore.insertMatchHistory({
    _id: mLeg.id,
    roomId: 'room-LEG',
    finishedAt: iso(T0 - DAY),
    state: mLeg,
  });

  // OLD: cierre real fuera de la ventana, archivada dentro de la ventana.
  await gameStore.insertRoom(roomDoc('OLD2', 'finished', iso(T0 - 20 * DAY)));
  const mOld = playFullMatch('match-old2', 'room-OLD2', [question('old2-q1', '¿Old?'), question('old2-q2', '¿Old bis?')], T0 - 20 * DAY);
  await gameStore.insertMatchHistory({
    _id: mOld.id,
    roomId: 'room-OLD2',
    finishedAt: iso(T0 - DAY),
    completedAt: iso(T0 - 20 * DAY),
    state: mOld,
  });

  const res = await getMetricsOverview(db, window7, '7d', null);
  assert.equal(res.matches.startedTotal, 3);
  assert.equal(res.matches.completedTotal, 3);
  // Solo ARC tiene completedAt dentro de la ventana.
  assert.equal(res.matches.completedInPeriod, 1);
  assert.equal(res.matches.completedUndated, 1);
  assert.equal(res.matches.archivedUndatedInPeriod, 1);
  // Evolución diaria: el cierre de ARC cae en su completedAt, no en el día de archivo.
  assert.equal(res.evolution.reduce((a, d) => a + d.completed, 0), 1);
  assert.equal(res.evolution.find((d) => d.day === completedDay)?.completed, 1);
  assert.equal(res.evolution.find((d) => d.day === archivedDay)?.completed, 0);
  assert.equal(res.evolution.find((d) => d.day === legacyArchiveDay)?.completed, 0);
  // Consistencia de evolución con salas y totales.
  assert.equal(res.evolution.reduce((a, d) => a + d.rooms, 0), res.rooms.created);
  assert.equal(res.evolution.reduce((a, d) => a + d.completed, 0), res.matches.completedInPeriod);
  // Población de stats finita: solo ARC (histórica con completedAt en ventana);
  // LEG sin completedAt no se asigna a la ventana.
  assert.equal(res.stats.matches, 1);
  assert.deepEqual(res.roundsConfigDist, [{ rounds: 2, count: 1 }]);
  // Todo el histórico: las 3 partidas, sin inventar fechas para LEG.
  const all = await getMetricsOverview(db, { from: null, to: new Date(T0) }, 'all', null);
  assert.equal(all.matches.completedTotal, 3);
  assert.equal(all.matches.completedUndated, 1);
  assert.equal(all.stats.matches, 3);
  assert.equal(all.evolution.reduce((a, d) => a + d.completed, 0), all.matches.completedInPeriod);
  assert.equal(all.matches.completedInPeriod, 2); // ARC + OLD2 tienen completedAt; LEG no
});

test('clasificación de preguntas con hueco: completas, plantillas válidas e incompletas', async (t) => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore } = await openTestStores(uri, dbName);
  t.after(async () => { await mongo.close(); });
  const db = mongo.db;

  const qNormal = question('q-normal', '¿Pregunta completa?', 'free_text');
  const qTemplate = question('q-template', 'En la fiesta hay ____.', 'cards');
  const qBadFormat = question('q-bad-format', 'Texto libre con ____.', 'free_text');
  const qBadMarker = question('q-bad-marker', 'Otra con ___ triple.', 'hybrid');

  // Partida 1: completa + plantilla válida.
  await gameStore.insertRoom(roomDoc('C1', 'finished', iso(T0 - DAY)));
  const m1 = playFullMatch('match-c1', 'room-C1', [qNormal, qTemplate], T0 - DAY);
  await gameStore.upsertMatch('room-C1', m1, iso(T0 - DAY));
  // Partida 2: dos mal formadas (hueco en free_text y marca de 3 guiones).
  await gameStore.insertRoom(roomDoc('C2', 'finished', iso(T0 - DAY)));
  const m2 = playFullMatch('match-c2', 'room-C2', [qBadFormat, qBadMarker], T0 - DAY);
  await gameStore.upsertMatch('room-C2', m2, iso(T0 - DAY));
  // Variantes del mismo id (pregunta editada): texto válido nuevo vs viejo con hueco.
  await gameStore.insertRoom(roomDoc('C3', 'finished', iso(T0 - DAY)));
  const m3 = playFullMatch(
    'match-c3',
    'room-C3',
    [question('q-variant', 'Pregunta nueva válida.', 'free_text'), question('q-normal-2', 'Otra válida.', 'free_text')],
    T0 - DAY,
  );
  await gameStore.upsertMatch('room-C3', m3, iso(T0 - DAY));
  await gameStore.insertRoom(roomDoc('C4', 'finished', iso(T0 - DAY)));
  const m4 = playFullMatch(
    'match-c4',
    'room-C4',
    [question('q-variant', 'Pregunta vieja con ____.', 'free_text'), question('q-normal-3', 'Tercera válida.', 'free_text')],
    T0 - DAY,
  );
  await gameStore.upsertMatch('room-C4', m4, iso(T0 - DAY));

  const res = await getMetricsOverview(db, window7, '7d', null);
  assert.deepEqual(res.topQuestions.map((q) => q.id).sort(), ['q-normal', 'q-normal-2', 'q-normal-3', 'q-variant']);
  assert.equal(res.topQuestions.find((q) => q.id === 'q-variant')!.text, 'Pregunta nueva válida.');
  assert.deepEqual(res.templateQuestions.map((q) => q.id), ['q-template']);
  assert.deepEqual(res.incompleteQuestions.map((q) => q.id).sort(), ['q-bad-format', 'q-bad-marker', 'q-variant']);
  assert.equal(res.incompleteQuestions.find((q) => q.id === 'q-variant')!.text, 'Pregunta vieja con ____.');
  // La población y la distribución no se alteran por clasificar el ranking.
  assert.equal(res.stats.matches, 4);
  assert.equal(res.roundsConfigDist.reduce((a, r) => a + r.count, 0), 4);
  // Clasificador directo.
  assert.equal(classifyQuestionText('Pregunta normal', 'cards'), 'question');
  assert.equal(classifyQuestionText('Hueco ____ válido', 'cards'), 'template');
  assert.equal(classifyQuestionText('Hueco ____ válido', 'hybrid'), 'template');
  assert.equal(classifyQuestionText('Hueco ____ en libre', 'free_text'), 'incomplete');
  assert.equal(classifyQuestionText('Doble ____ y ____', 'cards'), 'incomplete');
  assert.equal(classifyQuestionText('   ', 'cards'), 'incomplete');
});

test('aislamiento entre bases de datos de test', async (t) => {
  const ctx = await seedScenario();
  const b = await openTestStores(...(await (async () => { const x = await makeTestDb(); return [x.uri, x.dbName] as const; })()));
  t.after(async () => { await ctx.mongo.close(); await b.mongo.close(); });
  const ma = await getMetricsOverview(ctx.db, window7, '7d', null);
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
    const body = res.json() as {
      period: string;
      matches: { startedTotal: number };
      evolution: unknown[];
      topQuestions: unknown[];
      templateQuestions: unknown[];
      incompleteQuestions: unknown[];
    };
    assert.equal(body.period, '7d');
    assert.equal(body.matches.startedTotal, 0);
    assert.ok(Array.isArray(body.evolution));
    assert.ok(Array.isArray(body.topQuestions));
    assert.ok(Array.isArray(body.templateQuestions));
    assert.ok(Array.isArray(body.incompleteQuestions));
  }

  // Periodo inválido: se usa el valor por defecto.
  const cookie = await loginAs(app, 'ow-met', 'super-secret-password');
  const bad = await app.inject({ method: 'GET', url: '/admin/metrics/overview?period=xx', headers: H(cookie) });
  assert.equal(bad.statusCode, 200);
  assert.equal((bad.json() as { period: string }).period, '30d');
});
