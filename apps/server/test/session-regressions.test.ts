import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return { ...base, reconnectGraceMs: 100, ...overrides };
}

async function setup(overrides: Partial<ServerConfig> = {}) {
  const config = await makeConfig(overrides);
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  return { ...built, config, wsUrl, address };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  await new Promise(r => setTimeout(r, 30));
  await ctx.app.close();
}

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
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 2000) => new Promise<any>((resolve, reject) => {
    const found = messages.find(predicate);
    if (found) return resolve(found);
    const timer = setTimeout(() => reject(new Error('timeout waiting for message: saw ' + messages.map((m) => m.type).join(','))), timeoutMs);
    const check = (msg: any) => {
      if (predicate(msg)) { clearTimeout(timer); resolve(msg); }
      else waiters.push(check);
    };
    waiters.push(check);
  });
  const send = (msg: any) => ws.send(JSON.stringify(msg));
  return { ws, messages, open, nextMessage, send, close: () => ws.close() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('connected session remains valid beyond reconnect grace window', async (t) => {
  const ctx = await setup({ reconnectGraceMs: 50 });
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const token = created.payload.session.sessionToken;

  // Wait longer than grace window while still connected.
  await sleep(120);

  // Session should still work.
  a.send({ v: '1.0', type: 'room.get_state', requestId: 'gs1', payload: { roomCode: code, sessionToken: token } });
  const state = await a.nextMessage((m) => m.type === 'room.state' && m.requestId === 'gs1');
  assert.equal(state.payload.room.code, code);
  assert.equal(state.payload.room.players[0].connectionStatus, 'connected');

  // DB should show no reconnect deadline for connected session.
  const playerId = created.payload.session.playerId;
  const row = await ctx.gameStore.findSessionByPlayerId(playerId);
  assert.equal(row?.expiresAt, null);
  assert.equal(row?.revokedAt, null);

  a.close();
});

test('disconnect sets deadline, reconnect before deadline restores same identity, after deadline rejected', async (t) => {
  const ctx = await setup({ reconnectGraceMs: 80 });
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joined = await b.nextMessage((m) => m.type === 'room.joined');
  const tokenB = joined.payload.session.sessionToken;
  const playerB = joined.payload.session.playerId;

  // Disconnect B.
  b.close();
  await a.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerB);

  // Deadline should be set.
  const sessionRow = await ctx.gameStore.findSessionByPlayerId(playerB);
  assert.ok(sessionRow?.expiresAt);
  assert.equal(sessionRow?.revokedAt, null);
  const deadline = Date.parse(sessionRow!.expiresAt!);
  assert.ok(deadline > Date.now() - 1000);
  assert.ok(deadline <= Date.now() + 200);

  // Reconnect before deadline.
  const b2 = connect(ctx.wsUrl); await b2.open;
  b2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenB } });
  const rejoined = await b2.nextMessage((m) => m.type === 'room.joined');
  assert.equal(rejoined.payload.session.playerId, playerB);

  // After reconnect, deadline cleared.
  const sessionRow2 = await ctx.gameStore.findSessionByPlayerId(playerB);
  assert.equal(sessionRow2?.expiresAt, null);
  assert.equal(sessionRow2?.revokedAt, null);

  // Disconnect again and force deadline expiry (deterministic, without waiting for timer).
  b2.close();
  await a.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerB);
  await sleep(20);
  await ctx.gameStore.updateSession(sessionRow2!._id, { expiresAt: '2000-01-01T00:00:00.000Z' });

  // Reconnect after deadline should be rejected.
  const b3 = connect(ctx.wsUrl); await b3.open;
  b3.send({ v: '1.0', type: 'room.reconnect', requestId: 'r2', payload: { roomCode: code, sessionToken: tokenB } });
  const err = await b3.nextMessage((m) => m.type === 'room.error' && m.payload?.requestId === 'r2');
  assert.equal(err.payload.code, 'SESSION_EXPIRED');

  a.close(); b3.close();
});

test('revoked session cannot be recovered', async (t) => {
  const ctx = await setup({ reconnectGraceMs: 100 });
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  await b.nextMessage((m) => m.type === 'room.joined');

  // A leaves voluntarily (revokes session).
  a.send({ v: '1.0', type: 'room.leave', requestId: 'l1', payload: { roomCode: code, sessionToken: tokenA } });
  await b.nextMessage((m) => m.type === 'room.player_left');

  const a2 = connect(ctx.wsUrl); await a2.open;
  a2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenA } });
  const err = await a2.nextMessage((m) => m.type === 'room.error' && m.payload?.requestId === 'r1');
  assert.equal(err.payload.code, 'INVALID_SESSION');

  a2.close(); b.close();
});
