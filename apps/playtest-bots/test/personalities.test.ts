import test from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/rng.js';
import {
  PROFILES,
  chooseAnswer,
  freeTextFor,
  isProfileName,
  rankAnswers,
  type AnswerOption,
  type ProfileName,
  type QuestionView,
} from '../src/personalities.js';

const options: AnswerOption[] = [
  { id: 'c1', text: 'ok' },
  { id: 'c2', text: 'una respuesta bastante más larga que las demás' },
  { id: 'c3', text: '¡sorpresa!' },
];
const unitQ: QuestionView = { id: 'q1', text: '¿Qué hay en la nevera?', responseFormat: 'hybrid', offeredAnswers: options, allowFreeText: true };
const cardsOnlyQ: QuestionView = { id: 'q2', text: '¿Qué suena?', responseFormat: 'cards', offeredAnswers: options, allowFreeText: false };
const freeQ: QuestionView = { id: 'q3', text: 'Cuenta algo.', responseFormat: 'free_text', offeredAnswers: [], allowFreeText: true };
const revealed = [
  { anonymousId: 'a', text: 'corto' },
  { anonymousId: 'b', text: 'una respuesta bastante más larga que las demás' },
  { anonymousId: 'c', text: '¡sorpresa!' },
];

test('los 5 perfiles existen y se validan', () => {
  assert.deepEqual([...PROFILES].sort(), ['chaos', 'conservative', 'random', 'troll', 'varied']);
  for (const p of PROFILES) assert.ok(isProfileName(p));
  assert.equal(isProfileName('gandalf'), false);
});

test('cada perfil elige una respuesta válida de la unidad', () => {
  const ids = new Set(options.map((c) => c.id));
  for (const p of PROFILES) {
    const pick = chooseAnswer(p, unitQ, 0, new Rng(5));
    assert.ok(pick && ids.has(pick.id), `${p} eligió respuesta inválida`);
    const co = chooseAnswer(p, cardsOnlyQ, 0, new Rng(5));
    assert.ok(co && ids.has(co.id), `${p} cards-only inválido`);
  }
});

test('sin opciones o pregunta free_text no devuelven respuesta', () => {
  assert.equal(chooseAnswer('random', { ...unitQ, offeredAnswers: [] }, 0, new Rng(1)), null);
  assert.equal(chooseAnswer('chaos', freeQ, 0, new Rng(1)), null);
});

test('criterios documentados: chaos=longest, conservative=shortest, troll=marcada', () => {
  assert.equal(chooseAnswer('chaos', unitQ, 0, new Rng(1))?.id, 'c2');
  assert.equal(chooseAnswer('conservative', unitQ, 0, new Rng(1))?.id, 'c1');
  assert.equal(chooseAnswer('troll', unitQ, 0, new Rng(1))?.id, 'c3');
});

test('varied alterna criterios por ronda', () => {
  const picks = [0, 1, 2, 3].map((r) => chooseAnswer('varied', unitQ, r, new Rng(11))?.id);
  // ronda 1 (chaos) -> c2, ronda 2 (conservative) -> c1
  assert.equal(picks[1], 'c2');
  assert.equal(picks[2], 'c1');
});

test('determinismo: misma semilla, misma elección', () => {
  for (const p of PROFILES) {
    const a = chooseAnswer(p, unitQ, 3, new Rng(123));
    const b = chooseAnswer(p, unitQ, 3, new Rng(123));
    assert.deepEqual(a, b, p);
    assert.deepEqual(rankAnswers(p, revealed, 3, new Rng(123)), rankAnswers(p, revealed, 3, new Rng(123)));
  }
});

test('rankAnswers devuelve todos los candidatos en orden de preferencia', () => {
  for (const p of PROFILES) {
    const order = rankAnswers(p, revealed, 0, new Rng(4));
    assert.deepEqual([...order].sort(), ['a', 'b', 'c'], p);
  }
  assert.equal(rankAnswers('chaos', revealed, 0, new Rng(4))[0], 'b');
  assert.equal(rankAnswers('conservative', revealed, 0, new Rng(4))[0], 'a');
  assert.deepEqual(rankAnswers('random', [], 0, new Rng(4)), []);
});

test('texto libre válido y acotado para todos los perfiles', () => {
  for (const p of ['random', 'chaos', 'conservative', 'troll', 'varied'] as ProfileName[]) {
    const t = freeTextFor(p, 0, new Rng(8));
    assert.ok(t.trim().length > 0 && t.length <= 280, `${p}: texto inválido`);
  }
});
