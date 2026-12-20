import test from 'node:test';
import assert from 'node:assert/strict';
import { hashId, RoomDiagnostics } from '../src/services/room-diagnostics.ts';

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
