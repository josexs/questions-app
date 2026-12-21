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
