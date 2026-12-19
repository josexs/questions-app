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
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 3000) => new Promise<any>((resolve, reject) => {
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

const CONFIG = { maxPlayers: 4, rounds: 1, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 10, mode: 'familiar', adultHostConfirmed: false };

async function createRoom(host: ReturnType<typeof connect>) {
  host.send({ v: '1.0', type: 'room.create', requestId: 'c1', payload: { alias: 'Host', config: CONFIG } });
  const created = await host.nextMessage(m => m.type === 'room.created');
  return created.payload.room.code as string;
}

test('unirse a sala iniciada, terminada o expirada devuelve un código específico', async (t) => {
  const ctx = await setup();
  t.after(async () => cleanup(ctx));
  const host = connect(ctx.wsUrl);
  await host.open;
  const code = await createRoom(host);

  const expected = { in_progress: 'ROOM_IN_PROGRESS', finished: 'ROOM_FINISHED', expired: 'ROOM_EXPIRED' } as const;
  for (const status of ['in_progress', 'finished', 'expired'] as const) {
    // Estado de sala fijado como fixture: los estados reales los producen
    // match-service/maybeExpireEmptyRoom y aquí se prueba el contrato de join.
    await ctx.mongo.db.collection('rooms').updateOne({ code }, { $set: { status } });
    const guest = connect(ctx.wsUrl);
    await guest.open;
    guest.send({ v: '1.0', type: 'room.join', requestId: `j-${status}`, payload: { code, alias: `Guest ${status}` } });
    const err = await guest.nextMessage(m => m.type === 'room.error');
    assert.equal(err.payload.code, expected[status], status);
    // requestId en el envelope, no en el payload.
    assert.equal(err.requestId, `j-${status}`);
    assert.equal(err.payload.requestId, undefined);
    guest.close();
  }
  host.close();
});

test('errores de servicio y de protocolo correlacionan por requestId', async (t) => {
  const ctx = await setup();
  t.after(async () => cleanup(ctx));
  const client = connect(ctx.wsUrl);
  await client.open;

  // Error de servicio (sala inexistente): requestId en el envelope.
  client.send({ v: '1.0', type: 'room.join', requestId: 'svc-1', payload: { code: 'ZZZZZZ', alias: 'Marta' } });
  const svc = await client.nextMessage(m => m.type === 'room.error');
  assert.equal(svc.payload.code, 'ROOM_NOT_FOUND');
  assert.equal(svc.requestId, 'svc-1');
  assert.equal(svc.payload.requestId, undefined);

  // Rechazo de protocolo (alias de 1 carácter): también correlacionado.
  client.send({ v: '1.0', type: 'room.join', requestId: 'proto-1', payload: { code: 'ZZZZZZ', alias: 'X' } });
  const proto = await client.nextMessage(m => m.requestId === 'proto-1');
  assert.equal(proto.payload.code, 'INVALID_COMMAND');
  assert.equal(proto.payload.requestId, undefined);

  client.close();
});
