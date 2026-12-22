import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JOIN_TIMEOUT_MESSAGE,
  JOIN_TIMEOUT_MS,
  MATCH_FINISHED_NOTICE,
  ROOM_EXPIRED_NOTICE,
  RESTORE_TRANSPORT_WAIT_MS,
  STALE_RESTORE_NOTICE,
  attributeSessionRequest,
  canShowMatchNotice,
  classifyEntrySuccess,
  classifyRoomError,
  createPendingRestore,
  createSessionRequestLog,
  decideErrorResponse,
  deadRoomEntryOutcome,
  isLateRestoreResponse,
  isRestoreExpired,
  isRestoreDetached,
  staleRestoreNotice,
  setRestoreDetached,
  isStaleRestoreCode,
  isCreateError,
  isLateSessionError,
  isSessionCleanupCode,
  isStaleTransportError,
  inviteCodeBeforeLeavingAdmin,
  markRestoreSent,
  noticeAfterEnteringAdmin,
  restoreDeadlineMs,
  retryRestoreAction,
  parseInviteCodeHash,
  rotateSessionGeneration,
  shouldAutoRestartRestore,
  shouldPreserveDraftOnEntry,
  shouldResendRestore,
  terminalRoomAction,
  trackSessionRequest,
  SESSION_REQUEST_LOG_LIMIT,
} from '../src/entry-flow.js';

const STALE_CODES = ['INVALID_SESSION', 'SESSION_EXPIRED', 'ROOM_NOT_FOUND'];
const JOIN_ERROR_CODES = [
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'ROOM_NOT_AVAILABLE',
  'INVALID_ALIAS',
  'DUPLICATE_ALIAS',
  'INVALID_COMMAND', // incluye el rechazo +18 sin aceptación
];

test('sesión válida: ningún código de sala llena/alias/duplicado se trata como sesión muerta', () => {
  for (const code of ['ROOM_FULL', 'ROOM_NOT_AVAILABLE', 'INVALID_ALIAS', 'DUPLICATE_ALIAS', 'INVALID_COMMAND']) {
    assert.equal(isStaleRestoreCode(code), false, code);
  }
});

test('reintento de transporte: solo restaura si ya hubo consentimiento', () => {
  const base = { connected: true, detached: false, authorized: false, pendingEntry: false, hasSavedSession: true };
  assert.equal(retryRestoreAction(base), 'offer');
  assert.equal(retryRestoreAction({ ...base, authorized: true }), 'restore');
  assert.equal(retryRestoreAction({ ...base, detached: true }), 'none');
  assert.equal(retryRestoreAction({ ...base, pendingEntry: true }), 'none');
  assert.equal(retryRestoreAction({ ...base, connected: false }), 'none');
  assert.equal(retryRestoreAction({ ...base, hasSavedSession: false }), 'none');
});

test('aviso de restauración: distingue sala inexistente, sesión expirada e inválida', () => {
  assert.match(staleRestoreNotice('ROOM_NOT_FOUND'), /sala guardada ya no existe/);
  assert.match(staleRestoreNotice('SESSION_EXPIRED'), /expirado/);
  assert.match(staleRestoreNotice('INVALID_SESSION'), /ya no es válida/);
  assert.equal(staleRestoreNotice('OTRO'), STALE_RESTORE_NOTICE);
});

test('detached por pestaña: se guarda, se lee y se limpia', () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  };
  assert.equal(isRestoreDetached(storage), false);
  setRestoreDetached(storage, true);
  assert.equal(isRestoreDetached(storage), true);
  setRestoreDetached(storage, false);
  assert.equal(isRestoreDetached(storage), false);
});

test('restauración con sesión inválida: los 3 códigos stale activan limpieza silenciosa', () => {
  for (const code of STALE_CODES) {
    const out = classifyRoomError({
      restoring: true,
      restoreRequestId: 'r-1',
      pendingJoinRequestId: null,
      ignored: new Set(),
      view: 'home',
      code,
      requestId: 'r-1',
    });
    assert.equal(out.kind, 'restore-stale', code);
  }
});

