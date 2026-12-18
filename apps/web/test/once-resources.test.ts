import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOnceResources,
  type OnceResourceTarget,
} from '../src/once-resources.js';

/** Registra cada llamada para demostrar que no hay duplicados. */
function fakeTarget() {
  const calls: string[] = [];
  let nextId = 1;
  const intervals = new Map<number, () => void>();
  const listeners = new Set<() => void>();
  const target: OnceResourceTarget = {
    setInterval(handler) {
      const id = nextId++;
      intervals.set(id, handler);
      calls.push(`setInterval:${id}`);
      return id;
    },
    clearInterval(id) {
      assert.equal(
        intervals.delete(id),
        true,
        'clearInterval sobre un id vivo',
      );
      calls.push(`clearInterval:${id}`);
    },
    addEventListener(type, handler) {
      assert.equal(type, 'hashchange');
      assert.equal(listeners.has(handler), false, 'listener duplicado');
      listeners.add(handler);
      calls.push('addEventListener');
    },
    removeEventListener(type, handler) {
      assert.equal(type, 'hashchange');
      assert.equal(
        listeners.delete(handler),
        true,
        'removeEventListener de un listener vivo',
      );
      calls.push('removeEventListener');
    },
  };
  return { target, calls, intervals, listeners };
}

test('ensureClock y ensureHashListener arrancan una sola vez', () => {
  const { target, calls, intervals, listeners } = fakeTarget();
  const resources = createOnceResources(target);
  const tick = () => undefined;
  const onHash = () => undefined;

  resources.ensureClock(tick);
  resources.ensureClock(tick);
  resources.ensureHashListener(onHash);
  resources.ensureHashListener(onHash);

  assert.deepEqual(calls, ['setInterval:1', 'addEventListener']);
  assert.equal(intervals.size, 1);
  assert.equal(listeners.size, 1);
});

test('dispose libera el reloj y el listener exactamente una vez', () => {
  const { target, calls, intervals, listeners } = fakeTarget();
  const resources = createOnceResources(target);
  resources.ensureClock(() => undefined);
  resources.ensureHashListener(() => undefined);

  resources.dispose();
  resources.dispose();

  assert.deepEqual(calls, [
    'setInterval:1',
    'addEventListener',
    'clearInterval:1',
    'removeEventListener',
  ]);
  assert.equal(intervals.size, 0);
  assert.equal(listeners.size, 0);
});

test('tras dispose, el ciclo puede arrancar de nuevo sin reutilizar ids', () => {
  const { target, calls } = fakeTarget();
  const resources = createOnceResources(target);
  resources.ensureClock(() => undefined);
  resources.dispose();
  resources.ensureClock(() => undefined);
  resources.ensureHashListener(() => undefined);
  assert.deepEqual(calls, [
    'setInterval:1',
    'clearInterval:1',
    'setInterval:2',
    'addEventListener',
  ]);
});

test('alternar varias veces no duplica ni filtra recursos', () => {
  const { target, calls, intervals, listeners } = fakeTarget();
  const resources = createOnceResources(target);
  for (let i = 0; i < 5; i++) {
    resources.ensureClock(() => undefined);
    resources.ensureHashListener(() => undefined);
  }
  assert.equal(intervals.size, 1);
  assert.equal(listeners.size, 1);
  assert.equal(calls.filter((c) => c === 'addEventListener').length, 1);
  resources.dispose();
  assert.equal(calls.filter((c) => c.startsWith('clearInterval')).length, 1);
  assert.equal(calls.filter((c) => c === 'removeEventListener').length, 1);
});
