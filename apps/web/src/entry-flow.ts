/**
 * Entry-flow helpers shared by the web app and its tests.
 *
 * Pure, framework-agnostic logic for two fragile transitions:
 *  - automatic session restore on boot (stale `party.session`), and
 *  - joining a room (the blocking "Entrando..." view).
 *
 * Keeping this logic here (instead of inline in the Vue component) lets
 * `App.vue` stay a thin wiring layer while `node:test` can cover every
 * error code, timeout, cancellation and retry without a DOM.
 */

export const JOIN_TIMEOUT_MS = 10_000;

export const JOIN_TIMEOUT_MESSAGE =
  'No se pudo contactar con la sala. Comprueba tu conexión e inténtalo de nuevo.';

export const STALE_RESTORE_NOTICE =
  'Tu sesión anterior ya no es válida. Crea una sala o únete con un código.';

/** Restore errors that mean "the saved session is dead": clean up quietly. */
const STALE_RESTORE_CODES = new Set(['INVALID_SESSION', 'SESSION_EXPIRED', 'ROOM_NOT_FOUND']);

export function isStaleRestoreCode(code: unknown): boolean {
  return typeof code === 'string' && STALE_RESTORE_CODES.has(code);
}

export type EntryErrorOutcome =
  | { kind: 'ignore-late' }
  | { kind: 'restore-stale' }
  | { kind: 'restore-failed' }
  | { kind: 'join-failed' }
  | { kind: 'generic' };

/**
 * Decide what a `room.error` / `server.error` means for the entry flow.
 *
 * - `ignore-late`: the error answers a join/restore the user already
 *   cancelled or that already timed out. Drop it silently.
 * - `restore-stale`: background restore hit a dead session/room.
 *   Caller must clear state and show the neutral notice (no red banner).
 * - `restore-failed`: background restore failed with any other code.
 *   Caller goes home but keeps the error text.
 * - `join-failed`: the in-flight join failed. Caller must leave the
 *   "Entrando..." view, show the error and let the user retry.
 * - `generic`: unrelated to entry (lobby/game). Existing handling applies.
 */
export function classifyRoomError(opts: {
  restoring: boolean;
  restoreRequestId: string | null;
  pendingJoinRequestId: string | null;
  ignored: ReadonlySet<string>;
  view: string;
  code: string | null;
  requestId: string | null;
}): EntryErrorOutcome {
  const { restoring, restoreRequestId, pendingJoinRequestId, ignored, view, code, requestId } = opts;
  if (requestId && ignored.has(requestId)) return { kind: 'ignore-late' };
  if (restoring && code && isStaleRestoreCode(code)) {
    if (!restoreRequestId || !requestId || requestId === restoreRequestId) return { kind: 'restore-stale' };
  }
  if (restoring && restoreRequestId && requestId && requestId === restoreRequestId) {
    return { kind: 'restore-failed' };
  }
  if (pendingJoinRequestId && requestId && requestId === pendingJoinRequestId) {
    return { kind: 'join-failed' };
  }
  // Fallback for a server that omits `requestId`: any error received while
  // the blocking join view is visible belongs to that join attempt.
  if (view === 'join' && !requestId) return { kind: 'join-failed' };
  return { kind: 'generic' };
}