test('restauración cuando la sala ya no existe: ROOM_NOT_FOUND también limpia sin banner rojo', () => {
  const out = classifyRoomError({
    restoring: true,
    restoreRequestId: 'r-1',
    pendingJoinRequestId: null,
    ignored: new Set(),
    view: 'home',
    code: 'ROOM_NOT_FOUND',
    requestId: null, // aunque el servidor omita requestId, en restore manda el flag
  });
  assert.equal(out.kind, 'restore-stale');
  assert.ok(STALE_RESTORE_NOTICE.length > 0);
});

test('restauración con otro error conserva el texto pero vuelve al inicio', () => {
  const out = classifyRoomError({
    restoring: true,
    restoreRequestId: 'r-1',
    pendingJoinRequestId: null,
    ignored: new Set(),
    view: 'home',
    code: 'ROOM_NOT_AVAILABLE',
    requestId: 'r-1',
  });
  assert.equal(out.kind, 'restore-failed');
});

test('error de entrada a sala inexistente abandona "Entrando..."', () => {
  const out = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: 'j-1',
    ignored: new Set(),
    view: 'join',
    code: 'ROOM_NOT_FOUND',
    requestId: 'j-1',
  });
  assert.equal(out.kind, 'join-failed');
});

test('sala llena y resto de errores de entrada terminan en estado coherente', () => {
  for (const code of JOIN_ERROR_CODES) {
    const out = classifyRoomError({
      restoring: false,
      restoreRequestId: null,
      pendingJoinRequestId: 'j-1',
      ignored: new Set(),
      view: 'join',
      code,
      requestId: 'j-1',
    });
    assert.equal(out.kind, 'join-failed', code);
  }
});

test('fallback sin requestId: error durante "Entrando..." también sale al inicio', () => {
  // Compatible con el protocolo actual aunque omita requestId en errores.
  const out = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: 'j-1',
    ignored: new Set(),
    view: 'join',
    code: 'ROOM_NOT_FOUND',
    requestId: null,
  });
  assert.equal(out.kind, 'join-failed');
});

test('cancelación seguida de respuesta tardía: se ignora y no altera la UI', () => {
  const ignored = new Set(['j-cancelada']);
  const errLate = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: null,
    ignored,
    view: 'home',
    code: 'ROOM_NOT_FOUND',
    requestId: 'j-cancelada',
  });
  assert.equal(errLate.kind, 'ignore-late');
});

test('timeout: constante razonable y mensaje accionable', () => {
  assert.equal(JOIN_TIMEOUT_MS, 10_000);
  assert.ok(JOIN_TIMEOUT_MESSAGE.includes('inténtalo de nuevo'));
});

test('reintento después de un error: el nuevo intento vuelve a correlacionar', () => {
  const ignored = new Set<string>(['j-1']); // primer intento cancelado/expirado
  const retry = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: 'j-2',
    ignored,
    view: 'join',
    code: 'ROOM_FULL',
    requestId: 'j-2',
  });
  assert.equal(retry.kind, 'join-failed');
  // La respuesta tardía del primer intento sigue ignorándose.
  const late = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: null,
    ignored,
    view: 'home',
    code: 'ROOM_NOT_FOUND',
    requestId: 'j-1',
  });
  assert.equal(late.kind, 'ignore-late');
});

test('protección de sesiones válidas: errores ajenos a la entrada no disparan limpieza', () => {
  const out = classifyRoomError({
    restoring: false,
    restoreRequestId: null,
    pendingJoinRequestId: null,
    ignored: new Set(),
    view: 'lobby',
    code: 'ROOM_NOT_FOUND',
    requestId: 'otra-operacion',
  });
  assert.equal(out.kind, 'generic');
});

