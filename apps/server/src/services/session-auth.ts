import { createHash } from 'node:crypto';
import type { PlayerDoc, RoomDoc, SessionDoc } from '../db/store.js';

export type SessionAuthErrorCode = 'ROOM_NOT_FOUND' | 'INVALID_SESSION' | 'SESSION_EXPIRED';
export type SessionAuthErrorFactory = (code: SessionAuthErrorCode, message: string) => Error;

export interface SessionAuthStore {
  findSessionByTokenHash(tokenHash: string): Promise<SessionDoc | null>;
  findPlayerById(id: string): Promise<PlayerDoc | null>;
}

export interface AuthenticatedSession {
  room: RoomDoc;
  session: SessionDoc;
  player: PlayerDoc;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Única puerta de validación de sesión para room, match y ratings.
 *
 * Conserva el orden y los mensajes del contrato existente: sala → sesión
 * (existencia/propiedad/revocada) → expiración → jugador (existencia/propiedad/
 * estado). Cada servicio resuelve `room` con su propia normalización y búsqueda
 * y aporta su clase de error, de modo que el comportamiento no cambia.
 */
export async function authenticateSession(opts: {
  store: SessionAuthStore;
  room: RoomDoc | null;
  token: string;
  makeError: SessionAuthErrorFactory;
  allowDisconnected?: boolean | undefined;
  now?: string;
}): Promise<AuthenticatedSession> {
  const { store, room, token, makeError } = opts;
  if (!room) throw makeError('ROOM_NOT_FOUND', 'La sala no existe.');
  const session = await store.findSessionByTokenHash(hashSessionToken(token));
  if (!session || session.roomId !== room._id) throw makeError('INVALID_SESSION', 'Sesión inválida.');
  const now = opts.now ?? new Date().toISOString();
  if (session.revokedAt) {
    // Una sesión revocada por el barrido de expiración conserva su deadline:
    // se informa como expirada, no como inválida genérica.
    if (session.expiresAt !== null && session.expiresAt <= now) {
      throw makeError('SESSION_EXPIRED', 'La sesión ha expirado.');
    }
    throw makeError('INVALID_SESSION', 'Sesión inválida.');
  }
  if (session.expiresAt !== null && session.expiresAt <= now) {
    throw makeError('SESSION_EXPIRED', 'La sesión ha expirado.');
  }
  const player = await store.findPlayerById(session.playerId);
  if (!player || player.roomId !== room._id) throw makeError('INVALID_SESSION', 'Sesión inválida.');
  if (player.connectionStatus === 'left' && !opts.allowDisconnected) {
    throw makeError('INVALID_SESSION', 'La sesión ya no es válida.');
  }
  return { room, session, player };
}
