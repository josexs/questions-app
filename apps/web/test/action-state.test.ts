import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attemptAction,
  beginAction,
  confirmAction,
  failAction,
  idleAction,
  isActionPending,
  markActionDisconnected,
  markActionUnknown,
} from '../src/action-state.js';

test('envío correcto: el intento nace en sending y la confirmación lo resuelve', () => {
  let calls = 0;
  const started = attemptAction(idleAction(), 'r1', true, () => {
    calls += 1;
    return true;
  });
  assert.equal(started.sent, true);
  assert.equal(calls, 1);
  assert.deepEqual(started.state, { status: 'sending', requestId: 'r1' });
  assert.equal(isActionPending(started.state), true);

  const confirmed = confirmAction(started.state);
  assert.deepEqual(confirmed, { status: 'confirmed', requestId: 'r1' });
  assert.equal(isActionPending(confirmed), false);
});

test('error de envío local: send() false no abre la espera', () => {
  const started = attemptAction(idleAction(), 'r1', true, () => false);
  assert.equal(started.sent, false);
  assert.deepEqual(started.state, idleAction());
});

test('sin conexión: no se intenta enviar y se conserva el estado', () => {
  let calls = 0;
  const unknown = { status: 'unknown' as const, requestId: 'r0' };
  const started = attemptAction(unknown, 'r1', false, () => {
    calls += 1;
    return true;
  });
  assert.equal(started.sent, false);
  assert.equal(calls, 0);
  assert.deepEqual(started.state, unknown);
});

test('timeout sin confirmación: sending pasa a unknown', () => {
  const state = markActionUnknown(beginAction('r1'), 'r1');
  assert.deepEqual(state, { status: 'unknown', requestId: 'r1' });
  // Repetido: sigue unknown, sin efectos.
  assert.deepEqual(markActionUnknown(state, 'r1'), {
    status: 'unknown',
    requestId: 'r1',
  });
});

test('timeout antiguo: no altera un intento posterior', () => {
  const second = beginAction('r2');
  assert.deepEqual(markActionUnknown(second, 'r1'), second);
});

test('timeout después de confirmar: no degrada el estado', () => {
  const confirmed = confirmAction(beginAction('r1'));
  assert.deepEqual(markActionUnknown(confirmed, 'r1'), confirmed);
});

test('confirmación tardía: unknown se resuelve a confirmed', () => {
  const state = markActionUnknown(beginAction('r1'), 'r1');
  assert.deepEqual(confirmAction(state), {
    status: 'confirmed',
    requestId: 'r1',
  });
});

test('un broadcast sin envío previo no inventa una confirmación', () => {
  assert.deepEqual(confirmAction(idleAction()), idleAction());
  assert.deepEqual(confirmAction({ status: 'confirmed', requestId: 'r1' }), {
    status: 'confirmed',
    requestId: 'r1',
  });
});

test('desconexión durante el envío: sending pasa a unknown; el resto no cambia', () => {
  assert.deepEqual(markActionDisconnected(beginAction('r1')), {
    status: 'unknown',
    requestId: 'r1',
  });
  const unknown = { status: 'unknown' as const, requestId: 'r1' };
  assert.deepEqual(markActionDisconnected(unknown), unknown);
  assert.deepEqual(markActionDisconnected(idleAction()), idleAction());
  const confirmed = { status: 'confirmed' as const, requestId: 'r1' };
  assert.deepEqual(markActionDisconnected(confirmed), confirmed);
});

test('veredicto negativo: solo afecta al intento vigente', () => {
  const state = beginAction('r1');
  assert.deepEqual(failAction(state, 'r1'), idleAction());
  assert.deepEqual(failAction(state, 'r0'), state);
  assert.deepEqual(failAction(state, null), state);
});

test('secuencia completa: envío, timeout, confirmación tardía', () => {
  let state = attemptAction(idleAction(), 'r1', true, () => true).state;
  state = markActionUnknown(state, 'r1');
  state = confirmAction(state);
  assert.equal(state.status, 'confirmed');
  // Un timeout rezagado del mismo intento ya no puede degradarlo.
  assert.deepEqual(markActionUnknown(state, 'r1'), state);
});

test('secuencia de reintento: el timeout viejo no toca el intento nuevo', () => {
  const first = attemptAction(idleAction(), 'r1', true, () => true).state;
  const unknown = markActionUnknown(first, 'r1');
  const second = attemptAction(unknown, 'r2', true, () => true).state;
  assert.deepEqual(second, { status: 'sending', requestId: 'r2' });
  assert.deepEqual(markActionUnknown(second, 'r1'), second);
  assert.deepEqual(markActionUnknown(second, 'r2'), {
    status: 'unknown',
    requestId: 'r2',
  });
});
