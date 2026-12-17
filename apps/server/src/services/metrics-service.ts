import type { Db } from 'mongodb';
import type { MatchDoc, MatchHistoryDoc, RoomDoc } from '../db/store.js';

/**
 * Analítica operativa con datos propios (sin proveedores externos).
 *
 * Definiciones (verificadas contra el ciclo de vida del servidor):
 * - Sala creada: doc en `rooms` (fecha exacta: `createdAt`). Métrica de cohorte.
 * - Partida iniciada: cada partida es un doc único en `matches` (viva) o
 *   `match_history` (archivada al pedir revancha). Se identifica por
 *   `state.id` (no por `_id`: en `matches` el `_id` es el roomId). Una sala
 *   puede tener varias partidas por revancha. Las partidas nuevas registran
 *   `startedAt` (inicio real en servidor). Con baseline activo, solo cuentan
 *   partidas con `startedAt >= baselineAt`; las legadas sin `startedAt`
 *   quedan excluidas. Sin baseline se conserva la semántica histórica.
 * - Partida completada: `state.status === 'finished'` en cualquiera de las
 *   dos colecciones, deduplicando por `state.id`. La fecha de finalización
 *   verificable es `completedAt`, registrada por el servidor al pasar a
 *   `finished` y copiada al historial al archivar. Las partidas antiguas sin
 *   `completedAt` son completadas conocidas pero sin fecha de cierre: no se
 *   les asigna ningún día/periodo. En `match_history`, `finishedAt` es el
 *   momento de archivado al pedir revancha (nombre legado), nunca se usa
 *   como fecha de finalización.
 * - Partida en curso (stock actual): doc vivo con `state.status ===
 *   'in_progress'` y sala en `in_progress`. Las partidas zombis (vivas en
 *   salas expiradas/finalizadas) no son "en curso".
 * - Partida abandonada (stock actual): partida iniciada, no completada y no
 *   en curso (incluye zombis en salas expiradas). Puede solaparse con salas
 *   expiradas; se expone el desglose `rooms.expiredCompleted/Abandoned`.
 * - Sala expirada (stock actual, no serie temporal): `room.status ===
 *   'expired'` (regla única del servidor: 0 jugadores activos). Una sala
 *   expirada puede haber completado o abandonado una partida; se desglosa
 *   para que las categorías no parezcan excluyentes.
 *
 * Población de las métricas de juego (rondas, medias, respuestas, votos y
 * top de preguntas): partidas con actividad registrada en la ventana:
 * vivas por `updatedAt` (última actividad); históricas por `completedAt`
 * (finalización real). Las históricas legadas sin `completedAt` no pueden
 * asignarse a una ventana finita y solo se incluyen en "Todo". La
 * distribución de rondas suma exactamente `stats.matches`.
 *
 * Rendimiento: las consultas se resuelven con agregaciones MongoDB sobre
 * proyecciones mínimas, filtros temporales antes de recuperar datos e
 * índices aditivos (rooms.createdAt, matches.updatedAt/completedAt,
 * match_history.completedAt). No se cargan colecciones completas en memoria.
 */

export type MetricsPeriod = '7d' | '30d' | '90d' | 'all';

export interface MetricsRange {
  from: string | null;
  to: string;
}

export type QuestionClassification = 'question' | 'template' | 'incomplete';

export interface TopQuestion {
  id: string;
  text: string;
  times: number;
  responseFormat: string | null;
}

