import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 11) {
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
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng(11) });
  await publishUnits(direct.studioStore, matchService, { count: 4, prefix: 'rc' });
  await publishUnits(direct.studioStore, matchService, { mode: 'chaos', count: 1, prefix: 'rcc' });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setupServices>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

test('anfitrión actualiza rondas, resultados y modo; persiste', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    const joined = await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    assert.equal(joined.room.config.rounds, 10);
    const updated = await ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, {
      rounds: 3, resultsSeconds: 12, mode: 'chaos',
    });
    assert.equal(updated.config.rounds, 3);
    assert.equal(updated.config.resultsSeconds, 12);
    assert.equal(updated.config.mode, 'chaos');
    const reread = await ctx.roomService.getRoomStateByCode(host.session.roomCode);
    assert.equal(reread.config.rounds, 3);
  } finally {
    await cleanup(ctx);
  }
});

test('un jugador normal no puede actualizar', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    const other = await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await assert.rejects(
      () => ctx.roomService.updateConfig(host.session.roomCode, other.session.sessionToken, { rounds: 2 }),
      /anfitrión/i,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('rechazada durante la partida en curso', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana', { rounds: 1, handSize: 3 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    await assert.rejects(
      () => ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { rounds: 2 }),
      /no acepta cambios|esperando/i,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('valores fuera de rango y modo no permitido', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await assert.rejects(
      () => ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { rounds: 99 }),
      /rango/i,
    );
    await assert.rejects(
      () => ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { mode: 'espacial' as never }),
      /Modo inválido/i,
    );
    const room = await ctx.roomService.getRoomStateByCode(host.session.roomCode);
    assert.equal(room.config.rounds, 10, 'el rechazo no muta nada');
  } finally {
    await cleanup(ctx);
  }
});

test('pasar a adulto exige confirmación 18+', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await assert.rejects(
      () => ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { mode: 'adult' }),
      /18\+/i,
    );
    const ok = await ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { mode: 'adult', adultHostConfirmed: true });
    assert.equal(ok.config.mode, 'adult');
  } finally {
    await cleanup(ctx);
  }
});

test('peticiones concurrentes: serializadas y coherentes', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    const [r1, r2] = await Promise.all([
      ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { rounds: 5 }),
      ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { handSize: 4 }),
    ]);
    assert.ok(r1 && r2);
    const room = await ctx.roomService.getRoomStateByCode(host.session.roomCode);
    assert.equal(room.config.rounds, 5, 'ninguna escritura parcial se pierde');
    assert.equal(room.config.handSize, 4, 'ninguna escritura parcial se pierde');
  } finally {
    await cleanup(ctx);
  }
});

test('la partida arranca con la última configuración confirmada', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { rounds: 1, handSize: 3 });
    const view = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    assert.equal(view.match?.config.rounds, 1);
    assert.equal(view.match?.currentRoundIndex, 0);
  } finally {
    await cleanup(ctx);
  }
});

test('configuración incompatible con el mazo se rechaza al iniciar', async () => {
  const ctx = await setupServices();
  try {
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await ctx.roomService.updateConfig(host.session.roomCode, host.session.sessionToken, { rounds: 30, mode: 'chaos' });
    await assert.rejects(
      () => ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /insuficientes para 30 rondas/,
    );
  } finally {
    await cleanup(ctx);
  }
});

// --- Sincronización por WebSocket ---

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
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 5000) => new Promise<any>((resolve, reject) => {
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

test('WS: el invitado recibe la configuración y no puede cambiarla', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  await publishUnits(built.studioStore, built.matchService, { count: 4, prefix: 'rcws' });
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  t.after(async () => {
    await new Promise((r) => setTimeout(r, 50));
    await built.app.close();
  });

  const a = connect(wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code: string = created.payload.room.code;
  const tokenA: string = created.payload.session.sessionToken;

  const b = connect(wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Beto' } });
  const joined = await b.nextMessage((m) => m.type === 'room.joined');
  const tokenB: string = joined.payload.session.sessionToken;

  // Anfitrión actualiza: el invitado lo ve en tiempo real.
  a.send({ v: '1.0', type: 'room.update_config', requestId: 'u1', payload: { roomCode: code, sessionToken: tokenA, config: { rounds: 4, resultsSeconds: 20 } } });
  const seen = await b.nextMessage(
    (m) => (m.type === 'room.config_updated' || m.type === 'room.state') && m.payload?.room?.config?.rounds === 4,
  );
  assert.equal(seen.payload.room.config.resultsSeconds, 20);

  // Invitado: rechazo comprensible y sin cambios.
  b.send({ v: '1.0', type: 'room.update_config', requestId: 'u2', payload: { roomCode: code, sessionToken: tokenB, config: { rounds: 2 } } });
  const refused = await b.nextMessage((m) => m.type === 'room.error' && m.payload?.requestId === 'u2');
  assert.match(refused.payload.code, /UNAUTHORIZED/);

  // La partida usa la última configuración confirmada.
  a.send({ v: '1.0', type: 'match.start', requestId: 's1', payload: { roomCode: code, sessionToken: tokenA } });
  const started = await a.nextMessage((m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress');
  assert.equal(started.payload.match.config.rounds, 4);

  // Durante la partida: cambios rechazados.
  a.send({ v: '1.0', type: 'room.update_config', requestId: 'u3', payload: { roomCode: code, sessionToken: tokenA, config: { rounds: 2 } } });
  const refused2 = await a.nextMessage((m) => m.type === 'room.error' && m.payload?.requestId === 'u3');
  assert.match(refused2.payload.code, /ROOM_NOT_AVAILABLE/);

  a.close(); b.close();
});
