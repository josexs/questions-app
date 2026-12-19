import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

/** Deterministic RNG (LCG) for tests. */
function seededRng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setupServices(opts?: { now?: () => number }) {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], {
    rng: seededRng(7),
    ...(opts?.now ? { now: opts.now } : {}),
  });
  // Todos los tests usan rondas: 1 (+revancha): 2 unidades bastan.
  await publishUnits(direct.studioStore, matchService, { count: 2, prefix: 'rem' });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setupServices>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function createRoomWithPlayers(roomService: RoomService, aliases: string[]) {
  const host = await roomService.createRoom(aliases[0]!, { rounds: 1, handSize: 3 });
  const sessions = [{ ...host.session }];
  for (const alias of aliases.slice(1)) {
    const joined = await roomService.joinRoom(host.session.roomCode, alias);
    sessions.push({ ...joined.session });
  }
  return { code: host.session.roomCode, sessions };
}

/** Juega una partida de 1 ronda hasta `finished` (envío + voto + tick). */
async function playToFinish(
  ctx: Awaited<ReturnType<typeof setupServices>>,
  code: string,
  sessions: Array<{ sessionToken: string; playerId: string }>,
) {
  await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
  let submitIdx = 0;
  for (const s of sessions) {
    const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
    const offered = current.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[submitIdx++ % offered.length]!.id });
  }
  for (const s of sessions) {
    const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
    assert.equal(current.match?.round?.phase, 'voting');
    for (const a of current.match!.round!.revealedAnswers) {
      try {
        await ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
        break;
      } catch { /* propio: probar con la siguiente */ }
    }
  }
  await ctx.matchService.tick(code, Date.now() + 60_000);
  const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
  assert.equal(view.match?.status, 'finished');
  return view;
}

test('revancha normal: nueva partida limpia con mismos jugadores y sesiones', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    const oldId = finished.match!.id;
    const roomBefore = await ctx.roomService.getRoomStateByCode(code);
    const finishedDoc = await ctx.gameStore.findMatch(roomBefore.id);
    assert.ok(finishedDoc?.completedAt, 'la finalización registra completedAt de servidor');
    assert.ok(typeof finishedDoc?.startedAt === 'string' && finishedDoc.startedAt.length > 0, 'la partida registra startedAt');

    await new Promise((resolve) => setTimeout(resolve, 5));
    const beforeArchive = new Date().toISOString();
    const view = await ctx.matchService.rematch(code, sessions[0]!.sessionToken);
    const afterArchive = new Date().toISOString();
    assert.equal(view.match?.status, 'in_progress');
    assert.notEqual(view.match!.id, oldId);
    assert.equal(view.match!.currentRoundIndex, 0);
    assert.equal(view.match!.round?.phase, 'collecting_responses');
    assert.deepEqual(Object.values(view.match!.scoresByPlayerId).sort(), [0, 0, 0]);
    for (const s of sessions) {
      const v = await ctx.matchService.forPlayer(code, s.sessionToken, true);
      assert.equal(v.match!.id, view.match!.id, 'tokens anteriores siguen valiendo');
      assert.equal(v.match!.round!.offeredAnswers.length, 6, 'la revancha ofrece la unidad');
    }
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.deepEqual(room.players.map((p) => p.alias).sort(), ['Ana', 'Beto', 'Carla']);

    // Historial: la terminada queda archivada intacta, preservando el cierre real.
    const histIds = await ctx.gameStore.listMatchHistoryIds(room.id);
    assert.deepEqual(histIds, [oldId]);
    const archived = await ctx.mongo.db.collection('match_history').findOne({ _id: oldId as never });
    assert.equal(archived?.startedAt, finishedDoc.startedAt);
    assert.equal(archived?.completedAt, finishedDoc.completedAt);
    assert.ok(typeof archived?.finishedAt === 'string');
    assert.ok(
      archived.finishedAt >= beforeArchive && archived.finishedAt <= afterArchive,
      'finishedAt es el instante de archivado',
    );
    assert.ok(archived.finishedAt > archived.completedAt, 'finishedAt no es la fecha de finalización');
    // La partida nueva no hereda completedAt de la anterior y recibe su propio startedAt.
    const active = await ctx.gameStore.findMatch(room.id);
    assert.equal(active?.state.id, view.match!.id);
    assert.equal(active?.completedAt, undefined);
    assert.ok(typeof active?.startedAt === 'string' && active.startedAt.length > 0);
  } finally {
    await cleanup(ctx);
  }
});

