import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticateSession,
  hashSessionToken,
  type SessionAuthErrorCode,
} from '../src/services/session-auth.ts';
import { DEFAULT_ROOM_CONFIG } from '@party/domain';
import type { PlayerDoc, RoomDoc, SessionDoc } from '../src/db/store.ts';

const NOW = '2026-01-01T00:00:00.000Z';

const room: RoomDoc = {
  _id: 'room-1', code: 'ABC123', status: 'waiting', hostPlayerId: 'p1',
  config: DEFAULT_ROOM_CONFIG, createdAt: NOW, updatedAt: NOW, lastActivityAt: NOW,
};
const player: PlayerDoc = {
  _id: 'p1', roomId: 'room-1', alias: 'Marta', normalizedAlias: 'marta', isHost: true,
  connectionStatus: 'connected', active: true, joinedAt: NOW, lastSeenAt: NOW,
  disconnectedAt: null, adultAccepted: false,
};
const session: SessionDoc = {
  _id: 's1', roomId: 'room-1', playerId: 'p1', tokenHash: hashSessionToken('token-de-prueba-1234567890'),
  createdAt: NOW, expiresAt: null, revokedAt: null,
};

function deps(overrides: { room?: RoomDoc | null; session?: SessionDoc | null; player?: PlayerDoc | null } = {}) {
  const codes: SessionAuthErrorCode[] = [];
  return {
    codes,
    opts: {
      store: {
        findSessionByTokenHash: async () => ('session' in overrides ? overrides.session ?? null : session),
        findPlayerById: async () => ('player' in overrides ? overrides.player ?? null : player),
      },
      room: 'room' in overrides ? overrides.room ?? null : room,
      token: 'token-de-prueba-1234567890',
      now: NOW,
      makeError: (code: SessionAuthErrorCode, message: string) => {
        codes.push(code);
        return new Error(`${code}: ${message}`);
      },
    },
  };
}

test('sala inexistente -> ROOM_NOT_FOUND', async () => {
  const { opts, codes } = deps({ room: null });
  await assert.rejects(authenticateSession(opts), /ROOM_NOT_FOUND/);
  assert.deepEqual(codes, ['ROOM_NOT_FOUND']);
});

test('sesión ausente, de otra sala o revocada -> INVALID_SESSION', async () => {
  for (const s of [null, { ...session, roomId: 'other' }, { ...session, revokedAt: NOW }]) {
    const { opts, codes } = deps({ session: s });
    await assert.rejects(authenticateSession(opts), /INVALID_SESSION/);
    assert.deepEqual(codes, ['INVALID_SESSION']);
  }
});

test('sesión expirada -> SESSION_EXPIRED (solo si expiresAt ha pasado)', async () => {
  const expired = { ...session, expiresAt: '2025-12-31T23:59:59.000Z' };
  const { opts, codes } = deps({ session: expired });
  await assert.rejects(authenticateSession(opts), /SESSION_EXPIRED/);
  assert.deepEqual(codes, ['SESSION_EXPIRED']);

  const future = { ...session, expiresAt: '2026-01-01T00:00:01.000Z' };
  assert.deepEqual((await authenticateSession(deps({ session: future }).opts)).session._id, 's1');
});

test('sesión revocada por el barrido de expiración -> SESSION_EXPIRED, no INVALID_SESSION', async () => {
  const swept = { ...session, revokedAt: NOW, expiresAt: '2025-12-31T23:59:59.000Z' };
  const { opts, codes } = deps({ session: swept });
  await assert.rejects(authenticateSession(opts), /SESSION_EXPIRED/);
  assert.deepEqual(codes, ['SESSION_EXPIRED']);
});

test('jugador ausente o de otra sala -> INVALID_SESSION', async () => {
  for (const p of [null, { ...player, roomId: 'other' }]) {
    const { opts, codes } = deps({ player: p });
    await assert.rejects(authenticateSession(opts), /INVALID_SESSION/);
    assert.deepEqual(codes, ['INVALID_SESSION']);
  }
});

test('jugador que se marchó: rechazado salvo allowDisconnected', async () => {
  const left = { ...player, connectionStatus: 'left' as const };
  await assert.rejects(authenticateSession(deps({ player: left }).opts), /La sesión ya no es válida/);
  const ok = await authenticateSession({ ...deps({ player: left }).opts, allowDisconnected: true });
  assert.equal(ok.player._id, 'p1');
});

test('camino feliz: devuelve sala, sesión y jugador', async () => {
  const result = await authenticateSession(deps().opts);
  assert.equal(result.room._id, 'room-1');
  assert.equal(result.session._id, 's1');
  assert.equal(result.player._id, 'p1');
});
