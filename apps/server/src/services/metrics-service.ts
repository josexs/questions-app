import type { Db } from 'mongodb';
import type { MatchDoc, MatchHistoryDoc, RoomDoc } from '../db/store.js';

/**
 * Analítica operativa con datos propios (sin proveedores externos).
 *
 * Definiciones (verificadas contra el ciclo de vida del servidor):
 * - Sala creada: doc en `rooms` (fecha exacta: `createdAt`).
 * - Partida iniciada: existe doc en `matches` (viva) o en `match_history`
 *   (archivada). Los docs de `matches` solo se crean en startMatch.
 * - Partida completada: doc en `match_history` (se archiva al terminar) o
 *   doc vivo en `matches` con `state.status === 'finished'` (pendiente de
 *   archivar en la próxima revancha). Sin doble conteo: el archivado borra
 *   el doc vivo.
 * - Partida abandonada (stock): iniciada, sin completar y sala NO en curso
 *   (`room.status !== 'in_progress'`). No se infiere por inactividad sin más:
 *   exige intento previo y ausencia de finalización.
 * - Sala expirada (regla única del servidor: 0 jugadores activos):
 *   `room.status === 'expired'`. Se diferencia con/sin intento previo.
 * - En curso: doc vivo en `matches` con `state.status === 'in_progress'`
 *   (foto del momento, no serie temporal).
 *
 * Ventanas temporales: el periodo filtra creación de salas (`createdAt`) y
 * finalizaciones (`match_history.finishedAt`; vivas finalizadas por
 * `updatedAt` como aproximación documentada). Los docs vivos de `matches`
 * no guardan fecha de inicio, así que medias/distribuciones/top se calculan
 * sobre {completadas en ventana + vivas} y se etiquetan como tal. Los stocks
 * (abandonadas, expiradas, en curso) no dependen de la ventana.
 */

export type MetricsPeriod = '7d' | '30d' | '90d' | 'all';

export interface MetricsRange {
  from: string | null;
  to: string;
}

export interface MetricsOverview {
  period: MetricsPeriod;
  range: MetricsRange;
  previousRange: MetricsRange | null;
  rooms: {
    created: number;
    createdPrev: number | null;
    /** Cohorte creada en ventana que llegó a iniciar partida. */
    started: number;
    startedPrev: number | null;
    /** Cohorte creada en ventana que llegó a completar. */
    completed: number;
  };
  matches: {
    /** Eventos de finalización en ventana (history.finishedAt + vivas por updatedAt). */
    completed: number;
    completedPrev: number | null;
    /** Stocks (independientes de la ventana). */
    startedAll: number;
    completedAll: number;
    abandoned: number;
    expired: number;
    expiredWithAttempt: number;
    inProgress: number;
  };
  completionRate: number | null;
  cohortCompletionRate: number | null;
  avgRoundsPlayed: number | null;
  avgPlayers: number | null;
  roundsConfigDist: Array<{ rounds: number; count: number }>;
  votesCast: number;
  answersSubmitted: number;
  evolution: Array<{ day: string; rooms: number; completed: number }>;
  topQuestions: Array<{ id: string; text: string; times: number }>;
  notes: string[];
}

const DAY_MS = 86_400_000;

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function resolveMetricsRanges(period: MetricsPeriod, now: Date = new Date()): {
  current: { from: Date | null; to: Date };
  previous: { from: Date | null; to: Date } | null;
} {
  const to = new Date(now.getTime());
  if (period === 'all') return { current: { from: null, to }, previous: null };
  const days = period === '7d' ? 7 : period === '90d' ? 90 : 30;
  const from = new Date(to.getTime() - days * DAY_MS);
  return {
    current: { from, to },
    previous: { from: new Date(from.getTime() - days * DAY_MS), to: from },
  };
}

function rangeFilter(field: string, from: Date | null, to: Date): Record<string, unknown> {
  if (!from) return { [field]: { $lt: to.toISOString() } };
  return { [field]: { $gte: from.toISOString(), $lt: to.toISOString() } };
}

interface RoundAggInput {
  rounds: Array<{
    question?: { id?: string; text?: string };
    submissionsByPlayerId?: Record<string, unknown>;
    votesByVoterPlayerId?: Record<string, unknown>;
  }>;
  cfgRounds: number;
  nPlayers: number;
}

