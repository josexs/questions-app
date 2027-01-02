import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUESTION_HISTORY_STORAGE_KEY,
  loadQuestionHistory,
  questionHistoryPayload,
  recordQuestion,
  type QuestionHistoryStorage,
} from '../src/questionHistory.js';

function memoryStorage(initial: Record<string, string> = {}): QuestionHistoryStorage & { store: Record<string, string> } {
  const store = { ...initial };
  return {
    store,
    getItem(key) { return Object.prototype.hasOwnProperty.call(store, key) ? (store[key] ?? null) : null; },
    setItem(key, value) { store[key] = String(value); },
  };
}

test('historial: empieza vacío y guarda ids por modo', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadQuestionHistory(storage), { familiar: [], adult: [], chaos: [] });
  recordQuestion('familiar', 'q-1', storage);
  recordQuestion('adult', 'q-2', storage);
  assert.deepEqual(loadQuestionHistory(storage), {
    familiar: ['q-1'],
    adult: ['q-2'],
    chaos: [],
  });
});

test('historial: no duplica y coloca lo más reciente primero', () => {
  const storage = memoryStorage();
  recordQuestion('familiar', 'q-1', storage);
  recordQuestion('familiar', 'q-2', storage);
  recordQuestion('familiar', 'q-1', storage);
  assert.deepEqual(loadQuestionHistory(storage).familiar, ['q-2', 'q-1']);
});

test('historial: acota por modo y descarta duplicados/entradas no string', () => {
  const storage = memoryStorage();
  for (let i = 0; i < 150; i += 1) recordQuestion('chaos', `q-${i}`, storage);
  const history = loadQuestionHistory(storage);
  assert.equal(history.chaos.length, 100);
  assert.equal(history.chaos[0], 'q-149');
  assert.equal(history.chaos.includes('q-0'), false);
  assert.equal(history.familiar.length, 0);
});

test('historial: el payload solo expone ids y descarta datos ajenos', () => {
  const storage = memoryStorage({
    [QUESTION_HISTORY_STORAGE_KEY]: JSON.stringify({
      familiar: ['q-1', 'q-2'],
      adult: 'no-es-un-array',
      chaos: ['q-3'],
      alias: 'Ana',
      ip: '203.0.113.10',
      token: 'secreto',
    }),
  });
  assert.deepEqual(questionHistoryPayload(storage), {
    familiar: ['q-1', 'q-2'],
    adult: [],
    chaos: ['q-3'],
  });
  const payload = questionHistoryPayload(storage);
  assert.equal('alias' in payload, false);
  assert.equal('ip' in payload, false);
  assert.equal('token' in payload, false);
});

test('historial: JSON corrupto o storage roto no bloquean', () => {
  const brokenJson = memoryStorage({ [QUESTION_HISTORY_STORAGE_KEY]: '{no-json' });
  assert.deepEqual(loadQuestionHistory(brokenJson), { familiar: [], adult: [], chaos: [] });

  const failing = {
    getItem() { return null; },
    setItem() { throw new Error('quota'); },
  };
  assert.doesNotThrow(() => recordQuestion('familiar', 'q-1', failing));
  assert.deepEqual(loadQuestionHistory(failing), { familiar: [], adult: [], chaos: [] });
});

test('historial: clave estable versionada', () => {
  assert.equal(QUESTION_HISTORY_STORAGE_KEY, 'caos.questionHistory.v1');
});