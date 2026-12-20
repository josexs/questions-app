import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCountdown,
  resultsNextText,
  resultsTimerText,
} from '../src/countdown.js';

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

test('resultados: deadline futuro se muestra en timer y panel siguiente', () => {
  assert.equal(resultsTimerText(5000, 8), '0:05');
  assert.equal(resultsTimerText(65_000, 90), '1:05');
  assert.equal(resultsNextText(5000, false), 'Siguiente ronda en 0:05');
  assert.equal(resultsNextText(5000, true), 'Final en 0:05');
});

test('resultados: cero y deadline pasado no generan valores negativos', () => {
  assert.equal(resultsTimerText(0), '0:00');
  assert.equal(resultsTimerText(-1500), '0:00');
  assert.equal(resultsNextText(0, true), 'Avanzando…');
  assert.equal(resultsNextText(-1500, false), 'Avanzando…');
});

test('resultados: sin deadline no se inventa una cifra', () => {
  assert.equal(resultsTimerText(null), null);
  assert.equal(
    resultsNextText(null, false),
    'La ronda avanza sola en unos segundos.',
  );
  assert.equal(
    resultsNextText(null, true),
    'La partida termina sola en unos segundos.',
  );
});
