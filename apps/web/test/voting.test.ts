import test from 'node:test';
import assert from 'node:assert/strict';
import { canConfirmVote, selfVoteAllowed } from '../src/voting.js';

test('autovoto permitido solo con 2 votantes elegibles', () => {
  assert.equal(selfVoteAllowed(1), false);
  assert.equal(selfVoteAllowed(2), true);
  assert.equal(selfVoteAllowed(3), false);
  assert.equal(selfVoteAllowed(10), false);
});

test('confirmar voto: requiere selección, sin envío en curso y sin haber votado', () => {
  assert.equal(canConfirmVote(null, false, false), false);
  assert.equal(canConfirmVote('a1', false, false), true);
  assert.equal(canConfirmVote('a1', true, false), false);
  assert.equal(canConfirmVote('a1', false, true), false);
});
