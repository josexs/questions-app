/**
 * Estado de una operación de envío (respuesta o voto) en la UI.
 *
 * El cliente no puede correlacionar éxitos por protocolo: el servidor no
 * devuelve el requestId en `match.state`. Por eso la confirmación se deriva
 * del estado autoritativo (submittedPlayerIds / votedPlayerIds) y el
 * requestId local sirve para que temporizadores o respuestas de un intento
 * anterior nunca modifiquen uno posterior.
 *
 * - `idle`: no hay operación pendiente.
 * - `sending`: enviada localmente, pendiente de confirmación.
 * - `unknown`: no se ha podido confirmar el resultado (timeout, caída o
 *   error sin verificación). La operación del servidor NO se cancela.
 * - `confirmed`: el estado del servidor confirma que está registrada.
 */
export type ActionStatus = 'idle' | 'sending' | 'unknown' | 'confirmed';

export interface ActionState {
  status: ActionStatus;
  requestId: string | null;
}

export function idleAction(): ActionState {
  return { status: 'idle', requestId: null };
}

export function beginAction(requestId: string): ActionState {
  return { status: 'sending', requestId };
}

/** Hay un envío sin veredicto definitivo (en curso o sin confirmar). */
export function isActionPending(state: ActionState): boolean {
  return state.status === 'sending' || state.status === 'unknown';
}

/**
 * Intenta iniciar un envío: exige conexión y que `send` lo acepte.
 *
 * No interpreta el envío local como confirmación del servidor; solo abre la
 * espera. Si no se puede enviar conserva el estado actual (p. ej. un
 * `unknown` previo) para no borrar información útil.
 */
export function attemptAction(
  current: ActionState,
  requestId: string,
  connected: boolean,
  send: () => boolean,
): { state: ActionState; sent: boolean } {
  if (!connected || !send()) return { state: current, sent: false };
  return { state: beginAction(requestId), sent: true };
}

/**
 * El intento `requestId` alcanzó su límite de espera sin confirmación.
 * Solo actúa si sigue siendo el intento vigente y aún está en `sending`.
 */
export function markActionUnknown(
  state: ActionState,
  requestId: string,
): ActionState {
  if (state.requestId !== requestId || state.status !== 'sending') return state;
  return { status: 'unknown', requestId };
}

/** Caída de conexión: lo que estaba en vuelo queda sin confirmación. */
export function markActionDisconnected(state: ActionState): ActionState {
  if (state.status !== 'sending') return state;
  return { status: 'unknown', requestId: state.requestId };
}

/**
 * Confirmación desde el estado del servidor. Solo resuelve una operación
 * pendiente: un broadcast no inventa un envío que no existió.
 */
export function confirmAction(state: ActionState): ActionState {
  if (!isActionPending(state)) return state;
  return { status: 'confirmed', requestId: state.requestId };
}

/**
 * Veredicto negativo para el intento `requestId`: vuelve a `idle`.
 * Un veredicto de otro intento no toca el actual.
 */
export function failAction(
  state: ActionState,
  requestId: string | null,
): ActionState {
  if (requestId === null || state.requestId !== requestId) return state;
  return idleAction();
}

// --- Estado conjunto de los dos envíos de la partida -----------------------

export type SubmissionKind = 'answer' | 'vote';

export interface SubmissionState {
  answer: ActionState;
  vote: ActionState;
  /** Error del servidor pendiente de reconciliar con el estado real. */
  answerError: string | null;
  voteError: string | null;
  /**
   * requestIds de intentos ya sustituidos o cerrados (cambio de ronda, salida).
   * Un error tardío de estos intentos se descarta sin tocar la UI actual.
   * Acotado a `MAX_SUPERSEDED` para no crecer indefinidamente.
   */
  superseded: string[];
}

/** Máximo de intentos anteriores recordados. */
export const MAX_SUPERSEDED = 20;

/**
 * Prefijo exclusivo de los requestId de respuesta y voto.
 *
 * El resto de operaciones usa UUID sin prefijo, así que un id con este
 * namespace solo puede pertenecer a un envío de esta funcionalidad. Permite
 * reconocer un error tardío aunque su id ya haya salido del registro acotado.
 * El protocolo no impone formato al requestId: se devuelve tal cual.
 */
export const SUBMISSION_REQUEST_PREFIX = 'submission:';

/** requestId de un envío: namespace propio + id único del intento. */
export function submissionRequestId(base: string): string {
  return `${SUBMISSION_REQUEST_PREFIX}${base}`;
}