test('A3.1 restore sin envío: la ventana es amplia de transporte, no de respuesta', () => {
  const r = createPendingRestore('r-1', 1_000);
  assert.equal(r.sentAtMs, null);
  assert.equal(restoreDeadlineMs(r), 1_000 + RESTORE_TRANSPORT_WAIT_MS);
  assert.ok(RESTORE_TRANSPORT_WAIT_MS > JOIN_TIMEOUT_MS);
  // A los 10 s (ventana de respuesta) aún NO ha expirado: el transporte manda.
  assert.equal(isRestoreExpired(r, 1_000 + JOIN_TIMEOUT_MS), false);
});

test('A3.2 restore con envío efectivo: la ventana es corta de respuesta', () => {
  const r = createPendingRestore('r-1', 1_000);
  markRestoreSent(r, 2_000);
  assert.equal(restoreDeadlineMs(r), 2_000 + JOIN_TIMEOUT_MS);
  assert.equal(isRestoreExpired(r, 2_000 + JOIN_TIMEOUT_MS - 1), false);
  assert.equal(isRestoreExpired(r, 2_000 + JOIN_TIMEOUT_MS), true);
});

test('A2.1 reenvío de restore: solo si nunca se envió, con el mismo requestId', () => {
  const base = {
    resendArmed: true,
    restoring: true,
    requestId: 'r-1' as string | null,
    hasSession: true,
    connected: true,
  };
  assert.equal(shouldResendRestore(base), true);
  // Ya enviado: no reenviar (un solo envío por intento lógico).
  assert.equal(shouldResendRestore({ ...base, resendArmed: false }), false);
  // Sin transporte: no reenviar (se espera al onStatus(true)).
  assert.equal(shouldResendRestore({ ...base, connected: false }), false);
  // Sin restauración en curso o sin sesión: no reenviar.
  assert.equal(shouldResendRestore({ ...base, restoring: false }), false);
  assert.equal(shouldResendRestore({ ...base, requestId: null }), false);
  assert.equal(shouldResendRestore({ ...base, hasSession: false }), false);
});

test('A2.2 respuesta tardía de un intento anterior no vale como vigente', () => {
  assert.equal(isLateRestoreResponse('r-2', 'r-1'), true);
  assert.equal(isLateRestoreResponse('r-2', 'r-2'), false);
  assert.equal(isLateRestoreResponse('r-2', undefined), false);
  assert.equal(isLateRestoreResponse(null, 'r-1'), false);
});

test('A3.3 sesión válida + timeout de transporte: el intento expira sin veredicto, la decisión de conservar es de la app', () => {
  // El helper expone la expiración; App.vue la gestiona SIN limpiar la sesión
  // guardada (conserva localStorage) y con error reintentable, no con aviso
  // de sesión inválida. Solo restore-stale descarta la sesión.
  const r = createPendingRestore('r-1', 0);
  assert.equal(isRestoreExpired(r, RESTORE_TRANSPORT_WAIT_MS), true);
  const stale = classifyRoomError({
    restoring: true,
    restoreRequestId: 'r-1',
    pendingJoinRequestId: null,
    ignored: new Set(),
    view: 'home',
    code: 'SESSION_EXPIRED',
    requestId: 'r-1',
  });
  assert.equal(stale.kind, 'restore-stale');
});

test('H1.1 éxito de join/create prevalece: se clasifica como entry aunque haya restore pendiente', () => {
  const base = {
    ignored: new Set<string>(),
    consumed: new Set<string>(),
    restoring: true,
    restoreRequestId: 'r-1' as string | null,
    pendingRebindRequestId: null as string | null,
  };
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'j-1', pendingJoinRequestId: 'j-1', pendingCreateRequestId: null }),
    'entry',
  );
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'c-1', pendingJoinRequestId: null, pendingCreateRequestId: 'c-1' }),
    'entry',
  );
});

