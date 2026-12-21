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

// --- Estado conjunto de respuesta y voto ---

import {
  answerSubmissionMessage,
  createSubmissionTimers,
  idleSubmissions,
  resetSubmissions,
  submissionDisconnected,
  submissionExpired,
  submissionFailed,
  submissionSent,
  submissionStateReceived,
  voteSubmissionMessage,
} from '../src/action-state.js';

test('submissions: envío abre la espera solo para su operación', () => {
  const outcome = submissionSent(idleSubmissions(), 'answer', 'r1');
  assert.deepEqual(outcome.state.answer, {
    status: 'sending',
    requestId: 'r1',
  });
  assert.deepEqual(outcome.state.vote, { status: 'idle', requestId: null });
  assert.equal(outcome.refresh, false);
  assert.equal(outcome.error, null);
});

test('submissions: timeout del intento vigente pasa a unknown; uno viejo no', () => {
  let state = submissionSent(idleSubmissions(), 'vote', 'r1').state;
  const stale = submissionExpired(state, 'vote', 'r0');
  assert.deepEqual(stale.state, state);
  const expired = submissionExpired(state, 'vote', 'r1');
  assert.equal(expired.state.vote.status, 'unknown');
  assert.equal(expired.state.answer.status, 'idle');
});

test('submissions: desconexión marca ambos envíos pendientes como unknown', () => {
  let state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  state = submissionSent(state, 'vote', 'r2').state;
  const outcome = submissionDisconnected(state);
  assert.equal(outcome.state.answer.status, 'unknown');
  assert.equal(outcome.state.vote.status, 'unknown');
  assert.equal(outcome.refresh, false);
});

test('submissions: error del servidor se difiere y pide estado', () => {
  const state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  const outcome = submissionFailed(state, 'r1', 'Ya enviaste una respuesta.');
  assert.equal(outcome.state.answer.status, 'unknown');
  assert.equal(outcome.state.answerError, 'Ya enviaste una respuesta.');
  assert.equal(outcome.refresh, true);
  assert.equal(outcome.error, null);
});

test('submissions: error de otro intento o ya confirmado no se difiere', () => {
  const state = submissionSent(idleSubmissions(), 'vote', 'r1').state;
  assert.equal(submissionFailed(state, 'r0', 'x').refresh, false);
  const confirmed = submissionStateReceived(state, {
    submitted: false,
    voted: true,
    answerPhase: true,
    votePhase: true,
  }).state;
  assert.equal(submissionFailed(confirmed, 'r1', 'x').refresh, false);
});

test('submissions: estado autoritativo confirma lo registrado y limpia su error', () => {
  let state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  state = submissionFailed(state, 'r1', 'Ya enviaste una respuesta.').state;
  const outcome = submissionStateReceived(state, {
    submitted: true,
    voted: false,
    answerPhase: true,
    votePhase: false,
  });
  assert.equal(outcome.state.answer.status, 'confirmed');
  assert.equal(outcome.state.answerError, null);
  assert.equal(outcome.error, null);
});

test('submissions: sin registro previo el error pendiente se muestra y vuelve a idle', () => {
  let state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  state = submissionFailed(
    state,
    'r1',
    'El tiempo de respuesta terminó.',
  ).state;
  const outcome = submissionStateReceived(state, {
    submitted: false,
    voted: false,
    answerPhase: true,
    votePhase: false,
  });
  assert.deepEqual(outcome.state.answer, { status: 'idle', requestId: null });
  assert.equal(outcome.error, 'El tiempo de respuesta terminó.');
});

test('submissions: cambio de fase retira acciones que ya no aplican', () => {
  const state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  const outcome = submissionStateReceived(state, {
    submitted: false,
    voted: false,
    answerPhase: false,
    votePhase: true,
  });
  assert.deepEqual(outcome.state.answer, { status: 'idle', requestId: null });
});

test('submissions: un error pendiente no se pierde al cambiar de fase', () => {
  let state = submissionSent(idleSubmissions(), 'vote', 'r1').state;
  state = submissionFailed(state, 'r1', 'Ya votaste.').state;
  const outcome = submissionStateReceived(state, {
    submitted: false,
    voted: false,
    answerPhase: false,
    votePhase: false,
  });
  assert.equal(outcome.error, 'Ya votaste.');
  assert.deepEqual(outcome.state.vote, { status: 'idle', requestId: null });
});

test('submissions: lo confirmado sobrevive al cambio de fase', () => {
  let state = submissionSent(idleSubmissions(), 'vote', 'r1').state;
  state = submissionStateReceived(state, {
    submitted: false,
    voted: true,
    answerPhase: false,
    votePhase: true,
  }).state;
  const outcome = submissionStateReceived(state, {
    submitted: false,
    voted: true,
    answerPhase: false,
    votePhase: false,
  });
  assert.equal(outcome.state.vote.status, 'confirmed');
});

test('submissions: reset vuelve a idle', () => {
  const state = submissionSent(idleSubmissions(), 'answer', 'r1').state;
  assert.deepEqual(resetSubmissions().state, idleSubmissions());
  assert.notDeepEqual(state, idleSubmissions());
});

test('timers: arma por operación, reemplaza el anterior y respeta identidad', () => {
  const fired: Array<[string, string]> = [];
  const callbacks = new Map<number, () => void>();
  const cleared: number[] = [];
  let seq = 0;
  const timers = createSubmissionTimers({
    timeoutMs: 3000,
    setTimer: (fn) => {
      seq += 1;
      callbacks.set(seq, fn);
      return seq;
    },
    clearTimer: (id) => {
      cleared.push(id);
      callbacks.delete(id);
    },
    onExpire: (kind, requestId) => fired.push([kind, requestId]),
  });
  timers.arm('answer', 'r1');
  timers.arm('answer', 'r2');
  assert.deepEqual(cleared, [1]);
  callbacks.get(2)!();
  callbacks.delete(2);
  assert.deepEqual(fired, [['answer', 'r2']]);
  timers.arm('vote', 'r3');
  timers.clear();
  assert.deepEqual(cleared, [1, 3]);
  assert.equal(callbacks.size, 0);
});

test('mensajes: la carta seleccionada tiene prioridad sobre el texto', () => {
  const message = answerSubmissionMessage({
    requestId: 'r1',
    roomCode: 'ABC123',
    sessionToken: 'tok',
    selectedAnswerId: 'card-1',
    freeText: 'ignorado',
  });
  assert.deepEqual(message, {
    v: '1.0',
    type: 'match.submit_answer',
    requestId: 'r1',
    payload: {
      roomCode: 'ABC123',
      sessionToken: 'tok',
      kind: 'card',
      cardId: 'card-1',
    },
  });
});

test('mensajes: sin carta se envía el texto libre recortado', () => {
  const message = answerSubmissionMessage({
    requestId: 'r2',
    roomCode: 'ABC123',
    sessionToken: 'tok',
    selectedAnswerId: null,
    freeText: '  hola  ',
  });
  assert.equal(message.payload.kind, 'free_text');
  assert.equal(message.payload.text, 'hola');
});

test('mensajes: el voto solo lleva el id anónimo de la respuesta', () => {
  const message = voteSubmissionMessage({
    requestId: 'r3',
    roomCode: 'ABC123',
    sessionToken: 'tok',
    anonymousAnswerId: 'anon-1',
  });
  assert.deepEqual(message.payload, {
    roomCode: 'ABC123',
    sessionToken: 'tok',
    anonymousAnswerId: 'anon-1',
  });
});
