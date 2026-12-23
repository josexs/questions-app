import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomSocket } from '../src/ws.js';

type Listener = (ev?: any) => void;

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  url: string;
  sent: string[] = [];
  private listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close');
  }

  emit(type: string, ev?: any) {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.emit('open');
  }
}

function installMockWs() {
  MockWebSocket.instances = [];
  (globalThis as any).WebSocket = MockWebSocket;
}

/** Cola manual de timers para la reconexión automática (sin esperas reales). */
function stubWindowQueue() {
  const queue: Array<() => unknown> = [];
  (globalThis as any).window = {
    setTimeout: (fn: () => unknown) => {
      queue.push(fn);
      return queue.length;
    },
    clearTimeout: () => {},
  };
  return queue;
}

test('ws connect() resuelve sin crear un segundo socket si ya está OPEN', async () => {
  installMockWs();
  const socket = new RoomSocket();
  const p = socket.connect();
  assert.equal(MockWebSocket.instances.length, 1);
  MockWebSocket.instances[0]!.open();
  await p;
  assert.equal(socket.connected, true);

  // Segunda llamada: no debe crear otro WebSocket.
  await socket.connect();
  assert.equal(MockWebSocket.instances.length, 1);
  assert.equal(socket.connected, true);
});

test('ws connect() es single-flight mientras conecta', async () => {
  installMockWs();
  const socket = new RoomSocket();
  const p1 = socket.connect();
  const p2 = socket.connect();
  assert.equal(MockWebSocket.instances.length, 1);
  MockWebSocket.instances[0]!.open();
  await Promise.all([p1, p2]);
  assert.equal(MockWebSocket.instances.length, 1);
});

test('ws send() devuelve false cuando no hay socket OPEN', () => {
  installMockWs();
  const socket = new RoomSocket();
  assert.equal(socket.send({ type: 'x' }), false);
});

test('A1.1 close tardío de un socket antiguo no degrada la conexión nueva', async () => {
  installMockWs();
  stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));

  const p1 = socket.connect();
  const first = MockWebSocket.instances[0]!;
  first.emit('error', new Error('caído'));
  await assert.rejects(p1);
  assert.deepEqual(statuses, [false]);

  const p2 = socket.connect();
  const second = MockWebSocket.instances[1]!;
  second.open();
  await p2;
  assert.deepEqual(statuses, [false, true]);

  // El close tardío del socket antiguo no emite nada ni programa reconexión.
  first.emit('close');
  assert.deepEqual(statuses, [false, true]);
  assert.equal(MockWebSocket.instances.length, 2);
});

test('A1.2 error tardío de un socket antiguo no afecta a la conexión vigente', async () => {
  installMockWs();
  stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));

  const p1 = socket.connect();
  const first = MockWebSocket.instances[0]!;
  first.emit('error', new Error('caído'));
  await assert.rejects(p1);

  const p2 = socket.connect();
  MockWebSocket.instances[1]!.open();
  await p2;
  assert.deepEqual(statuses, [false, true]);

  first.emit('error', new Error('tardío'));
  first.emit('close');
  assert.deepEqual(statuses, [false, true]);
  assert.equal(socket.connected, true);
});

test('A1.3 el timeout cierra solo su instancia y no la conexión nueva', async () => {
  installMockWs();
  stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));

  await assert.rejects(socket.connect(20), /timeout/);
  assert.equal(MockWebSocket.instances[0]!.readyState, MockWebSocket.CLOSED);

  const p = socket.connect(500);
  MockWebSocket.instances[1]!.open();
  await p;
  // La instancia nueva sigue OPEN: el timer del intento anterior no la tocó.
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(MockWebSocket.instances[1]!.readyState, MockWebSocket.OPEN);
  assert.deepEqual(statuses, [false, true]);
});

test('A2+A4 la reconexión automática es solo transporte: no envía comandos', async () => {
  installMockWs();
  const queue = stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));

  const p = socket.connect();
  MockWebSocket.instances[0]!.open();
  await p;

  // Caída del transporte: se programa el reintento.
  MockWebSocket.instances[0]!.close();
  assert.deepEqual(statuses, [true, false]);
  assert.equal(queue.length, 1);

  const run = queue.shift()!() as Promise<void>;
  MockWebSocket.instances[1]!.open();
  await run;

  assert.equal(socket.connected, true);
  const allSent = MockWebSocket.instances.flatMap((i) =>
    i.sent.map((s) => JSON.parse(s) as { type?: string }),
  );
  // Ni room.reconnect ni operaciones no idempotentes: la app decide el único envío.
  assert.equal(allSent.length, 0);
  assert.deepEqual(statuses, [true, false, true]);
});

test('ws drop() descarta el socket medio-abierto y reconecta sin tocar la sesión', async () => {
  installMockWs();
  const queue = stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));
  const connecting = socket.connect();
  const first = MockWebSocket.instances[0]!;
  first.open();
  await connecting;
  assert.equal(socket.connected, true);

  socket.drop();
  // La instancia vieja se cierra y deja de ser la vigente; la UI recibe la
  // pérdida de transporte una sola vez.
  assert.equal(first.readyState, MockWebSocket.CLOSED);
  assert.equal(socket.connected, false);
  assert.deepEqual(statuses, [true, false]);
  assert.equal(queue.length, 1);

  // El reintento crea una conexión nueva.
  queue[0]!();
  const second = MockWebSocket.instances[1]!;
  second.open();
  assert.equal(socket.connected, true);
  assert.deepEqual(statuses, [true, false, true]);

  // Un cierre tardío de la vieja no degrada la nueva ni duplica estados.
  first.emit('close', { code: 1006 });
  assert.equal(socket.connected, true);
  assert.deepEqual(statuses, [true, false, true]);
});

test('ws drop() ya desconectado no duplica el estado', async () => {
  installMockWs();
  stubWindowQueue();
  const socket = new RoomSocket();
  const statuses: boolean[] = [];
  socket.onStatus((o) => statuses.push(o));
  const connecting = socket.connect();
  MockWebSocket.instances[0]!.open();
  await connecting;

  // Cierre normal del transporte: la UI ya sabe que está desconectado.
  MockWebSocket.instances[0]!.close();
  assert.deepEqual(statuses, [true, false]);

  // Un drop posterior (p. ej. watchdog rezagado) no repite el aviso.
  socket.drop();
  assert.deepEqual(statuses, [true, false]);
});