test('H1.2 restore en vuelo no usurpa una entrada: respuesta de restore con join pendiente no es aplicable directa', () => {
  // Con join pendiente, la respuesta del restore debe ceder (la app la descarta).
  // El clasificador la marca como restore (rid vigente), y la guarda de la app
  // (join pendiente) la descarta: aquí se verifica la parte clasificable.
  const out = classifyEntrySuccess({
    incomingRequestId: 'r-1',
    ignored: new Set<string>(),
    consumed: new Set<string>(),
    pendingJoinRequestId: 'j-1',
    pendingCreateRequestId: null,
    restoring: true,
    restoreRequestId: 'r-1',
    pendingRebindRequestId: null,
  });
  assert.equal(out, 'restore');
  // Pero un restore de OTRO intento sí es tardío.
  assert.equal(
    classifyEntrySuccess({
      incomingRequestId: 'r-viejo',
      ignored: new Set<string>(),
      consumed: new Set<string>(),
      pendingJoinRequestId: null,
      pendingCreateRequestId: null,
      restoring: true,
      restoreRequestId: 'r-nuevo',
      pendingRebindRequestId: null,
    }),
    'late',
  );
});

test('H6 respuestas de éxito consumadas o ignoradas no se reprocesan', () => {
  const base = {
    ignored: new Set<string>(),
    consumed: new Set<string>(),
    pendingJoinRequestId: null as string | null,
    pendingCreateRequestId: null as string | null,
    restoring: false,
    restoreRequestId: null as string | null,
    pendingRebindRequestId: null as string | null,
  };
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'r-1', ignored: new Set(['r-1']), consumed: new Set<string>() }),
    'ignored',
  );
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'j-1', ignored: new Set<string>(), consumed: new Set(['j-1']) }),
    'ignored',
  );
  // Rebind vigente sí se acepta; otro rid con rebind pendiente es tardío.
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'rb-1', pendingRebindRequestId: 'rb-1' }),
    'restore',
  );
  assert.equal(
    classifyEntrySuccess({ ...base, incomingRequestId: 'rb-viejo', pendingRebindRequestId: 'rb-nuevo' }),
    'late',
  );
  // Sin requestId y sin entrada pendiente: compatibilidad (restore).
  assert.equal(classifyEntrySuccess({ ...base, incomingRequestId: undefined }), 'restore');
});

test('H2 auto-restart de restore solo cuando hay sesión guardada sin sesión viva ni intentos', () => {
  const base = { online: true, view: 'game', hasSavedSession: true, hasSession: false, restoring: false, joinPending: false, createPending: false };
  assert.equal(shouldAutoRestartRestore(base), true);
  assert.equal(shouldAutoRestartRestore({ ...base, online: false }), false);
  // En Content Studio no se restaura: la conexión no debe cambiar la vista.
  assert.equal(shouldAutoRestartRestore({ ...base, view: 'admin' }), false);
  assert.equal(shouldAutoRestartRestore({ ...base, hasSavedSession: false }), false);
  assert.equal(shouldAutoRestartRestore({ ...base, hasSession: true }), false);
  assert.equal(shouldAutoRestartRestore({ ...base, restoring: true }), false);
  assert.equal(shouldAutoRestartRestore({ ...base, joinPending: true }), false);
  assert.equal(shouldAutoRestartRestore({ ...base, createPending: true }), false);
});

test('H3 rebind conserva borrador; restore inicial no', () => {
  assert.equal(shouldPreserveDraftOnEntry(true, false), true);
  assert.equal(shouldPreserveDraftOnEntry(false, true), false);
  assert.equal(shouldPreserveDraftOnEntry(false, false), false);
  assert.equal(shouldPreserveDraftOnEntry(true, true), false);
});

