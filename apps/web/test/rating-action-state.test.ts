import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attemptRatingAction,
  idleRatingAction,
  isRatingRequestId,
  ratingActionConfirmed,
  ratingActionDisconnected,
  ratingActionError,
  ratingActionExpired,
  ratingActionSent,
  ratingRequestId,
  resetRatingAction,
} from '../src/rating-action-state.js';

const A = ratingRequestId('a');
const B = ratingRequestId('b');
const Q1 = 'q1';
const Q2 = 'q2';

test('rating: envío correcto y ACK de la pregunta visible confirma', () => {
  const attempt = attemptRatingAction(
    idleRatingAction(),
    Q1,
    A,
    true,
    () => true,
  );
  assert.equal(attempt.sent, true);
  assert.equal(attempt.state.status, 'sending');
  const ack = ratingActionConfirmed(
    attempt.state,
    { requestId: A, questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.equal(ack.state.status, 'confirmed');
  assert.equal(ack.confirmedValue, 'up');
});

test('rating: sin conexión o send() false no abre espera', () => {
  let calls = 0;
  const offline = attemptRatingAction(idleRatingAction(), Q1, A, false, () => {
    calls += 1;
    return true;
  });
  assert.equal(offline.sent, false);
  assert.equal(calls, 0);
  assert.deepEqual(offline.state, idleRatingAction());

  const rejected = attemptRatingAction(
    idleRatingAction(),
    Q1,
    A,
    true,
    () => false,
  );
  assert.equal(rejected.sent, false);
  assert.deepEqual(rejected.state, idleRatingAction());
});

test('rating: ACK de otra pregunta se ignora', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  const ack = ratingActionConfirmed(
    state,
    { requestId: A, questionCardId: Q2, value: 'down' },
    Q1,
  );
  assert.deepEqual(ack.state, state);
  assert.equal(ack.confirmedValue, null);
});

test('rating: ACK con requestId antiguo no confirma el intento nuevo', () => {
  const first = ratingActionSent(idleRatingAction(), Q1, A).state;
  const second = ratingActionSent(
    ratingActionExpired(first, A).state,
    Q1,
    B,
  ).state;
  const ack = ratingActionConfirmed(
    second,
    { requestId: A, questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.deepEqual(ack.state, second);
  assert.equal(ack.confirmedValue, null);
});

test('rating: timeout pasa a unknown', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  assert.equal(ratingActionExpired(state, A).state.status, 'unknown');
  // Un timeout viejo no toca un intento nuevo.
  const next = ratingActionSent(
    ratingActionExpired(state, A).state,
    Q1,
    B,
  ).state;
  assert.deepEqual(ratingActionExpired(next, A).state, next);
});

test('rating: reconciliación positiva mediante my_rating', () => {
  const unknown = ratingActionExpired(
    ratingActionSent(idleRatingAction(), Q1, A).state,
    A,
  ).state;
  const query = ratingActionConfirmed(
    unknown,
    { questionCardId: Q1, value: 'down' },
    Q1,
  );
  assert.equal(query.state.status, 'confirmed');
  assert.equal(query.confirmedValue, 'down');
});

test('rating: reconciliación negativa no inventa éxito', () => {
  const unknown = ratingActionExpired(
    ratingActionSent(idleRatingAction(), Q1, A).state,
    A,
  ).state;
  const query = ratingActionConfirmed(
    unknown,
    { questionCardId: Q1, value: null },
    Q1,
  );
  assert.equal(query.state.status, 'idle');
  assert.equal(query.confirmedValue, null);
  assert.equal(query.cleared, true);
});

test('rating: una consulta negativa no pisa un intento en vuelo', () => {
  const sending = ratingActionSent(idleRatingAction(), Q1, A).state;
  const query = ratingActionConfirmed(
    sending,
    { questionCardId: Q1, value: null },
    Q1,
  );
  assert.deepEqual(query.state, sending);
  assert.equal(query.cleared, false);
});

test('rating: cambio de pregunta durante la operación invalida el intento', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  const reset = resetRatingAction(state, Q2);
  assert.deepEqual(reset.state.questionCardId, Q2);
  assert.equal(reset.state.status, 'idle');
  // Confirmación tardía de la pregunta anterior: ignorada.
  const late = ratingActionConfirmed(
    reset.state,
    { requestId: A, questionCardId: Q1, value: 'up' },
    Q2,
  );
  assert.deepEqual(late.state, reset.state);
  assert.equal(late.confirmedValue, null);
});

test('rating: cambio de sala/partida resetea el contexto', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  const reset = resetRatingAction(state, null);
  assert.deepEqual(reset.state, idleRatingAction());
});

test('rating: error tardío de un intento anterior se descarta', () => {
  const first = ratingActionSent(idleRatingAction(), Q1, A).state;
  const second = ratingActionSent(
    ratingActionExpired(first, A).state,
    Q1,
    B,
  ).state;
  assert.equal(ratingActionError(second, A, 'Error viejo').kind, 'stale');
});

test('rating: error del intento vigente se muestra', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  const result = ratingActionError(state, A, 'La partida ya terminó.');
  assert.equal(result.kind, 'current');
  if (result.kind !== 'current') return;
  assert.equal(result.outcome.error, 'La partida ya terminó.');
  assert.equal(result.outcome.state.status, 'idle');
});

test('rating: un error ajeno no se consume', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  assert.equal(
    ratingActionError(state, crypto.randomUUID(), 'x').kind,
    'foreign',
  );
});

