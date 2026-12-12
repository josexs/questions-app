import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROOM_CONFIG,
  ROOM_LIMITS,
  canJoinRoom,
  generateRoomCode,
  isAliasTaken,
  isValidPlayerCount,
  normalizeAlias,
  pickNextHost,
  validateAlias,
  validateRoomConfig,
} from '../src/index.ts';

test('default room config is within limits and familiar', () => {
  assert.equal(isValidPlayerCount(DEFAULT_ROOM_CONFIG.maxPlayers), true);
  assert.equal(DEFAULT_ROOM_CONFIG.rounds >= ROOM_LIMITS.minRounds, true);
  assert.equal(DEFAULT_ROOM_CONFIG.mode, 'familiar');
  assert.equal(DEFAULT_ROOM_CONFIG.adultHostConfirmed, false);
});

test('player count validation enforces 2-10', () => {
  assert.equal(isValidPlayerCount(1), false);
  assert.equal(isValidPlayerCount(2), true);
  assert.equal(isValidPlayerCount(3), true);
  assert.equal(isValidPlayerCount(10), true);
  assert.equal(isValidPlayerCount(11), false);
});

test('alias normalization trims/collapses/lowercases', () => {
  assert.equal(normalizeAlias('  José   M  '), 'josé m');
});

test('alias validation accepts valid and rejects invalid', () => {
  assert.equal(validateAlias('Ana').ok, true);
  assert.equal(validateAlias(' A ').ok, false); // too short
  assert.equal(validateAlias('abcdefghijklmnopqrstu').ok, false); // 21 chars
  assert.equal(validateAlias('bad!alias').ok, false);
});

test('duplicate alias detection is case-insensitive by normalized value', () => {
  const existing = [normalizeAlias('Marta')];
  assert.equal(isAliasTaken(existing, normalizeAlias('marta')), true);
  assert.equal(isAliasTaken(existing, normalizeAlias('  MARTA ')), true);
  assert.equal(isAliasTaken(existing, normalizeAlias('Pepe')), false);
});

test('room code generation is deterministic for bytes and uses allowed alphabet', () => {
  const code = generateRoomCode(new Uint8Array([0, 1, 2, 3, 4, 5]));
  assert.equal(code.length, ROOM_LIMITS.roomCodeLength);
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]+$/);
  assert.equal(generateRoomCode(new Uint8Array([0, 1, 2, 3, 4, 5])), code);
});

test('canJoinRoom enforces status and capacity', () => {
  assert.deepEqual(canJoinRoom({ status: 'waiting' }, 2, 3), { ok: true });
  assert.deepEqual(canJoinRoom({ status: 'waiting' }, 3, 3), { ok: false, reason: 'ROOM_FULL' });
  assert.deepEqual(canJoinRoom({ status: 'finished' }, 1, 3), { ok: false, reason: 'ROOM_NOT_AVAILABLE' });
});

test('validateRoomConfig applies defaults and blocks adult without confirmation', () => {
  const ok = validateRoomConfig({});
  assert.equal(ok.ok, true);
  const adult = validateRoomConfig({ mode: 'adult', adultHostConfirmed: false });
  assert.equal(adult.ok, false);
  const adultOk = validateRoomConfig({ mode: 'adult', adultHostConfirmed: true });
  assert.equal(adultOk.ok, true);
});

test('pickNextHost selects oldest connected player excluding departing', () => {
  const players = [
    { id: 'a', roomId: 'r', alias: 'A', normalizedAlias: 'a', isHost: true, connectionStatus: 'connected' as const, joinedAt: '2026-01-01T00:00:00Z', lastSeenAt: '', disconnectedAt: null },
    { id: 'b', roomId: 'r', alias: 'B', normalizedAlias: 'b', isHost: false, connectionStatus: 'disconnected' as const, joinedAt: '2026-01-01T00:01:00Z', lastSeenAt: '', disconnectedAt: null },
    { id: 'c', roomId: 'r', alias: 'C', normalizedAlias: 'c', isHost: false, connectionStatus: 'connected' as const, joinedAt: '2026-01-01T00:02:00Z', lastSeenAt: '', disconnectedAt: null },
  ];
  assert.equal(pickNextHost(players, 'a'), 'c');
});