test('H4 errores de transporte obsoletos se limpian; los de dominio no', () => {
  assert.equal(isStaleTransportError('Aún estamos conectando con el servidor. Espera a que desaparezca este aviso e inténtalo de nuevo.'), true);
  assert.equal(isStaleTransportError(JOIN_TIMEOUT_MESSAGE), true);
  assert.equal(isStaleTransportError('Error de dominio: sala llena'), false);
  assert.equal(isStaleTransportError(null), false);
});

test('invitación: el hash #/join/CODIGO pre-rellena el código normalizado', () => {
  assert.equal(parseInviteCodeHash('#/join/AB12'), 'AB12');
  assert.equal(parseInviteCodeHash('#/join/ab12'), 'AB12');
  assert.equal(parseInviteCodeHash('#/join/CAOS-42'), 'CAOS-42');
  assert.equal(parseInviteCodeHash('#/join/AB12/'), 'AB12');
});

test('invitación: hashes no válidos no pre-rellenan nada', () => {
  assert.equal(parseInviteCodeHash('#/'), null);
  assert.equal(parseInviteCodeHash('#/admin'), null);
  assert.equal(parseInviteCodeHash('#/join/'), null);
  assert.equal(parseInviteCodeHash('#/join/ABC!@#'), null);
  assert.equal(parseInviteCodeHash('#/join/' + 'A'.repeat(17)), null);
  assert.equal(parseInviteCodeHash(''), null);
  assert.equal(parseInviteCodeHash(null), null);
});

test('invitación: al salir de administración se aplica antes de reescribir el hash', () => {
  // Sin listener hashchange en admin, el código debe recuperarse del hash.
  assert.equal(inviteCodeBeforeLeavingAdmin(true, '#/join/AB12'), 'AB12');
  assert.equal(inviteCodeBeforeLeavingAdmin(true, '#/join/caos-42/'), 'CAOS-42');
  // Sin invitación no hay nada que aplicar: la navegación normal no cambia.
  assert.equal(inviteCodeBeforeLeavingAdmin(true, '#/'), null);
  assert.equal(inviteCodeBeforeLeavingAdmin(true, '#/admin'), null);
  assert.equal(inviteCodeBeforeLeavingAdmin(true, null), null);
  // Fuera de admin el listener ya lo capturó: no se pisa lo que el usuario escribe.
  assert.equal(inviteCodeBeforeLeavingAdmin(false, '#/join/AB12'), null);
});

test('aviso de partida terminada: se muestra fuera del Admin y se retira al entrar', () => {
  // En la mesa sí tiene sentido...
  assert.equal(canShowMatchNotice('home'), true);
  assert.equal(canShowMatchNotice('game'), true);
  // ...pero dentro del panel editorial no.
  assert.equal(canShowMatchNotice('admin'), false);
  assert.equal(noticeAfterEnteringAdmin(MATCH_FINISHED_NOTICE), null);
  // Otros avisos no se tocan.
  assert.equal(noticeAfterEnteringAdmin('Código AB12 detectado.'), 'Código AB12 detectado.');
  assert.equal(noticeAfterEnteringAdmin(null), null);
});

test('restauración tardía de partida terminada o expirada desde Home: vuelve y avisa', () => {
  // `finished` y `expired` comparten rama en App.vue: mismo resultado.
  for (const status of ['finished', 'expired']) {
    assert.deepEqual(
      deadRoomEntryOutcome({ view: 'home', notice: null }),
      { view: 'home', notice: MATCH_FINISHED_NOTICE },
      status,
    );
  }
  // Desde la zona de juego se comporta igual que desde Home.
  assert.deepEqual(deadRoomEntryOutcome({ view: 'game', notice: null }), {
    view: 'home',
    notice: MATCH_FINISHED_NOTICE,
  });
});

test('restauración tardía de partida terminada o expirada estando en Admin: no sale del panel', () => {
  for (const status of ['finished', 'expired']) {
    assert.deepEqual(
      deadRoomEntryOutcome({ view: 'admin', notice: null }),
      { view: 'admin', notice: null },
      status,
    );
  }
  // Un aviso propio del Admin no se elimina por esta corrección.
  assert.deepEqual(deadRoomEntryOutcome({ view: 'admin', notice: 'Usuario creado.' }), {
    view: 'admin',
    notice: 'Usuario creado.',
  });
});