test('resumen final: mismo payload para anfitrión e invitados y sin mutar la partida', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    const summary = finished.match!.summary;
    assert.ok(summary, 'la partida terminada incluye summary');
    assert.equal(summary.rounds.length, finished.match!.config.rounds);
    for (const r of summary.rounds) assert.ok(r.winningAnswers.length >= 1, 'cada ronda tiene ganadora');
    for (const row of summary.standings) {
      const expected = 1 + summary.standings.filter((o) => o.score > row.score).length;
      assert.equal(row.position, expected, 'posición compartida tipo competición');
    }
    // Todos los tokens (anfitrión e invitados) reciben exactamente el mismo resumen.
    for (const s of sessions) {
      const v = await ctx.matchService.forPlayer(code, s.sessionToken, true);
      assert.deepEqual(v.match!.summary, summary);
    }
    // Proyección pura: leerla no altera el documento persistido.
    const room = await ctx.roomService.getRoomStateByCode(code);
    const before = await ctx.gameStore.findMatch(room.id);
    await ctx.matchService.getPublicMatch(room.id);
    await ctx.matchService.getPublicMatch(room.id);
    assert.deepEqual(await ctx.gameStore.findMatch(room.id), before);
  } finally {
    await cleanup(ctx);
  }
});

test('startedAt usa el reloj del servidor y una actualización normal no lo sobrescribe', async () => {
  let nowMs = Date.parse('2026-01-15T10:00:00.000Z');
  const ctx = await setupServices({ now: () => nowMs });
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    const room = await ctx.roomService.getRoomStateByCode(code);
    const created = await ctx.gameStore.findMatch(room.id);
    const initialStartedAt = new Date(nowMs).toISOString();
    assert.equal(created?.startedAt, initialStartedAt, 'startedAt usa el reloj inyectado del servidor');

    nowMs += 5_000;
    const current = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    const offered = current.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, sessions[0]!.sessionToken, {
      kind: 'card',
      cardId: offered[0]!.id,
    });
    const updated = await ctx.gameStore.findMatch(room.id);
    assert.ok(updated);
    assert.ok(
      updated.state.rounds[updated.state.currentRoundIndex]?.submissionsByPlayerId[sessions[0]!.playerId],
      'la actualización persiste el nuevo estado',
    );
    assert.equal(updated.startedAt, initialStartedAt, 'la actualización no pisa startedAt');
  } finally {
    await cleanup(ctx);
  }
});

test('documento legado sin startedAt no recibe fecha al actualizarse', async () => {
  let nowMs = Date.parse('2026-01-15T10:00:00.000Z');
  const ctx = await setupServices({ now: () => nowMs });
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    const room = await ctx.roomService.getRoomStateByCode(code);
    await ctx.mongo.db.collection('matches').updateOne(
      { _id: room.id as never },
      { $unset: { startedAt: '' } },
    );
    const legacyBefore = await ctx.gameStore.findMatch(room.id);
    assert.equal('startedAt' in (legacyBefore ?? {}), false);

    nowMs += 5_000;
    const current = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    const offered = current.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, sessions[0]!.sessionToken, {
      kind: 'card',
      cardId: offered[0]!.id,
    });

    const legacyAfter = await ctx.gameStore.findMatch(room.id);
    assert.ok(legacyAfter);
    assert.equal('startedAt' in legacyAfter, false, 'el legado no adquiere startedAt');
    assert.ok(
      legacyAfter.state.rounds[legacyAfter.state.currentRoundIndex]?.submissionsByPlayerId[sessions[0]!.playerId],
      'la actualización persiste el nuevo estado',
    );
  } finally {
    await cleanup(ctx);
  }
});

