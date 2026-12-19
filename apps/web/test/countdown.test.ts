import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCountdown } from '../src/countdown.js';

test('temporizador: una ronda de 60 s arranca en 1:00 aunque el reloj dé 1:01', () => {
  // Causa observada: ceil(60.9 s) = 61 → "1:01" por desfase reloj/tick.
  assert.equal(formatCountdown(60_900), '1:01');
  assert.equal(formatCountdown(60_900, 60), '1:00');
  assert.equal(formatCountdown(60_000, 60), '1:00');
  assert.equal(formatCountdown(59_500, 60), '1:00');
});

test('temporizador: el resto de la cuenta atrás no se altera', () => {
  assert.equal(formatCountdown(59_000, 60), '0:59');
  assert.equal(formatCountdown(1, 60), '0:01');
  assert.equal(formatCountdown(90_000, 180), '1:30');
  assert.equal(formatCountdown(180_000, 180), '3:00');
});

test('temporizador: 0:00 y valores fuera de rango se recortan a cero', () => {
  assert.equal(formatCountdown(0, 60), '0:00');
  assert.equal(formatCountdown(-500, 60), '0:00');
  assert.equal(formatCountdown(-500), '0:00');
});

test('temporizador: sin fase activa muestra el guion', () => {
  assert.equal(formatCountdown(null, 60), '—');
});
