import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeTestDb, closeTestMongo, openTestStores, publishUnits, makeMongoConfig } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setup() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng() });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function twoRooms(ctx: Awaited<ReturnType<typeof setup>>) {
  const a = await ctx.roomService.createRoom('Ana', { rounds: 1 });
  const s2 = (await ctx.roomService.joinRoom(a.session.roomCode, 'Beto')).session;
  const b = await ctx.roomService.createRoom('Zoe', { rounds: 1 });
  const z2 = (await ctx.roomService.joinRoom(b.session.roomCode, 'Yan')).session;
  return { a, s2, b, z2 };
}

test('un token de otra sala no autoriza nada: lectura, inicio, respuesta ni vista de partida', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'xroom' });
    const { a, b } = await twoRooms(ctx);

    // Lectura de sala ajena con token propio: rechazada.
    await assert.rejects(
      () => ctx.roomService.getRoomStateForSession(b.session.roomCode, a.session.sessionToken),
      /inválida/i,
    );
    // Iniciar partida ajena con token propio: rechazada.
    await assert.rejects(
      () => ctx.matchService.startMatch(b.session.roomCode, a.session.sessionToken),
      /inválida/i,
    );
    // Vista de partida ajena con token propio: rechazada (no se filtra nada).
    await assert.rejects(
      () => ctx.matchService.forPlayer(b.session.roomCode, a.session.sessionToken, true),
      /inválida/i,
    );
    // Responder en sala ajena con token propio: rechazado.
    await assert.rejects(
      () => ctx.matchService.submitAnswer(b.session.roomCode, a.session.sessionToken, { kind: 'free_text', text: 'hola' }),
      /inválida|partida/i,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('una sesión revocada (tras salir) ya no puede actuar', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'rev' });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 1 });
    const code = host.session.roomCode;
    await ctx.roomService.leaveRoom(code, host.session.sessionToken);
    await assert.rejects(
      () => ctx.roomService.getRoomStateForSession(code, host.session.sessionToken),
      /válida|inválida/i,
    );
    await assert.rejects(
      () => ctx.matchService.startMatch(code, host.session.sessionToken),
      /válida|inválida/i,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('la autoría sigue al dueño del token: campos extra no suplantan a otro jugador', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'spoof' });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 1 });
    const s2 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Beto')).session;
    const code = host.session.roomCode;
    await ctx.matchService.startMatch(code, host.session.sessionToken);
    // Payload con campos desconocidos/extra: el servicio los ignora y atribuye al dueño del token.
    const offered = (await ctx.matchService.forPlayer(code, host.session.sessionToken, true)).match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, host.session.sessionToken, {
      kind: 'card', cardId: offered[0]!.id,
      playerId: s2.playerId, authorId: s2.playerId,
    } as unknown as { kind: 'card'; cardId: string });
    const stored = await ctx.gameStore.findMatch((await ctx.roomService.getRoomStateByCode(code)).id);
    const sub = stored!.state.rounds[0]!.submissionsByPlayerId[host.session.playerId];
    assert.ok(sub, 'el envío queda atribuido al dueño del token');
    assert.ok(!stored!.state.rounds[0]!.submissionsByPlayerId[s2.playerId], 'el otro jugador no recibe envíos ajenos');
  } finally {
    await cleanup(ctx);
  }
});

test('CORS HTTP no refleja orígenes arbitrarios: solo la lista configurada', async (t) => {
  const base = await makeMongoConfig();
  const config: ServerConfig = { ...base, allowedOrigins: ['http://localhost:5173'], allowNoOrigin: false };
  const built = await buildApp(config);
  t.after(() => built.app.close());

  const evil = await built.app.inject({ method: 'GET', url: '/health', headers: { origin: 'http://evil.example' } });
  assert.equal(evil.statusCode, 200);
  assert.equal(evil.headers['access-control-allow-origin'], undefined, 'origen no listado: sin ACAO');

  const ok = await built.app.inject({ method: 'GET', url: '/health', headers: { origin: 'http://localhost:5173' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['access-control-allow-origin'], 'http://localhost:5173');
});
