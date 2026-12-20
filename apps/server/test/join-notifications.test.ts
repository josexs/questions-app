import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { RoomService } from '../src/services/room-service.ts';
import { hashId, RoomDiagnostics } from '../src/services/room-diagnostics.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => {
  await closeTestMongo();
});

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
  const nextMessage = (predicate: (m: any) => boolean, timeoutMs = 4000) =>
    new Promise<any>((resolve, reject) => {
      const found = messages.find(predicate);
      if (found) return resolve(found);
      const timer = setTimeout(
        () => reject(new Error('timeout waiting for message')),
        timeoutMs,
      );
      const check = (msg: any) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          resolve(msg);
        } else waiters.push(check);
      };
      waiters.push(check);
    });
  return {
    ws,
    open,
    nextMessage,
    send: (msg: any) => ws.send(JSON.stringify(msg)),
    close: () => ws.close(),
  };
}

test('unión rechazada: el invitado recibe el error y el lobby el aviso sin alias', async (t) => {
  const config = await makeMongoConfig();
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  t.after(async () => {
    await new Promise((r) => setTimeout(r, 50));
    await built.app.close();
  });

  const host = connect(wsUrl);
  await host.open;
  host.send({
    v: '1.0',
    type: 'room.create',
    requestId: 'c1',
    payload: { alias: 'Uno', config: { maxPlayers: 2 } },
  });
  const created = await host.nextMessage((m) => m.type === 'room.created');
  const code: string = created.payload.room.code;

  const second = connect(wsUrl);
  await second.open;
  second.send({
    v: '1.0',
    type: 'room.join',
    requestId: 'j1',
    payload: { code, alias: 'Dos' },
  });
  await second.nextMessage(
    (m) => m.type === 'room.joined' && m.requestId === 'j1',
  );

  const third = connect(wsUrl);
  await third.open;
  third.send({
    v: '1.0',
    type: 'room.join',
    requestId: 'j2',
    payload: { code, alias: 'Tres' },
  });
  const err = await third.nextMessage(
    (m) => m.type === 'room.error' && m.requestId === 'j2',
  );
  assert.equal(err.payload.code, 'ROOM_FULL');

  const notice = await host.nextMessage((m) => m.type === 'room.join_rejected');
  assert.equal(notice.payload.roomCode, code);
  assert.equal(notice.payload.code, 'ROOM_FULL');
  assert.equal(typeof notice.payload.message, 'string');
  // Sin identidad del invitado rechazado.
  assert.deepEqual(Object.keys(notice.payload).sort(), [
    'code',
    'message',
    'roomCode',
  ]);

  host.close();
  second.close();
  third.close();
});

test('diagnóstico: room_created, join_accepted y join_rejected se emiten', async () => {
  const config = await makeMongoConfig();
  const built = await buildApp(config);
  const events: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
  const diagnostics = new RoomDiagnostics(
    { info: (obj, msg) => events.push({ obj, msg }) },
    'test-version',
  );
  const service = new RoomService(built.gameStore, 120_000, diagnostics);

  const created = await service.createRoom('Uno', { maxPlayers: 2 });
  await service.joinRoom(created.session.roomCode, 'Dos');
  await assert.rejects(
    service.joinRoom(created.session.roomCode, 'Tres'),
    /llena/,
  );

  const names = events.map((e) => e.msg);
  assert.ok(names.includes('room_created'));
  assert.ok(names.includes('join_accepted'));
  const rejected = events.find((e) => e.msg === 'join_rejected');
  assert.equal(rejected?.obj.code, 'ROOM_FULL');
  assert.equal(rejected?.obj.room, hashId(created.session.roomCode));
  assert.equal(rejected?.obj.appVersion, 'test-version');
  assert.ok(
    !JSON.stringify(events).includes('Tres'),
    'no se registra el alias',
  );

  await built.app.close();
});