test('rating: reintento manual seguro tras unknown', () => {
  const first = ratingActionSent(idleRatingAction(), Q1, A).state;
  const unknown = ratingActionExpired(first, A).state;
  const retry = attemptRatingAction(unknown, Q1, B, true, () => true);
  assert.equal(retry.sent, true);
  assert.equal(retry.state.requestId, B);
  const ack = ratingActionConfirmed(
    retry.state,
    { requestId: B, questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.equal(ack.state.status, 'confirmed');
});

test('rating: desconexión deja lo pendiente sin confirmar', () => {
  const state = ratingActionSent(idleRatingAction(), Q1, A).state;
  assert.equal(ratingActionDisconnected(state).state.status, 'unknown');
});

test('rating: namespace reconoce sus ids y rechaza UUID ajenos', () => {
  assert.equal(isRatingRequestId(A), true);
  assert.equal(isRatingRequestId(crypto.randomUUID()), false);
});

// --- Correlación de consultas match.my_rating ---

import {
  idleRatingQuery,
  isRatingQueryRequestId,
  ratingQueryInvalidated,
  ratingQueryReceived,
  ratingQueryRequestId,
  ratingQueryStarted,
} from '../src/rating-action-state.js';

test('query: la respuesta de la consulta vigente se acepta', () => {
  const query = ratingQueryStarted(ratingQueryRequestId('q1'));
  const result = ratingQueryReceived(
    query,
    idleRatingAction(),
    { requestId: ratingQueryRequestId('q1'), questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.action.status, 'confirmed');
  assert.equal(result.confirmedValue, 'up');
});

test('query: una consulta antigua se ignora', () => {
  const query = ratingQueryStarted(ratingQueryRequestId('q2'));
  const result = ratingQueryReceived(
    query,
    idleRatingAction(),
    { requestId: ratingQueryRequestId('q1'), questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.deepEqual(result, { accepted: false });
});

test('query: requestId desconocido, ausente o sin consulta pendiente se ignora', () => {
  const query = ratingQueryStarted(ratingQueryRequestId('q1'));
  assert.equal(
    ratingQueryReceived(
      query,
      idleRatingAction(),
      { requestId: null, questionCardId: Q1, value: 'up' },
      Q1,
    ).accepted,
    false,
  );
  assert.equal(
    ratingQueryReceived(
      query,
      idleRatingAction(),
      { requestId: crypto.randomUUID(), questionCardId: Q1, value: 'up' },
      Q1,
    ).accepted,
    false,
  );
  assert.equal(
    ratingQueryReceived(
      idleRatingQuery(),
      idleRatingAction(),
      {
        requestId: ratingQueryRequestId('q1'),
        questionCardId: Q1,
        value: 'up',
      },
      Q1,
    ).accepted,
    false,
  );
});

test('query: tras iniciar un envío nuevo la consulta anterior ya no se acepta', () => {
  // App invalida la consulta al aceptar el nuevo match.rate_question.
  const query = ratingQueryInvalidated();
  const sending = ratingActionSent(
    idleRatingAction(),
    Q1,
    ratingRequestId('a1'),
  ).state;
  const result = ratingQueryReceived(
    query,
    sending,
    { requestId: ratingQueryRequestId('q1'), questionCardId: Q1, value: 'up' },
    Q1,
  );
  assert.equal(result.accepted, false);
});

test('query: una respuesta antigua no modifica sending ni unknown', () => {
  const query = ratingQueryStarted(ratingQueryRequestId('q1'));
  const sending = ratingActionSent(
    idleRatingAction(),
    Q1,
    ratingRequestId('a2'),
  ).state;
  const unknown = ratingActionExpired(sending, ratingRequestId('a2')).state;
  for (const action of [sending, unknown]) {
    const before = structuredClone(action);
    const result = ratingQueryReceived(
      query,
      action,
      {
        requestId: ratingQueryRequestId('q0'),
        questionCardId: Q1,
        value: 'down',
      },
      Q1,
    );
    assert.equal(result.accepted, false);
    assert.deepEqual(action, before);
  }
});

test('query: cambiar de pregunta invalida la consulta pendiente', () => {
  let query = ratingQueryStarted(ratingQueryRequestId('q1'));
  query = ratingQueryInvalidated();
  assert.equal(
    ratingQueryReceived(
      query,
      idleRatingAction(),
      {
        requestId: ratingQueryRequestId('q1'),
        questionCardId: Q1,
        value: 'up',
      },
      Q2,
    ).accepted,
    false,
  );
});

test('query: cambiar de sala invalida la consulta pendiente', () => {
  const query = ratingQueryInvalidated();
  assert.equal(
    ratingQueryReceived(
      query,
      idleRatingAction(),
      {
        requestId: ratingQueryRequestId('q1'),
        questionCardId: Q1,
        value: 'up',
      },
      Q1,
    ).accepted,
    false,
  );
});

test('query: la consulta nueva tras reconexión se acepta', () => {
  ratingQueryStarted(ratingQueryRequestId('vieja'));
  const query = ratingQueryStarted(ratingQueryRequestId('nueva'));
  const result = ratingQueryReceived(
    query,
    idleRatingAction(),
    {
      requestId: ratingQueryRequestId('nueva'),
      questionCardId: Q1,
      value: 'down',
    },
    Q1,
  );
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.confirmedValue, 'down');
});

test('query: su namespace es distinto del de envío', () => {
  assert.equal(isRatingQueryRequestId(ratingQueryRequestId('x')), true);
  assert.equal(isRatingQueryRequestId(ratingRequestId('x')), false);
});
