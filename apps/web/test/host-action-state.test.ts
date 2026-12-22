import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attemptHostAction,
  hostActionDisconnected,
  hostActionError,
  hostActionExpired,
  hostActionSent,
  hostActionStateReceived,
  hostRequestId,
  idleHostAction,
  isHostRequestId,
  resetHostAction,
} from '../src/host-action-state.js';

const A = hostRequestId('a');
const B = hostRequestId('b');

test('host: envío correcto y ACK correlacionado confirma', () => {
  let calls = 0;
  const attempt = attemptHostAction(idleHostAction(), 'start', A, true, () => {
    calls += 1;
    return true;
  });
  assert.equal(attempt.sent, true);
  assert.equal(calls, 1);
  assert.equal(attempt.state.status, 'sending');
  const ack = hostActionStateReceived(attempt.state, { requestId: A });
  assert.equal(ack.state.status, 'confirmed');
});

test('host: sin conexión no se envía', () => {
  let calls = 0;
  const attempt = attemptHostAction(idleHostAction(), 'start', A, false, () => {
    calls += 1;
    return true;
  });
  assert.equal(attempt.sent, false);
  assert.equal(calls, 0);
  assert.deepEqual(attempt.state, idleHostAction());
});

test('host: send() false no abre la espera', () => {
  const attempt = attemptHostAction(
    idleHostAction(),
    'rematch',
    A,
    true,
    () => false,
  );
  assert.equal(attempt.sent, false);
  assert.deepEqual(attempt.state, idleHostAction());
});

test('host: ACK con requestId incorrecto no confirma', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  assert.equal(
    hostActionStateReceived(state, { requestId: B }).state.status,
    'sending',
  );
  assert.equal(
    hostActionStateReceived(state, { requestId: null }).state.status,
    'sending',
  );
});

test('host: timeout pasa a unknown y un timeout viejo no toca un intento nuevo', () => {
  const first = hostActionSent(idleHostAction(), 'start', A).state;
  const unknown = hostActionExpired(first, A).state;
  assert.equal(unknown.status, 'unknown');
  const second = hostActionSent(unknown, 'start', B).state;
  assert.deepEqual(hostActionExpired(second, A).state, second);
});

test('host: reconciliación positiva por estado de sala en curso', () => {
  const state = hostActionSent(idleHostAction(), 'rematch', A).state;
  const unknown = hostActionExpired(state, A).state;
  assert.equal(
    hostActionStateReceived(unknown, { roomStatus: 'in_progress' }).state
      .status,
    'confirmed',
  );
  assert.equal(
    hostActionStateReceived(unknown, { matchStatus: 'in_progress' }).state
      .status,
    'confirmed',
  );
});

test('host: reconciliación negativa muestra el error y vuelve a idle', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  const result = hostActionError(
    state,
    A,
    'La sala no está esperando jugadores.',
    'waiting',
  );
  assert.equal(result.kind, 'current');
  if (result.kind !== 'current') return;
  assert.equal(result.outcome.state.status, 'idle');
  assert.equal(result.outcome.error, 'La sala no está esperando jugadores.');
});

test('host: un error con la sala ya en curso se resuelve como confirmado', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  const result = hostActionError(
    state,
    A,
    'La partida ya existe.',
    'in_progress',
  );
  assert.equal(result.kind, 'current');
  if (result.kind !== 'current') return;
  assert.equal(result.outcome.state.status, 'confirmed');
  assert.equal(result.outcome.error, null);
});

test('host: error tardío de un intento anterior se descarta', () => {
  const first = hostActionSent(idleHostAction(), 'start', A).state;
  const second = hostActionSent(
    hostActionExpired(first, A).state,
    'start',
    B,
  ).state;
  const result = hostActionError(
    second,
    A,
    'La partida ya existe.',
    'in_progress',
  );
  assert.equal(result.kind, 'stale');
  assert.deepEqual(second, { ...second });
  assert.equal(second.status, 'sending');
});

test('host: confirmación antigua después de iniciar otra operación no cambia la nueva', () => {
  const first = hostActionSent(idleHostAction(), 'start', A).state;
  const second = hostActionSent(
    hostActionExpired(first, A).state,
    'rematch',
    B,
  ).state;
  const ack = hostActionStateReceived(second, {
    requestId: A,
    roomStatus: 'waiting',
  });
  assert.deepEqual(ack.state, second);
});

test('host: un error ajeno no se consume', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  assert.equal(
    hostActionError(state, crypto.randomUUID(), 'x', 'waiting').kind,
    'foreign',
  );
});

test('host: desconexión deja lo pendiente sin confirmar', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  assert.equal(hostActionDisconnected(state).state.status, 'unknown');
});

test('host: salir de la sala resetea el contexto', () => {
  const state = hostActionSent(idleHostAction(), 'start', A).state;
  assert.deepEqual(resetHostAction().state, idleHostAction());
  assert.notDeepEqual(state, idleHostAction());
});

test('host: timeout tras confirmar no degrada el estado', () => {
  const sending = hostActionSent(idleHostAction(), 'start', A).state;
  const confirmed = hostActionStateReceived(sending, { requestId: A }).state;
  assert.deepEqual(hostActionExpired(confirmed, A).state, confirmed);
});

test('host: namespace reconoce sus ids y rechaza UUID ajenos', () => {
  assert.equal(isHostRequestId(A), true);
  assert.equal(isHostRequestId(crypto.randomUUID()), false);
});
