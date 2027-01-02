import test from 'node:test';
import assert from 'node:assert/strict';
import { ONBOARDING_KEY, hasSeenOnboarding, markOnboardingSeen } from '../src/onboarding.js';

function memoryStorage(initial: Record<string, string> = {}): Storage & { store: Record<string, string> } {
  const store = { ...initial };
  return {
    store,
    get length() { return Object.keys(store).length; },
    clear() { for (const k of Object.keys(store)) delete store[k]; },
    getItem(key: string) { return Object.prototype.hasOwnProperty.call(store, key) ? (store[key] ?? null) : null; },
    key(index: number) { return Object.keys(store)[index] ?? null; },
    removeItem(key: string) { delete store[key]; },
    setItem(key: string, value: string) { store[key] = String(value); },
  };
}

test('onboarding: no visto por defecto (primera partida)', () => {
  const storage = memoryStorage();
  assert.equal(hasSeenOnboarding(storage), false);
});

test('onboarding: marcar como visto lo persiste en local y no se repite', () => {
  const storage = memoryStorage();
  markOnboardingSeen(storage);
  assert.equal(hasSeenOnboarding(storage), true);
  assert.equal(storage.store[ONBOARDING_KEY], '1');
});

test('onboarding: valores ajenos o corruptos no cuentan como visto', () => {
  assert.equal(hasSeenOnboarding(memoryStorage({ [ONBOARDING_KEY]: '0' })), false);
  assert.equal(hasSeenOnboarding(memoryStorage({ [ONBOARDING_KEY]: 'true' })), false);
  assert.equal(hasSeenOnboarding(memoryStorage({ [ONBOARDING_KEY]: '' })), false);
});

test('onboarding: lectura de storage rota no bloquea (muestra ayuda)', () => {
  const broken = {
    getItem() { throw new Error('blocked'); },
    setItem() {},
  };
  assert.equal(hasSeenOnboarding(broken), false);
});

test('onboarding: escritura de storage rota no bloquea ni lanza', () => {
  const broken = {
    getItem() { return null; },
    setItem() { throw new Error('quota'); },
  };
  assert.doesNotThrow(() => markOnboardingSeen(broken));
});

test('onboarding: clave estable versionada', () => {
  assert.equal(ONBOARDING_KEY, 'caos.onboarding.v1.seen');
});