export async function getMetricsOverview(
  db: Db,
  range: { from: Date | null; to: Date },
  period: MetricsPeriod,
  previousRange: { from: Date | null; to: Date } | null,
): Promise<MetricsOverview> {
  const rooms = db.collection<RoomDoc>('rooms');
  const matches = db.collection<MatchDoc>('matches');
  const history = db.collection<MatchHistoryDoc>('match_history');
  const { from, to } = range;

  const createdFilter = from
    ? { createdAt: { $gte: from.toISOString(), $lt: to.toISOString() } }
    : { createdAt: { $lt: to.toISOString() } };

  // --- salas de la cohorte (solo _id + status) ---------------------------
  const cohortRooms = (await rooms
    .find(createdFilter, { projection: { _id: 1, status: 1 } })
    .toArray()) as Array<{ _id: string; status: string }>;
  const cohortIds = new Set(cohortRooms.map((r) => r._id));

  // --- conjuntos globales (solo ids) -------------------------------------
  const liveIds = (await matches.distinct('_id')) as unknown as string[];
  const historyRoomIds = (await history.distinct('roomId')) as unknown as string[];
  const startedRoomIds = new Set<string>([...liveIds, ...historyRoomIds]);
  const liveFinishedIds = new Set<string>(
    ((await matches.find({ 'state.status': 'finished' }, { projection: { _id: 1 } }).toArray()) as Array<{ _id: string }>).map(
      (d) => d._id,
    ),
  );
  const historyIds = (await history.distinct('_id')) as unknown as string[];
  const completedRoomIds = new Set<string>([...historyRoomIds, ...liveFinishedIds]);

  const inProgressIds = new Set<string>(
    ((await matches.find({ 'state.status': 'in_progress' }, { projection: { _id: 1 } }).toArray()) as Array<{ _id: string }>).map(
      (d) => d._id,
    ),
  );
  // Solo cuentan las partidas vivas en salas activas: un match en curso de
  // una sala expirada es un zombi (el motor ya no lo toca) y va a abandonadas.
  const inProgressRooms = inProgressIds.size
    ? new Set(
        (
          (await rooms
            .find({ _id: { $in: [...inProgressIds] } } as never, { projection: { _id: 1, status: 1 } })
            .toArray()) as Array<{ _id: string; status: string }>
        )
          .filter((r) => r.status === 'in_progress')
          .map((r) => r._id),
      )
    : new Set<string>();
  const inProgressCount = inProgressRooms.size;

  // Stocks: abandonadas (intento previo, sin completar, sala no en curso).
  const stockRoomIds = [...startedRoomIds].filter((id) => !completedRoomIds.has(id));
  const stockRooms = stockRoomIds.length
    ? ((await rooms
        .find({ _id: { $in: stockRoomIds } } as never, { projection: { _id: 1, status: 1 } })
        .toArray()) as Array<{ _id: string; status: string }>)
    : [];
  const abandoned = stockRooms.filter((r) => r.status !== 'in_progress').length;

  // Expiradas: stock actual (la transición no deja marca temporal propia).
  const expiredDocs = (await rooms
    .find({ status: 'expired' } as never, { projection: { _id: 1 } })
    .toArray()) as Array<{ _id: string }>;
  const expiredWithAttempt = expiredDocs.filter((d) => startedRoomIds.has(d._id)).length;

  // Cohorte: iniciadas y completadas.
  const cohortStarted = cohortRooms.filter((r) => startedRoomIds.has(r._id)).length;
  const cohortCompleted = cohortRooms.filter((r) => completedRoomIds.has(r._id)).length;

  // --- finalizaciones en ventana (eventos) --------------------------------
  const finishedFilter = from
    ? { finishedAt: { $gte: from.toISOString(), $lt: to.toISOString() } }
    : { finishedAt: { $lt: to.toISOString() } };
  const completedEvents = await history.countDocuments(finishedFilter as never);
  const liveFinishedInWindow = from
    ? await matches.countDocuments({
        'state.status': 'finished',
        updatedAt: { $gte: from.toISOString(), $lt: to.toISOString() },
      } as never)
    : await matches.countDocuments({ 'state.status': 'finished' });
  const completed = completedEvents + liveFinishedInWindow;

  // --- ventana anterior (solo titulares comparables) ----------------------
  let createdPrev: number | null = null;
  let completedPrev: number | null = null;
  let startedPrev: number | null = null;
  if (previousRange?.from) {
    const pf = {
      createdAt: { $gte: previousRange.from.toISOString(), $lt: previousRange.to.toISOString() },
    };
    const prevRooms = (await rooms
      .find(pf, { projection: { _id: 1 } })
      .toArray()) as Array<{ _id: string }>;
    createdPrev = prevRooms.length;
    startedPrev = prevRooms.filter((r) => startedRoomIds.has(r._id)).length;
    const prevFinished = await history.countDocuments({
      finishedAt: { $gte: previousRange.from.toISOString(), $lt: previousRange.to.toISOString() },
    } as never);
    const prevLiveFinished = await matches.countDocuments({
      'state.status': 'finished',
      updatedAt: { $gte: previousRange.from.toISOString(), $lt: previousRange.to.toISOString() },
    } as never);
    completedPrev = prevFinished + prevLiveFinished;
  }

  // --- evolución diaria (salas creadas + finalizaciones) -------------------
  const days: string[] = [];
  if (from) {
    const endDay = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
    for (let t = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())).getTime(); t < endDay; t += DAY_MS) {
      days.push(isoDay(new Date(t)));
    }
  }
  const roomsByDay = new Map<string, number>();
  if (days.length) {
    const perDay = (await rooms
      .aggregate([
        { $match: createdFilter },
        { $group: { _id: { $substr: ['$createdAt', 0, 10] }, n: { $sum: 1 } } },
      ])
      .toArray()) as Array<{ _id: string; n: number }>;
    for (const d of perDay) roomsByDay.set(d._id, d.n);
  } else {
    const span = (await rooms
      .aggregate([
        { $group: { _id: null, min: { $min: '$createdAt' }, max: { $max: '$createdAt' }, n: { $sum: 1 } } },
      ])
      .toArray()) as Array<{ min?: string; max?: string }>;
    if (span[0]?.min && span[0]?.max) {
      const start = Date.parse(span[0].min.slice(0, 10) + 'T00:00:00.000Z');
      const end = Date.parse(span[0].max.slice(0, 10) + 'T00:00:00.000Z');
      const capped: string[] = [];
      for (let t = start; t <= end && capped.length < 120; t += DAY_MS) capped.push(isoDay(new Date(t)));
      for (const d of capped) days.push(d);
      const perDay = (await rooms
        .aggregate([{ $group: { _id: { $substr: ['$createdAt', 0, 10] }, n: { $sum: 1 } } }])
        .toArray()) as Array<{ _id: string; n: number }>;
      for (const d of perDay) roomsByDay.set(d._id, d.n);
    }
  }
  const completedByDay = new Map<string, number>();
  if (days.length) {
    const perDay = (await history
      .aggregate([
        ...(from ? [{ $match: { finishedAt: { $gte: from.toISOString(), $lt: to.toISOString() } } }] : []),
        { $group: { _id: { $substr: ['$finishedAt', 0, 10] }, n: { $sum: 1 } } },
      ])
      .toArray()) as Array<{ _id: string; n: number }>;
    for (const d of perDay) completedByDay.set(d._id, d.n);
  }
  const evolution = days.map((day) => ({
    day,
    rooms: roomsByDay.get(day) ?? 0,
    completed: completedByDay.get(day) ?? 0,
  }));

  // --- agregados de partidas: historial en ventana + vivas ----------------
  // Solo subcampos necesarios (sin documentos completos en memoria).
  const histAgg = (await history
    .aggregate([
      ...(from ? [{ $match: { finishedAt: { $gte: from.toISOString(), $lt: to.toISOString() } } }] : []),
      {
        $project: {
          cfgRounds: '$state.config.rounds',
          nPlayers: { $size: { $ifNull: ['$state.players', []] } },
          nRoundsPlayed: { $size: { $ifNull: ['$state.rounds', []] } },
          rounds: {
            $map: {
              input: { $ifNull: ['$state.rounds', []] },
              as: 'r',
              in: {
                qid: '$$r.question.id',
                qtext: '$$r.question.text',
                nsub: { $size: { $objectToArray: { $ifNull: ['$$r.submissionsByPlayerId', {}] } } },
                nvotes: { $size: { $objectToArray: { $ifNull: ['$$r.votesByVoterPlayerId', {}] } } },
              },
            },
          },
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                matches: { $sum: 1 },
                players: { $sum: '$nPlayers' },
                roundsPlayed: { $sum: '$nRoundsPlayed' },
                answers: { $sum: { $sum: '$rounds.nsub' } },
                votes: { $sum: { $sum: '$rounds.nvotes' } },
              },
            },
          ],
          dist: [{ $group: { _id: '$cfgRounds', count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          top: [
            { $unwind: '$rounds' },
            { $match: { 'rounds.qid': { $ne: null } } },
            {
              $group: {
                _id: '$rounds.qid',
                times: { $sum: 1 },
                text: { $first: '$rounds.qtext' },
              },
            },
            { $sort: { times: -1, _id: 1 } },
            { $limit: 10 },
          ],
        },
      },
    ])
    .toArray()) as Array<{
    totals: Array<{ matches: number; players: number; roundsPlayed: number; answers: number; votes: number }>;
    dist: Array<{ _id: number; count: number }>;
    top: Array<{ _id: string; times: number; text: string }>;
  }>;

  const liveAgg = (await matches
    .aggregate([
      {
        $project: {
          cfgRounds: '$state.config.rounds',
          nPlayers: { $size: { $ifNull: ['$state.players', []] } },
          nRoundsPlayed: { $size: { $ifNull: ['$state.rounds', []] } },
          rounds: {
            $map: {
              input: { $ifNull: ['$state.rounds', []] },
              as: 'r',
              in: {
                qid: '$$r.question.id',
                qtext: '$$r.question.text',
                nsub: { $size: { $objectToArray: { $ifNull: ['$$r.submissionsByPlayerId', {}] } } },
                nvotes: { $size: { $objectToArray: { $ifNull: ['$$r.votesByVoterPlayerId', {}] } } },
              },
            },
          },
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                matches: { $sum: 1 },
                players: { $sum: '$nPlayers' },
                roundsPlayed: { $sum: '$nRoundsPlayed' },
                answers: { $sum: { $sum: '$rounds.nsub' } },
                votes: { $sum: { $sum: '$rounds.nvotes' } },
              },
            },
          ],
          dist: [{ $group: { _id: '$cfgRounds', count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          top: [
            { $unwind: '$rounds' },
            { $match: { 'rounds.qid': { $ne: null } } },
            {
              $group: {
                _id: '$rounds.qid',
                times: { $sum: 1 },
                text: { $first: '$rounds.qtext' },
              },
            },
            { $sort: { times: -1, _id: 1 } },
            { $limit: 10 },
          ],
        },
      },
    ])
    .toArray()) as Array<{
    totals: Array<{ matches: number; players: number; roundsPlayed: number; answers: number; votes: number }>;
    dist: Array<{ _id: number; count: number }>;
    top: Array<{ _id: string; times: number; text: string }>;
  }>;

  const ht = histAgg[0]?.totals[0];
  const lt = liveAgg[0]?.totals[0];
  const totMatches = (ht?.matches ?? 0) + (lt?.matches ?? 0);
  const totPlayers = (ht?.players ?? 0) + (lt?.players ?? 0);
  const totRoundsPlayed = (ht?.roundsPlayed ?? 0) + (lt?.roundsPlayed ?? 0);

  const distMap = new Map<number, number>();
  for (const d of [...(histAgg[0]?.dist ?? []), ...(liveAgg[0]?.dist ?? [])]) {
    if (typeof d._id === 'number') distMap.set(d._id, (distMap.get(d._id) ?? 0) + d.count);
  }
  const roundsConfigDist = [...distMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rounds, count]) => ({ rounds, count }));

  const topMap = new Map<string, { times: number; text: string }>();
  for (const t of [...(histAgg[0]?.top ?? []), ...(liveAgg[0]?.top ?? [])]) {
    const prev = topMap.get(t._id);
    topMap.set(t._id, { times: (prev?.times ?? 0) + t.times, text: prev?.text ?? t.text ?? t._id });
  }
  const topQuestions = [...topMap.entries()]
    .map(([id, v]) => ({ id, text: v.text, times: v.times }))
    .sort((a, b) => b.times - a.times || a.id.localeCompare(b.id))
    .slice(0, 10);

  const startedAll = startedRoomIds.size;
  const completedAll = historyIds.length + liveFinishedIds.size;

  return {
    period,
    range: { from: from ? from.toISOString() : null, to: to.toISOString() },
    previousRange: previousRange?.from
      ? { from: previousRange.from.toISOString(), to: previousRange.to.toISOString() }
      : null,
    rooms: {
      created: cohortIds.size,
      createdPrev,
      started: cohortStarted,
      startedPrev,
      completed: cohortCompleted,
    },
    matches: {
      completed,
      completedPrev,
      startedAll,
      completedAll,
      abandoned,
      expired: expiredDocs.length,
      expiredWithAttempt,
      inProgress: inProgressCount,
    },
    completionRate: startedAll > 0 ? completedAll / startedAll : null,
    cohortCompletionRate: cohortStarted > 0 ? cohortCompleted / cohortStarted : null,
    avgRoundsPlayed: totMatches > 0 ? totRoundsPlayed / totMatches : null,
    avgPlayers: totMatches > 0 ? totPlayers / totMatches : null,
    roundsConfigDist,
    votesCast: (ht?.votes ?? 0) + (lt?.votes ?? 0),
    answersSubmitted: (ht?.answers ?? 0) + (lt?.answers ?? 0),
    evolution,
    topQuestions,
    notes: [
      'stocks (abandonadas, expiradas, en curso) son foto actual, no serie temporal',
      'vivas finalizadas sin archivar se atribuyen por updatedAt',
    ],
  };
}
