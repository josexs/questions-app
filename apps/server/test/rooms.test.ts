import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return { ...base, ...overrides };
}

async function setup() {
  const config = await makeConfig();
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  return { ...built, config, wsUrl, address };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  await new Promise(r => setTimeout(r, 50));
  await ctx.app.close();
}

function connect(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  const messages: any[] = [];
  const waiters: ((msg: any) => void)[] = [];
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
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 2000) => new Promise<any>((resolve, reject) => {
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

test('create, join, reject nonexistent/full/duplicate alias', async (t) => {
  const ctx = await setup();
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana', config: { maxPlayers: 3 } } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  assert.equal(created.payload.room.code.length, 6);
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;
  assert.ok(tokenA);

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joinedB = await b.nextMessage((m) => m.type === 'room.joined');
  assert.equal(joinedB.payload.room.players.length, 2);

  // duplicate alias (case-insensitive)
  const dup = connect(ctx.wsUrl); await dup.open;
  dup.send({ v: '1.0', type: 'room.join', requestId: 'jdup', payload: { code, alias: ' ana ' } });
  const dupErr = await dup.nextMessage((m) => m.type === 'room.error' && m.requestId === 'jdup');
  assert.equal(dupErr.payload.code, 'DUPLICATE_ALIAS');

  // nonexistent room
  dup.send({ v: '1.0', type: 'room.join', requestId: 'jno', payload: { code: 'ZZZZ99', alias: 'Zoe' } });
  const noErr = await dup.nextMessage((m) => m.type === 'room.error' && m.requestId === 'jno');
  assert.equal(noErr.payload.code, 'ROOM_NOT_FOUND');

  // fill room then reject
  const c = connect(ctx.wsUrl); await c.open;
  c.send({ v: '1.0', type: 'room.join', requestId: 'j2', payload: { code, alias: 'Carla' } });
  await c.nextMessage((m) => m.type === 'room.joined');

  const d = connect(ctx.wsUrl); await d.open;
  d.send({ v: '1.0', type: 'room.join', requestId: 'jfull', payload: { code, alias: 'Dani' } });
  const fullErr = await d.nextMessage((m) => m.type === 'room.error' && m.requestId === 'jfull');
  assert.equal(fullErr.payload.code, 'ROOM_FULL');

  a.close(); b.close(); c.close(); d.close(); dup.close();
});


test('leave notifies lobby and reconnect preserves identity', async (t) => {
  const ctx = await setup();
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joinedB = await b.nextMessage((m) => m.type === 'room.joined');
  const tokenB = joinedB.payload.session.sessionToken;
  const playerB = joinedB.payload.session.playerId;

  // disconnect B
  b.close();
  const disc = await a.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerB, 3000);
  assert.equal(disc.payload.playerId, playerB);

  // reconnect B with same token
  const b2 = connect(ctx.wsUrl); await b2.open;
  b2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r2', payload: { roomCode: code, sessionToken: tokenB } });
  const rejoined = await b2.nextMessage((m) => m.type === 'room.joined');
  assert.equal(rejoined.payload.session.playerId, playerB);

  // A leaves voluntarily
  a.send({ v: '1.0', type: 'room.leave', requestId: 'l1', payload: { roomCode: code, sessionToken: tokenA } });
  const left = await b2.nextMessage((m) => m.type === 'room.player_left', 3000);
  assert.ok(left.payload.playerId);
  const stateAfter = await b2.nextMessage((m) => m.type === 'room.state' && m.payload.room.players.length === 1, 3000);
  assert.equal(stateAfter.payload.room.players[0].alias, 'Bruno');
  assert.equal(stateAfter.payload.room.players[0].isHost, true); // host transferred

  a.close(); b2.close();
});

test('dos sockets con la misma sesión: el nuevo reemplaza al viejo sin marcar desconexión', async (t) => {
  const ctx = await setup();
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joinedB = await b.nextMessage((m) => m.type === 'room.joined');
  const tokenB = joinedB.payload.session.sessionToken;
  const playerB = joinedB.payload.session.playerId;

  // Segundo socket del MISMO jugador: el bind debe reemplazar al primero.
  const closed = new Promise<number>((resolve) => {
    b.ws.addEventListener('close', (ev: any) => resolve(ev.code));
  });
  const b2 = connect(ctx.wsUrl); await b2.open;
  b2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenB } });
  await b2.nextMessage((m) => m.type === 'room.joined');

  assert.equal(await closed, 4001);
  // El cierre del socket viejo NO marca al jugador como desconectado.
  const player = await ctx.gameStore.findPlayerById(playerB);
  assert.equal(player?.connectionStatus, 'connected');
  assert.equal((await ctx.gameStore.findSessionByPlayerId(playerB))?.expiresAt, null);
  assert.equal(a.messages.some((m) => m.type === 'room.player_disconnected' && m.payload?.playerId === playerB), false);

  a.close(); b2.close();
});
