import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashId,
  RoomDiagnostics,
  safeErrorCode,
  safeErrorName,
} from '../src/services/room-diagnostics.ts';

test('diagnóstico: anonimiza ids y no registra alias ni tokens', () => {
  const entries: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
  const diagnostics = new RoomDiagnostics(
    { info: (obj, msg) => entries.push({ obj, msg }) },
    '1.2.3',
  );

  diagnostics.joinRejected({
    roomCode: 'ABC123',
    playerId: 'raw-player',
    sessionId: 'raw-session',
    code: 'ROOM_FULL',
    roomStatus: 'waiting',
    playerCount: 2,
  });

  const entry = entries[0];
  assert.ok(entry);
  assert.equal(entry.msg, 'join_rejected');
  assert.equal(entry.obj.room, hashId('ABC123'));
  assert.equal(entry.obj.playerId, hashId('raw-player'));
  assert.equal(entry.obj.sessionId, hashId('raw-session'));
  assert.equal(entry.obj.code, 'ROOM_FULL');
  assert.equal(entry.obj.roomStatus, 'waiting');
  assert.equal(entry.obj.playerCount, 2);
  assert.equal(entry.obj.appVersion, '1.2.3');

  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('ABC123'));
  assert.ok(!serialized.includes('raw-player'));
  assert.ok(!serialized.includes('raw-session'));
  assert.ok(!('alias' in entry.obj));
});

test('diagnóstico: hashId es estable y no reversible a simple vista', () => {
  assert.equal(hashId('player-1'), hashId('player-1'));
  assert.notEqual(hashId('player-1'), hashId('player-2'));
  assert.match(hashId('player-1'), /^[a-f0-9]{12}$/);
  assert.ok(!hashId('player-1').includes('player'));
});

test('diagnóstico: expiryTickFailed usa nivel error y anonimiza', () => {
  const infos: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
  const errors: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
  const diagnostics = new RoomDiagnostics(
    {
      info: (obj, msg) => infos.push({ obj, msg }),
      error: (obj, msg) => errors.push({ obj, msg }),
    },
    '1.2.3',
  );

  diagnostics.expiryTickFailed({
    roomCode: 'ABC123',
    playerId: 'raw-player',
    roomStatus: 'in_progress',
    playerCount: 3,
    source: 'expiry_timer',
    errorName: 'MongoServerError',
    errorCode: 'ECONNRESET',
  });

  assert.equal(infos.length, 0, 'un fallo no se registra como info');
  const entry = errors[0];
  assert.ok(entry);
  assert.equal(entry.msg, 'expiry_tick_failed');
  assert.equal(entry.obj.room, hashId('ABC123'));
  assert.equal(entry.obj.playerId, hashId('raw-player'));
  assert.equal(entry.obj.source, 'expiry_timer');
  assert.equal(entry.obj.roomStatus, 'in_progress');
  assert.equal(entry.obj.playerCount, 3);
  assert.equal(entry.obj.errorName, 'MongoServerError');
  assert.equal(entry.obj.errorCode, 'ECONNRESET');

  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('ABC123'));
  assert.ok(!serialized.includes('raw-player'));
});

test('diagnóstico: errorCode fuera de la lista se omite', () => {
  const errors: Array<Record<string, unknown>> = [];
  const diagnostics = new RoomDiagnostics(
    { info: () => {}, error: (obj) => errors.push(obj) },
    '1.2.3',
  );
  diagnostics.expiryTickFailed({
    roomCode: 'ABC123',
    errorCode: 'SECRET_VALUE',
  });
  assert.equal('errorCode' in errors[0]!, false);
  assert.equal(safeErrorCode('ECONNRESET'), 'ECONNRESET');
  assert.equal(safeErrorCode('SECRET_VALUE'), undefined);
  assert.equal(safeErrorCode(11000), undefined);
});

test('diagnóstico: sin logger.error el evento cae a info', () => {
  const infos: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
  const diagnostics = new RoomDiagnostics(
    { info: (obj, msg) => infos.push({ obj, msg }) },
    '1.2.3',
  );
  diagnostics.expiryTickFailed({ roomCode: 'ABC123', source: 'expiry_sweep' });
  assert.equal(infos[0]?.msg, 'expiry_tick_failed');
  assert.equal(infos[0]?.obj.source, 'expiry_sweep');
});

test('diagnóstico: errorName solo acepta nombres permitidos', () => {
  assert.equal(safeErrorName('Error'), 'Error');
  assert.equal(safeErrorName('MongoServerError'), 'MongoServerError');
  assert.equal(
    safeErrorName('MongoNetworkTimeoutError'),
    'MongoNetworkTimeoutError',
  );
  // Texto arbitrario, URIs, tokens o nombres desconocidos nunca pasan.
  assert.equal(
    safeErrorName('MongoServerError: mongodb://user:secret@host'),
    'Unknown',
  );
  assert.equal(safeErrorName('TypeError con token abc'), 'Unknown');
  assert.equal(safeErrorName(''), 'Unknown');
  assert.equal(safeErrorName(123), 'Unknown');
  assert.equal(safeErrorName(undefined), 'Unknown');
});