test('respuesta tardía de una petición anterior no limpia una sesión nueva', () => {
  const base = {
    requestId: 'old-1',
    ignored: new Set<string>(),
    consumed: new Set<string>(),
    pendingRestoreRequestId: 'restore-new',
    pendingRebindRequestId: null,
    pendingJoinRequestId: null,
    pendingCreateRequestId: null,
  };
  // Id antiguo mientras hay una petición vigente: tardío, no limpiar.
  assert.equal(isLateSessionError(base), true);
  // El id vigente sí puede limpiar.
  assert.equal(isLateSessionError({ ...base, requestId: 'restore-new' }), false);
  assert.equal(isLateSessionError({ ...base, ignored: new Set(['old-1']) }), true);
  assert.equal(isLateSessionError({ ...base, consumed: new Set(['old-1']) }), true);
  // Sin ninguna petición pendiente no se puede demostrar que sea tardío.
  assert.equal(isLateSessionError({ ...base, pendingRestoreRequestId: null }), false);
  assert.equal(isLateSessionError({ ...base, requestId: null }), false);
});

test('error de room.create atribuido: el timeout no sustituye el error real', () => {
  const base = { requestId: 'create-1', pendingCreateRequestId: 'create-1', pendingJoinRequestId: null, restoring: false, view: 'create', loading: true };
  assert.equal(isCreateError(base), true);
  // Otro requestId no pertenece al create pendiente.
  assert.equal(isCreateError({ ...base, requestId: 'other' }), false);
  // Sin requestId (rechazo de protocolo) lo atribuye la vista de creación.
  assert.equal(isCreateError({ ...base, requestId: null }), true);
  assert.equal(isCreateError({ ...base, requestId: null, view: 'join' }), false);
  assert.equal(isCreateError({ ...base, requestId: null, restoring: true }), false);
  assert.equal(isCreateError({ ...base, requestId: null, loading: false }), false);
  assert.equal(isCreateError({ ...base, requestId: null, pendingJoinRequestId: 'j1' }), false);
});

// --- Atribución de errores a la sesión que originó cada petición ---

const NO_PENDING: {
  pendingRestoreRequestId: string | null;
  pendingRebindRequestId: string | null;
  pendingJoinRequestId: string | null;
  pendingCreateRequestId: string | null;
} = {
  pendingRestoreRequestId: null,
  pendingRebindRequestId: null,
  pendingJoinRequestId: null,
  pendingCreateRequestId: null,
};

/** Llama a la MISMA función que usa App.vue antes de tocar estado visible. */
function decide(
  log: ReturnType<typeof createSessionRequestLog>,
  requestId: string | null,
  code: string | null = 'INVALID_SESSION',
  pending: Partial<typeof NO_PENDING> = {},
  sets: { ignored?: string[]; consumed?: string[] } = {},
) {
  return decideErrorResponse({
    log,
    requestId,
    code,
    ignored: new Set(sets.ignored ?? []),
    consumed: new Set(sets.consumed ?? []),
    ...NO_PENDING,
    ...pending,
  });
}

test('atribución: un error de la sesión vigente se procesa y permite limpiarla', () => {
  const log = createSessionRequestLog();
  trackSessionRequest(log, 'vote-1');
  assert.equal(attributeSessionRequest(log, 'vote-1'), 'current');
  assert.equal(decide(log, 'vote-1'), 'handle');
  assert.equal(isSessionCleanupCode('INVALID_SESSION'), true);
});

