import test from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, draftFromConfig, type EditableRoomConfig } from '../src/lobby-config.js';

const base: EditableRoomConfig = {
  maxPlayers: 10,
  rounds: 10,
  handSize: 7,
  answerSeconds: 60,
  voteSeconds: 30,
  resultsSeconds: 8,
  mode: 'familiar',
  adultHostConfirmed: false,
};

test('draftFromConfig copia todos los valores', () => {
  const draft = draftFromConfig(base);
  assert.deepEqual(draft, base);
  assert.notEqual(draft, base);
});

test('changedFields es null sin cambios: no se envía nada', () => {
  assert.equal(changedFields(draftFromConfig(base), base), null);
});

test('changedFields detecta un solo campo', () => {
  const draft = draftFromConfig(base);
  draft.resultsSeconds = 15;
  assert.deepEqual(changedFields(draft, base), { resultsSeconds: 15 });
});

test('changedFields detecta varios campos incluido el modo', () => {
  const draft = draftFromConfig(base);
  draft.mode = 'chaos';
  draft.rounds = 5;
  draft.maxPlayers = 6;
  assert.deepEqual(changedFields(draft, base), { mode: 'chaos', rounds: 5, maxPlayers: 6 });
});

test('changedFields incluye adultHostConfirmed al pasar a adulto', () => {
  const draft = draftFromConfig(base);
  draft.mode = 'adult';
  draft.adultHostConfirmed = true;
  const changes = changedFields(draft, base);
  assert.equal(changes?.mode, 'adult');
  assert.equal(changes?.adultHostConfirmed, true);
});

test('volver atrás revierte el diff', () => {
  const draft = draftFromConfig(base);
  draft.rounds = 5;
  draft.rounds = 10;
  assert.equal(changedFields(draft, base), null);
});
