/**
 * Barrido de retención: expira salas `waiting` abandonadas, purga salas
 * terminales antiguas en cascada, limpia historial archivado, sesiones
 * administrativas caducadas y huérfanos.
 *
 * Reglas de seguridad:
 * - Cada sala se procesa bajo el lock compartido del proceso y se relee antes
 *   de decidir: una lista de candidatos antigua nunca provoca un borrado.
 * - El padre se borra de forma condicional ANTES que los hijos. Ese borrado es
 *   el punto de linealización: a partir de ahí la sala no puede reactivarse.
 * - La cascada y la limpieza de huérfanos son idempotentes ante fallos.
 * - Con varias instancias, el lock en memoria no protege entre procesos; la
 *   activación real exige `RETENTION_SINGLE_INSTANCE=true` (responsabilidad
 *   operativa del propietario).
 */
import { randomUUID } from 'node:crypto';
import type { GameStore } from '../db/store.js';
import type { KeyedMutex } from './mutex.js';
import {
  DEFAULT_RETENTION_POLICY,
  decideRoomRetention,
  type RetentionPolicy,
} from './retention.js';

export interface RetentionSweepOptions {
  store: GameStore;
  locks: KeyedMutex;
  nowMs?: number;
  policy?: Partial<RetentionPolicy>;
  dryRun: boolean;
  /** Máximo de documentos por colección y ejecución. */
  limit?: number;
}

export interface RetentionSweepResult {
  dryRun: boolean;
  roomsMarkedExpired: number;
  roomsPurged: number;
  matchesPurged: number;
  playersPurged: number;
  sessionsPurged: number;
  historyPurged: number;
  ratingsPurged: number;
  orphanRatingsFound: number;
  orphanRatingsPurged: number;
  adminSessionsPurged: number;
  orphansPurged: number;
}

/**
 * Ids de partida relacionados con una sala: la partida vigente y las
 * archivadas en `match_history` (cuyo `_id` es el id de partida). Las
 * valoraciones se guardan por `matchId`, así que esta es la clave de cascada.
 */
async function collectRoomMatchIds(
  store: GameStore,
  roomId: string,
): Promise<{ matchIds: string[]; historyIds: string[]; hadMatch: boolean }> {
  const historyIds = await store.listMatchHistoryIds(roomId);
  const match = await store.findMatch(roomId);
  const matchIds = new Set(historyIds);
  if (match?.state?.id) matchIds.add(match.state.id);
  return { matchIds: [...matchIds], historyIds, hadMatch: match !== null };
}