test('revancha: archiva startedAt/completedAt y la nueva partida recibe un startedAt propio', async () => {
  let nowMs = Date.parse('2026-01-15T10:00:00.000Z');
  const ctx = await setupServices({ now: () => nowMs });
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    const room = await ctx.roomService.getRoomStateByCode(code);
    const finishedDoc = await ctx.gameStore.findMatch(room.id);
    const originalStartedAt = new Date(nowMs).toISOString();
    assert.equal(finishedDoc?.startedAt, originalStartedAt);
    assert.equal(finishedDoc?.state.id, finished.match!.id);
    assert.ok(finishedDoc?.completedAt);

    nowMs += 600_000;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const beforeArchive = new Date().toISOString();
    const next = await ctx.matchService.rematch(code, sessions[0]!.sessionToken);
    const afterArchive = new Date().toISOString();

    const archived = await ctx.mongo.db.collection('match_history').findOne({ _id: finished.match!.id as never });
    assert.equal(archived?.roomId, room.id);
    assert.equal(archived?.state.id, finished.match!.id);
    assert.equal(archived?.startedAt, originalStartedAt);
    assert.equal(archived?.completedAt, finishedDoc.completedAt);
    assert.ok(
      archived.finishedAt >= beforeArchive && archived.finishedAt <= afterArchive,
      'finishedAt se genera en el instante de archivar',
    );
    assert.ok(archived.finishedAt > archived.completedAt, 'finishedAt es posterior al cierre real');

    const active = await ctx.gameStore.findMatch(room.id);
    const newStartedAt = new Date(nowMs).toISOString();
    assert.equal(active?.startedAt, newStartedAt, 'la revancha recibe un startedAt propio');
    assert.notEqual(active?.startedAt, archived.startedAt);
    assert.equal(active?.state.id, next.match!.id);
    assert.notEqual(active?.state.id, archived._id);
    assert.equal(active?.completedAt, undefined);
    assert.deepEqual(await ctx.gameStore.listMatchHistoryIds(room.id), [finished.match!.id]);
  } finally {
    await cleanup(ctx);
  }
});

test('revancha rechazada antes de terminar y en sala en espera', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[0]!.sessionToken), /terminado|esperando|disponible/i);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[0]!.sessionToken), /terminado/i);
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.status, 'in_progress');
  } finally {
    await cleanup(ctx);
  }
});

test('solo el anfitrión puede pedir la revancha', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await playToFinish(ctx, code, sessions);
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[1]!.sessionToken), /anfitrión/i);
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.status, 'finished', 'el intento ajeno no muta nada');
  } finally {
    await cleanup(ctx);
  }
});

test('peticiones duplicadas y concurrentes: solo una revancha', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    const results = await Promise.allSettled([
      ctx.matchService.rematch(code, sessions[0]!.sessionToken),
      ctx.matchService.rematch(code, sessions[0]!.sessionToken),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const ko = results.filter((r) => r.status === 'rejected');
    assert.equal(ok.length, 1);
    assert.equal(ko.length, 1);
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.id !== undefined && room.status, 'in_progress');
    const histIds = await ctx.gameStore.listMatchHistoryIds(room.id);
    assert.deepEqual(histIds, [finished.match!.id], 'un solo archivado');
  } finally {
    await cleanup(ctx);
  }
});

test('desconexión del anfitrión: el nuevo anfitrión puede pedir revancha', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await playToFinish(ctx, code, sessions);
    await ctx.roomService.leaveRoom(code, sessions[0]!.sessionToken);
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.notEqual(room.hostPlayerId, sessions[0]!.playerId);
    assert.equal(room.hostPlayerId, sessions[1]!.playerId, 'el anfitrión pasa al siguiente');
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[0]!.sessionToken), /válida/i);
    const view = await ctx.matchService.rematch(code, sessions[1]!.sessionToken);
    assert.equal(view.match?.status, 'in_progress');
  } finally {
    await cleanup(ctx);
  }
});