export interface MetricsOverview {
  period: MetricsPeriod;
  /** Inicio de la medición de actividad (`null` = histórico completo). */
  baselineAt: string | null;
  range: MetricsRange;
  previousRange: MetricsRange | null;
  /** Cohort de salas creadas en la ventana (actividad histórica de esa cohorte). */
  rooms: {
    created: number;
    createdPrev: number | null;
    /** Salas de la cohorte con al menos una partida iniciada. */
    started: number;
    startedPrev: number | null;
    /** Salas de la cohorte con al menos una partida completada. */
    completed: number;
    completedPrev: number | null;
    /** Stock actual: salas con status expired y su desglose excluyente. */
    expired: number;
    expiredNeverStarted: number;
    expiredCompleted: number;
    expiredAbandoned: number;
    expiredWithAttempt: number;
  };
  matches: {
    /** Histórico total de partidas únicas (vivas + archivo, dedupe por match id). */
    startedTotal: number;
    /** Histórico total de partidas completadas únicas. */
    completedTotal: number;
    /** Finalizaciones verificables (`completedAt`) dentro de la ventana. */
    completedInPeriod: number;
    completedInPeriodPrev: number | null;
    /** Partidas completadas sin `completedAt`: no asignables a un periodo. */
    completedUndated: number;
    /** Historial archivado en la ventana sin `completedAt` (fecha solo de archivo). */
    archivedUndatedInPeriod: number;
    /** Stocks actuales (no dependen de la ventana). */
    abandoned: number;
    inProgress: number;
  };
  rates: {
    /** Cohort: salas que iniciaron partida / salas creadas. */
    roomToStarted: number | null;
    /** Cohort: salas que completaron partida / salas creadas. */
    roomToCompleted: number | null;
    /** Histórico: partidas completadas / partidas iniciadas. */
    matchCompletion: number | null;
  };
  /** Población analizada por medias, distribución y top (partidas con actividad en la ventana). */
  stats: {
    matches: number;
  };
  avgRoundsPlayed: number | null;
  avgPlayers: number | null;
  roundsConfigDist: Array<{ rounds: number; count: number }>;
  votesCast: number;
  answersSubmitted: number;
  /** `completed` = finalizaciones verificables (`completedAt`) por día UTC. */
  evolution: Array<{ day: string; rooms: number; completed: number }>;
  /** Ranking de preguntas completas (sin hueco). */
  topQuestions: TopQuestion[];
  /** Plantillas legadas válidas: formato cards/hybrid con exactamente un hueco ____. */
  templateQuestions: TopQuestion[];
  /** Plantillas mal formadas (p. ej. hueco en free_text o marca ___ inconsistente). */
  incompleteQuestions: TopQuestion[];
  notes: string[];
}