/** ¿El requestId pertenece a un envío de respuesta/voto? */
export function isSubmissionRequestId(requestId: string): boolean {
  return requestId.startsWith(SUBMISSION_REQUEST_PREFIX);
}

/** Resultado de una transición: nuevo estado y efectos para la UI. */
export interface SubmissionOutcome {
  state: SubmissionState;
  /** Hay que pedir `match.get_state` para resolver un resultado dudoso. */
  refresh: boolean;
  error: string | null;
}

export function idleSubmissions(): SubmissionState {
  return {
    answer: idleAction(),
    vote: idleAction(),
    answerError: null,
    voteError: null,
    superseded: [],
  };
}

/** Añade ids al registro acotado, sin duplicados y descartando los más viejos. */
function rememberSuperseded(
  superseded: readonly string[],
  ids: Array<string | null>,
): string[] {
  const next = [...superseded];
  for (const id of ids) {
    if (!id || next.includes(id)) continue;
    next.push(id);
  }
  return next.length > MAX_SUPERSEDED ? next.slice(-MAX_SUPERSEDED) : next;
}

function withAction(
  state: SubmissionState,
  kind: SubmissionKind,
  action: ActionState,
): SubmissionState {
  return kind === 'answer'
    ? { ...state, answer: action, answerError: null }
    : { ...state, vote: action, voteError: null };
}

/** Envío aceptado localmente: abre la espera del intento. */
export function submissionSent(
  state: SubmissionState,
  kind: SubmissionKind,
  requestId: string,
): SubmissionOutcome {
  return {
    state: {
      ...withAction(state, kind, beginAction(requestId)),
      // El intento anterior ya no puede contaminar el actual.
      superseded: rememberSuperseded(state.superseded, [state[kind].requestId]),
    },
    refresh: false,
    error: null,
  };
}

/** Timeout de interfaz: solo afecta al intento vigente. */
export function submissionExpired(
  state: SubmissionState,
  kind: SubmissionKind,
  requestId: string,
): SubmissionOutcome {
  const current = state[kind];
  const next = markActionUnknown(current, requestId);
  return {
    state: next === current ? state : { ...state, [kind]: next },
    refresh: false,
    error: null,
  };
}

/** Caída de conexión: lo pendiente queda sin confirmar y no se reenvía. */
export function submissionDisconnected(
  state: SubmissionState,
): SubmissionOutcome {
  return {
    state: {
      ...state,
      answer: markActionDisconnected(state.answer),
      vote: markActionDisconnected(state.vote),
    },
    refresh: false,
    error: null,
  };
}

/**
 * Clasificación de un error del servidor respecto a los envíos:
 * - `current`: pertenece al intento vigente y se reconcilia con el estado.
 * - `stale`: pertenece a un intento anterior o ya cerrado; se descarta.
 * - `foreign`: no es de esta funcionalidad; lo trata el manejador general.
 */
export type SubmissionErrorResult =
  | { kind: 'current'; outcome: SubmissionOutcome }
  | { kind: 'stale' }
  | { kind: 'foreign' };

/**
 * Error del servidor para un intento: no se muestra todavía.
 *
 * El servidor puede rechazar por duplicado algo que ya está registrado; solo
 * el estado autoritativo lo distingue. Se marca `unknown` y se pide estado.
 * Un error de un intento anterior nunca toca el estado del actual.
 */
export function submissionError(
  state: SubmissionState,
  requestId: string,
  message: string,
): SubmissionErrorResult {
  if (state.answer.requestId === requestId) {
    if (state.answer.status === 'confirmed') return { kind: 'stale' };
    return {
      kind: 'current',
      outcome: {
        state: {
          ...state,
          answer: markActionUnknown(state.answer, requestId),
          answerError: message,
        },
        refresh: true,
        error: null,
      },
    };
  }
  if (state.vote.requestId === requestId) {
    if (state.vote.status === 'confirmed') return { kind: 'stale' };
    return {
      kind: 'current',
      outcome: {
        state: {
          ...state,
          vote: markActionUnknown(state.vote, requestId),
          voteError: message,
        },
        refresh: true,
        error: null,
      },
    };
  }
  if (state.superseded.includes(requestId)) return { kind: 'stale' };
  // Fuera del registro acotado, el namespace sigue identificándolo como un
  // envío nuestro: se descarta, nunca se confunde con una operación ajena.
  if (isSubmissionRequestId(requestId)) return { kind: 'stale' };
  return { kind: 'foreign' };
}

/**
 * Llega el estado autoritativo: confirma lo registrado, muestra el error de lo
 * que no quedó registrado y deja de mostrar acciones de fases ya cerradas.
 */