test('reconexión tras la revancha recupera el estado nuevo', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    const next = await ctx.matchService.rematch(code, sessions[0]!.sessionToken);
    assert.notEqual(next.match!.id, finished.match!.id);
    const re = await ctx.roomService.reconnectRoom(code, sessions[1]!.sessionToken);
    assert.equal(re.session.roomCode, code);
    const view = await ctx.matchService.forPlayer(code, sessions[1]!.sessionToken, true);
    assert.equal(view.match!.id, next.match!.id);
  } finally {
    await cleanup(ctx);
  }
});

test('sala expirada no puede reactivarse con revancha', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    await playToFinish(ctx, code, sessions);
    const room = await ctx.roomService.getRoomStateByCode(code);
    await ctx.gameStore.updateRoom(room.id, { status: 'expired', updatedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString() });
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[0]!.sessionToken), /terminado|disponible/i);
    const histIds = await ctx.gameStore.listMatchHistoryIds(room.id);
    assert.deepEqual(histIds, [], 'nada archivado');
  } finally {
    await cleanup(ctx);
  }
});

test('fallo de validación en la revancha no deja la sala a medias', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    // Solo queda 1 conectada: la revancha se rechaza antes de mutar nada.
    await ctx.roomService.leaveRoom(code, sessions[1]!.sessionToken);
    await ctx.roomService.leaveRoom(code, sessions[2]!.sessionToken);
    await assert.rejects(() => ctx.matchService.rematch(code, sessions[0]!.sessionToken), /conectados/i);
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.status, 'finished');
    const active = await ctx.gameStore.findMatch(room.id);
    assert.equal(active?.state.id, finished.match!.id, 'la terminada sigue intacta');
    assert.deepEqual(await ctx.gameStore.listMatchHistoryIds(room.id), []);
  } finally {
    await cleanup(ctx);
  }
});

test('la partida anterior conserva su historial íntegro', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const finished = await playToFinish(ctx, code, sessions);
    await ctx.matchService.rematch(code, sessions[0]!.sessionToken);
    const room = await ctx.roomService.getRoomStateByCode(code);
    const histIds = await ctx.gameStore.listMatchHistoryIds(room.id);
    assert.equal(histIds.length, 1);
    const active = await ctx.gameStore.findMatch(room.id);
    assert.notEqual(active?.state.id, histIds[0]);
    assert.equal(active?.state.status, 'in_progress');
    const endedResult = finished.match!.round!.result!;
    assert.ok(endedResult.winnerPlayerIds.length >= 1);
  } finally {
    await cleanup(ctx);
  }
});

// --- Flujo WS de cliente ---

function connect(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  const messages: any[] = [];
  const waiters: Array<(msg: any) => void> = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    messages.push(msg);
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
  });
  const open = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', (e) => reject(e));
  });
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 15000) => new Promise<any>((resolve, reject) => {
    const found = messages.find(predicate);
    if (found) return resolve(found);
    const timer = setTimeout(() => reject(new Error('timeout waiting for message')), timeoutMs);
    const check = (msg: any) => {
      if (predicate(msg)) { clearTimeout(timer); resolve(msg); }
      else waiters.push(check);
    };
    waiters.push(check);
  });
  const send = (msg: any) => ws.send(JSON.stringify(msg));
  return { ws, messages, open, nextMessage, send, close: () => ws.close() };
}

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return { ...base, ...overrides };
}

