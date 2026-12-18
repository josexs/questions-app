/**
 * Cold-start connection helpers.
 *
 * Render Free suspends the backend after inactivity, so the first visit can
 * need ~1 minute before the WebSocket handshake succeeds. These pure helpers
 * keep that orchestration testable without a DOM:
 *
 * - `waitForBackend` retries the WS handshake with backoff inside a bounded
 *   budget. Readiness is ONLY granted by an open WebSocket; the optional
 *   HTTP probe just warms the HTTP path on alternate attempts.
 * - `decideEntryAction` guarantees create/join never fire while offline and
 *   never double-fire on double clicks (room.create is not idempotent).
 */

export type BootPhase = 'connecting' | 'waking' | 'ready' | 'failed';

/** Qué lecturas resincronizar al recuperar transporte (idempotentes). */
export interface ReconnectResync {
  deckInfo: boolean;
  matchState: boolean;
}

/**
 * La resincronización tras reconectar solo relee datos públicos (deck_info en
 * create, match.get_state en partida). Nunca reenvía operaciones no
 * idempotentes (room.create / room.join / match.start / submit / vote).
 */
export function reconnectResync(
  view: string,
  online: boolean,
  hasSession: boolean,
): ReconnectResync {
  return {
    deckInfo: online && view === 'create',
    matchState: online && hasSession && view === 'game',
  };
}

/** Per-attempt WebSocket handshake budget (matches RoomSocket default). */
export const CONNECT_TIMEOUT_MS = 8_000;
/** HTTP /health probe budget: long enough for a waking backend, bounded. */
export const HEALTH_TIMEOUT_MS = 10_000;
/** After this long without a connection, tell the user the backend is waking. */
export const WAKING_AFTER_MS = 6_000;
/** Give up the boot sequence after this long (caller shows a retry). */
export const MAX_WAIT_MS = 90_000;

export const WAKING_MESSAGE =
  'Despertando el servidor… Puede tardar hasta un minuto la primera vez.';
export const OFFLINE_ACTION_MESSAGE =
  'Aún estamos conectando con el servidor. Espera a que desaparezca este aviso e inténtalo de nuevo.';
export const FAILED_MESSAGE =
  'No se pudo contactar con el servidor tras varios intentos. Comprueba tu conexión y pulsa Reintentar.';

/** Error de UI que solo significa "no había transporte al pulsar una acción".
 * Se limpia automáticamente al recuperar conexión; nunca se aplica a errores
 * de dominio ni a fallos de una operación ya enviada. */
export function isRecoverableOfflineError(message: string | null | undefined): boolean {
  return message === OFFLINE_ACTION_MESSAGE;
}

/** Promueve el boot a ready cuando el socket confirma conexión; conserva
 * 'ready' ante desconexiones posteriores (el banner de reconexión lo lleva
 * `connected`). */
export function reconcileBootPhaseOnStatus(
  current: BootPhase,
  online: boolean,
): BootPhase {
  if (online) return current === 'ready' ? 'ready' : 'ready';
  return current;
}

export class BackendUnreachableError extends Error {
  constructor() {
    super('backend unreachable after retries');
    this.name = 'BackendUnreachableError';
  }
}

/** 'connecting' until WAKING_AFTER_MS elapse, then 'waking'. */
export function phaseForElapsed(elapsedMs: number): 'connecting' | 'waking' {
  return elapsedMs >= WAKING_AFTER_MS ? 'waking' : 'connecting';
}

export type EntryDecision =
  | { ok: true }
  | { ok: false; silent: false; message: string }
  | { ok: false; silent: true };

/**
 * Single gate for create/join clicks.
 * - offline → visible message, nothing is sent (send() would drop it silently);
 * - busy (a request is already in flight) → silent ignore, no double room.
 */
export function decideEntryAction(connected: boolean, busy: boolean): EntryDecision {
  if (!connected) return { ok: false, silent: false, message: OFFLINE_ACTION_MESSAGE };
  if (busy) return { ok: false, silent: true };
  return { ok: true };
}

export type GameResumeAction = 'skip' | 'wait' | 'restore' | 'connect';

/**
 * Decide qué debe hacer el juego al reanudar tras volver del Content Studio
 * (o en la entrada normal).
 *
 * - `skip`: se sigue en administración. El Studio es HTTP-only, así que no se
 *   abre WebSocket ni se restaura sesión que pueda cambiar la vista.
 * - `wait`: ya hay una orquestación de arranque en curso; no duplicarla.
 * - `restore`: el transporte ya está abierto; solo falta re-vincular sesión.
 * - `connect`: no hay transporte; hay que ejecutar ensureSocket().
 *
 * Nunca decide reenviar acciones no idempotentes: solo transporte/restauración.
 */
export function decideGameResume(opts: {
  view: string;
  socketConnected: boolean;
  resuming: boolean;
}): GameResumeAction {
  if (opts.view === 'admin') return 'skip';
  if (opts.socketConnected) return 'restore';
  if (opts.resuming) return 'wait';
  return 'connect';
}

export interface WaitForBackendDeps {
  connect: () => Promise<void>;
  probeHttp?: () => Promise<unknown>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onPhase?: (phase: 'connecting' | 'waking') => void;
  maxWaitMs?: number;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000];

/**
 * Resolve when the WebSocket handshake succeeds; throw
 * BackendUnreachableError when the budget is exhausted. No keepalive, no
 * polling once ready: callers reconnect through the socket's own handler.
 */
export async function waitForBackend(deps: WaitForBackendDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS;
  const start = now();
  let attempt = 0;
  let wakingNotified = false;
  for (;;) {
    attempt += 1;
    try {
      await deps.connect();
      return;
    } catch {
      // Fall through to a bounded retry. Non-idempotent entry actions are
      // never retried here: only the transport handshake is.
    }
    let elapsed = now() - start;
    if (elapsed >= maxWaitMs) throw new BackendUnreachableError();
    if (!wakingNotified && elapsed >= WAKING_AFTER_MS) {
      wakingNotified = true;
      deps.onPhase?.('waking');
    }
    // Supplementary HTTP probe on alternate attempts only: cheap, bounded by
    // the same budget, and never a readiness signal by itself.
    if (deps.probeHttp && attempt % 2 === 0) {
      try {
        await deps.probeHttp();
      } catch {
        // Readiness still requires the WebSocket handshake above.
      }
    }
    elapsed = now() - start;
    const remaining = maxWaitMs - elapsed;
    if (remaining <= 0) throw new BackendUnreachableError();
    const step = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)] ?? 8000;
    await sleep(Math.min(step, remaining));
  }
}
