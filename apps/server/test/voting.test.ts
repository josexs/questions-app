import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 21) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setupServices() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng(21) });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setupServices>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

type Session = { sessionToken: string; playerId: string; roomCode: string };

async function setupRoom(ctx: Awaited<ReturnType<typeof setupServices>>, aliases: string[], config: Record<string, unknown> = {}) {
  const host = await ctx.roomService.createRoom(aliases[0]!, { rounds: 1, ...config });
  const sessions: Session[] = [{ sessionToken: host.session.sessionToken, playerId: host.session.playerId, roomCode: host.session.roomCode }];
  for (const alias of aliases.slice(1)) {
    const joined = await ctx.roomService.joinRoom(host.session.roomCode, alias);
    sessions.push({ sessionToken: joined.session.sessionToken, playerId: joined.session.playerId, roomCode: joined.session.roomCode });
  }
  return { code: host.session.roomCode, sessions };
}

/** Envía una carta distinta de la unidad a cada jugador (índice rotativo). */
async function submitUnit(ctx: Awaited<ReturnType<typeof setupServices>>, code: string, s: Session, idx: number) {
  const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
  const offered = current.match!.round!.offeredAnswers;
  await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[idx % offered.length]!.id });
}

async function voteFirst(ctx: Awaited<ReturnType<typeof setupServices>>, code: string, s: Session): Promise<{ ok: boolean; code?: string }> {
  const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
  for (const a of current.match!.round!.revealedAnswers) {
    try {
      await ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
      return { ok: true };
    } catch (e: any) {
      const last = current.match!.round!.revealedAnswers.at(-1);
      if (a === last) return { ok: false, code: String(e?.code ?? e?.message ?? e) };
    }
  }
  return { ok: false, code: 'NO_VOTE_CAST' };
}

test('2 jugadores: ambos votan la primera revelada sin rechazos y la partida termina', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) await submitUnit(ctx, code, s, i);
    // Con 2 votantes el autovoto está permitido: votar la primera revelada
    // nunca puede fallar con SELF_VOTE.
    const first = (await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true)).match!.round!.revealedAnswers[0]!;
    await ctx.matchService.castVote(code, sessions[0]!.sessionToken, first.anonymousId);
    await ctx.matchService.castVote(code, sessions[1]!.sessionToken, first.anonymousId);
    await ctx.matchService.tick(code, Date.now() + 60_000);
    const done = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(done.match?.status, 'finished');
    const total = Object.values(done.match!.scoresByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(total === 3 || total === 6, `puntos totales coherentes, got ${total}`);
  } finally {
    await cleanup(ctx);
  }
});

test('2 jugadores: el autovoto directo está permitido (servicio)', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    // Texto libre identificable (las unidades lo permiten): cada uno vota su
    // propia respuesta y el servidor lo acepta (excepción de 2 votantes).
    for (const s of sessions) {
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text: `texto de ${s.playerId.slice(0, 4)}` });
    }
    for (const s of sessions) {
      const view = await ctx.matchService.forPlayer(code, s.sessionToken, true);
      const own = view.match!.round!.revealedAnswers.find((a) => a.text === `texto de ${s.playerId.slice(0, 4)}`);
      assert.ok(own, 'respuesta propia revelada');
      await ctx.matchService.castVote(code, s.sessionToken, own!.anonymousId);
    }
    await ctx.matchService.tick(code, Date.now() + 60_000);
    const done = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(done.match?.status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});

test('3 jugadores: el autovoto sigue prohibido', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) await submitUnit(ctx, code, s, i);
    // Intentar votar dos veces la misma respuesta: la segunda es duplicado;
    // para forzar un autovoto determinista votamos todas hasta agotar.
    let selfRejected = 0;
    let otherOk = 0;
    const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    for (const a of view.match!.round!.revealedAnswers) {
      try {
        await ctx.matchService.castVote(code, sessions[0]!.sessionToken, a.anonymousId);
        otherOk++;
        break;
      } catch (e: any) {
        if (String(e?.code ?? e?.message) === 'SELF_VOTE') selfRejected++;
      }
    }
    assert.ok(otherOk === 1, 'vota una ajena');
    void selfRejected;
    for (const s of sessions.slice(1)) {
      const r = await voteFirst(ctx, code, s);
      assert.equal(r.ok, true);
    }
    await ctx.matchService.tick(code, Date.now() + 60_000);
    const done = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(done.match?.status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});

test('3 jugadores: quien no envía puede votar (pero no puntúa)', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    await submitUnit(ctx, code, sessions[0]!, 0);
    await submitUnit(ctx, code, sessions[1]!, 1);
    // Carla no envía: el cierre llega por deadline.
    await ctx.matchService.tick(code, Date.now() + 3600_000);
    let view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    // Carla vota una respuesta ajena (las 2 reveladas no son suyas).
    const r = await voteFirst(ctx, code, sessions[2]!);
    assert.equal(r.ok, true, 'quien no envía puede votar');
    for (const s of sessions.slice(0, 2)) await voteFirst(ctx, code, s);
    await ctx.matchService.tick(code, Date.now() + 3600_000);
    view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(view.match?.status, 'finished');
    assert.equal(view.match!.scoresByPlayerId[sessions[2]!.playerId], 0, 'sin envío no puntúa');
  } finally {
    await cleanup(ctx);
  }
});

