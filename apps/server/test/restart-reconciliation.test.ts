import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo, openTestStores } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return {
    ...base,
    reconnectGraceMs: 60_000, // large so timer doesn't fire during test
    expirySweepMs: 60_000,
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

test('abrupt crash: orphaned connected sessions are reconciled on startup and can reconnect with same identity', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-crash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = await makeConfig();

  // Child process: create room + 3 players, then exit abruptly (no app.close / no WS close handlers).
  const childPath = path.join(dir, 'child.mjs');
  fs.writeFileSync(childPath, `
    import { buildApp } from ${JSON.stringify(path.resolve(import.meta.dirname, '../src/app.ts'))};
    const config = {
      host: '127.0.0.1', port: 0, logLevel: 'silent',
      mongodbUri: ${JSON.stringify(base.mongodbUri)}, mongodbDb: ${JSON.stringify(base.mongodbDb)},
      reconnectGraceMs: 60000, expirySweepMs: 60000, wsMaxPayloadBytes: 16384, wsHeartbeatMs: 0, appVersion: 'test',
      allowedOrigins: ['http://localhost:5173'], allowNoOrigin: true, adminToken: '',
      adminAuth: { cookieName: 'qm_admin', cookieSecure: false, cookieSameSite: 'lax', sessionTtlMs: 43200000, loginMaxAttempts: 10, loginWindowMs: 900000, trustProxy: false },
      retention: { sweepMs: 0, dryRun: true, singleInstance: false, waitingExpireMs: 86400000, expiredPurgeMs: 604800000, finishedPurgeMs: 604800000, matchHistoryRetentionMs: 7776000000, notes: [] },
    };
    const built = await buildApp(config);
    const addr = await built.app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = addr.replace('http', 'ws') + '/ws';
    function connect(url) {
      const ws = new WebSocket(url);
      const messages = [];
      ws.addEventListener('message', (ev) => messages.push(JSON.parse(String(ev.data))));
      const open = new Promise((resolve, reject) => { ws.addEventListener('open', () => resolve()); ws.addEventListener('error', reject); });
      const next = (pred, timeoutMs = 3000) => new Promise((resolve, reject) => {
        const start = Date.now(); const tick = () => { const f = messages.find(pred); if (f) return resolve(f); if (Date.now()-start>timeoutMs) return reject(new Error('timeout:'+messages.map(m=>m.type).join(','))); setTimeout(tick,20); }; tick();
      });
      const send = (msg) => ws.send(JSON.stringify(msg));
      return { ws, open, next, send };
    }
    const a = connect(wsUrl); await a.open;
    a.send({ v:'1.0', type:'room.create', requestId:'c1', payload:{ alias:'Ana' } });
    const created = await a.next((m) => m.type === 'room.created');
    const code = created.payload.room.code;
    const tokenA = created.payload.session.sessionToken;
    const playerA = created.payload.session.playerId;
    const b = connect(wsUrl); await b.open;
    b.send({ v:'1.0', type:'room.join', requestId:'j1', payload:{ code, alias:'Bruno' } });
    const joinedB = await b.next((m) => m.type === 'room.joined');
    const tokenB = joinedB.payload.session.sessionToken;
    const playerB = joinedB.payload.session.playerId;
    const c = connect(wsUrl); await c.open;
    c.send({ v:'1.0', type:'room.join', requestId:'j2', payload:{ code, alias:'Carla' } });
    const joinedC = await c.next((m) => m.type === 'room.joined');
    const tokenC = joinedC.payload.session.sessionToken;
    const playerC = joinedC.payload.session.playerId;
    console.log(JSON.stringify({ code, tokenA, playerA, tokenB, playerB, tokenC, playerC }));
    // Abrupt termination: no app.close(), no ws.close() -> no disconnect handlers.
    process.exit(0);
  `);

  // No bloquear el event loop del padre: el hijo conecta al mismo
  // mongo-memory-server (proceso aparte) y, con varias migraciones, el
  // driver puede quedar esperando mientras execFileSync bloquea el padre.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { stdout: out } = await execFileAsync(process.execPath, ['--import', 'tsx', childPath], {
    cwd: path.resolve(import.meta.dirname, '../../..'),
    encoding: 'utf8',
    timeout: 30000,
  });
  const line = out.trim().split('\n').filter(Boolean).pop()!;
  const info = JSON.parse(line);

  // Restart server on same DB: startup reconciliation must convert orphaned connected sessions.
  const config2: ServerConfig = { ...base };
  const built2 = await buildApp(config2);
  const addr2 = await built2.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl2 = addr2.replace('http', 'ws') + '/ws';
  t.after(async () => { await built2.app.close(); });

  // All players should now be disconnected (not left) with fresh reconnect deadlines.
  const room = await built2.roomService.getRoomStateByCode(info.code);
  assert.deepEqual(room.players.map((p) => [p.id, p.connectionStatus]), [[info.playerA, 'disconnected'], [info.playerB, 'disconnected'], [info.playerC, 'disconnected']]);
  for (const pid of [info.playerA, info.playerB, info.playerC]) {
    const s = await built2.gameStore.findSessionByPlayerId(pid);
    assert.equal(s?.revokedAt, null);
    assert.ok(s?.expiresAt);
    assert.ok(Date.parse(s!.expiresAt!) > Date.now());
    assert.ok(Date.parse(s!.expiresAt!) <= Date.now() + 61_000);
  }

  // Reconnect with original identity/token works (same playerId).
  const b2 = connect(wsUrl2); await b2.open;
  b2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r1', payload: { roomCode: info.code, sessionToken: info.tokenB } });
  const rejoined = await b2.nextMessage((m: any) => m.type === 'room.joined', 3000);
  assert.equal(rejoined.payload.session.playerId, info.playerB);
  assert.equal(rejoined.payload.room.code, info.code);

  const a2 = connect(wsUrl2); await a2.open;
  a2.send({ v: '1.0', type: 'room.reconnect', requestId: 'r2', payload: { roomCode: info.code, sessionToken: info.tokenA } });
  const rejoinedA = await a2.nextMessage((m: any) => m.type === 'room.joined', 3000);
  assert.equal(rejoinedA.payload.session.playerId, info.playerA);

  b2.close(); a2.close();
});

