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
  adminSessionsPurged: number;
  orphansPurged: number;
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
      const hadMatch = (await opts.store.findMatch(candidate._id)) !== null;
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
  result.historyPurged = opts.dryRun
    ? historyIds.length
    : await opts.store.deleteMatchHistoryByIds(historyIds);

  const adminIds = await opts.store.listAdminSessionsExpired(nowIso, limit);
  result.adminSessionsPurged = opts.dryRun
    ? adminIds.length
    : await opts.store.deleteAdminSessionsByIds(adminIds);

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
