import test from 'node:test';
import assert from 'node:assert/strict';
import { activeEligibleIds, activeVoteProgress, canConfirmVote, selfVoteAllowed, voteCountsVisible, votesLabel } from '../src/voting.js';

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

test('activos: intersección de elegibles y jugadores presentes en la sala', () => {
  const three = ['a', 'b', 'c'];
  assert.deepEqual(activeEligibleIds(three, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]), three);
  // c salió de la sala: room.players ya no lo incluye.
  assert.deepEqual(activeEligibleIds(three, [{ id: 'a' }, { id: 'b' }]), ['a', 'b']);
  // Desconectado en gracia: sigue presente y por tanto activo.
  assert.deepEqual(activeEligibleIds(['a', 'b'], [{ id: 'a' }, { id: 'b' }]), ['a', 'b']);
  assert.deepEqual(activeEligibleIds(['a', 'b'], [{ id: 'a' }]), ['a']);
});

test('autovoto: se decide con activos, no con la foto original', () => {
  const three = ['a', 'b', 'c'];
  assert.equal(selfVoteAllowed(activeEligibleIds(three, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]).length), false);
  assert.equal(selfVoteAllowed(activeEligibleIds(three, [{ id: 'a' }, { id: 'b' }]).length), true);
  const two = ['a', 'b'];
  assert.equal(selfVoteAllowed(activeEligibleIds(two, [{ id: 'a' }, { id: 'b' }]).length), true);
  assert.equal(selfVoteAllowed(activeEligibleIds(two, [{ id: 'a' }]).length), false);
});

test('progreso: solo cuenta votos de jugadores activos', () => {
  assert.deepEqual(activeVoteProgress(['a', 'b', 'c'], ['a', 'b', 'c']), { voted: 3, total: 3 });
  assert.deepEqual(activeVoteProgress(['a', 'c'], ['a', 'b']), { voted: 1, total: 2 });
  assert.deepEqual(activeVoteProgress(['a', 'b', 'c'], ['a']), { voted: 1, total: 1 });
});
