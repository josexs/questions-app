import test from 'node:test';
import assert from 'node:assert/strict';
import { Rng, deriveSeed, mulberry32 } from '../src/rng.js';

test('misma semilla produce la misma secuencia (reproducibilidad)', () => {
  const a = new Rng(42);
  const b = new Rng(42);
  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  assert.deepEqual(seqA, seqB);
});

test('semillas distintas producen secuencias distintas', () => {
  const a = new Rng(1);
  const b = new Rng(2);
  const seqA = Array.from({ length: 10 }, () => a.next());
  const seqB = Array.from({ length: 10 }, () => b.next());
  assert.notDeepEqual(seqA, seqB);
});

test('int respeta límites incluidos y pick elige elementos válidos', () => {
  const rng = new Rng(7);
  for (let i = 0; i < 200; i++) {
    const n = rng.int(1, 3);
    assert.ok(n >= 1 && n <= 3, `fuera de rango: ${n}`);
  }
  const items = ['a', 'b', 'c'] as const;
  for (let i = 0; i < 50; i++) assert.ok((items as readonly string[]).includes(rng.pick(items)));
  assert.throws(() => rng.pick([]), /vacío/);
  assert.throws(() => rng.int(5, 2), /max/);
});

test('shuffle conserva todos los elementos sin modificar el original', () => {
  const rng = new Rng(99);
  const src = [1, 2, 3, 4, 5];
  const out = rng.shuffle(src);
  assert.deepEqual(src, [1, 2, 3, 4, 5]);
  assert.deepEqual([...out].sort((x, y) => x - y), [1, 2, 3, 4, 5]);
});

test('deriveSeed separa a los bots y es estable', () => {
  assert.equal(deriveSeed(42, 0), deriveSeed(42, 0));
  assert.notEqual(deriveSeed(42, 0), deriveSeed(42, 1));
  assert.notEqual(deriveSeed(42, 0), deriveSeed(43, 0));
  assert.equal(typeof mulberry32(1)(), 'number');
});