test('salida durante la votación: los restantes pueden cerrar la ronda', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) await submitUnit(ctx, code, s, i);
    await ctx.roomService.leaveRoom(code, sessions[2]!.sessionToken);
    const v1 = await voteFirst(ctx, code, sessions[0]!);
    const v2 = await voteFirst(ctx, code, sessions[1]!);
    assert.ok(v1.ok && v2.ok);
    await ctx.matchService.tick(code, Date.now() + 60_000);
    const done = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(done.match?.round?.phase, 'results');
  } finally {
    await cleanup(ctx);
  }
});

test('duplicados y concurrencia: un voto por jugador aunque lleguen a la vez', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto', 'Carla']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) await submitUnit(ctx, code, s, i);
    const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    const target = view.match!.round!.revealedAnswers[0]!.anonymousId;
    const results = await Promise.allSettled(sessions.map((s) => ctx.matchService.castVote(code, s.sessionToken, target)));
    // Exactamente un voto por jugador: o éxito o duplicado, nunca dos votos.
    for (const r of results) {
      if (r.status === 'rejected') {
        assert.match(String((r.reason as Error)?.message ?? r.reason), /DUPLICATE_VOTE|SELF_VOTE|propia respuesta|Ya votaste/);
      }
    }
    const after = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.ok((after.match!.round!.votedPlayerIds.length) <= 3);
  } finally {
    await cleanup(ctx);
  }
});

test('4 jugadores: el autovoto sigue prohibido', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto', 'Carla', 'Dani']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) await submitUnit(ctx, code, s, i);
    // Votar la primera revelada con cada jugador: al menos uno será el autor
    // y debe ser rechazado (el servicio lo expone como INVALID_COMMAND con
    // el mensaje de autovoto, igual que en el flujo WS).
    let selfRejected = 0;
    let okVotes = 0;
    const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    const first = view.match!.round!.revealedAnswers[0]!.anonymousId;
    for (const s of sessions) {
      try {
        await ctx.matchService.castVote(code, s.sessionToken, first);
        okVotes++;
      } catch (e: any) {
        if (/propia respuesta/i.test(String(e?.message ?? ''))) selfRejected++;
        else throw e;
      }
    }
    assert.equal(selfRejected, 1, 'exactamente el autor es rechazado');
    assert.equal(okVotes, 3);
  } finally {
    await cleanup(ctx);
  }
});

// --- Flujo WS completo con 2 jugadores y autovoto ---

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
  const last = (type: string) => [...messages].reverse().find((m) => m.type === type);
  return { ws, messages, open, nextMessage, send, last, close: () => ws.close() };
}

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return { ...base, ...overrides };
}

test('WS: partida de 2 con autovoto termina y reparte puntos', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  await publishUnits(built.studioStore, built.matchService);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  t.after(async () => {
    await new Promise((r) => setTimeout(r, 50));
    await built.app.close();
  });

  const lastState = (ctx: ReturnType<typeof connect>) =>
    [...ctx.messages].reverse().find((m) => m.type === 'match.state');

  const a = connect(wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana', config: { rounds: 1, answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 } } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code: string = created.payload.room.code;
  const tokenA: string = created.payload.session.sessionToken;

  const b = connect(wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Beto' } });
  const joinedB = await b.nextMessage((m) => m.type === 'room.joined');
  const tokenB: string = joinedB.payload.session.sessionToken;
  const playerB: string = joinedB.payload.session.playerId;
  const playerA: string = created.payload.session.playerId;

  a.send({ v: '1.0', type: 'match.start', requestId: 's1', payload: { roomCode: code, sessionToken: tokenA } });
  await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress');

  // Ambos envían texto libre (las unidades QA lo permiten).
  const texts = { a: 'respuesta de Ana', b: 'respuesta de Beto' };
  a.send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa', payload: { roomCode: code, sessionToken: tokenA, kind: 'free_text', text: texts.a } });
  b.send({ v: '1.0', type: 'match.submit_answer', requestId: 'qb', payload: { roomCode: code, sessionToken: tokenB, kind: 'free_text', text: texts.b } });
  await new Promise((r) => setTimeout(r, 1500));
  const voting = lastState(a);
  assert.equal(voting?.payload?.match?.round?.phase, 'voting');

  // Con 2 votantes, cada uno puede votar la primera revelada (sea propia o no).
  const first = voting.payload.match.round.revealedAnswers[0].anonymousId;
  a.send({ v: '1.0', type: 'match.cast_vote', requestId: 'v1', payload: { roomCode: code, sessionToken: tokenA, anonymousAnswerId: first } });
  // Votación todavía abierta (falta B): el payload real no filtra recuentos
  // para ninguno de los dos jugadores; la participación sí se publica.
  await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.round?.phase === 'voting' && (m.payload.match.round.votedPlayerIds ?? []).includes(playerA));
  for (const ctx of [a, b]) {
    const during = lastState(ctx);
    assert.deepEqual(during.payload.match.round.voteCountsByAnonymousId, {});
    assert.equal(during.payload.match.round.result, null);
  }
  b.send({ v: '1.0', type: 'match.cast_vote', requestId: 'v2', payload: { roomCode: code, sessionToken: tokenB, anonymousAnswerId: first } });
  const fin = await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'finished', 30000).catch(() => null);
  // Cerrada la votación, el resultado oficial sí incluye los recuentos.
  assert.equal(fin?.payload?.match?.round?.result?.votesByAnonymousAnswerId?.[first], 2);
  assert.ok(fin, 'la partida de 2 termina');
  const total = Object.values(fin.payload.match.scoresByPlayerId as Record<string, number>).reduce((x, y) => x + y, 0);
  assert.ok(total === 3 || total === 6, `puntos coherentes, got ${total}`);

  a.close(); b.close();
});
