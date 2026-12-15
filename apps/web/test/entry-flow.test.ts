import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JOIN_TIMEOUT_MESSAGE,
  JOIN_TIMEOUT_MS,
  STALE_RESTORE_NOTICE,
  classifyRoomError,
  isStaleRestoreCode,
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