export async function runRetentionSweep(
  opts: RetentionSweepOptions,
): Promise<RetentionSweepResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const policy = { ...DEFAULT_RETENTION_POLICY, ...opts.policy };
  const limit = opts.limit ?? 100;
  const nowIso = new Date(nowMs).toISOString();
  const waitingCutoff = new Date(nowMs - policy.waitingExpireMs).toISOString();
  // Un único corte para ambas terminales: la decisión fina la hace el helper.
  const terminalCutoff = new Date(
    nowMs - Math.min(policy.expiredPurgeMs, policy.finishedPurgeMs),
  ).toISOString();
  const result: RetentionSweepResult = {
    dryRun: opts.dryRun,
    roomsMarkedExpired: 0,
    roomsPurged: 0,
    matchesPurged: 0,
    playersPurged: 0,
    sessionsPurged: 0,
    historyPurged: 0,
    ratingsPurged: 0,
    orphanRatingsFound: 0,
    orphanRatingsPurged: 0,
    adminSessionsPurged: 0,
    orphansPurged: 0,
  };

  // 1. Salas `waiting` sin actividad: marcar expired solo si siguen sin
  // jugadores activos (incluye desconectados en gracia).
  const waiting = await opts.store.findWaitingRetentionCandidates(
    waitingCutoff,
    limit,
  );
  for (const candidate of waiting) {
    await opts.locks.run(candidate.code, async () => {
      const room = await opts.store.findRoomById(candidate._id);
      if (!room) return;
      const active = await opts.store.countActivePlayers(candidate._id);
      const decision = decideRoomRetention({
        status: room.status,
        lastActivityAt: room.lastActivityAt,
        nowMs,
        hasConnectedPlayers: active > 0,
        policy,
      });
      if (decision !== 'mark_expired') return;
      if (opts.dryRun) {
        result.roomsMarkedExpired += 1;
        return;
      }
      // Condicional a que la sala siga waiting y sin actividad: una
      // reconexión concurrente la invalida.
      if (
        await opts.store.markWaitingRoomExpired(
          candidate._id,
          waitingCutoff,
          nowIso,
        )
      ) {
        result.roomsMarkedExpired += 1;
      }
    });
  }

  // 2. Salas terminales antiguas: reclamar, borrar el padre y solo después
  // los hijos.
  const terminal = await opts.store.findRoomRetentionCandidates({
    statuses: ['expired', 'finished'],
    cutoffIso: terminalCutoff,
    limit,
  });
  for (const candidate of terminal) {
    await opts.locks.run(candidate.code, async () => {
      const room = await opts.store.findRoomById(candidate._id);
      if (!room) return;
      const active = await opts.store.countActivePlayers(candidate._id);
      const decision = decideRoomRetention({
        status: room.status,
        lastActivityAt: room.lastActivityAt,
        nowMs,
        hasConnectedPlayers: active > 0,
        policy,
      });
      if (decision !== 'purge') return;
      if (opts.dryRun) {
        result.roomsPurged += 1;
        return;
      }
      const token = randomUUID();
      if (
        !(await opts.store.claimRoomForRetention(
          candidate._id,
          terminalCutoff,
          token,
          nowIso,
        ))
      ) {
        return;
      }
      if (
        !(await opts.store.deleteClaimedRoom(
          candidate._id,
          token,
          terminalCutoff,
        ))
      ) {
        // La sala se reactivó: no se toca ningún hijo.
        return;
      }
      result.roomsPurged += 1;
      const { matchIds, hadMatch } = await collectRoomMatchIds(
        opts.store,
        candidate._id,
      );
      // Antes de borrar la partida: si esto falla, la partida sigue ahí y la
      // limpieza de huérfanos puede reintentar la cascada de valoraciones.
      result.ratingsPurged += await opts.store.deleteRatingsByMatchIds(
        matchIds,
      );
      await opts.store.deleteMatch(candidate._id);
      if (hadMatch) result.matchesPurged += 1;
      result.playersPurged += await opts.store.deletePlayersByRoom(
        candidate._id,
      );
      result.sessionsPurged += await opts.store.deleteSessionsByRoom(
        candidate._id,
      );
    });
  }

  // 3. Historial archivado y sesiones administrativas caducadas.
  const historyCutoff = new Date(
    nowMs - policy.matchHistoryRetentionMs,
  ).toISOString();
  const historyIds = await opts.store.listMatchHistoryBefore(
    historyCutoff,
    limit,
  );
  if (opts.dryRun) {
    result.historyPurged = historyIds.length;
  } else {
    // `match_history._id` es el id de partida: sus valoraciones caen con él.
    result.ratingsPurged += await opts.store.deleteRatingsByMatchIds(
      historyIds,
    );
    result.historyPurged = await opts.store.deleteMatchHistoryByIds(historyIds);
  }

  const adminIds = await opts.store.listAdminSessionsExpired(nowIso, limit);
  result.adminSessionsPurged = opts.dryRun
    ? adminIds.length
    : await opts.store.deleteAdminSessionsByIds(adminIds);

  // 3b. Valoraciones huérfanas heredadas: su matchId ya no existe ni como
  // partida vigente ni como historial. Lote limitado e idempotente; en dry-run
  // solo se cuentan. Se revalida cada grupo justo antes de borrar.
  const orphanRatingGroups = await opts.store.listOrphanRatingGroups(limit);
  result.orphanRatingsFound = orphanRatingGroups.reduce(
    (total, group) => total + group.count,
    0,
  );
  if (!opts.dryRun) {
    for (const group of orphanRatingGroups) {
      if (await opts.store.matchOrHistoryExists(group.matchId)) continue;
      result.orphanRatingsPurged += await opts.store.deleteRatingsByMatchIds([
        group.matchId,
      ]);
    }
  }

  // 4. Huérfanos: hijos de salas ya inexistentes (cascada interrumpida o
  // escritura tardía). La revalidación ocurre dentro del borrado.
  const orphanIds = await opts.store.listOrphanRoomIds(limit);
  for (const roomId of orphanIds) {
    if (opts.dryRun) {
      result.orphansPurged += 1;
    } else if (await opts.store.purgeOrphanChildren(roomId)) {
      result.orphansPurged += 1;
    }
  }

  return result;
}

