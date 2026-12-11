import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { ServerConfig } from '../src/config.ts';

const require = createRequire(import.meta.url);
// Resolve ws from @fastify/websocket dependency.
const WsClient = require('../../../node_modules/@fastify/websocket/node_modules/ws') as typeof import('ws');

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-hard-'));
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    databasePath: path.join(dir, 'test.db'),
    reconnectGraceMs: 120_000,
    expirySweepMs: 60_000,
    wsMaxPayloadBytes: 1024,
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

function connect(wsUrl: string, opts?: { headers?: Record<string, string> }) {
  // Node's global WebSocket doesn't accept headers in all versions; use ws package via dynamic import not needed.
  // But in Node 22 WebSocket accepts { headers } as second arg in undici? Let's try.
  const ws = new WebSocket(wsUrl, opts as any);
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

test('alias can be reused after a player leaves, but active duplicates are still rejected (case-insensitive)', async (t) => {
  const ctx = await setup({ wsMaxPayloadBytes: 16_384 });
  t.after(() => cleanup(ctx));

  const a = connect(ctx.wsUrl); await a.open;
  a.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Ana' } });
  const created = await a.nextMessage((m) => m.type === 'room.created');
  const code = created.payload.room.code;
  const tokenA = created.payload.session.sessionToken;

  // A leaves.
  a.send({ v: '1.0', type: 'room.leave', requestId: 'l1', payload: { roomCode: code, sessionToken: tokenA } });
  await a.nextMessage((m) => m.type === 'room.state' && m.requestId === 'l1');

  // B can join with same alias Jose-equivalent case-insensitively after A left? (test with Jose)
  // First create a fresh room for clarity.
  const ctx2 = await setup({ wsMaxPayloadBytes: 16_384 });
  t.after(() => cleanup(ctx2));
  const h = connect(ctx2.wsUrl); await h.open;
  h.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Host' } });
  const created2 = await h.nextMessage((m) => m.type === 'room.created');
  const code2 = created2.payload.room.code;

  const j1 = connect(ctx2.wsUrl); await j1.open;
  j1.send({ v: '1.0', type: 'room.join', requestId: 'j1', payload: { code: code2, alias: 'Jose' } });
  const joinedJose = await j1.nextMessage((m) => m.type === 'room.joined');
  const tokenJose = joinedJose.payload.session.sessionToken;

  // Jose leaves.
  j1.send({ v: '1.0', type: 'room.leave', requestId: 'l1', payload: { roomCode: code2, sessionToken: tokenJose } });
  await j1.nextMessage((m) => m.type === 'room.state' && m.requestId === 'l1');

  // Another player can reuse alias Jose.
  const j2 = connect(ctx2.wsUrl); await j2.open;
  j2.send({ v: '1.0', type: 'room.join', requestId: 'j2', payload: { code: code2, alias: 'jose' } });
  const joined2 = await j2.nextMessage((m) => m.type === 'room.joined');
  const reused = joined2.payload.room.players.find((p: any) => p.alias.toLowerCase() === 'jose');
  assert.ok(reused);
  assert.equal(reused.alias, 'jose');

  // But two active players with equivalent alias are rejected.
  const dup = connect(ctx2.wsUrl); await dup.open;
  dup.send({ v: '1.0', type: 'room.join', requestId: 'j3', payload: { code: code2, alias: ' JOSE ' } });
  const err = await dup.nextMessage((m) => m.type === 'room.error' && m.payload?.requestId === 'j3');
  assert.equal(err.payload.code, 'DUPLICATE_ALIAS');

  h.close(); j2.close(); dup.close(); a.close(); j1.close();
});

test('origin policy: allowed origin accepted, rejected origin closed, missing origin allowed when configured', async (t) => {
  const ctx = await setup({ allowedOrigins: ['http://localhost:5173'], allowNoOrigin: false, wsMaxPayloadBytes: 16_384 });
  t.after(() => cleanup(ctx));

  // Missing origin rejected when allowNoOrigin=false.
  const missing = new WsClient(ctx.wsUrl);
  const closedMissing = await new Promise<{ code: number }>((resolve) => missing.on('close', (code: number) => resolve({ code })));
  assert.equal(closedMissing.code, 1008);

  // Allowed origin accepted.
  const ok = new WsClient(ctx.wsUrl, { headers: { origin: 'http://localhost:5173' } });
  const okMessages: any[] = [];
  ok.on('message', (data: any) => okMessages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => { ok.on('open', () => resolve()); ok.on('error', reject); });
  await sleep(50);
  assert.equal(okMessages[0]?.type, 'server.welcome');
  ok.close();

  // Rejected origin.
  const bad = new WsClient(ctx.wsUrl, { headers: { origin: 'http://evil.example' } });
  const closedBad = await new Promise<{ code: number }>((resolve) => bad.on('close', (code: number) => resolve({ code })));
  assert.equal(closedBad.code, 1008);
});

test('missing origin allowed when allowNoOrigin=true (default local dev)', async (t) => {
  const ctx = await setup({ allowedOrigins: ['http://localhost:5173'], allowNoOrigin: true, wsMaxPayloadBytes: 16_384 });
  t.after(() => cleanup(ctx));

  const ws = new WsClient(ctx.wsUrl); // no Origin header
  const messages: any[] = [];
  ws.on('message', (data: any) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => { ws.on('open', () => resolve()); ws.on('error', reject); });
  await sleep(50);
  assert.equal(messages[0]?.type, 'server.welcome');
  ws.close();
});

test('payload over max size is rejected', async (t) => {
  const ctx = await setup({ wsMaxPayloadBytes: 256, allowNoOrigin: true });
  t.after(() => cleanup(ctx));

  const ws = connect(ctx.wsUrl);
  await ws.open;
  await ws.nextMessage((m) => m.type === 'server.welcome');

  // Send oversized message.
  const big = 'x'.repeat(1024);
  ws.send({ v: '1.0', type: 'client.ping', requestId: 'big', payload: { ts: 1, pad: big } });
  const closed = await ws.closed;
  // ws library closes with 1009 (message too big)
  assert.equal(closed.code, 1009);
});

test('wildcard origin configuration is rejected', () => {
  assert.throws(
    () => loadConfig({ ALLOWED_ORIGINS: '*' }),
    /wildcard.*not allowed/
  );
  assert.throws(
    () => loadConfig({ ALLOWED_ORIGINS: 'http://localhost:5173,*' }),
    /wildcard.*not allowed/
  );
});