test('startup reconciliation expires disconnected sessions past deadline and transfers host', async (t) => {
  const base = await makeConfig();

  // Phase 1: create room, disconnect host (Ana), keep Bruno connected.
  const config1: ServerConfig = { ...base };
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

  // Make Ana's disconnected session expired (deadline passed).
  const direct = await openTestStores(base.mongodbUri, base.mongodbDb);
  t.after(async () => { await direct.mongo.close(); });
  const anaSession = await direct.gameStore.findSessionByPlayerId(playerA);
  await direct.gameStore.updateSession(anaSession!._id, { expiresAt: '2000-01-01T00:00:00.000Z' });
  // Bruno was connected at crash time; startup reconciliation should convert it to disconnected with fresh window.
  // We'll also expire Bruno to test empty-room expiry in a second scenario.

  // Phase 2: restart server. Startup reconciliation should expire Ana and transfer host to Bruno.
  const config2: ServerConfig = { ...base };
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const room = await built2.roomService.getRoomStateByCode(code);
  const ana = room.players.find((p) => p.id === playerA);
  const bruno = room.players.find((p) => p.id === playerB);
  assert.equal(ana, undefined); // left/removed from active list
  assert.ok(bruno);
  assert.equal(bruno!.connectionStatus, 'disconnected'); // was orphaned connected -> moved to disconnected
  assert.equal(bruno!.isHost, true); // host transferred

  // Session for Ana should be revoked.
  const anaSessionAfter = await built2.gameStore.findSessionByPlayerId(playerA);
  assert.ok(anaSessionAfter?.revokedAt);
  // Bruno session should have a reconnect deadline (orphaned connected -> disconnected).
  const brunoSession = await built2.gameStore.findSessionByPlayerId(playerB);
  assert.equal(brunoSession?.revokedAt, null);
  assert.ok(brunoSession?.expiresAt);
  assert.ok(Date.parse(brunoSession!.expiresAt!) > Date.now());
});

test('startup reconciliation expires empty room after last player expires', async (t) => {
  const base = await makeConfig();

  const config1: ServerConfig = { ...base };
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
  const direct = await openTestStores(base.mongodbUri, base.mongodbDb);
  t.after(async () => { await direct.mongo.close(); });
  const s = await direct.gameStore.findSessionByPlayerId(playerA);
  await direct.gameStore.updateSession(s!._id, { expiresAt: '2000-01-01T00:00:00.000Z' });

  const config2: ServerConfig = { ...base };
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const room = await built2.roomService.getRoomStateByCode(code).catch(() => null);
  // La sala expirada puede seguir existiendo con status expired y sin jugadores.
  assert.ok(room);
  assert.equal(room!.status, 'expired');
  const player = await built2.gameStore.findPlayerById(playerA);
  assert.equal(player?.connectionStatus, 'left');
  const session = await built2.gameStore.findSessionByPlayerId(playerA);
  assert.ok(session?.revokedAt);
});

test('reconciliation is idempotent', async (t) => {
  const base = await makeConfig();

  const config1: ServerConfig = { ...base };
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

  const direct = await openTestStores(base.mongodbUri, base.mongodbDb);
  t.after(async () => { await direct.mongo.close(); });
  const s = await direct.gameStore.findSessionByPlayerId(playerA);
  await direct.gameStore.updateSession(s!._id, { expiresAt: '2000-01-01T00:00:00.000Z' });

  const config2: ServerConfig = { ...base };
  const built2 = await buildApp(config2);
  t.after(async () => { await built2.app.close(); });

  const first = await built2.roomService.reconcileExpiredSessions('2099-01-01T00:00:00.000Z');
  const second = await built2.roomService.reconcileExpiredSessions('2099-01-01T00:00:00.000Z');
  assert.equal(first.length, 0); // already reconciled on startup
  assert.equal(second.length, 0);

  const room = await built2.roomService.getRoomStateByCode(code);
  assert.equal(room.status, 'expired');
  assert.equal(room.players.length, 0);
});
