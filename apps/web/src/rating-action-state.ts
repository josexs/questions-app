/**
 * Estado de la valoración de la pregunta (👍/👎).
 *
 * El servidor responde con un ACK directo (`match.rating_confirmed`) que
 * incluye requestId, pregunta y valor; también existe la consulta de solo
 * lectura `match.my_rating` para reconciliar. La operación es un upsert
 * idempotente: reintentar es seguro.
 *
 * El requestId lleva namespace propio (`rating:`) para reconocer respuestas
 * tardías de intentos o preguntas anteriores.
 */
import type { ActionStatus } from './action-state';
import type { RatingValue } from './ratings';

export interface RatingActionState {
  status: ActionStatus;
  requestId: string | null;
  /** Pregunta a la que pertenece el intento. */
  questionCardId: string | null;
  /** Error del servidor pendiente de mostrar. */
  error: string | null;
}

export interface RatingOutcome {
  state: RatingActionState;
  /** Valor confirmado que la UI debe pintar (null = no tocar). */
  confirmedValue: RatingValue | null;
  /** El servidor no tiene valoración para la pregunta visible. */
  cleared: boolean;
  /** Hay que consultar `match.my_rating`. */
  query: boolean;
  error: string | null;
}

export const RATING_REQUEST_PREFIX = 'rating:';

/**
 * Namespace de las consultas `match.my_rating`. Son operaciones distintas de
 * `match.rate_question`: su requestId identifica la consulta, no el envío.
 */
export const RATING_QUERY_PREFIX = 'rating-query:';

/** requestId de una consulta de valoración. */
export function ratingQueryRequestId(base: string): string {
  return `${RATING_QUERY_PREFIX}${base}`;
}

export function isRatingQueryRequestId(requestId: string): boolean {
  return requestId.startsWith(RATING_QUERY_PREFIX);
}

/** Consulta pendiente: solo la última enviada puede ser aceptada. */
export interface RatingQueryState {
  pendingQueryId: string | null;
}

export function idleRatingQuery(): RatingQueryState {
  return { pendingQueryId: null };
}

/** Nueva consulta: sustituye cualquier anterior todavía pendiente. */
export function ratingQueryStarted(requestId: string): RatingQueryState {
  return { pendingQueryId: requestId };
}

/** Invalida la consulta pendiente (nuevo envío, cambio de contexto, caída). */
export function ratingQueryInvalidated(): RatingQueryState {
  return idleRatingQuery();
}

export type RatingQueryResult =
  | { accepted: false }
  | {
      accepted: true;
      action: RatingActionState;
      confirmedValue: RatingValue | null;
      cleared: boolean;
    };

/**
 * Procesa una respuesta `match.my_rating`.
 *
 * Solo se acepta si su requestId es el de la consulta vigente. Una respuesta
 * antigua o desconocida no toca la valoración ni la máquina de envío.
 */
export function ratingQueryReceived(
  query: RatingQueryState,
  action: RatingActionState,
  msg: {
    requestId?: string | null;
    questionCardId: string | null;
    value: RatingValue | null;
  },
  visibleQuestionId: string | null,
): RatingQueryResult {
  if (!query.pendingQueryId || msg.requestId !== query.pendingQueryId) {
    return { accepted: false };
  }
  const outcome = ratingActionConfirmed(
    action,
    { requestId: null, questionCardId: msg.questionCardId, value: msg.value },
    visibleQuestionId,
  );
  return {
    accepted: true,
    action: outcome.state,
    confirmedValue: outcome.confirmedValue,
    cleared: outcome.cleared,
  };
}

/** requestId de una valoración. */
export function ratingRequestId(base: string): string {
  return `${RATING_REQUEST_PREFIX}${base}`;
}

export function isRatingRequestId(requestId: string): boolean {
  return requestId.startsWith(RATING_REQUEST_PREFIX);
}

export function idleRatingAction(): RatingActionState {
  return { status: 'idle', requestId: null, questionCardId: null, error: null };
}

function outcome(
  state: RatingActionState,
  extra: Partial<Omit<RatingOutcome, 'state'>> = {},
): RatingOutcome {
  return {
    state,
    confirmedValue: null,
    cleared: false,
    query: false,
    error: null,
    ...extra,
  };
}

