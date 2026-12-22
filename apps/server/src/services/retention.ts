/**
 * Política de retención de salas y registros: lógica pura, sin acceso a datos.
 *
 * Solo decide qué haría un barrido futuro con cada documento. No borra, no
 * crea índices y no programa tareas. Cualquier fecha ausente, inválida o
 * futura produce la decisión conservadora (`keep`).
 */

export type RoomRetentionDecision = 'mark_expired' | 'purge' | 'keep';

export interface RetentionPolicy {
  /** Sala `waiting` sin actividad hasta marcarla `expired`. */
  waitingExpireMs: number;
  /** Sala `expired` hasta purgarla (con sus registros asociados). */
  expiredPurgeMs: number;
  /** Sala `finished` hasta purgarla (conserva pantalla final y revancha). */
  finishedPurgeMs: number;
  /** Ventana de reconexión: nada se toca antes de este tiempo. */
  reconnectGraceMs: number;
  /** Historial de partidas archivadas. */
  matchHistoryRetentionMs: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Mínimo irreductible de la ventana de reconexión (120 s).
 * Una política puede ampliarla, nunca reducirla.
 */
export const MIN_RECONNECT_GRACE_MS = 120_000;

/**
 * Mínimos que la configuración del futuro servicio de retención deberá validar
 * antes de arrancar (o permanecer desactivado): `waitingExpireMs >= 24 h`,
 * `expiredPurgeMs >= 7 d`, `finishedPurgeMs >= 7 d`,
 * `matchHistoryRetentionMs >= 90 d` y `reconnectGraceMs >= 120 s`.
 * Nunca aplicar silenciosamente plazos inferiores.
 */
export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  waitingExpireMs: 24 * HOUR_MS,
  expiredPurgeMs: 7 * DAY_MS,
  finishedPurgeMs: 7 * DAY_MS,
  reconnectGraceMs: MIN_RECONNECT_GRACE_MS,
  matchHistoryRetentionMs: 90 * DAY_MS,
};

/**
 * Ventana efectiva: nunca por debajo del mínimo.
 * `+Infinity` se conserva (protección máxima); el resto de valores no
 * finitos o menores que el mínimo se normalizan a 120 s.
 */
function effectiveReconnectGraceMs(policy: RetentionPolicy): number {
  const value = policy.reconnectGraceMs;
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (!Number.isFinite(value)) return MIN_RECONNECT_GRACE_MS;
  return Math.max(value, MIN_RECONNECT_GRACE_MS);
}

/**
 * Antigüedad en ms de una fecha ISO respecto a `nowMs`.
 * null si falta, no es válida o es futura (reloj movido hacia atrás).
 */
export function ageMs(
  iso: string | null | undefined,
  nowMs: number,
): number | null {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return null;
  if (timestamp > nowMs) return null;
  return nowMs - timestamp;
}

/**
 * Decide el tratamiento de una sala.
 *
 * - `in_progress` y estados desconocidos nunca se purgan.
 * - Una sala con jugadores conectados nunca se toca.
 * - Nada se toca dentro de la ventana de reconexión.
 * - `waiting` pasa a `expired`; `expired` y `finished` se purgan.
 */
export function decideRoomRetention(input: {
  status: string;
  lastActivityAt: string | null | undefined;
  nowMs: number;
  hasConnectedPlayers: boolean;
  policy?: Partial<RetentionPolicy>;
}): RoomRetentionDecision {
  const policy = { ...DEFAULT_RETENTION_POLICY, ...input.policy };
  const age = ageMs(input.lastActivityAt, input.nowMs);
  // Fecha ausente, inválida o futura: no se toca nada.
  if (age === null) return 'keep';
  // Ventana de reconexión: una sala recién usada nunca se toca. Nunca puede
  // reducirse por configuración (solo ampliarse).
  if (age < effectiveReconnectGraceMs(policy)) return 'keep';
  if (input.hasConnectedPlayers) return 'keep';
  switch (input.status) {
    case 'waiting':
      return age >= policy.waitingExpireMs ? 'mark_expired' : 'keep';
    case 'expired':
      return age >= policy.expiredPurgeMs ? 'purge' : 'keep';
    case 'finished':
      return age >= policy.finishedPurgeMs ? 'purge' : 'keep';
    case 'in_progress':
    default:
      return 'keep';
  }
}

/** ¿Un registro de `match_history` supera la retención? Conservador si no hay fecha. */
export function isMatchHistoryExpired(
  finishedAt: string | null | undefined,
  nowMs: number,
  retentionMs: number = DEFAULT_RETENTION_POLICY.matchHistoryRetentionMs,
): boolean {
  const age = ageMs(finishedAt, nowMs);
  return age !== null && age >= retentionMs;
}

/** Registros de historial candidatos a purga (sin borrar nada). */
export function selectMatchHistoryForPurge<T extends { finishedAt: string }>(
  records: readonly T[],
  nowMs: number,
  retentionMs: number = DEFAULT_RETENTION_POLICY.matchHistoryRetentionMs,
): T[] {
  return records.filter((record) =>
    isMatchHistoryExpired(record.finishedAt, nowMs, retentionMs),
  );
}

/**
 * ¿La sesión de administración ha caducado?
 *
 * El servidor considera válida una sesión mientras `expiresAt > now`, así que
 * justo en `expiresAt` ya está caducada. Fechas inválidas se conservan.
 */
export function isAdminSessionExpired(
  expiresAt: string | null | undefined,
  nowMs: number,
): boolean {
  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return false;
  const timestamp = Date.parse(expiresAt);
  if (!Number.isFinite(timestamp)) return false;
  return nowMs >= timestamp;
}

/** Sesiones de administración caducadas (sin borrar nada). */
export function selectExpiredAdminSessions<T extends { expiresAt: string }>(
  records: readonly T[],
  nowMs: number,
): T[] {
  return records.filter((record) =>
    isAdminSessionExpired(record.expiresAt, nowMs),
  );
}
