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

import { OFFLINE_ACTION_MESSAGE } from './connection.js';

export const JOIN_TIMEOUT_MS = 10_000;

export const JOIN_TIMEOUT_MESSAGE =
  'No se pudo contactar con la sala. Comprueba tu conexión e inténtalo de nuevo.';

export const STALE_RESTORE_NOTICE =
  'Tu sesión anterior ya no es válida. Crea una sala o únete con un código.';

/**
 * Aviso específico para una restauración rechazada: el usuario debe saber si
 * la sala desapareció, si la sesión caducó o si ya no es válida.
 */
export function staleRestoreNotice(code: unknown): string {
  switch (code) {
    case 'ROOM_NOT_FOUND':
      return 'La sala guardada ya no existe. Crea una sala o únete con un código.';
    case 'SESSION_EXPIRED':
      return 'Tu sesión guardada ha expirado. Crea una sala o únete con un código.';
    case 'INVALID_SESSION':
      return 'Tu sesión guardada ya no es válida. Crea una sala o únete con un código.';
    default:
      return STALE_RESTORE_NOTICE;
  }
}

export type RetryRestoreAction = 'none' | 'offer' | 'restore';

/**
 * Decisión al recuperar transporte y pulsar «Reintentar»:
 * - `restore` solo si el usuario ya autorizó una restauración antes;
 * - `offer` si nunca la autorizó (no se envía `room.reconnect` sin consentimiento);
 * - `none` si no hay sesión guardada, está desvinculada, hay una entrada en
 *   curso o el transporte sigue caído.
 */
export function retryRestoreAction(opts: {
  connected: boolean;
  detached: boolean;
  authorized: boolean;
  pendingEntry: boolean;
  hasSavedSession: boolean;
}): RetryRestoreAction {
  if (!opts.connected || opts.detached || opts.pendingEntry || !opts.hasSavedSession) {
    return 'none';
  }
  return opts.authorized ? 'restore' : 'offer';
}

/**
 * Marca por pestaña (sessionStorage) para no volver a ofrecer/restaurar la
 * sesión guardada tras elegir «entrar como otro». No borra la sesión de otras
 * pestañas: solo afecta a esta.
 */
export const RESTORE_DETACHED_KEY = 'party.detached';

