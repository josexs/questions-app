import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addClockSample,
  ClockSync,
  makeClockSample,
  remainingMs,
  selectBestSample,
  serverNowMs,
  type ClockSample,
} from '../src/server-clock.js';

function sample(overrides: Partial<ClockSample> = {}): ClockSample {
  return {
    sentAt: 1000,
    receivedAt: 1000,
    serverTime: 5000,
    rttMs: 0,
    offsetMs: 4000,
    ...overrides,
  };
}

test('reloj: RTT cero usa el instante de envío', () => {
  const s = makeClockSample({
    sentAt: 1000,
    sentMono: 10,
    receivedAt: 1000,
    receivedMono: 10,
    serverTime: 5000,
  });
  assert.equal(s.rttMs, 0);
  assert.equal(s.offsetMs, 4000);
});

test('reloj: RTT positivo usa el punto medio y reloj monotónico', () => {
  const s = makeClockSample({
    sentAt: 1000,
    sentMono: 10,
    receivedAt: 1200,
    receivedMono: 70,
    serverTime: 5000,
  });
  assert.equal(s.rttMs, 60);
  assert.equal(s.offsetMs, 5000 - 1100);
});

test('reloj: desfase positivo y negativo', () => {
  const ahead = makeClockSample({
    sentAt: 1000,
    sentMono: 0,
    receivedAt: 1000,
    receivedMono: 0,
    serverTime: 9000,
  });
  const behind = makeClockSample({
    sentAt: 1000,
    sentMono: 0,
    receivedAt: 1100,
    receivedMono: 0,
    serverTime: 500,
  });
  assert.ok(ahead.offsetMs > 0);
  assert.ok(behind.offsetMs < 0);
  assert.equal(behind.offsetMs, 500 - 1050);
});

test('reloj: selecciona la muestra de menor RTT', () => {
  const best = selectBestSample([
    sample({ rttMs: 100, offsetMs: 1 }),
    sample({ rttMs: 20, offsetMs: 2 }),
    sample({ rttMs: 50, offsetMs: 3 }),
  ]);
  assert.equal(best?.offsetMs, 2);
});

test('reloj: a igual RTT prefiere la más reciente', () => {
  const best = selectBestSample([
    sample({ rttMs: 20, receivedAt: 100, offsetMs: 1 }),
    sample({ rttMs: 20, receivedAt: 200, offsetMs: 2 }),
  ]);
  assert.equal(best?.offsetMs, 2);
});

test('reloj: varias muestras consecutivas descartan antiguas y limitan el tamaño', () => {
  let samples: ClockSample[] = [];
  samples = addClockSample(samples, sample({ receivedAt: 1000, rttMs: 10 }));
  samples = addClockSample(samples, sample({ receivedAt: 2000, rttMs: 30 }));
  assert.equal(samples.length, 2);
  // Una muestra más de 2 minutos después descarta las anteriores.
  samples = addClockSample(
    samples,
    sample({ receivedAt: 2000 + 120_001, rttMs: 40 }),
  );
  assert.equal(samples.length, 1);
});

test('reloj: deadline futuro, alcanzado y pasado', () => {
  assert.equal(remainingMs(5000, 3000), 2000);
  assert.equal(remainingMs(5000, 5000), 0);
  assert.equal(remainingMs(5000, 6000), 0);
  assert.equal(remainingMs(null, 6000), null);
});

test('reloj: sin muestras se usa el fallback local explícito', () => {
  assert.equal(selectBestSample([]), null);
  assert.equal(serverNowMs(1234, 0), 1234);
});

test('reloj: tras reconexión se descarta lo viejo y manda la muestra nueva', () => {
  const before = addClockSample(
    [],
    sample({ receivedAt: 1000, offsetMs: 4000 }),
  );
  const afterReconnect = addClockSample(
    [],
    sample({ receivedAt: 5000, offsetMs: -2000 }),
  );
  assert.equal(selectBestSample(before)?.offsetMs, 4000);
  assert.equal(selectBestSample(afterReconnect)?.offsetMs, -2000);
});

function fakeSync() {
  let wall = 1000;
  let mono = 10;
  let n = 0;
  let sendResult = true;
  const sent: Array<{ requestId: string; payload: { ts: number } }> = [];
  const sync = new ClockSync({
    send: (message) => {
      sent.push({ requestId: message.requestId, payload: message.payload });
      return sendResult;
    },
    now: () => wall,
    mono: () => mono,
    requestId: () => `req-${++n}`,
  });
  return {
    sync,
    sent,
    setWall: (v: number) => {
      wall = v;
    },
    setMono: (v: number) => {
      mono = v;
    },
    failSend: () => {
      sendResult = false;
    },
  };
}

test('ClockSync: ping correlacionado y pong actualizan el desfase', () => {
  const f = fakeSync();
  f.sync.ping();
  assert.deepEqual(f.sent, [{ requestId: 'req-1', payload: { ts: 1000 } }]);
  f.setWall(1200);
  f.setMono(70);
  assert.equal(
    f.sync.handleMessage({
      type: 'server.pong',
      requestId: 'req-1',
      payload: { serverTime: new Date(5000).toISOString() },
    }),
    true,
  );
  assert.equal(f.sync.offsetMs, 5000 - 1100);
});

