import test from 'node:test';
import assert from 'node:assert/strict';
import { canConfirmVote, selfVoteAllowed, voteCountsVisible, votesLabel } from '../src/voting.js';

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

test('recuento de votos: singular con 1 y plural con el resto', () => {
  assert.equal(votesLabel(0), '0 votos');
  assert.equal(votesLabel(1), '1 voto');
  assert.equal(votesLabel(2), '2 votos');
  assert.equal(votesLabel(12), '12 votos');
});

test('recuentos de voto: ocultos solo mientras la votación está abierta', () => {
  assert.equal(voteCountsVisible('voting'), false);
  assert.equal(voteCountsVisible('votes_closed'), true);
  assert.equal(voteCountsVisible('results'), true);
  assert.equal(voteCountsVisible(null), true);
});