test('flujo WS: terminar, revancha del anfitrión y estado sincronizado', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  await publishUnits(built.studioStore, built.matchService, { count: 2, prefix: 'remws' });
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  t.after(async () => {
    await new Promise((r) => setTimeout(r, 50));
    await built.app.close();
  });

  const lastMatchState = (ctx: ReturnType<typeof connect>) =>
    [...ctx.messages].reverse().find((m) => m.type === 'match.state');
  const lastHand = (ctx: ReturnType<typeof connect>) =>
    [...ctx.messages].reverse().find((m) => m.type === 'match.hand');

  const a = connect(wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana', config: { rounds: 1, handSize: 3, answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 } } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code: string = created.payload.room.code;
  const tokenA: string = created.payload.session.sessionToken;

  const socks: Array<{ ctx: ReturnType<typeof connect>; token: string; playerId: string }> = [
    { ctx: a, token: tokenA, playerId: created.payload.session.playerId },
  ];
  for (const [alias, rid] of [['Beto', 'j1'], ['Carla', 'j2']] as const) {
    const c = connect(wsUrl); await c.open;
    c.send({ v: '1.0', type: 'room.join', requestId: rid, payload: { code, alias } });
    const joined = await c.nextMessage((m) => m.type === 'room.joined');
    socks.push({ ctx: c, token: joined.payload.session.sessionToken, playerId: joined.payload.session.playerId });
  }

  a.send({ v: '1.0', type: 'match.start', requestId: 's1', payload: { roomCode: code, sessionToken: tokenA } });
  await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress');

  for (const s of socks) {
    s.ctx.send({ v: '1.0', type: 'match.get_state', requestId: 'g', payload: { roomCode: code, sessionToken: s.token } });
  }
  await new Promise((r) => setTimeout(r, 800));
  for (const [i, s] of socks.entries()) {
    const mst = lastMatchState(s.ctx);
    const offered = mst?.payload?.match?.round?.offeredAnswers ?? [];
    s.ctx.send({ v: '1.0', type: 'match.submit_answer', requestId: 'a', payload: { roomCode: code, sessionToken: s.token, kind: 'card', cardId: offered[i % Math.max(offered.length, 1)]?.id } });
  }
  await new Promise((r) => setTimeout(r, 1500));
  const voting = lastMatchState(a);
  assert.equal(voting?.payload?.match?.round?.phase, 'voting');
  for (const s of socks) {
    for (const ans of voting!.payload.match.round.revealedAnswers) {
      s.ctx.send({ v: '1.0', type: 'match.cast_vote', requestId: 'v', payload: { roomCode: code, sessionToken: s.token, anonymousAnswerId: ans.anonymousId } });
      await new Promise((r) => setTimeout(r, 400));
      const cur = lastMatchState(s.ctx);
      if ((cur?.payload?.match?.round?.votedPlayerIds ?? []).includes(s.playerId)) break;
    }
  }
  const finished = await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'finished', 30000);
  const oldId: string = finished.payload.match.id;
  const summary = finished.payload.match.summary;
  assert.ok(summary, 'el broadcast final incluye el resumen');
  for (const s of socks) {
    const fin = await s.ctx.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'finished', 5000);
    assert.deepEqual(fin.payload.match.summary, summary, 'mismo resumen para todos');
  }

  // No anfitrión: rechazo comprensible.
  const bSock = socks[1]!;
  bSock.ctx.send({ v: '1.0', type: 'match.rematch', requestId: 'rx', payload: { roomCode: code, sessionToken: bSock.token } });
  const refused = await bSock.ctx.nextMessage((m) => m.type === 'room.error' && m.requestId === 'rx');
  assert.match(refused.payload.code, /UNAUTHORIZED|ROOM_NOT_AVAILABLE|INVALID_COMMAND/);

  // Anfitrión: revancha con id nuevo y estado limpio.
  a.send({ v: '1.0', type: 'match.rematch', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenA } });
  const restarted = await a.nextMessage(
    (m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress' && m.payload?.match?.id !== oldId,
    15000,
  );
  assert.notEqual(restarted.payload.match.id, oldId);
  assert.equal(restarted.payload.match.currentRoundIndex, 0);
  assert.deepEqual(Object.values(restarted.payload.match.scoresByPlayerId), [0, 0, 0]);

  for (const s of socks) s.ctx.close();
});