const DAY_MS = 86_400_000;

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayStartMs(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Clasifica el texto de una pregunta de snapshot:
 * - `question`: sin marcas de hueco.
 * - `template`: plantilla legada válida (cards/hybrid con exactamente `____`).
 * - `incomplete`: hueco mal formado, en free_text o texto vacío.
 */
export function classifyQuestionText(
  text: string | null | undefined,
  responseFormat?: string | null,
): QuestionClassification {
  const value = (text ?? '').trim();
  if (!value) return 'incomplete';
  const markers = value.match(/_{2,}/g) ?? [];
  if (markers.length === 0) return 'question';
  if ((responseFormat === 'cards' || responseFormat === 'hybrid') && markers.length === 1 && markers[0] === '____') {
    return 'template';
  }
  return 'incomplete';
}

function normalizeBaseline(baselineAt: string | null): { iso: string; ms: number } | null {
  if (baselineAt === null) return null;
  const ms = Date.parse(baselineAt);
  if (!Number.isFinite(ms)) {
    throw new Error('El baseline de actividad no es una fecha válida.');
  }
  return { iso: new Date(ms).toISOString(), ms };
}

export function resolveMetricsRanges(
  period: MetricsPeriod,
  now: Date = new Date(),
  baselineAt: string | null = null,
): {
  current: { from: Date | null; to: Date };
  previous: { from: Date | null; to: Date } | null;
} {
  const to = new Date(now.getTime());
  const baseline = normalizeBaseline(baselineAt);
  if (period === 'all') return { current: { from: null, to }, previous: null };
  const days = period === '7d' ? 7 : period === '90d' ? 90 : 30;
  const requestedFrom = new Date(to.getTime() - days * DAY_MS);
  const from = baseline && baseline.ms > requestedFrom.getTime()
    ? new Date(baseline.ms)
    : requestedFrom;
  const previousFrom = new Date(requestedFrom.getTime() - days * DAY_MS);
  return {
    current: { from, to },
    // Solo se compara contra una ventana anterior completa y posterior al baseline.
    previous: baseline === null || previousFrom.getTime() >= baseline.ms
      ? { from: previousFrom, to: requestedFrom }
      : null,
  };
}

interface DayCountRow {
  _id: string;
  count: number;
}

interface RoomCohortRow {
  created: number;
  started: number;
  completed: number;
}

interface ExpiredRow {
  total: number;
  neverStarted: number;
  completed: number;
  abandoned: number;
}

interface RoomAggResult {
  current: RoomCohortRow[];
  previous: RoomCohortRow[];
  expired: ExpiredRow[];
  roomDays: DayCountRow[];
}

interface MatchMetaAggResult {
  totals: Array<{ started: number; completed: number; completedUndated: number }>;
  inProgressCandidates: Array<{ roomId: string }>;
  completionDaysCurrent: DayCountRow[];
  completionDaysPrev: DayCountRow[];
  archivedUndatedCurrent: Array<{ count: number }>;
}

interface StatsAggResult {
  summary: Array<{
    matches: number;
    players: number;
    roundsPlayed: number;
    answers: number;
    votes: number;
  }>;
  dist: Array<{ _id: number | null; count: number }>;
  questions: Array<{
    _id: { qid: string; qfmt: string | null; qtext: string | null };
    times: number;
  }>;
}

function isoRangeFilter(fromDate: Date | null, toDate: Date): Record<string, unknown> {
  const filter: Record<string, unknown> = { $lt: toDate.toISOString() };
  if (fromDate) filter.$gte = fromDate.toISOString();
  return filter;
}

function eventRangeFilter(fromDate: Date | null, toDate: Date): Record<string, unknown> {
  const filter: Record<string, unknown> = { $lt: toDate.toISOString(), $ne: null };
  if (fromDate) filter.$gte = fromDate.toISOString();
  return filter;
}

function windowFilter(field: string, fromDate: Date | null, toDate: Date): Record<string, unknown> {
  return {
    [field]: fromDate
      ? { $gte: fromDate.toISOString(), $lt: toDate.toISOString() }
      : { $lt: toDate.toISOString() },
  };
}

/** Etapas que añaden flags `hasStarted`/`hasCompleted` a cada sala. */
function roomMatchFlagsStages(baselineIso: string | null = null): Record<string, unknown>[] {
  const livePipeline: Record<string, unknown>[] = [
    ...(baselineIso ? [{ $match: { startedAt: { $gte: baselineIso } } }] : []),
    { $project: { _id: 0, status: { $ifNull: ['$state.status', 'unknown'] } } },
  ];
  const historyPipeline: Record<string, unknown>[] = [
    ...(baselineIso ? [{ $match: { startedAt: { $gte: baselineIso } } }] : []),
    { $project: { _id: 0, status: { $ifNull: ['$state.status', 'finished'] } } },
  ];
  return [
    {
      $lookup: {
        from: 'matches',
        localField: '_id',
        foreignField: '_id',
        as: 'liveM',
        pipeline: livePipeline,
      },
    },
    {
      $lookup: {
        from: 'match_history',
        localField: '_id',
        foreignField: 'roomId',
        as: 'histM',
        pipeline: historyPipeline,
      },
    },
    {
      $project: {
        hasStarted: { $gt: [{ $add: [{ $size: '$liveM' }, { $size: '$histM' }] }, 0] },
        hasCompleted: {
          $gt: [
            {
              $size: {
                $filter: {
                  input: { $concatArrays: ['$liveM', '$histM'] },
                  as: 'm',
                  cond: { $eq: ['$$m.status', 'finished'] },
                },
              },
            },
            0,
          ],
        },
      },
    },
  ];
}

function cohortRoomBranch(
  range: { from: Date | null; to: Date },
  baselineIso: string | null,
): Record<string, unknown>[] {
  return [
    { $match: { createdAt: isoRangeFilter(range.from, range.to) } },
    ...roomMatchFlagsStages(baselineIso),
    {
      $group: {
        _id: null,
        created: { $sum: 1 },
        started: { $sum: { $cond: ['$hasStarted', 1, 0] } },
        completed: { $sum: { $cond: ['$hasCompleted', 1, 0] } },
      },
    },
  ];
}

function summaryFields(): Record<string, unknown> {
  return {
    _id: 0,
    matchId: { $ifNull: ['$state.id', '$_id'] },
    cfgRounds: '$state.config.rounds',
    nPlayers: { $size: { $ifNull: ['$state.players', []] } },
    nRoundsPlayed: { $size: { $ifNull: ['$state.rounds', []] } },
    nAnswers: {
      $sum: {
        $map: {
          input: { $ifNull: ['$state.rounds', []] },
          as: 'r',
          in: {
            $size: {
              $objectToArray: { $ifNull: ['$$r.submissionsByPlayerId', {}] },
            },
          },
        },
      },
    },
    nVotes: {
      $sum: {
        $map: {
          input: { $ifNull: ['$state.rounds', []] },
          as: 'r',
          in: {
            $size: {
              $objectToArray: { $ifNull: ['$$r.votesByVoterPlayerId', {}] },
            },
          },
        },
      },
    },
    rounds: {
      $map: {
        input: { $ifNull: ['$state.rounds', []] },
        as: 'r',
        in: {
          qid: '$$r.question.id',
          qtext: '$$r.question.text',
          qfmt: '$$r.question.responseFormat',
        },
      },
    },
  };
}

function buildEvolutionDays(
  from: Date | null,
  to: Date,
  roomDays: DayCountRow[],
  completionDays: DayCountRow[],
): string[] {
  if (from) {
    const days: string[] = [];
    const start = dayStartMs(from);
    const endDate = new Date(to.getTime() - 1);
    const end = dayStartMs(endDate);
    for (let t = start; t <= end && days.length < 370; t += DAY_MS) days.push(isoDay(new Date(t)));
    return days;
  }
  const values = [...roomDays, ...completionDays]
    .map((d) => d._id)
    .filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  if (values.length === 0) return [];
  const days: string[] = [];
  const first = Date.parse(values[0]! + 'T00:00:00.000Z');
  const last = Date.parse(values[values.length - 1]! + 'T00:00:00.000Z');
  const earliest = Math.max(first, last - 119 * DAY_MS);
  for (let t = earliest; t <= last; t += DAY_MS) days.push(isoDay(new Date(t)));
  return days;
}

export async function getMetricsOverview(
  db: Db,
  range: { from: Date | null; to: Date },
  period: MetricsPeriod,
  previousRange: { from: Date | null; to: Date } | null,
  baselineAt: string | null = null,
): Promise<MetricsOverview> {
  const roomsCol = db.collection<RoomDoc>('rooms');
  const matchesCol = db.collection<MatchDoc>('matches');
  const historyCol = db.collection<MatchHistoryDoc>('match_history');
  const baseline = normalizeBaseline(baselineAt);
  const baselineIso = baseline?.iso ?? null;
  const baselineMs = baseline?.ms ?? null;
  const baselineDate = baselineMs !== null ? new Date(baselineMs) : null;
  const requestedFrom = range.from;
  const from = requestedFrom && baselineMs !== null && requestedFrom.getTime() < baselineMs
    ? new Date(baselineMs)
    : requestedFrom;
  const effectivePreviousRange = previousRange?.from
    && (baselineMs === null || previousRange.from.getTime() >= baselineMs)
    ? previousRange
    : null;
  const { to } = range;
  // Para "Todo" la ventana no tiene inicio visible, pero el baseline sí limita
  // los eventos diarios de la serie de evolución.
  const windowFrom = from ?? baselineDate;

  // --- salas: cohortes, stock expirado y serie diaria (agregado en MongoDB) ---
  const roomFacet: Record<string, unknown[]> = {
    current: cohortRoomBranch({ from: windowFrom, to }, baselineIso),
    previous: effectivePreviousRange?.from
      ? cohortRoomBranch(effectivePreviousRange, baselineIso)
      : [],
    expired: [
      {
        $match: {
          status: 'expired',
          ...(baselineIso ? { createdAt: { $gte: baselineIso } } : {}),
        },
      },
      ...roomMatchFlagsStages(baselineIso),
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          neverStarted: { $sum: { $cond: ['$hasStarted', 0, 1] } },
          completed: { $sum: { $cond: ['$hasCompleted', 1, 0] } },
          abandoned: { $sum: { $cond: [{ $and: ['$hasStarted', { $eq: ['$hasCompleted', false] }] }, 1, 0] } },
        },
      },
    ],
    roomDays: [
      { $match: { createdAt: isoRangeFilter(windowFrom, to) } },
      { $project: { _id: 0, day: { $substrBytes: ['$createdAt', 0, 10] } } },
      { $group: { _id: '$day', count: { $sum: 1 } } },
    ],
  };
  const roomAggRow = (await roomsCol.aggregate<RoomAggResult>([{ $facet: roomFacet }]).toArray())[0];
  const roomAgg: RoomAggResult = {
    current: roomAggRow?.current ?? [],
    previous: roomAggRow?.previous ?? [],
    expired: roomAggRow?.expired ?? [],
    roomDays: roomAggRow?.roomDays ?? [],
  };
  const currentCohort = roomAgg.current[0] ?? { created: 0, started: 0, completed: 0 };
  const previousCohort = effectivePreviousRange?.from
    ? (roomAgg.previous[0] ?? { created: 0, started: 0, completed: 0 })
    : null;
  const expiredRow = roomAgg.expired[0] ?? { total: 0, neverStarted: 0, completed: 0, abandoned: 0 };

  // --- identidad de partida (dedupe matches + match_history) y finalizaciones ---
  const liveMetaProject = {
    _id: 0,
    roomId: '$_id',
    matchId: { $ifNull: ['$state.id', '$_id'] },
    status: { $ifNull: ['$state.status', 'unknown'] },
    completedAt: { $ifNull: ['$completedAt', null] },
    finishedAt: null,
    source: { $literal: 'live' },
  };
  const historyMetaProject = {
    _id: 0,
    roomId: { $ifNull: ['$roomId', null] },
    matchId: { $ifNull: ['$state.id', '$_id'] },
    status: { $ifNull: ['$state.status', 'finished'] },
    completedAt: { $ifNull: ['$completedAt', null] },
    finishedAt: { $ifNull: ['$finishedAt', null] },
    source: { $literal: 'history' },
  };
  const currentEventFilter = eventRangeFilter(windowFrom, to);
  const prevEventFilter = effectivePreviousRange?.from
    ? eventRangeFilter(effectivePreviousRange.from, effectivePreviousRange.to)
    : null;
  const matchMetaFacet: Record<string, unknown[]> = {
    totals: [
      {
        $group: {
          _id: null,
          started: { $sum: 1 },
          completed: { $sum: '$finished' },
          completedUndated: {
            $sum: {
              $cond: [{ $and: [{ $eq: ['$finished', 1] }, { $eq: ['$completedAt', null] }] }, 1, 0],
            },
          },
        },
      },
    ],
    inProgressCandidates: [
      { $match: { finished: 0, liveInProgress: 1 } },
      { $project: { _id: 0, roomId: 1 } },
    ],
    completionDaysCurrent: [
      { $match: { finished: 1, completedAt: currentEventFilter } },
      { $group: { _id: { $substrBytes: ['$completedAt', 0, 10] }, count: { $sum: 1 } } },
    ],
    completionDaysPrev: prevEventFilter
      ? [
          { $match: { finished: 1, completedAt: prevEventFilter } },
          { $group: { _id: { $substrBytes: ['$completedAt', 0, 10] }, count: { $sum: 1 } } },
        ]
      : [],
    archivedUndatedCurrent: [
      { $match: { finished: 1, completedAt: null, archivedUndatedAt: currentEventFilter } },
      { $count: 'count' },
    ],
  };
  const matchMetaRow = (await matchesCol
    .aggregate<MatchMetaAggResult>([
      ...(baselineIso ? [{ $match: { startedAt: { $gte: baselineIso } } }] : []),
      { $project: liveMetaProject },
      {
        $unionWith: {
          coll: 'match_history',
          pipeline: [
            ...(baselineIso ? [{ $match: { startedAt: { $gte: baselineIso } } }] : []),
            { $project: historyMetaProject },
          ],
        },
      },
      {
        $group: {
          _id: '$matchId',
          roomId: { $first: '$roomId' },
          finished: { $max: { $cond: [{ $eq: ['$status', 'finished'] }, 1, 0] } },
          completedAt: {
            $max: {
              $cond: [
                { $and: [{ $eq: ['$status', 'finished'] }, { $ne: ['$completedAt', null] }] },
                '$completedAt',
                null,
              ],
            },
          },
          liveInProgress: {
            $max: {
              $cond: [
                { $and: [{ $eq: ['$source', 'live'] }, { $eq: ['$status', 'in_progress'] }] },
                1,
                0,
              ],
            },
          },
          archivedUndatedAt: {
            $max: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$source', 'history'] },
                    { $eq: ['$status', 'finished'] },
                    { $eq: ['$completedAt', null] },
                  ],
                },
                '$finishedAt',
                null,
              ],
            },
          },
        },
      },
      { $facet: matchMetaFacet },
    ])
    .toArray())[0];
  const matchMeta: MatchMetaAggResult = {
    totals: matchMetaRow?.totals ?? [],
    inProgressCandidates: matchMetaRow?.inProgressCandidates ?? [],
    completionDaysCurrent: matchMetaRow?.completionDaysCurrent ?? [],
    completionDaysPrev: matchMetaRow?.completionDaysPrev ?? [],
    archivedUndatedCurrent: matchMetaRow?.archivedUndatedCurrent ?? [],
  };
  const totals = matchMeta.totals[0] ?? { started: 0, completed: 0, completedUndated: 0 };
  const startedTotal = totals.started;
  const completedTotal = totals.completed;
  const completedUndated = totals.completedUndated;

  const candidateRoomIds = [...new Set(matchMeta.inProgressCandidates.map((r) => r.roomId).filter(Boolean))];
  const inProgress = candidateRoomIds.length
    ? await roomsCol.countDocuments({ _id: { $in: candidateRoomIds }, status: 'in_progress' })
    : 0;
  const abandoned = Math.max(0, startedTotal - completedTotal - inProgress);

  const completedInPeriod = matchMeta.completionDaysCurrent.reduce((sum, d) => sum + (d.count ?? 0), 0);
  const completedInPeriodPrev = effectivePreviousRange?.from
    ? matchMeta.completionDaysPrev.reduce((sum, d) => sum + (d.count ?? 0), 0)
    : null;
  const archivedUndatedInPeriod = matchMeta.archivedUndatedCurrent[0]?.count ?? 0;

  // --- evolución diaria: salas por createdAt y cierres verificables por completedAt ---
  const days = buildEvolutionDays(from, to, roomAgg.roomDays, matchMeta.completionDaysCurrent);
  const daySet = new Set(days);
  const roomsByDay = new Map<string, number>();
  for (const row of roomAgg.roomDays) {
    if (typeof row._id === 'string' && daySet.has(row._id)) roomsByDay.set(row._id, row.count);
  }
  const completedByDay = new Map<string, number>();
  for (const row of matchMeta.completionDaysCurrent) {
    if (typeof row._id === 'string' && daySet.has(row._id)) completedByDay.set(row._id, row.count);
  }
  const evolution = days.map((day) => ({
    day,
    rooms: roomsByDay.get(day) ?? 0,
    completed: completedByDay.get(day) ?? 0,
  }));

  // --- población de estadísticas: partidas con actividad en la ventana ------
  // Vivas: updatedAt (última actividad registrada). Históricas: completedAt
  // (finalización real); las históricas sin completedAt no se asignan a una
  // ventana finita y solo entran cuando el periodo es "Todo".
  const statsLiveFilter = windowFilter('updatedAt', from, to);
  const statsHistoryFilter = from
    ? { completedAt: { $gte: from.toISOString(), $lt: to.toISOString() } }
    : {};
  const statsLiveMatchFilter = baselineIso
    ? { ...statsLiveFilter, startedAt: { $gte: baselineIso } }
    : statsLiveFilter;
  const statsHistoryMatchFilter = baselineIso
    ? { ...statsHistoryFilter, startedAt: { $gte: baselineIso } }
    : statsHistoryFilter;
  const statsPipeline: Record<string, unknown>[] = [
    { $match: statsLiveMatchFilter },
    { $project: { ...summaryFields(), sourcePriority: { $literal: 1 } } },
    {
      $unionWith: {
        coll: 'match_history',
        pipeline: [
          ...(Object.keys(statsHistoryMatchFilter).length ? [{ $match: statsHistoryMatchFilter }] : []),
          { $project: { ...summaryFields(), sourcePriority: { $literal: 0 } } },
        ],
      },
    },
    // Historial primero (priority 0) y dedupe por id de partida entre colecciones.
    { $sort: { matchId: 1, sourcePriority: 1 } },
    { $group: { _id: '$matchId', doc: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$doc' } },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              matches: { $sum: 1 },
              players: { $sum: { $ifNull: ['$nPlayers', 0] } },
              roundsPlayed: { $sum: { $ifNull: ['$nRoundsPlayed', 0] } },
              answers: { $sum: { $ifNull: ['$nAnswers', 0] } },
              votes: { $sum: { $ifNull: ['$nVotes', 0] } },
            },
          },
        ],
        dist: [{ $group: { _id: '$cfgRounds', count: { $sum: 1 } } }],
        questions: [
          { $unwind: '$rounds' },
          { $match: { 'rounds.qid': { $type: 'string', $ne: '' } } },
          {
            $group: {
              _id: { qid: '$rounds.qid', qfmt: '$rounds.qfmt', qtext: '$rounds.qtext' },
              times: { $sum: 1 },
            },
          },
        ],
      },
    },
  ];
  const statsAggRow = (await matchesCol
    .aggregate<StatsAggResult>(statsPipeline, { allowDiskUse: true })
    .toArray())[0];
  const statsAgg: StatsAggResult = {
    summary: statsAggRow?.summary ?? [],
    dist: statsAggRow?.dist ?? [],
    questions: statsAggRow?.questions ?? [],
  };
  const summaryRow = statsAgg.summary[0] ?? { matches: 0, players: 0, roundsPlayed: 0, answers: 0, votes: 0 };
  const statsMatches = summaryRow.matches ?? 0;
  const roundsConfigDist = statsAgg.dist
    .map((row) => ({
      rounds: typeof row._id === 'number' && Number.isFinite(row._id) ? row._id : 0,
      count: row.count ?? 0,
    }))
    .sort((a, b) => a.rounds - b.rounds);

  const topMap = new Map<
    string,
    { id: string; times: number; text: string; responseFormat: string | null }
  >();
  for (const row of statsAgg.questions) {
    const qid = row._id?.qid;
    if (typeof qid !== 'string' || qid.length === 0) continue;
    const fmt = typeof row._id?.qfmt === 'string' ? row._id.qfmt : null;
    const text = typeof row._id?.qtext === 'string' ? row._id.qtext : qid;
    const key = `${qid}\u0000${fmt ?? ''}\u0000${text}`;
    const prev = topMap.get(key);
    if (prev) prev.times += row.times ?? 0;
    else topMap.set(key, { id: qid, times: row.times ?? 0, text, responseFormat: fmt });
  }

  const allTop: Array<TopQuestion & { kind: QuestionClassification }> = [...topMap.values()].map((v) => ({
    id: v.id,
    text: v.text ?? v.id,
    times: v.times,
    responseFormat: v.responseFormat,
    kind: classifyQuestionText(v.text, v.responseFormat),
  }));
  const byTimes = (a: TopQuestion, b: TopQuestion) =>
    b.times - a.times || a.id.localeCompare(b.id) || a.text.localeCompare(b.text);
  const pickTop = (kind: QuestionClassification): TopQuestion[] =>
    allTop
      .filter((q) => q.kind === kind)
      .sort(byTimes)
      .slice(0, 10)
      .map(({ id, text, times, responseFormat }) => ({ id, text, times, responseFormat }));

  const roomToStarted = currentCohort.created > 0 ? currentCohort.started / currentCohort.created : null;
  const roomToCompleted = currentCohort.created > 0 ? currentCohort.completed / currentCohort.created : null;
  const matchCompletion = startedTotal > 0 ? completedTotal / startedTotal : null;

  return {
    period,
    baselineAt: baselineIso,
    range: { from: from ? from.toISOString() : null, to: to.toISOString() },
    previousRange: effectivePreviousRange?.from
      ? { from: effectivePreviousRange.from.toISOString(), to: effectivePreviousRange.to.toISOString() }
      : null,
    rooms: {
      created: currentCohort.created,
      createdPrev: previousCohort ? previousCohort.created : null,
      started: currentCohort.started,
      startedPrev: previousCohort ? previousCohort.started : null,
      completed: currentCohort.completed,
      completedPrev: previousCohort ? previousCohort.completed : null,
      expired: expiredRow.total,
      expiredNeverStarted: expiredRow.neverStarted,
      expiredCompleted: expiredRow.completed,
      expiredAbandoned: expiredRow.abandoned,
      expiredWithAttempt: expiredRow.completed + expiredRow.abandoned,
    },
    matches: {
      startedTotal,
      completedTotal,
      completedInPeriod,
      completedInPeriodPrev,
      completedUndated,
      archivedUndatedInPeriod,
      abandoned,
      inProgress,
    },
    rates: {
      roomToStarted,
      roomToCompleted,
      matchCompletion,
    },
    stats: { matches: statsMatches },
    avgRoundsPlayed: statsMatches > 0 ? (summaryRow.roundsPlayed ?? 0) / statsMatches : null,
    avgPlayers: statsMatches > 0 ? (summaryRow.players ?? 0) / statsMatches : null,
    roundsConfigDist,
    votesCast: summaryRow.votes ?? 0,
    answersSubmitted: summaryRow.answers ?? 0,
    evolution,
    topQuestions: pickTop('question'),
    templateQuestions: pickTop('template'),
    incompleteQuestions: pickTop('incomplete'),
    notes: [
      'una partida completada solo se fecha con completedAt, registrado por el servidor al cerrar la partida; las partidas antiguas sin completedAt se cuentan como completadas pero no se asignan a ningún día o periodo',
      'el historial guarda finishedAt como momento de archivado al pedir revancha, no como fecha de finalización; las archivadas sin completedAt solo se reportan como archivadas sin fecha de cierre',
      'abandonadas, salas expiradas y en curso son estados actuales, no series del periodo; una sala expirada puede estar completada o abandonada y se desglosa',
      'las partidas nuevas registran startedAt (inicio real). Con baseline activo, las métricas solo incluyen partidas con startedAt >= baseline; las partidas legadas sin startedAt quedan excluidas y se recuperan al limpiar el baseline. Sin baseline se conserva la semántica histórica.',
      'rondas, medias, respuestas, votos y top se calculan sobre partidas con actividad en el periodo (vivas por updatedAt; históricas por completedAt; las históricas sin completedAt solo entran en Todo); la distribución suma esa misma población',
      'las plantillas con hueco ____ de formato cartas/híbrido se separan del ranking de preguntas completas; las mal formadas se listan como incompletas',
    ],
  };
}