/**
 * Intenta enviar: exige conexión y que `send` lo acepte. Si no, conserva el
 * estado actual sin abrir una espera falsa.
 */
export function attemptRatingAction(
  state: RatingActionState,
  questionCardId: string | null,
  requestId: string,
  connected: boolean,
  send: () => boolean,
): { state: RatingActionState; sent: boolean } {
  if (!connected || !send()) return { state, sent: false };
  return {
    state: ratingActionSent(state, questionCardId, requestId).state,
    sent: true,
  };
}

/** Envío aceptado localmente: abre la espera para esa pregunta. */
export function ratingActionSent(
  state: RatingActionState,
  questionCardId: string | null,
  requestId: string,
): RatingOutcome {
  // Un intento de otra pregunta no se hereda.
  const base =
    state.questionCardId === questionCardId ? state : idleRatingAction();
  return outcome({
    ...base,
    status: 'sending',
    requestId,
    questionCardId,
    error: null,
  });
}

/** Timeout del intento vigente. */
export function ratingActionExpired(
  state: RatingActionState,
  requestId: string,
): RatingOutcome {
  if (state.requestId !== requestId || state.status !== 'sending') {
    return outcome(state);
  }
  return outcome({ ...state, status: 'unknown' });
}

/** Caída de conexión: lo pendiente queda sin confirmar. */
export function ratingActionDisconnected(
  state: RatingActionState,
): RatingOutcome {
  if (state.status !== 'sending') return outcome(state);
  return outcome({ ...state, status: 'unknown' });
}

/**
 * Respuesta del servidor sobre la valoración visible.
 *
 * - ACK con requestId: solo vale si coincide con el intento vigente.
 * - Consulta `my_rating` (sin requestId): reconcilia la pregunta visible.
 *
 * Cualquier respuesta de otra pregunta se ignora.
 */
export function ratingActionConfirmed(
  state: RatingActionState,
  msg: {
    requestId?: string | null;
    questionCardId: string | null;
    value: RatingValue | null;
  },
  visibleQuestionId: string | null,
): RatingOutcome {
  if (!visibleQuestionId || msg.questionCardId !== visibleQuestionId) {
    return outcome(state);
  }
  if (msg.requestId) {
    if (msg.requestId !== state.requestId) return outcome(state);
    // Un ACK de otra pregunta no puede confirmar este intento.
    if (state.questionCardId !== msg.questionCardId) return outcome(state);
    return outcome(
      {
        status: 'confirmed',
        requestId: state.requestId,
        questionCardId: msg.questionCardId,
        error: null,
      },
      { confirmedValue: msg.value },
    );
  }
  // Consulta my_rating: valor presente confirma; ausencia solo limpia si no
  // hay un intento más reciente en vuelo o confirmado.
  if (msg.value) {
    return outcome(
      {
        status: 'confirmed',
        requestId: state.requestId,
        questionCardId: msg.questionCardId,
        error: null,
      },
      { confirmedValue: msg.value },
    );
  }
  if (state.status === 'idle' || state.status === 'unknown') {
    return outcome(
      { ...state, status: 'idle', error: null },
      { cleared: true },
    );
  }
  return outcome(state);
}

export type RatingErrorResult =
  | { kind: 'current'; outcome: RatingOutcome }
  | { kind: 'stale' }
  | { kind: 'foreign' };

/** Error del servidor: solo se muestra si pertenece al intento vigente. */
export function ratingActionError(
  state: RatingActionState,
  requestId: string | null,
  message: string,
): RatingErrorResult {
  if (!requestId) return { kind: 'foreign' };
  if (state.requestId === requestId) {
    if (state.status === 'confirmed') return { kind: 'stale' };
    return {
      kind: 'current',
      outcome: outcome({ ...state, status: 'idle' }, { error: message }),
    };
  }
  if (isRatingRequestId(requestId)) return { kind: 'stale' };
  return { kind: 'foreign' };
}

/** Cambio de pregunta o de contexto: se olvida el intento anterior. */
export function resetRatingAction(
  state: RatingActionState,
  questionCardId: string | null,
): RatingOutcome {
  if (state.questionCardId === questionCardId && state.status === 'idle') {
    return outcome(state);
  }
  return outcome({ ...idleRatingAction(), questionCardId });
}
