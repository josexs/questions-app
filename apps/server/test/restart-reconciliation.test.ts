import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';

function makeConfig(dir: string, overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    databasePath: path.join(dir, 'test.db'),
    reconnectGraceMs: 60_000, // large so timer doesn't fire during test
    expirySweepMs: 60_000,
    wsMaxPayloadBytes: 16_384,
    allowedOrigins: ['http://localhost:5173'],
    allowNoOrigin: true,
    ...overrides,
  };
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

test('startup reconciliation expires disconnected sessions past deadline and transfers host', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-restart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Phase 1: create room, disconnect host (Ana), keep Bruno connected.
  const config1 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built1 = await buildApp(config1);
  const addr1 = await built1.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl1 = addr1.replace('http', 'ws') + '/ws';

  const a = connect(wsUrl1); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;
  const playerA = created.payload.session.playerId;

  const b = connect(wsUrl1); await b.open;
  b.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code, alias: 'Bruno' } });
  const joinedB = await b.nextMessage((m) => m.type === 'room.joined');
  const playerB = joinedB.payload.session.playerId;

  // Disconnect Ana (host). Bruno stays connected.
  a.close();
  await b.nextMessage((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerA);
  await sleep(50);

  // Simulate server restart while Ana was disconnected: close server.
  b.close();
  await sleep(50);
  await built1.app.close();

  // Make Ana's disconnected session expired in DB (deadline passed).
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'test.db'));
  db.exec(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE player_id = '${playerA}'`);
  // Bruno was connected at crash time; startup reconciliation should convert it to disconnected with fresh window.
  // We'll also expire Bruno to test empty-room expiry in a second scenario.
  db.close();

  // Phase 2: restart server. Startup reconciliation should expire Ana and transfer host to Bruno.
  const config2 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const room = built2.roomService.getRoomStateByCode(code);
  const ana = room.players.find((p) => p.id === playerA);
  const bruno = room.players.find((p) => p.id === playerB);
  assert.equal(ana, undefined); // left/removed from active list
  assert.ok(bruno);
  assert.equal(bruno!.connectionStatus, 'disconnected'); // was orphaned connected -> moved to disconnected
  assert.equal(bruno!.isHost, true); // host transferred

  // Session for Ana should be revoked.
  const db2 = new DatabaseSync(path.join(dir, 'test.db'));
  const anaSession = db2.prepare(`SELECT revoked_at FROM sessions WHERE player_id = ?`).get(playerA) as any;
  assert.ok(anaSession.revoked_at);
  // Bruno session should have a reconnect deadline (orphaned connected -> disconnected).
  const brunoSession = db2.prepare(`SELECT revoked_at, expires_at FROM sessions WHERE player_id = ?`).get(playerB) as any;
  assert.equal(brunoSession.revoked_at, null);
  assert.ok(brunoSession.expires_at);
  assert.ok(Date.parse(brunoSession.expires_at) > Date.now());
  db2.close();
});

test('startup reconciliation expires empty room after last player expires', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-restart2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const config1 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built1 = await buildApp(config1);
  const addr1 = await built1.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl1 = addr1.replace('http', 'ws') + '/ws';

  const a = connect(wsUrl1); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const playerA = created.payload.session.playerId;

  a.close();
  await sleep(50);
  await built1.app.close();

  // Expire the disconnected session.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'test.db'));
  db.exec(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE player_id = '${playerA}'`);
  db.close();

  const config2 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const db2 = new DatabaseSync(path.join(dir, 'test.db'));
  const room = db2.prepare(`SELECT status FROM rooms WHERE code = ?`).get(code) as any;
  assert.equal(room.status, 'expired');
  const player = db2.prepare(`SELECT connection_status FROM players WHERE id = ?`).get(playerA) as any;
  assert.equal(player.connection_status, 'left');
  const session = db2.prepare(`SELECT revoked_at FROM sessions WHERE player_id = ?`).get(playerA) as any;
  assert.ok(session.revoked_at);
  db2.close();
});

test('reconciliation is idempotent', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-restart3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const config1 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built1 = await buildApp(config1);
  const addr1 = await built1.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl1 = addr1.replace('http', 'ws') + '/ws';

  const a = connect(wsUrl1); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const playerA = created.payload.session.playerId;
  a.close();
  await sleep(50);
  await built1.app.close();

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'test.db'));
  db.exec(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE player_id = '${playerA}'`);
  db.close();

  const config2 = makeConfig(dir, { reconnectGraceMs: 60_000 });
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const first = built2.roomService.reconcileExpiredSessions('2099-01-01T00:00:00.000Z');
  const second = built2.roomService.reconcileExpiredSessions('2099-01-01T00:00:00.000Z');
  assert.equal(first.length, 0); // already reconciled on startup
  assert.equal(second.length, 0);

  const room = built2.roomService.getRoomStateByCode(code);
  assert.equal(room.status, 'expired');
  assert.equal(room.players.length, 0);
});
