import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addClockSample,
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