test('atribución: el error tardío de una sesión anterior no limpia la nueva', () => {
  const log = createSessionRequestLog();
  trackSessionRequest(log, 'leave-a');
  rotateSessionGeneration(log); // leaveRoom limpia la sesión A
  trackSessionRequest(log, 'create-b');
  rotateSessionGeneration(log); // el servidor confirma la sesión B
  trackSessionRequest(log, 'vote-b');
  assert.equal(attributeSessionRequest(log, 'leave-a'), 'superseded');
  assert.equal(attributeSessionRequest(log, 'vote-b'), 'current');
  assert.equal(decide(log, 'leave-a'), 'ignore');
  assert.equal(decide(log, 'vote-b'), 'handle');
});

test('atribución: tras abandonar la sala, la respuesta tardía no muestra error', () => {
  const log = createSessionRequestLog();
  trackSessionRequest(log, 'rebind-a');
  trackSessionRequest(log, 'leave-a');
  rotateSessionGeneration(log); // clearSession() en leaveRoom
  assert.equal(decide(log, 'leave-a'), 'ignore');
  assert.equal(decide(log, 'rebind-a'), 'ignore');
});

test('atribución: operación antigua mientras hay una entrada nueva pendiente', () => {
  const log = createSessionRequestLog();
  trackSessionRequest(log, 'old-cmd');
  rotateSessionGeneration(log); // se limpió la sesión anterior
  assert.equal(decide(log, 'old-cmd', 'INVALID_SESSION', { pendingJoinRequestId: 'join-new' }), 'ignore');
  // La entrada vigente (sin sesión confirmada) sigue su curso normal:
  assert.equal(decide(log, 'join-new', 'INVALID_SESSION', { pendingJoinRequestId: 'join-new' }), 'handle');
});

test('atribución: un requestId desconocido conserva la heurística de entrada', () => {
  const log = createSessionRequestLog();
  assert.equal(attributeSessionRequest(log, 'no-registrado'), 'unknown');
  assert.equal(attributeSessionRequest(log, null), 'unknown');
  // Sin peticiones pendientes no se puede demostrar que sea tardío.
  assert.equal(decide(log, 'no-registrado'), 'handle');
  // Error de un join ya cancelado: tardío por el registro de ignorados.
  assert.equal(decide(log, 'join-viejo', 'INVALID_SESSION', {}, { ignored: ['join-viejo'] }), 'ignore');
});

test('atribución: errores que no son de limpieza de sesión no se descartan', () => {
  const log = createSessionRequestLog();
  // Código de dominio sin atribución: lo procesa el flujo existente.
  assert.equal(decide(log, 'x', 'ROOM_FULL', { pendingJoinRequestId: 'join-new' }), 'handle');
  // Pero una respuesta de una sesión anterior se ignora con cualquier código.
  trackSessionRequest(log, 'old');
  rotateSessionGeneration(log);
  assert.equal(decide(log, 'old', 'ROOM_FULL'), 'ignore');
});

test('atribución: restauración y rebind relevantes', () => {
  const log = createSessionRequestLog();
  // Restore vigente: su error se procesa (restore-stale/restore-failed).
  assert.equal(decide(log, 'restore-1', 'INVALID_SESSION', { pendingRestoreRequestId: 'restore-1' }), 'handle');
  // Error de otra petición mientras la restauración sigue pendiente: tardío.
  assert.equal(decide(log, 'otra', 'INVALID_SESSION', { pendingRestoreRequestId: 'restore-1' }), 'ignore');
  // Rebind vigente (registrado en la generación actual): se procesa.
  trackSessionRequest(log, 'rebind-1');
  assert.equal(decide(log, 'rebind-1', 'INVALID_SESSION', { pendingRebindRequestId: 'rebind-1' }), 'handle');
  // Rebind ya consumado: no puede volver a limpiar la sesión.
  assert.equal(decide(log, 'rebind-1', 'INVALID_SESSION', {}, { consumed: ['rebind-1'] }), 'ignore');
});

