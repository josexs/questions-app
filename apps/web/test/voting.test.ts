import test from 'node:test';
import assert from 'node:assert/strict';
import { activeEligibleIds, activeVoteProgress, canConfirmVote, pendingVoterIds, pendingVoters, selfVoteAllowed, voteCountsVisible, voteMark, votesLabel } from '../src/voting.js';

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

test('etiqueta de voto: seleccionar no es votar; TU VOTO solo tras confirmar', () => {
  assert.equal(voteMark('a1', null, false), null);
  assert.equal(voteMark('a1', 'a1', false), 'SELECCIONADA');
  assert.equal(voteMark('a1', 'a1', true), 'TU VOTO');
  // Otra respuesta seleccionada: solo se marca la elegida.
  assert.equal(voteMark('a2', 'a1', false), null);
  assert.equal(voteMark('a2', 'a1', true), null);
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

const ROOM = [
  { id: 'a', alias: 'Ana', connectionStatus: 'connected' as const },
  { id: 'b', alias: 'Beto', connectionStatus: 'connected' as const },
  { id: 'c', alias: 'Carla', connectionStatus: 'connected' as const },
];

test('pendientes: tres elegibles sin votos aparecen los tres', () => {
  assert.deepEqual(pendingVoterIds(['a', 'b', 'c'], []), ['a', 'b', 'c']);
  assert.deepEqual(
    pendingVoters(['a', 'b', 'c'], [], ROOM).map((p) => p.alias),
    ['Ana', 'Beto', 'Carla'],
  );
});

test('pendientes: al votar un jugador desaparece', () => {
  assert.deepEqual(pendingVoterIds(['a', 'b', 'c'], ['a']), ['b', 'c']);
});

test('pendientes: con dos votos queda solo el tercero', () => {
  assert.deepEqual(pendingVoterIds(['a', 'b', 'c'], ['a', 'b']), ['c']);
});

test('pendientes: todos votaron deja la lista vacía', () => {
  assert.deepEqual(pendingVoterIds(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(pendingVoters(['a', 'b', 'c'], ['a', 'b', 'c'], ROOM), []);
});

test('pendientes: desconectado en gracia sin votar sigue pendiente y marcado', () => {
  const room = ROOM.map((p) => (p.id === 'b' ? { ...p, connectionStatus: 'disconnected' as const } : p));
  const pending = pendingVoters(['a', 'b', 'c'], [], room);
  assert.deepEqual(pending, [
    { playerId: 'a', alias: 'Ana', disconnected: false },
    { playerId: 'b', alias: 'Beto', disconnected: true },
    { playerId: 'c', alias: 'Carla', disconnected: false },
  ]);
});

test('pendientes: desconectado en gracia que ya votó no aparece', () => {
  const room = ROOM.map((p) => (p.id === 'b' ? { ...p, connectionStatus: 'disconnected' as const } : p));
  assert.deepEqual(pendingVoterIds(['a', 'b', 'c'], ['b']), ['a', 'c']);
  assert.deepEqual(
    pendingVoters(['a', 'b', 'c'], ['b'], room).map((p) => p.playerId),
    ['a', 'c'],
  );
});

test('pendientes: el jugador que sale definitivamente deja de aparecer', () => {
  // room.players excluye a los `left`, igual que activeEligibleIds.
  const present = ROOM.filter((p) => p.id !== 'c');
  const active = activeEligibleIds(['a', 'b', 'c'], present);
  assert.deepEqual(active, ['a', 'b']);
  assert.deepEqual(
    pendingVoters(active, [], present).map((p) => p.playerId),
    ['a', 'b'],
  );
});

test('pendientes: alias largos se conservan completos', () => {
  const longAlias = 'La persona del alias larguísimo';
  const room = [{ id: 'a', alias: longAlias, connectionStatus: 'connected' as const }];
  assert.equal(pendingVoters(['a'], [], room)[0]?.alias, longAlias);
});

test('pendientes: coherencia con los activos de P1-D', () => {
  const eligible = ['a', 'b', 'c', 'd'];
  const present = [ROOM[0]!, ROOM[1]!, ROOM[2]!];
  const active = activeEligibleIds(eligible, present);
  assert.deepEqual(active, ['a', 'b', 'c']);
  const pending = pendingVoters(active, ['a', 'b'], present);
  assert.deepEqual(pending.map((p) => p.playerId), pendingVoterIds(active, ['a', 'b']));
  assert.deepEqual(pending.map((p) => p.playerId), ['c']);
});

test('pendientes: la salida solo contiene id, alias y conexión (sin datos del voto)', () => {
  const pending = pendingVoters(['a'], [], ROOM);
  assert.deepEqual(Object.keys(pending[0]!).sort(), ['alias', 'disconnected', 'playerId']);
  const serialized = JSON.stringify(pending);
  for (const forbidden of ['anonymous', 'vote', 'answer', 'choice']) {
    assert.equal(serialized.includes(forbidden), false);
  }
});