export interface RoomPurgeOptions {
  store: GameStore;
  locks: KeyedMutex;
  code: string;
  /** La ruta admin ya exige owner; una partida en curso necesita confirmación. */
  allowInProgress?: boolean;
}

export type RoomPurgeOutcome =
  | { purged: false; reason: 'not_found' | 'in_progress' | 'concurrent' }
  | {
      purged: true;
      roomCode: string;
      /** El intento reanudó una marca persistente de una purga anterior. */
      resumed: boolean;
      matchesPurged: number;
      playersPurged: number;
      sessionsPurged: number;
      historyPurged: number;
      ratingsPurged: number;
    };

/**
 * Purga anticipada de TODOS los datos de una sala (petición de borrado).
 *
 * No aplica los umbrales de retención. La autorización es responsabilidad de
 * la ruta administrativa que la invoca (sesión owner + Origin de confianza).
 * El lock de sala evita purgar a la vez que una revancha o una entrada.
 *
 * Recuperación: se persiste una marca en la sala con los ids capturados en la
 * solicitud original. Los hijos se borran idempotentemente y la sala se borra
 * al final, condicionada a la marca: un fallo parcial deja la operación viva y
 * un segundo intento la reanuda.
 */
export async function purgeRoomNow(
  opts: RoomPurgeOptions,
): Promise<RoomPurgeOutcome> {
  const code = opts.code.trim().toUpperCase();
  return opts.locks.run(code, async () => {
    const ts = new Date().toISOString();
    const room = await opts.store.findRoomByCode(code);
    if (!room) return { purged: false, reason: 'not_found' };
    const resuming =
      typeof room.adminPurgeToken === 'string' &&
      room.adminPurgeToken !== '';
    if (!resuming && room.status === 'in_progress' && !opts.allowInProgress) {
      return { purged: false, reason: 'in_progress' };
    }

    let token = room.adminPurgeToken ?? randomUUID();
    let matchIds: string[] | undefined =
      room.adminPurgeMatchIds ?? undefined;
    let historyIds: string[] | undefined =
      room.adminPurgeHistoryIds ?? undefined;
    if (matchIds === undefined || historyIds === undefined) {
      const collected = await collectRoomMatchIds(opts.store, room._id);
      matchIds = collected.matchIds;
      historyIds = collected.historyIds;
    }
    if (!resuming) {
      const marked = await opts.store.markRoomForAdminPurge(
        room._id,
        token,
        ts,
        matchIds,
        historyIds,
      );
      if (!marked) {
        // Otra petición ganó la marca: se reutiliza la suya sin ampliar datos.
        const fresh = await opts.store.findRoomByCode(code);
        if (!fresh) return { purged: false, reason: 'not_found' };
        if (!fresh.adminPurgeToken) {
          return { purged: false, reason: 'concurrent' };
        }
        token = fresh.adminPurgeToken;
        matchIds = fresh.adminPurgeMatchIds ?? [];
        historyIds = fresh.adminPurgeHistoryIds ?? [];
      }
    }

    // Unión de ids capturados y estado vivo: un archivado concurrente también
    // cae. El historial se borra entero por roomId (identidad inmutable).
    const liveMatch = await opts.store.findMatch(room._id);
    const liveHistory = await opts.store.listMatchHistoryIds(room._id);
    const ratingIds = [
      ...new Set([
        ...matchIds,
        ...liveHistory,
        ...(liveMatch?.state?.id ? [liveMatch.state.id] : []),
      ]),
    ];
    const ratingsPurged =
      await opts.store.deleteRatingsByMatchIds(ratingIds);
    const historyPurged =
      await opts.store.deleteMatchHistoryByRoomId(room._id);
    await opts.store.deleteMatch(room._id);
    const playersPurged = await opts.store.deletePlayersByRoom(room._id);
    const sessionsPurged = await opts.store.deleteSessionsByRoom(room._id);

    if (!(await opts.store.deleteRoomWithPurgeMarker(room._id, token))) {
      // Otra operación pudo borrar la sala: si ya no existe, el resultado es
      // el mismo (idempotente). Si sigue ahí, no es nuestra marca.
      if (await opts.store.findRoomById(room._id)) {
        return { purged: false, reason: 'concurrent' };
      }
    }
    return {
      purged: true,
      roomCode: room.code,
      resumed: resuming,
      matchesPurged: liveMatch ? 1 : 0,
      playersPurged,
      sessionsPurged,
      historyPurged,
      ratingsPurged,
    };
  });
}