test('atribución: el registro es acotado (FIFO) y no hace crecer la memoria', () => {
  const log = createSessionRequestLog();
  for (let i = 0; i < SESSION_REQUEST_LOG_LIMIT + 25; i += 1) trackSessionRequest(log, `r-${i}`);
  assert.equal(log.sent.size, SESSION_REQUEST_LOG_LIMIT);
  // Desalojado: no se puede demostrar que sea tardío (comportamiento conservador).
  assert.equal(attributeSessionRequest(log, 'r-0'), 'unknown');
  assert.equal(attributeSessionRequest(log, `r-${SESSION_REQUEST_LOG_LIMIT + 24}`), 'current');
});

// --- Estados terminales de sala ---

test('sala terminal en el lobby: aviso neutro y limpieza', () => {
  assert.equal(terminalRoomAction({ view: 'lobby', roomStatus: 'expired', matchStatus: null, currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'notice-and-home');
  assert.equal(terminalRoomAction({ view: 'lobby', roomStatus: 'finished', matchStatus: 'finished', currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'notice-and-home');
});

test('sala terminal: no confundir la fase results con una sala terminada', () => {
  // Partida en results con la sala aún viva: la pantalla no se toca.
  assert.equal(terminalRoomAction({ view: 'game', roomStatus: 'in_progress', matchStatus: 'finished', currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'ignore');
  // Partida y sala terminadas en la vista de juego: se conservan resultados y revancha.
  assert.equal(terminalRoomAction({ view: 'game', roomStatus: 'finished', matchStatus: 'finished', currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'keep-match');
  // Orden real del servidor: room.state (finished) llega ANTES que match.state,
  // así que el match aún figura in_progress y aun así debe conservarse la vista.
  assert.equal(terminalRoomAction({ view: 'game', roomStatus: 'finished', matchStatus: 'in_progress', currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'keep-match');
  // Restauración de una sala terminada: el snapshot puede llegar después del
  // room.state, así que la vista de juego se conserva aunque matchStatus sea null.
  assert.equal(terminalRoomAction({ view: 'game', roomStatus: 'finished', matchStatus: null, currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'keep-match');
  // El lobby de una sala terminada sí se limpia con aviso.
  assert.equal(terminalRoomAction({ view: 'lobby', roomStatus: 'finished', matchStatus: null, currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' }), 'notice-and-home');
});

test('sala terminal: broadcast duplicado y callback obsoleto', () => {
  const base = { view: 'lobby', roomStatus: 'expired', matchStatus: null, currentRoomCode: 'ABC123', incomingRoomCode: 'ABC123' };
  assert.equal(terminalRoomAction(base), 'notice-and-home');
  // Repetición del mismo broadcast: idempotente; tras la limpieza no hay sesión actual.
  assert.equal(terminalRoomAction(base), 'notice-and-home');
  assert.equal(terminalRoomAction({ ...base, currentRoomCode: null }), 'ignore');
  // Broadcast de una sala anterior después de iniciar otra sesión.
  assert.equal(terminalRoomAction({ ...base, incomingRoomCode: 'OLD999' }), 'ignore');
});

test('sala terminal durante una restauración (sin sesión confirmada): se ignora', () => {
  assert.equal(terminalRoomAction({ view: 'home', roomStatus: 'expired', matchStatus: null, currentRoomCode: null, incomingRoomCode: 'ABC123' }), 'ignore');
});

test('deadRoomEntryOutcome acepta el aviso de sala expirada', () => {
  assert.deepEqual(deadRoomEntryOutcome({ view: 'lobby', notice: null, noticeText: ROOM_EXPIRED_NOTICE }), { view: 'home', notice: ROOM_EXPIRED_NOTICE });
  // En Admin no se muestra el aviso de la mesa ni se cambia la vista.
  assert.deepEqual(deadRoomEntryOutcome({ view: 'admin', notice: 'propio', noticeText: ROOM_EXPIRED_NOTICE }), { view: 'admin', notice: 'propio' });
});
