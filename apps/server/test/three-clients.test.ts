import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';

function makeConfig(): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-3c-'));
  return { host: '127.0.0.1', port: 0, logLevel: 'silent', databasePath: path.join(dir, 'test.db'), reconnectGraceMs: 120_000, expirySweepMs: 60_000, wsMaxPayloadBytes: 16_384, allowedOrigins: ['http://localhost:5173'], allowNoOrigin: true };
}

function connect(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  const messages: any[] = [];
  ws.addEventListener('message', (ev) => messages.push(JSON.parse(String(ev.data))));
  const open = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', (e) => reject(e));
  });
  const next = (pred: (m: any) => boolean, timeoutMs = 3000) => new Promise<any>((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const found = messages.find(pred);
      if (found) return resolve(found);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout: saw ${messages.map(m=>m.type).join(',')}`));
      setTimeout(tick, 20);
    };
    tick();
  });
  const send = (msg: any) => ws.send(JSON.stringify(msg));
  return { ws, messages, open, next, send };
}

test('3 clients: create/join/sync/disconnect/reconnect preserve identity', async (t) => {
  const config = makeConfig();
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  t.after(async () => { await new Promise(r => setTimeout(r, 50)); await built.app.close(); fs.rmSync(path.dirname(config.databasePath), { recursive: true, force: true }); });

  const A = connect(wsUrl); await A.open;
  A.send({ v: '1.0', type: 'room.create', requestId: 'a1', payload: { alias: 'Ana' } });
  const created = await A.next((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;

  const B = connect(wsUrl); await B.open;
  B.send({ v: '1.0', type: 'room.join', requestId: 'b1', payload: { code, alias: 'Bruno' } });
  const joinedB = await B.next((m) => m.type === 'room.joined');
  const tokenB = joinedB.payload.session.sessionToken;
  const playerBId = joinedB.payload.session.playerId;

  const C = connect(wsUrl); await C.open;
  C.send({ v: '1.0', type: 'room.join', requestId: 'c1', payload: { code, alias: 'Carla' } });
  const joinedC = await C.next((m) => m.type === 'room.joined');

  // all three see same lobby (3 players)
  const stateA = await A.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3);
  const stateB = await B.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3);
  const stateC = joinedC.payload.room.players.length === 3 ? joinedC : await C.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3);
  const idsA = stateA.payload.room.players.map((p: any) => p.id).sort().join(',');
  const idsB = stateB.payload.room.players.map((p: any) => p.id).sort().join(',');
  const idsC = (stateC.payload.room.players ?? stateC.payload.room.players).map((p: any) => p.id).sort().join(',');
  assert.equal(idsA, idsB);
  assert.equal(idsB, idsC);

  // B disconnects
  B.ws.close();
  const discA = await A.next((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerBId);
  const discC = await C.next((m) => m.type === 'room.player_disconnected' && m.payload.playerId === playerBId);
  assert.equal(discA.payload.playerId, playerBId);
  assert.equal(discC.payload.playerId, playerBId);

  // B reconnects with token
  const B2 = connect(wsUrl); await B2.open;
  B2.send({ v: '1.0', type: 'room.reconnect', requestId: 'b2', payload: { roomCode: code, sessionToken: tokenB } });
  const rejoined = await B2.next((m) => m.type === 'room.joined');
  assert.equal(rejoined.payload.session.playerId, playerBId);
  assert.equal(rejoined.payload.room.code, code);

  // all three receive synchronized final state
  const finalA = await A.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3 && m.payload.room.players.find((p: any) => p.id === playerBId)?.connectionStatus === 'connected');
  const finalC = await C.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3 && m.payload.room.players.find((p: any) => p.id === playerBId)?.connectionStatus === 'connected');
  const finalB = await B2.next((m) => m.type === 'room.state' && m.payload.room.players.length === 3 && m.payload.room.players.find((p: any) => p.id === playerBId)?.connectionStatus === 'connected');
  assert.equal(finalA.payload.room.players.length, 3);
  assert.equal(finalC.payload.room.players.length, 3);
  assert.equal(finalB.payload.room.players.length, 3);

  A.ws.close(); B2.ws.close(); C.ws.close();
  await new Promise(r => setTimeout(r, 100));
});
