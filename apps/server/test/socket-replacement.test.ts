import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-sock-'));
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    databasePath: path.join(dir, 'test.db'),
    reconnectGraceMs: 120_000,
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
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener('close', (ev: any) => resolve({ code: ev.code, reason: String(ev.reason ?? '') }));
  });
  return { ws, messages, open, nextMessage, send, close: () => ws.close(), closed };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('replaced socket close does not disconnect current session socket', async (t) => {
  const ctx = await setup();
  t.after(() => cleanup(ctx));

  const host = connect(ctx.wsUrl); await host.open;
  host.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await host.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;

  // Player B joins (connection A).
  const bA = connect(ctx.wsUrl); await bA.open;
  bA.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joined = await bA.nextMessage((m) => m.type === 'room.joined');
  const tokenB = joined.payload.session.sessionToken;
  const playerB = joined.payload.session.playerId;

  // Open second connection B with same session (reconnect).
  const bB = connect(ctx.wsUrl); await bB.open;
  bB.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenB } });
  const rejoined = await bB.nextMessage((m) => m.type === 'room.joined');
  assert.equal(rejoined.payload.session.playerId, playerB);

  // A should be replaced (closed by server).
  const closedA = await bA.closed;
  assert.equal(closedA.code, 4001);

  // Give the old close handler a chance to run.
  await sleep(100);

  // B must still be connected; host should NOT see a disconnect.
  const disconnectsSeenByHost = host.messages.filter((m) => m.type === 'room.player_disconnected' && m.payload?.playerId === playerB);
  assert.equal(disconnectsSeenByHost.length, 0);

  // State snapshot should show Bruno connected.
  host.send({ v: '1.0', type: 'room.get_state', requestId: 'gs1', payload: { roomCode: code, sessionToken: created.payload.session.sessionToken } });
  const state = await host.nextMessage((m) => m.type === 'room.state' && m.requestId === 'gs1');
  const bruno = state.payload.room.players.find((p: any) => p.id === playerB);
  assert.equal(bruno.connectionStatus, 'connected');

  // New socket B should still receive broadcasts.
  const c = connect(ctx.wsUrl); await c.open;
  c.send({ v: '1.0', type: 'room.join', requestId: 'j2', payload: { code, alias: 'Carla' } });
  await c.nextMessage((m) => m.type === 'room.joined');
  const gotJoin = await bB.nextMessage((m) => m.type === 'room.player_joined', 2000);
  assert.equal(gotJoin.payload.player.alias, 'Carla');

  host.close(); bB.close(); c.close();
});

test('closing the current owning socket marks player disconnected', async (t) => {
  const ctx = await setup();
  t.after(() => cleanup(ctx));

  const host = connect(ctx.wsUrl); await host.open;
  host.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await host.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;

  const b = connect(ctx.wsUrl); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joined = await b.nextMessage((m) => m.type === 'room.joined');
  const playerB = joined.payload.session.playerId;

  b.close();
  const disc = await host.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerB, 2000);
  assert.equal(disc.payload.playerId, playerB);

  host.send({ v: '1.0', type: 'room.get_state', requestId: 'gs1', payload: { roomCode: code, sessionToken: created.payload.session.sessionToken } });
  const state = await host.nextMessage((m) => m.type === 'room.state' && m.requestId === 'gs1');
  const bruno = state.payload.room.players.find((p: any) => p.id === playerB);
  assert.equal(bruno.connectionStatus, 'disconnected');

  host.close();
});