export function isRestoreDetached(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage.getItem(RESTORE_DETACHED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setRestoreDetached(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  detached: boolean,
): void {
  try {
    if (detached) storage.setItem(RESTORE_DETACHED_KEY, '1');
    else storage.removeItem(RESTORE_DETACHED_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
}

/** Aviso de sesión guardada que apunta a una partida ya terminada o expirada. */
export const MATCH_FINISHED_NOTICE =
  'Tu partida anterior ya terminó. Crea una sala nueva o únete con un código.';

/**
 * El aviso de partida terminada pertenece a la zona de juego: en Content Studio
 * (HTTP, sin mesa activa) no aporta y confunde. No afecta a los avisos propios
 * del panel, que viven en su propio estado.
 */
export function canShowMatchNotice(view: string): boolean {
  return view !== 'admin';
}

/** Al entrar en Admin se retira ese aviso concreto; cualquier otro se conserva. */
export function noticeAfterEnteringAdmin(notice: string | null): string | null {
  return notice === MATCH_FINISHED_NOTICE ? null : notice;
}

/**
 * Resultado de una restauración que apunta a una sala terminada o expirada.
 *
 * Captura la vista ANTES de tocarla: si el usuario está en Content Studio no se
 * le saca del panel ni se le muestra el aviso de partida terminada (y los
 * avisos propios del Admin se conservan). La limpieza de la sesión obsoleta la
 * hace siempre el llamador (App.vue), en ambos casos.
 */
export function deadRoomEntryOutcome(opts: {
  view: string;
  notice: string | null;
  /** Aviso a mostrar cuando la sala está muerta (por defecto, partida terminada). */
  noticeText?: string;
}): { view: 'admin' | 'home'; notice: string | null } {
  if (!canShowMatchNotice(opts.view)) return { view: 'admin', notice: opts.notice };
  return { view: 'home', notice: opts.noticeText ?? MATCH_FINISHED_NOTICE };
}

/** Aviso neutro cuando la sala expiró (sin actividad o sin jugadores). */
export const ROOM_EXPIRED_NOTICE =
  'La sala ha expirado. Crea una sala nueva o únete con un código.';

export type TerminalRoomAction = 'ignore' | 'keep-match' | 'notice-and-home';

/**
 * Reacción a un `room.state` con estado terminal (`expired`/`finished`).
 *
 * - `ignore`: no es la sala de la sesión actual (broadcast obsoleto) o el
 *   estado no es terminal; no se toca nada.
 * - `keep-match`: hay una partida en pantalla (vista de juego con snapshot):
 *   la sala terminada NO debe sacar al usuario, porque la pantalla final y la
 *   revancha viven ahí. Importante: el servidor difunde `room.state` ANTES que
 *   `match.state`, así que en ese instante el match aún figura `in_progress`;
 *   decidir solo con `match.finished` sacaría al usuario de la pantalla final.
 * - `notice-and-home`: el lobby (o una vista sin partida) muestra una sala
 *   que ya no admite nada: aviso neutro y limpieza.
 */
export function terminalRoomAction(opts: {
  view: string;
  roomStatus: string;
  matchStatus: string | null;
  currentRoomCode: string | null;
  incomingRoomCode: string;
}): TerminalRoomAction {
  if (!opts.currentRoomCode || opts.incomingRoomCode !== opts.currentRoomCode) return 'ignore';
  if (opts.roomStatus !== 'expired' && opts.roomStatus !== 'finished') return 'ignore';
  // La sala terminada llega antes que el match terminado: con una partida en
  // pantalla se conserva la vista (resultados + revancha) y se deja que el
  // siguiente match.state actualice. `expired` sí limpia siempre.
  if (opts.roomStatus === 'finished' && opts.view === 'game' && opts.matchStatus !== null) {
    return 'keep-match';
  }
  return 'notice-and-home';
}

/**
 * Ventana máxima para que el transporte permita el primer envío de una
 * restauración. Un timeout en esta fase significa "el servidor aún no está
 * disponible", nunca "la sesión es inválida": la sesión se conserva para
 * reintentar. Solo una respuesta explícita del servidor (restore-stale /
 * SESSION_EXPIVED / INVALID_SESSION) la descarta.
 */
export const RESTORE_TRANSPORT_WAIT_MS = 120_000;

export interface PendingRestore {
  requestId: string;
  startedAtMs: number;
  /** Instante del primer envío efectivo; null si el transporte aún no lo permitió. */
  sentAtMs: number | null;
}

export function createPendingRestore(requestId: string, nowMs: number): PendingRestore {
  return { requestId, startedAtMs: nowMs, sentAtMs: null };
}

export function markRestoreSent(r: PendingRestore, nowMs: number): void {
  r.sentAtMs = nowMs;
}

/**
 * Límite de espera del intento: corto tras un envío efectivo (el servidor
 * debe responder), amplio mientras el transporte aún no permitió enviar
 * (cold start de Render en curso).
 */
export function restoreDeadlineMs(r: PendingRestore): number {
  if (r.sentAtMs !== null) return r.sentAtMs + JOIN_TIMEOUT_MS;
  return r.startedAtMs + RESTORE_TRANSPORT_WAIT_MS;
}

export function isRestoreExpired(r: PendingRestore, nowMs: number): boolean {
  return nowMs >= restoreDeadlineMs(r);
}

/**
 * Solo se reenvía al recuperar transporte si el intento nunca llegó a
 * enviarse. El reenvío conserva el mismo requestId del intento lógico.
 */
export function shouldResendRestore(opts: {
  resendArmed: boolean;
  restoring: boolean;
  requestId: string | null;
  hasSession: boolean;
  connected: boolean;
}): boolean {
  return (
    opts.resendArmed &&
    opts.restoring &&
    opts.requestId !== null &&
    opts.hasSession &&
    opts.connected
  );
}

/**
 * Respuesta tardía de un intento de restauración anterior: no debe
 * sobrescribir el intento vigente. Sin requestId no se puede atribuir,
 * así que no se considera tardía.
 */
export function isLateRestoreResponse(
  activeRequestId: string | null,
  incomingRequestId: unknown,
): boolean {
  if (!activeRequestId || typeof incomingRequestId !== 'string') return false;
  return incomingRequestId !== activeRequestId;
}

/** Restore errors that mean "the saved session is dead": clean up quietly. */
const STALE_RESTORE_CODES = new Set(['INVALID_SESSION', 'SESSION_EXPIRED', 'ROOM_NOT_FOUND']);export function isStaleRestoreCode(code: unknown): boolean {
  return typeof code === 'string' && STALE_RESTORE_CODES.has(code);
}

/** Códigos que pueden dejar la sesión inservible y justifican su limpieza. */
export function isSessionCleanupCode(code: string | null | undefined): boolean {
  return code === 'SESSION_EXPIRED' || code === 'INVALID_SESSION';
}

/**
 * ¿El error pertenece a una petición antigua ya resuelta o sustituida?
 *
 * Evita que una respuesta tardía (rebind/restore/join previos) borre una
 * sesión válida: solo se limpia la sesión ante errores de la petición vigente.
 * Sin ningún `pending` activo no se puede demostrar que sea tardío (p. ej.
 * comandos de partida) y se mantiene el comportamiento anterior.
 */
export function isLateSessionError(opts: {
  requestId: string | null;
  ignored: ReadonlySet<string>;
  consumed: ReadonlySet<string>;
  pendingRestoreRequestId: string | null;
  pendingRebindRequestId: string | null;
  pendingJoinRequestId: string | null;
  pendingCreateRequestId: string | null;
}): boolean {
  const { requestId } = opts;
  if (!requestId) return false;
  if (opts.ignored.has(requestId) || opts.consumed.has(requestId)) return true;
  const active = [
    opts.pendingRestoreRequestId,
    opts.pendingRebindRequestId,
    opts.pendingJoinRequestId,
    opts.pendingCreateRequestId,
  ].filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (active.length === 0) return false;
  return !active.includes(requestId);
}

/**
 * Atribución de respuestas a la sesión que originó cada petición.
 *
 * Cada sesión confirmada tiene una generación propia. Al enviar un comando con
 * credenciales se registra su requestId con la generación vigente; si la sesión
 * cambia (entrada nueva, abandono, limpieza) la generación avanza y las
 * peticiones anteriores dejan de ser atribuibles a la sesión actual. Así una
 * respuesta tardía de la sesión A nunca puede limpiar ni alterar la sesión B.
 *
 * El registro es FIFO y acotado: es una salvaguarda de atribución, no un
 * historial; una petición desalojada se trata como no demostrablemente tardía
 * (comportamiento conservador: se mantiene el flujo existente).
 */
export interface SessionRequestLog {
  generation: number;
  sent: Map<string, number>;
}

export const SESSION_REQUEST_LOG_LIMIT = 200;

export function createSessionRequestLog(): SessionRequestLog {
  return { generation: 0, sent: new Map() };
}

/** La sesión confirmada cambia (nueva, sustituida o cerrada). */
export function rotateSessionGeneration(log: SessionRequestLog): void {
  log.generation += 1;
}

/** Registra una petición con credenciales bajo la generación vigente. */
export function trackSessionRequest(log: SessionRequestLog, requestId: string): void {
  log.sent.delete(requestId);
  log.sent.set(requestId, log.generation);
  if (log.sent.size > SESSION_REQUEST_LOG_LIMIT) {
    const oldest = log.sent.keys().next().value;
    if (oldest !== undefined) log.sent.delete(oldest);
  }
}

/**
 * Atribución de una petición a la sesión vigente:
 * - `current`: se envió con la sesión actual (su error es actual).
 * - `superseded`: se envió con una sesión anterior (su respuesta es tardía).
 * - `unknown`: sin requestId o sin registro (p. ej. rechazo de protocolo);
 *   se delega en la atribución del flujo de entrada.
 */
export type SessionRequestAttribution = 'current' | 'superseded' | 'unknown';

export function attributeSessionRequest(
  log: SessionRequestLog,
  requestId: string | null | undefined,
): SessionRequestAttribution {
  if (!requestId) return 'unknown';
  const generation = log.sent.get(requestId);
  if (generation === undefined) return 'unknown';
  return generation === log.generation ? 'current' : 'superseded';
}

export type ErrorResponseDecision = 'ignore' | 'handle';

/**
 * Decisión única para una respuesta de error ANTES de tocar estado visible
 * (`error`, `loading`, `actionLoading`, `room`, `match`, `me`).
 *
 * - `ignore`: la respuesta es tardía; no debe alterar nada.
 * - `handle`: sigue el flujo existente (restauración, entrada, sesión...).
 *
 * Reglas:
 * 1. Petición `superseded` (enviada con una sesión anterior): se ignora.
 * 2. Error de limpieza de sesión sin atribución positiva (`unknown`) que el
 *    flujo de entrada demuestra tardío: se ignora.
 * 3. Petición `current`: se procesa; un `INVALID_SESSION`/`SESSION_EXPIRED`
 *    de la sesión vigente todavía puede limpiarla.
 * 4. Códigos que no son de limpieza de sesión: sin cambios.
 */
export function decideErrorResponse(opts: {
  log: SessionRequestLog;
  requestId: string | null;
  code: string | null;
  ignored: ReadonlySet<string>;
  consumed: ReadonlySet<string>;
  pendingRestoreRequestId: string | null;
  pendingRebindRequestId: string | null;
  pendingJoinRequestId: string | null;
  pendingCreateRequestId: string | null;
}): ErrorResponseDecision {
  // Un requestId ya ignorado (cancelado/sustituido) o consumado (su éxito ya
  // se aplicó) no puede volver a decidir nada, aunque sea de esta generación.
  if (opts.requestId && (opts.ignored.has(opts.requestId) || opts.consumed.has(opts.requestId))) {
    return 'ignore';
  }
  const attribution = attributeSessionRequest(opts.log, opts.requestId);
  if (attribution === 'superseded') return 'ignore';
  if (isSessionCleanupCode(opts.code) && attribution !== 'current' && isLateSessionError(opts)) {
    return 'ignore';
  }
  return 'handle';
}

/**
 * ¿El error corresponde a la creación de sala en curso? Con `requestId` se
 * exige coincidencia; sin él (rechazo de protocolo) lo atribuye la vista de
 * creación mientras está cargando y no hay join/restore en curso.
 */
export function isCreateError(opts: {
  requestId: string | null;
  pendingCreateRequestId: string | null;
  pendingJoinRequestId: string | null;
  restoring: boolean;
  view: string;
  loading: boolean;
}): boolean {
  if (opts.requestId) {
    return !!opts.pendingCreateRequestId && opts.requestId === opts.pendingCreateRequestId;
  }
  return opts.view === 'create' && opts.loading && !opts.restoring && !opts.pendingJoinRequestId;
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

/**
 * Enlace de invitación `#/join/CODIGO` (generado por "Copiar código"): extrae
 * el código normalizado o null si el hash no es una invitación. El servidor
 * valida el código al unirse; aquí solo se pre-rellena (el alias lo pone el
 * usuario, así que nunca hay auto-join).
 */
export function parseInviteCodeHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const m = /^#\/join\/([A-Za-z0-9-]{1,16})\/?$/.exec(hash.trim());
  if (!m || !m[1]) return null;
  return m[1].toUpperCase();
}

/**
 * Código de invitación que hay que aplicar ANTES de salir de Content Studio.
 *
 * En administración no hay listener `hashchange`, así que un `#/join/CODE`
 * fijado allí (enlace pegado, atrás del navegador) se perdería si `goHome()`
 * sobrescribe el hash primero. Fuera de administración el listener ya lo
 * capturó al cambiar el hash: no se reaplica para no pisar el código que el
 * usuario esté escribiendo.
 */
export function inviteCodeBeforeLeavingAdmin(
  fromAdmin: boolean,
  hash: string | null | undefined,
): string | null {
  return fromAdmin ? parseInviteCodeHash(hash) : null;
}

/**
 * Errores de transporte ya superados: el aviso de acción bloqueada sin
 * conexión y el timeout de sala/restauración. Se limpian al recuperar
 * transporte; nunca se aplica a errores de dominio ni a fallos de una
 * operación ya enviada.
 */
export function isStaleTransportError(message: string | null | undefined): boolean {
  return message === OFFLINE_ACTION_MESSAGE || message === JOIN_TIMEOUT_MESSAGE;
}

export type EntrySuccessKind = 'ignored' | 'entry' | 'restore' | 'late';

/**
 * Clasifica una respuesta `room.created` / `room.joined` por su `requestId`:
 *
 * - `ignored`: respuesta de un intento cancelado, expirado o ya consumado.
 * - `entry`: confirma el join/create en curso (tiene prioridad sobre restore).
 * - `restore`: confirma el intento vigente de restauración o re-vinculación.
 * - `late`: respuesta tardía de un intento anterior; no debe aplicarse.
 *
 * Sin `requestId` no se puede atribuir: se trata como restore por
 * compatibilidad con el flujo previo.
 */
export function classifyEntrySuccess(opts: {
  incomingRequestId: unknown;
  ignored: ReadonlySet<string>;
  consumed: ReadonlySet<string>;
  pendingJoinRequestId: string | null;
  pendingCreateRequestId: string | null;
  restoring: boolean;
  restoreRequestId: string | null;
  pendingRebindRequestId: string | null;
}): EntrySuccessKind {
  const rid = opts.incomingRequestId;
  if (typeof rid === 'string' && (opts.ignored.has(rid) || opts.consumed.has(rid))) {
    return 'ignored';
  }
  if (
    typeof rid === 'string' &&
    (rid === opts.pendingJoinRequestId || rid === opts.pendingCreateRequestId)
  ) {
    return 'entry';
  }
  const active = opts.restoring ? opts.restoreRequestId : opts.pendingRebindRequestId;
  if (isLateRestoreResponse(active, rid)) return 'late';
  return 'restore';
}

/**
 * Tras un timeout de transporte (la sesión se conserva), el siguiente
 * transporte útil debe relanzar la restauración si sigue habiendo sesión
 * guardada y no hay sesión viva ni intento o entrada en curso.
 */
export function shouldAutoRestartRestore(opts: {
  online: boolean;
  /** Vista actual: en administración nunca se inicia una restauración. */
  view: string;
  hasSavedSession: boolean;
  hasSession: boolean;
  restoring: boolean;
  joinPending: boolean;
  createPending: boolean;
}): boolean {
  return (
    opts.online &&
    opts.view !== 'admin' &&
    opts.hasSavedSession &&
    !opts.hasSession &&
    !opts.restoring &&
    !opts.joinPending &&
    !opts.createPending
  );
}

/**
 * En una re-vinculación de mitad de partida (sesión ya confirmada) el éxito
 * no debe borrar el borrador local ni forzar la vista: solo actualiza datos
 * y resincroniza. En una restauración inicial sí se entra de cero.
 */
export function shouldPreserveDraftOnEntry(hadSession: boolean, restoring: boolean): boolean {
  return hadSession && !restoring;
}
