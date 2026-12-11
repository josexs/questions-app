import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-reg-'));
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    databasePath: path.join(dir, 'test.db'),
    reconnectGraceMs: 100,
    expirySweepMs: 60_000,
    wsMaxPayloadBytes: 16_384,
    allowedOrigins: ['http://localhost:5173'],
    allowNoOrigin: true,
    ...overrides,
  };
}

async function setup(overrides: Partial<ServerConfig> = {}) {
  const config = makeConfig(overrides);
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  return { ...built, config, wsUrl, address };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  await new Promise(r => setTimeout(r, 30));
  await ctx.app.close();
  fs.rmSync(path.dirname(ctx.config.databasePath), { recursive: true, force: true });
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
  const row = ctx.sqlite.db.prepare('SELECT expires_at, revoked_at FROM sessions WHERE token_hash IS NOT NULL').get() as any;
  assert.equal(row.expires_at, null);
  assert.equal(row.revoked_at, null);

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
  const sessionRow = ctx.sqlite.db.prepare(
    `SELECT s.expires_at, s.revoked_at FROM sessions s JOIN players p ON p.id=s.player_id WHERE p.alias='Bruno'`
  ).get() as any;
  assert.ok(sessionRow.expires_at);
  assert.equal(sessionRow.revoked_at, null);
  const deadline = Date.parse(sessionRow.expires_at);
  assert.ok(deadline > Date.now() - 1000);
  assert.ok(deadline <= Date.now() + 200);

  // Reconnect before deadline.
  const b2 = connect(ctx.wsUrl); await b2.open;
  b2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenB } });
  const rejoined = await b2.nextMessage((m) => m.type === 'room.joined');
  assert.equal(rejoined.payload.session.playerId, playerB);

  // After reconnect, deadline cleared.
  const sessionRow2 = ctx.sqlite.db.prepare(
    `SELECT s.expires_at, s.revoked_at FROM sessions s JOIN players p ON p.id=s.player_id WHERE p.alias='Bruno'`
  ).get() as any;
  assert.equal(sessionRow2.expires_at, null);
  assert.equal(sessionRow2.revoked_at, null);

  // Disconnect again and force deadline expiry (deterministic, without waiting for timer).
  b2.close();
  await a.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerB);
  await sleep(20);
  ctx.sqlite.db.prepare(
    `UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'
     WHERE player_id = ? AND revoked_at IS NULL`
  ).run(playerB);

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
