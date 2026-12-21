/**
 * Estado de las acciones de anfitrión: iniciar partida y pedir revancha.
 *
 * A diferencia de los envíos de respuesta/voto, el servidor sí responde con un
 * ACK directo (`room.state` con el requestId de la operación) y además cambia
 * el estado autoritativo de la sala a `in_progress`. Ambos son válidos para
 * confirmar; el envío local nunca lo es.
 *
 * El requestId lleva un namespace propio (`host:`) para reconocer respuestas
 * tardías de intentos anteriores aunque ya no estén en memoria.
 */

export type HostActionKind = 'start' | 'rematch';
export type HostActionStatus = 'idle' | 'sending' | 'unknown' | 'confirmed';

export interface HostActionState {
  status: HostActionStatus;
  requestId: string | null;
  kind: HostActionKind | null;
  /** Error del servidor pendiente de reconciliar con el estado de la sala. */
  error: string | null;
}

export interface HostOutcome {
  state: HostActionState;
  /** Hay que pedir `match.get_state` para reconciliar. */
  refresh: boolean;
  error: string | null;
}

export const HOST_REQUEST_PREFIX = 'host:';

/** requestId de una acción de anfitrión. */
export function hostRequestId(base: string): string {
  return `${HOST_REQUEST_PREFIX}${base}`;
}

export function isHostRequestId(requestId: string): boolean {
  return requestId.startsWith(HOST_REQUEST_PREFIX);
}

export function idleHostAction(): HostActionState {
  return { status: 'idle', requestId: null, kind: null, error: null };
}

/**
 * Intenta enviar: exige conexión y que `send` lo acepte. No confirma nada;
 * si no se puede enviar conserva el estado actual.
 */
export function attemptHostAction(
  state: HostActionState,
  kind: HostActionKind,
  requestId: string,
  connected: boolean,
  send: () => boolean,
): { state: HostActionState; sent: boolean } {
  if (!connected || !send()) return { state, sent: false };
  return { state: hostActionSent(state, kind, requestId).state, sent: true };
}

/** Envío aceptado localmente: abre la espera. No confirma nada. */
export function hostActionSent(
  state: HostActionState,
  kind: HostActionKind,
  requestId: string,
): HostOutcome {
  return {
    state: { status: 'sending', requestId, kind, error: null },
    refresh: false,
    error: null,
  };
}

/** Timeout de interfaz del intento vigente. */
export function hostActionExpired(
  state: HostActionState,
  requestId: string,
): HostOutcome {
  if (state.requestId !== requestId || state.status !== 'sending') {
    return { state, refresh: false, error: null };
  }
  return {
    state: { ...state, status: 'unknown' },
    refresh: false,
    error: null,
  };
}

/** Caída de conexión: lo pendiente queda sin confirmar. */
export function hostActionDisconnected(state: HostActionState): HostOutcome {
  if (state.status !== 'sending') return { state, refresh: false, error: null };
  return {
    state: { ...state, status: 'unknown' },
    refresh: false,
    error: null,
  };
}

/**
 * Estado autoritativo recibido (ACK directo o broadcast de sala/partida).
 *
 * Solo confirma si el ACK corresponde al intento vigente o si la sala/partida
 * está realmente en curso, que es el efecto de la operación.
 */
export function hostActionStateReceived(
  state: HostActionState,
  opts: {
    requestId?: string | null;
    roomStatus?: string | null;
    matchStatus?: string | null;
  },
): HostOutcome {
  if (state.status === 'idle' || state.status === 'confirmed') {
    return { state, refresh: false, error: null };
  }
  const ackMatches = !!state.requestId && opts.requestId === state.requestId;
  const inProgress =
    opts.roomStatus === 'in_progress' || opts.matchStatus === 'in_progress';
  if (ackMatches || inProgress) {
    return {
      state: {
        status: 'confirmed',
        requestId: state.requestId,
        kind: state.kind,
        error: null,
      },
      refresh: false,
      error: null,
    };
  }
  return { state, refresh: false, error: null };
}

export type HostErrorResult =
  | { kind: 'current'; outcome: HostOutcome }
  | { kind: 'stale' }
  | { kind: 'foreign' };

/**
 * Error del servidor para una acción de anfitrión.
 *
 * Si la sala ya está en curso, el error es de un intento anterior cuyo efecto
 * sí ocurrió: se confirma. Si no, se muestra el error y se vuelve a idle. Un
 * error de un intento antiguo se descarta.
 */
export function hostActionError(
  state: HostActionState,
  requestId: string | null,
  message: string,
  roomStatus: string | null,
): HostErrorResult {
  if (!requestId) return { kind: 'foreign' };
  if (state.requestId === requestId) {
    if (state.status === 'confirmed') return { kind: 'stale' };
    if (roomStatus === 'in_progress') {
      return {
        kind: 'current',
        outcome: {
          state: {
            status: 'confirmed',
            requestId: state.requestId,
            kind: state.kind,
            error: null,
          },
          refresh: false,
          error: null,
        },
      };
    }
    return {
      kind: 'current',
      outcome: {
        state: idleHostAction(),
        refresh: false,
        error: message,
      },
    };
  }
  if (isHostRequestId(requestId)) return { kind: 'stale' };
  return { kind: 'foreign' };
}

/** Salida de sala o cambio de contexto: no quedan callbacks válidos. */
export function resetHostAction(): HostOutcome {
  return { state: idleHostAction(), refresh: false, error: null };
}
