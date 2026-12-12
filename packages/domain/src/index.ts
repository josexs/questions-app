/**
 * Domain package: pure game models and rules.
 * No I/O, no framework dependencies. Server is authoritative for state.
 */

export type GameMode = 'familiar' | 'adult' | 'chaos';
export type ResponseFormat = 'cards' | 'free_text' | 'hybrid';

export type RoomStatus = 'waiting' | 'in_progress' | 'finished' | 'expired';
export type PlayerConnectionStatus = 'connected' | 'disconnected' | 'left';

export interface RoomConfig {
  maxPlayers: number;
  rounds: number;
  handSize: number;
  answerSeconds: number;
  voteSeconds: number;
  resultsSeconds: number;
  mode: GameMode;
  adultHostConfirmed: boolean;
}

export interface Room {
  id: string;
  code: string;
  status: RoomStatus;
  config: RoomConfig;
  hostPlayerId: string;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface Player {
  id: string;
  roomId: string;
  alias: string;
  normalizedAlias: string;
  isHost: boolean;
  connectionStatus: PlayerConnectionStatus;
  joinedAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
}

export interface Session {
  id: string;
  roomId: string;
  playerId: string;
  tokenHash: string;
  createdAt: string;
  /** NULL means active connected session (no reconnect deadline). */
  expiresAt: string | null;
  revokedAt: string | null;
}

export const ROOM_LIMITS = {
  minPlayers: 2,
  maxPlayers: 10,
  minRounds: 1,
  maxRounds: 30,
  minHandSize: 3,
  maxHandSize: 12,
  minAnswerSeconds: 15,
  maxAnswerSeconds: 180,
  minVoteSeconds: 10,
  maxVoteSeconds: 120,
  minResultsSeconds: 3,
  maxResultsSeconds: 30,
  aliasMaxLength: 20,
  aliasMinLength: 2,
  roomCodeLength: 6,
} as const;

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  maxPlayers: 10,
  rounds: 10,
  handSize: 7,
  answerSeconds: 60,
  voteSeconds: 30,
  resultsSeconds: 8,
  mode: 'familiar',
  adultHostConfirmed: false,
};

export function normalizeAlias(alias: string): string {
  return alias.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
}

export function validateAlias(alias: string): { ok: true; normalized: string; display: string } | { ok: false; reason: string } {
  const display = alias.trim().replace(/\s+/g, ' ');
  const normalized = normalizeAlias(alias);
  if (display.length < ROOM_LIMITS.aliasMinLength) return { ok: false, reason: 'Alias demasiado corto.' };
  if (display.length > ROOM_LIMITS.aliasMaxLength) return { ok: false, reason: 'Alias demasiado largo (máx. 20).' };
  if (!/^[\p{L}\p{N} _.-]+$/u.test(display)) return { ok: false, reason: 'Alias contiene caracteres no permitidos.' };
  return { ok: true, normalized, display };
}

export function isAliasTaken(existingNormalized: string[], candidateNormalized: string): boolean {
  return existingNormalized.includes(candidateNormalized);
}

export function canJoinRoom(room: Pick<Room, 'status'>, currentPlayerCount: number, maxPlayers: number): { ok: true } | { ok: false; reason: 'ROOM_NOT_AVAILABLE' | 'ROOM_FULL' } {
  if (room.status !== 'waiting') return { ok: false, reason: 'ROOM_NOT_AVAILABLE' };
  if (currentPlayerCount >= maxPlayers) return { ok: false, reason: 'ROOM_FULL' };
  return { ok: true };
}

export function isValidPlayerCount(count: number): boolean {
  return Number.isInteger(count) && count >= ROOM_LIMITS.minPlayers && count <= ROOM_LIMITS.maxPlayers;
}

export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase();
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(randomBytes: Uint8Array): string {
  const chars: string[] = [];
  for (let i = 0; i < ROOM_LIMITS.roomCodeLength; i++) {
    chars.push(ROOM_CODE_ALPHABET[(randomBytes[i] ?? 0) % ROOM_CODE_ALPHABET.length] ?? 'A');
  }
  return chars.join('');
}

export function validateRoomConfig(config: Partial<RoomConfig>): { ok: true; config: RoomConfig } | { ok: false; reason: string } {
  const merged: RoomConfig = { ...DEFAULT_ROOM_CONFIG, ...config };
  if (!Number.isInteger(merged.maxPlayers) || merged.maxPlayers < ROOM_LIMITS.minPlayers || merged.maxPlayers > ROOM_LIMITS.maxPlayers) {
    return { ok: false, reason: 'maxPlayers fuera de rango (2-10).' };
  }
  if (!Number.isInteger(merged.rounds) || merged.rounds < ROOM_LIMITS.minRounds || merged.rounds > ROOM_LIMITS.maxRounds) {
    return { ok: false, reason: 'rounds fuera de rango.' };
  }
  if (!Number.isInteger(merged.answerSeconds) || merged.answerSeconds < ROOM_LIMITS.minAnswerSeconds || merged.answerSeconds > ROOM_LIMITS.maxAnswerSeconds) {
    return { ok: false, reason: 'answerSeconds fuera de rango.' };
  }
  if (!Number.isInteger(merged.voteSeconds) || merged.voteSeconds < ROOM_LIMITS.minVoteSeconds || merged.voteSeconds > ROOM_LIMITS.maxVoteSeconds) {
    return { ok: false, reason: 'voteSeconds fuera de rango.' };
  }
  if (!['familiar', 'adult', 'chaos'].includes(merged.mode)) return { ok: false, reason: 'Modo inválido.' };
  if (merged.mode === 'adult' && merged.adultHostConfirmed !== true) {
    return { ok: false, reason: 'Modo adulto requiere confirmación 18+ del anfitrión.' };
  }
  // handSize/resultsSeconds kept within limits for forward compat
  if (!Number.isInteger(merged.handSize) || merged.handSize < ROOM_LIMITS.minHandSize || merged.handSize > ROOM_LIMITS.maxHandSize) {
    return { ok: false, reason: 'handSize fuera de rango.' };
  }
  if (!Number.isInteger(merged.resultsSeconds) || merged.resultsSeconds < ROOM_LIMITS.minResultsSeconds || merged.resultsSeconds > ROOM_LIMITS.maxResultsSeconds) {
    return { ok: false, reason: 'resultsSeconds fuera de rango.' };
  }
  return { ok: true, config: merged };
}

export function pickNextHost(players: Player[], departingPlayerId: string): string | null {
  const eligible = players
    .filter((p) => p.id !== departingPlayerId && p.connectionStatus !== 'left')
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.id.localeCompare(b.id));
  // Prefer connected players; fall back to disconnected (still within reconnect window).
  const connected = eligible.find((p) => p.connectionStatus === 'connected');
  return connected?.id ?? eligible[0]?.id ?? null;
}

export * from './game.js';
