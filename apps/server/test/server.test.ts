import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';

function makeConfig(): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-server-'));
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
  };
}

test('server starts and GET /health returns ok with WAL', async (t) => {
  const config = makeConfig();
  const { app } = await buildApp(config);
  t.after(async () => {
    await app.close();
    fs.rmSync(path.dirname(config.databasePath), { recursive: true, force: true });
  });

  await app.listen({ host: config.host, port: 0 });
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as any;
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'party-server');
  assert.equal(body.checks.db, 'ok');
  assert.equal(body.checks.sqlite.journalMode, 'wal');
});

test('WebSocket accepts connection and responds to ping', async (t) => {
  const config = makeConfig();
  const { app } = await buildApp(config);
  t.after(async () => {
    await app.close();
    fs.rmSync(path.dirname(config.databasePath), { recursive: true, force: true });
  });

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';

  const messages: any[] = [];
  const ws = new WebSocket(wsUrl);

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', (e) => reject(e));
  });

  ws.addEventListener('message', (event) => {
    messages.push(JSON.parse(String(event.data)));
  });

  // wait for welcome
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(messages[0]?.type, 'server.welcome');
  assert.equal(messages[0]?.payload?.protocolVersion, '1.0');

  ws.send(JSON.stringify({ v: '1.0', type: 'client.ping', requestId: 'r1', payload: { ts: 123 } }));
  await new Promise((r) => setTimeout(r, 100));

  const pong = messages.find((m) => m.type === 'server.pong');
  assert.ok(pong);
  assert.equal(pong.payload.ts, 123);
  assert.equal(pong.requestId, 'r1');

  ws.close();
});