test('ClockSync: welcome fija fallback y descarta muestras anteriores', () => {
  const f = fakeSync();
  f.sync.ping();
  f.setWall(1200);
  f.setMono(70);
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(5000).toISOString() },
  });
  const afterPong = f.sync.offsetMs;

  f.setWall(1500);
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(9000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 9000 - 1500);

  // Pong de la conexión anterior: ya no existe en pending.
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(5000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 9000 - 1500);
  assert.notEqual(afterPong, f.sync.offsetMs);
});

test('ClockSync: pong desconocido o duplicado no altera la estimación', () => {
  const f = fakeSync();
  f.sync.ping();
  f.setWall(1100);
  f.setMono(40);
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(4000).toISOString() },
  });
  const offset = f.sync.offsetMs;
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(9999).toISOString() },
  });
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'otro',
    payload: { serverTime: new Date(9999).toISOString() },
  });
  assert.equal(f.sync.offsetMs, offset);
});

test('ClockSync: un ping no enviado no produce muestra', () => {
  const f = fakeSync();
  f.failSend();
  f.sync.ping();
  f.setWall(1100);
  f.setMono(40);
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(4000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 0);
});

test('ClockSync: remaining usa el reloj estimado y no el local', () => {
  const f = fakeSync();
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(9000).toISOString() },
  });
  // Reloj local 1000 + desfase 8000 = 9000 en servidor.
  assert.equal(f.sync.remaining(9500, 1000), 500);
  assert.equal(f.sync.remaining(8000, 1000), 0);
  assert.equal(f.sync.remaining(null, 1000), null);
});

test('ClockSync: los mensajes ajenos no se consumen', () => {
  const f = fakeSync();
  assert.equal(f.sync.handleMessage({ type: 'room.state' }), false);
  assert.equal(f.sync.handleMessage({ type: 'match.state' }), false);
});

test('ClockSync: avance normal del reloj no invalida muestras', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0); // referencia inicial
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(9000).toISOString() },
  });
  const offset = f.sync.offsetMs;
  assert.equal(f.sync.checkClock(1500, 500), false);
  assert.equal(f.sync.offsetMs, offset);
});

test('ClockSync: salto hacia delante invalida muestras y pings pendientes', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  f.sync.ping();
  f.setWall(1200);
  f.setMono(70);
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(5000).toISOString() },
  });
  assert.notEqual(f.sync.offsetMs, 0);

  assert.equal(f.sync.checkClock(61_200, 100), true);
  assert.equal(f.sync.offsetMs, 0, 'sin offset antiguo tras el salto');

  // Pong del ping invalidado: no recupera la muestra vieja.
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(5000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 0);
});

test('ClockSync: salto hacia atrás invalida la estimación', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(9000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 8000);
  assert.equal(f.sync.checkClock(-59_000, 100), true);
  assert.equal(f.sync.offsetMs, 0);
});

test('ClockSync: ruido normal por debajo del umbral no invalida', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  assert.equal(f.sync.checkClock(1500, 400), false); // drift 100 ms
  assert.equal(f.sync.checkClock(2000, 800), false);
});

test('ClockSync: umbral explícito de 2 s', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  assert.equal(f.sync.checkClock(2999, 0), false);
  assert.equal(f.sync.checkClock(4999, 0), true);
});

test('ClockSync: la muestra nueva corrige aunque la vieja tuviera menor RTT', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  f.sync.ping();
  f.setWall(1100);
  f.setMono(20);
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-1',
    payload: { serverTime: new Date(5000).toISOString() },
  });
  const oldOffset = f.sync.offsetMs;

  f.sync.checkClock(61_100, 100);
  f.sync.ping();
  f.setWall(61_400);
  f.setMono(300); // RTT mayor
  f.sync.handleMessage({
    type: 'server.pong',
    requestId: 'req-2',
    payload: { serverTime: new Date(59_000).toISOString() },
  });
  assert.notEqual(f.sync.offsetMs, oldOffset);
  // remaining coherente con el nuevo offset:
  const local = 61_400;
  assert.equal(f.sync.remaining(f.sync.serverNow(local) + 500, local), 500);
});

test('ClockSync: el salto no rompe el fallback ni la reconexión del welcome', () => {
  const f = fakeSync();
  f.sync.checkClock(1000, 0);
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(9000).toISOString() },
  });
  f.setWall(61_000);
  f.sync.checkClock(61_000, 100);
  assert.equal(f.sync.offsetMs, 0);
  // Nueva conexión: welcome vuelve a fijar el fallback.
  f.sync.handleMessage({
    type: 'server.welcome',
    payload: { serverTime: new Date(70_000).toISOString() },
  });
  assert.equal(f.sync.offsetMs, 70_000 - 61_000);
  assert.equal(f.sync.handleMessage({ type: 'room.state' }), false);
});
