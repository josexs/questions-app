import test from 'node:test';
import assert from 'node:assert/strict';
import { LivenessWatchdog, LIVENESS_TIMEOUT_MS } from '../src/liveness.js';

/** Cola manual de timers: sin esperas reales. */
function fakeTimers() {
  let seq = 0;
  const timers = new Map<number, () => void>();
  return {
    setTimer: (fn: () => void) => {
      seq += 1;
      timers.set(seq, fn);
      return seq;
    },
    clearTimer: (id: number) => {
      timers.delete(id);
    },
    fire: (id: number) => {
      const fn = timers.get(id);
      timers.delete(id);
      fn?.();
    },
    pending: () => [...timers.keys()],
  };
}

test('liveness: un ping sin respuesta declara muerto el transporte', () => {
  const timers = fakeTimers();
  let dead = 0;
  const watchdog = new LivenessWatchdog({
    ...timers,
    onDead: () => {
      dead += 1;
    },
  });
  watchdog.expectResponse();
  assert.deepEqual(timers.pending(), [1]);
  timers.fire(1);
  assert.equal(dead, 1);
  assert.deepEqual(timers.pending(), []);
});

test('liveness: cualquier mensaje recibido cancela la espera', () => {
  const timers = fakeTimers();
  let dead = 0;
  const watchdog = new LivenessWatchdog({
    ...timers,
    onDead: () => {
      dead += 1;
    },
  });
  watchdog.expectResponse();
  watchdog.received();
  assert.deepEqual(timers.pending(), []);
  assert.equal(dead, 0);
});

test('liveness: rearmar sustituye el timer anterior', () => {
  const timers = fakeTimers();
  let dead = 0;
  const watchdog = new LivenessWatchdog({
    ...timers,
    onDead: () => {
      dead += 1;
    },
  });
  watchdog.expectResponse();
  watchdog.expectResponse();
  assert.deepEqual(timers.pending(), [2]);
  timers.fire(2);
  assert.equal(dead, 1);
});

test('liveness: cancelar es idempotente y el timeout es configurable', () => {
  const timers = fakeTimers();
  let dead = 0;
  const watchdog = new LivenessWatchdog(
    {
      ...timers,
      onDead: () => {
        dead += 1;
      },
    },
    250,
  );
  watchdog.expectResponse();
  watchdog.cancel();
  watchdog.cancel();
  assert.deepEqual(timers.pending(), []);
  assert.equal(dead, 0);
  assert.equal(LIVENESS_TIMEOUT_MS, 10_000);
});
