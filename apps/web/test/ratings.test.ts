import test from 'node:test';
import assert from 'node:assert/strict';
import { ratingScopeKey, ratingToSend, shouldShowRating } from '../src/ratings.js';

const round = (over: Record<string, unknown> = {}) => ({
  roundIndex: 0,
  question: { id: 'q1' },
  revealedAnswers: [],
  ...over,
});

test('solo visible tras el reveal y en partida en curso', () => {
  assert.equal(shouldShowRating(null, 'in_progress'), false);
  assert.equal(shouldShowRating(round(), 'in_progress'), false);
  assert.equal(shouldShowRating(round({ revealedAnswers: [{ a: 1 }] }), 'in_progress'), true);
  assert.equal(shouldShowRating(round({ revealedAnswers: [{ a: 1 }] }), 'finished'), false);
  assert.equal(shouldShowRating(round({ revealedAnswers: [{ a: 1 }] }), 'pending'), false);
  assert.equal(shouldShowRating(round({ revealedAnswers: [{ a: 1 }] }), null), false);
});

test('enviar repite el valor (sin opción de retirar)', () => {
  assert.equal(ratingToSend('up'), 'up');
  assert.equal(ratingToSend('down'), 'down');
});

test('clave de ámbito cambia con ronda o pregunta', () => {
  const a = ratingScopeKey(round());
  const b = ratingScopeKey(round({ roundIndex: 1 }));
  const c = ratingScopeKey(round({ question: { id: 'q2' } }));
  assert.equal(a, '0:q1');
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(ratingScopeKey(null), null);
});