export function submissionStateReceived(
  state: SubmissionState,
  opts: {
    submitted: boolean;
    voted: boolean;
    answerPhase: boolean;
    votePhase: boolean;
  },
): SubmissionOutcome {
  let next = state;
  let error: string | null = null;
  if (opts.submitted) {
    next = {
      ...next,
      answer: confirmAction(next.answer),
      answerError: null,
    };
  }
  if (opts.voted) {
    next = { ...next, vote: confirmAction(next.vote), voteError: null };
  }
  if (next.answerError && next.answer.status === 'unknown') {
    error = next.answerError;
    next = {
      ...next,
      answer: failAction(next.answer, next.answer.requestId),
      answerError: null,
    };
  }
  if (next.voteError && next.vote.status === 'unknown') {
    error = error ?? next.voteError;
    next = {
      ...next,
      vote: failAction(next.vote, next.vote.requestId),
      voteError: null,
    };
  }
  // La fase avanzó: lo que ya no puede confirmarse deja de mostrarse.
  if (!opts.answerPhase && next.answer.status !== 'confirmed') {
    error = error ?? next.answerError;
    next = { ...next, answer: idleAction(), answerError: null };
  }
  if (!opts.votePhase && next.vote.status !== 'confirmed') {
    error = error ?? next.voteError;
    next = { ...next, vote: idleAction(), voteError: null };
  }
  return { state: next, refresh: false, error };
}

/**
 * Nueva ronda o salida de la sala: sin callbacks de intentos anteriores.
 * Los requestIds abiertos se recuerdan para descartar sus respuestas tardías.
 */
export function resetSubmissions(state?: SubmissionState): SubmissionOutcome {
  const superseded = rememberSuperseded(state?.superseded ?? [], [
    state?.answer.requestId ?? null,
    state?.vote.requestId ?? null,
  ]);
  return {
    state: { ...idleSubmissions(), superseded },
    refresh: false,
    error: null,
  };
}

// --- Mensajes de envío (misma forma que el protocolo actual) ---------------

export interface AnswerSubmissionInput {
  requestId: string;
  roomCode: string;
  sessionToken: string;
  selectedAnswerId: string | null;
  freeText: string;
}

/**
 * `match.submit_answer`: la carta seleccionada tiene prioridad; si no hay,
 * se envía el texto libre recortado. El servidor valida formato y contenido.
 */
export function answerSubmissionMessage(input: AnswerSubmissionInput) {
  const base = {
    v: '1.0',
    type: 'match.submit_answer',
    requestId: input.requestId,
  };
  if (input.selectedAnswerId) {
    return {
      ...base,
      payload: {
        roomCode: input.roomCode,
        sessionToken: input.sessionToken,
        kind: 'card' as const,
        cardId: input.selectedAnswerId,
      },
    };
  }
  return {
    ...base,
    payload: {
      roomCode: input.roomCode,
      sessionToken: input.sessionToken,
      kind: 'free_text' as const,
      text: input.freeText.trim(),
    },
  };
}

export function voteSubmissionMessage(input: {
  requestId: string;
  roomCode: string;
  sessionToken: string;
  anonymousAnswerId: string;
}) {
  return {
    v: '1.0',
    type: 'match.cast_vote',
    requestId: input.requestId,
    payload: {
      roomCode: input.roomCode,
      sessionToken: input.sessionToken,
      anonymousAnswerId: input.anonymousAnswerId,
    },
  };
}

// --- Temporizadores con identidad de intento -------------------------------

export interface SubmissionTimers {
  /** Arma el límite de espera del intento; reemplaza cualquier anterior. */
  arm(kind: SubmissionKind, requestId: string): void;
  /** Cancela todos los límites pendientes. */
  clear(): void;
}

/**
 * Temporizadores de interfaz ligados a un requestId. Un callback viejo nunca
 * altera un intento posterior: `onExpire` recibe la identidad y la transición
 * la comprueba.
 */
export function createSubmissionTimers(opts: {
  timeoutMs: number;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  onExpire: (kind: SubmissionKind, requestId: string) => void;
}): SubmissionTimers {
  const pending = new Map<SubmissionKind, number>();
  const clear = () => {
    for (const id of pending.values()) opts.clearTimer(id);
    pending.clear();
  };
  return {
    arm(kind, requestId) {
      const previous = pending.get(kind);
      if (previous !== undefined) opts.clearTimer(previous);
      const id = opts.setTimer(() => {
        pending.delete(kind);
        opts.onExpire(kind, requestId);
      }, opts.timeoutMs);
      pending.set(kind, id);
    },
    clear,
  };
}
