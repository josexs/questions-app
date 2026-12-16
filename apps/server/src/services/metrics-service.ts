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
 *   puede tener varias partidas por revancha. `startedTotal` es histórico
 *   (no filtrable por periodo: los docs vivos no guardan fecha de inicio).
 * - Partida completada: `state.status === 'finished'` en cualquiera de las
 *   dos colecciones, deduplicando por `state.id`. `completedInPeriod` es el
 *   evento de finalización dentro de la ventana: historial por `finishedAt`
 *   (momento del archivado al pedir revancha) y vivas finalizadas por
 *   `updatedAt` (última escritura; aproximación documentada).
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
 * top de preguntas): partidas con actividad en la ventana (historial por
 * `finishedAt`; vivas por `updatedAt`), deduplicadas por `state.id`. La
 * distribución de rondas suma exactamente `stats.matches`.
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
    /** Finalizaciones dentro de la ventana (evento). */
    completedInPeriod: number;
    completedInPeriodPrev: number | null;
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

function inRange(iso: string | null | undefined, from: Date | null, to: Date): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  return (from === null || t >= from.getTime()) && t < to.getTime();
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

interface RoomMeta {
  _id: string;
  status: string;
  createdAt: string;
}

interface LiveMeta {
  matchId: string;
  roomId: string;
  status: string;
  updatedAt: string | null;
}

interface HistoryMeta {
  matchId: string;
  roomId: string;
  status: string;
  finishedAt: string | null;
}

interface RoundProjection {
  qid: string | null;
  qtext: string | null;
  qfmt: string | null;
  nsub: number;
  nvotes: number;
}

interface MatchSummary {
  matchId: string;
  cfgRounds: number;
  nPlayers: number;
  nRoundsPlayed: number;
  rounds: RoundProjection[];
}

function summaryPipeline(filter: Record<string, unknown> | null): Record<string, unknown>[] {
  return [
    ...(filter ? [{ $match: filter }] : []),
    {
      $project: {
        _id: 0,
        matchId: { $ifNull: ['$state.id', '$_id'] },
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
              qfmt: '$$r.question.responseFormat',
              nsub: { $size: { $objectToArray: { $ifNull: ['$$r.submissionsByPlayerId', {}] } } },
              nvotes: { $size: { $objectToArray: { $ifNull: ['$$r.votesByVoterPlayerId', {}] } } },
            },
          },
        },
      },
    },
  ];
}

function windowFilter(field: string, from: Date | null, to: Date): Record<string, unknown> {
  return from
    ? { [field]: { $gte: from.toISOString(), $lt: to.toISOString() } }
    : { [field]: { $lt: to.toISOString() } };
}

export async function getMetricsOverview(
  db: Db,
  range: { from: Date | null; to: Date },
  period: MetricsPeriod,
  previousRange: { from: Date | null; to: Date } | null,
): Promise<MetricsOverview> {
  const roomsCol = db.collection<RoomDoc>('rooms');
  const matchesCol = db.collection<MatchDoc>('matches');
  const historyCol = db.collection<MatchHistoryDoc>('match_history');
  const { from, to } = range;

  // --- metadatos mínimos (sin cargar documentos completos) -----------------
  const roomRows = (await roomsCol
    .find({}, { projection: { _id: 1, status: 1, createdAt: 1 } })
    .toArray()) as unknown as RoomMeta[];
  const liveRowsRaw = (await matchesCol
    .find({}, { projection: { _id: 1, 'state.id': 1, 'state.status': 1, updatedAt: 1 } })
    .toArray()) as unknown as Array<{
      _id: string;
      updatedAt?: string;
      state?: { id?: string; status?: string };
    }>;
  const histRowsRaw = (await historyCol
    .find({}, { projection: { _id: 1, roomId: 1, finishedAt: 1, 'state.id': 1, 'state.status': 1 } })
    .toArray()) as unknown as Array<{
      _id: string;
      roomId: string;
      finishedAt?: string;
      state?: { id?: string; status?: string };
    }>;

  const roomById = new Map(roomRows.map((r) => [r._id, r]));
  const live: LiveMeta[] = liveRowsRaw.map((d) => ({
    matchId: String(d.state?.id ?? d._id),
    roomId: d._id,
    status: d.state?.status ?? 'unknown',
    updatedAt: d.updatedAt ?? null,
  }));
  const history: HistoryMeta[] = histRowsRaw.map((d) => ({
    matchId: String(d.state?.id ?? d._id),
    roomId: d.roomId,
    status: d.state?.status ?? 'finished',
    finishedAt: d.finishedAt ?? null,
  }));

  // --- identidad de partida (dedupe matches + match_history) ----------------
  const matchStatus = new Map<string, string>();
  const allMatchRoom = new Map<string, string>();
  for (const m of history) {
    allMatchRoom.set(m.matchId, m.roomId);
    matchStatus.set(m.matchId, m.status === 'finished' ? 'finished' : m.status);
  }
  for (const m of live) {
    if (!allMatchRoom.has(m.matchId)) allMatchRoom.set(m.matchId, m.roomId);
    const prev = matchStatus.get(m.matchId);
    if (m.status === 'finished' || prev === 'finished') matchStatus.set(m.matchId, 'finished');
    else matchStatus.set(m.matchId, m.status);
  }
  const startedMatchIds = new Set(matchStatus.keys());
  const completedMatchIds = new Set(
    [...matchStatus.entries()].filter(([, status]) => status === 'finished').map(([id]) => id),
  );
  const activeInProgressIds = new Set(
    live
      .filter((m) => m.status === 'in_progress' && roomById.get(m.roomId)?.status === 'in_progress')
      .map((m) => m.matchId)
      .filter((id) => !completedMatchIds.has(id) && startedMatchIds.has(id)),
  );
  const inProgress = activeInProgressIds.size;
  const abandoned = [...startedMatchIds].filter(
    (id) => !completedMatchIds.has(id) && !activeInProgressIds.has(id),
  ).length;
  const startedTotal = startedMatchIds.size;
  const completedTotal = completedMatchIds.size;

  // --- salas con alguna partida / completada (por roomId) -------------------
  const startedRooms = new Set<string>([...live.map((m) => m.roomId), ...history.map((m) => m.roomId)]);
  const completedRooms = new Set<string>();
  for (const m of [...history, ...live]) {
    if (completedMatchIds.has(m.matchId)) completedRooms.add(m.roomId);
  }

  // --- stock actual: salas expiradas (desglose excluyente) ------------------
  const expiredRooms = roomRows.filter((r) => r.status === 'expired');
  const expiredNeverStarted = expiredRooms.filter((r) => !startedRooms.has(r._id)).length;
  const expiredCompleted = expiredRooms.filter((r) => completedRooms.has(r._id)).length;
  const expiredAbandoned = expiredRooms.filter(
    (r) => startedRooms.has(r._id) && !completedRooms.has(r._id),
  ).length;
  const expiredWithAttempt = expiredCompleted + expiredAbandoned;

  // --- cohortes de salas creadas en la ventana (actual y anterior) ----------
  const cohort = roomRows.filter((r) => inRange(r.createdAt, from, to));
  const cohortStarted = cohort.filter((r) => startedRooms.has(r._id)).length;
  const cohortCompleted = cohort.filter((r) => completedRooms.has(r._id)).length;
  let createdPrev: number | null = null;
  let startedPrev: number | null = null;
  let completedPrev: number | null = null;
  if (previousRange?.from) {
    const prevCohort = roomRows.filter((r) => inRange(r.createdAt, previousRange.from, previousRange.to));
    createdPrev = prevCohort.length;
    startedPrev = prevCohort.filter((r) => startedRooms.has(r._id)).length;
    completedPrev = prevCohort.filter((r) => completedRooms.has(r._id)).length;
  }

  // --- eventos de finalización (dedupe por match id) ------------------------
  // Para cada partida completada se elige una sola marca temporal: finishedAt
  // del historial si existe; si no, updatedAt del doc vivo finalizado.
  const completionTime = new Map<string, string>();
  for (const m of history) {
    if (completedMatchIds.has(m.matchId) && m.finishedAt) completionTime.set(m.matchId, m.finishedAt);
  }
  for (const m of live) {
    if (completedMatchIds.has(m.matchId) && m.updatedAt && !completionTime.has(m.matchId)) {
      completionTime.set(m.matchId, m.updatedAt);
    }
  }
  const countCompletedEvents = (fromDate: Date | null, toDate: Date): number => {
    let n = 0;
    for (const ts of completionTime.values()) if (inRange(ts, fromDate, toDate)) n += 1;
    return n;
  };
  const completedInPeriod = countCompletedEvents(from, to);
  const completedInPeriodPrev = previousRange?.from
    ? countCompletedEvents(previousRange.from, previousRange.to)
    : null;

  // --- evolución diaria (incluye el día de `to`) ----------------------------
  const roomEventDates = (fromDate: Date | null, toDate: Date): string[] =>
    roomRows
      .filter((r) => inRange(r.createdAt, fromDate, toDate))
      .map((r) => r.createdAt)
      .filter((v): v is string => typeof v === 'string');

  const completionDatesIn = (fromDate: Date | null, toDate: Date): string[] =>
    [...completionTime.values()].filter((ts) => inRange(ts, fromDate, toDate));

  let days: string[] = [];
  if (from) {
    const start = dayStartMs(from);
    const endDate = new Date(to.getTime() - 1);
    const end = dayStartMs(endDate);
    for (let t = start; t <= end && days.length < 370; t += DAY_MS) days.push(isoDay(new Date(t)));
  } else {
    const allDates = [...roomEventDates(null, to), ...completionDatesIn(null, to)];
    if (allDates.length) {
      const dayValues = allDates.map((d) => {
        const t = Date.parse(d);
        return Number.isFinite(t) ? isoDay(new Date(t)) : null;
      }).filter((d): d is string => d !== null).sort();
      if (dayValues.length) {
        const first = Date.parse(dayValues[0]! + 'T00:00:00.000Z');
        const last = Date.parse(dayValues[dayValues.length - 1]! + 'T00:00:00.000Z');
        const earliest = Math.max(first, last - 119 * DAY_MS);
        for (let t = earliest; t <= last; t += DAY_MS) days.push(isoDay(new Date(t)));
      }
    }
  }
  const daySet = new Set(days);
  const roomsByDay = new Map<string, number>();
  for (const ts of roomEventDates(from, to)) {
    const day = isoDay(new Date(Date.parse(ts)));
    if (daySet.has(day)) roomsByDay.set(day, (roomsByDay.get(day) ?? 0) + 1);
  }
  const completedByDay = new Map<string, number>();
  for (const ts of completionDatesIn(from, to)) {
    const day = isoDay(new Date(Date.parse(ts)));
    if (daySet.has(day)) completedByDay.set(day, (completedByDay.get(day) ?? 0) + 1);
  }
  const evolution = days.map((day) => ({
    day,
    rooms: roomsByDay.get(day) ?? 0,
    completed: completedByDay.get(day) ?? 0,
  }));

  // --- población de estadísticas: partidas con actividad en la ventana ------
  const liveSummaries = (await matchesCol
    .aggregate(summaryPipeline(windowFilter('updatedAt', from, to)))
    .toArray()) as unknown as MatchSummary[];
  const histSummaries = (await historyCol
    .aggregate(summaryPipeline(windowFilter('finishedAt', from, to)))
    .toArray()) as unknown as MatchSummary[];
  const summaries = new Map<string, MatchSummary>();
  // Historial primero; si el mismo match id existe en vivo (duplicado de
  // archivado), no se cuenta dos veces.
  for (const s of [...histSummaries, ...liveSummaries]) {
    const id = String(s.matchId);
    if (!summaries.has(id)) summaries.set(id, { ...s, matchId: id });
  }

  let players = 0;
  let roundsPlayed = 0;
  let answersSubmitted = 0;
  let votesCast = 0;
  const distMap = new Map<number, number>();
  const topMap = new Map<
    string,
    { id: string; times: number; text: string; responseFormat: string | null }
  >();
  for (const s of summaries.values()) {
    players += s.nPlayers ?? 0;
    roundsPlayed += s.nRoundsPlayed ?? 0;
    const cfg = Number.isFinite(s.cfgRounds) ? Number(s.cfgRounds) : 0;
    distMap.set(cfg, (distMap.get(cfg) ?? 0) + 1);
    for (const r of s.rounds ?? []) {
      answersSubmitted += r.nsub ?? 0;
      votesCast += r.nvotes ?? 0;
      if (typeof r.qid === 'string' && r.qid.length > 0) {
        // Clave id + texto + formato: una pregunta editada conserva el id pero
        // puede tener variantes en distintos snapshots; se clasifican por separado.
        const text = r.qtext ?? r.qid;
        const fmt = r.qfmt ?? null;
        const key = `${r.qid}\u0000${fmt ?? ''}\u0000${text}`;
        const prev = topMap.get(key);
        if (prev) prev.times += 1;
        else topMap.set(key, { id: r.qid, times: 1, text, responseFormat: fmt });
      }
    }
  }
  const statsMatches = summaries.size;
  const roundsConfigDist = [...distMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rounds, count]) => ({ rounds, count }));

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

  const roomToStarted = cohort.length > 0 ? cohortStarted / cohort.length : null;
  const roomToCompleted = cohort.length > 0 ? cohortCompleted / cohort.length : null;
  const matchCompletion = startedTotal > 0 ? completedTotal / startedTotal : null;

  return {
    period,
    range: { from: from ? from.toISOString() : null, to: to.toISOString() },
    previousRange: previousRange?.from
      ? { from: previousRange.from.toISOString(), to: previousRange.to.toISOString() }
      : null,
    rooms: {
      created: cohort.length,
      createdPrev,
      started: cohortStarted,
      startedPrev,
      completed: cohortCompleted,
      completedPrev,
      expired: expiredRooms.length,
      expiredNeverStarted,
      expiredCompleted,
      expiredAbandoned,
      expiredWithAttempt,
    },
    matches: {
      startedTotal,
      completedTotal,
      completedInPeriod,
      completedInPeriodPrev,
      abandoned,
      inProgress,
    },
    rates: {
      roomToStarted,
      roomToCompleted,
      matchCompletion,
    },
    stats: { matches: statsMatches },
    avgRoundsPlayed: statsMatches > 0 ? roundsPlayed / statsMatches : null,
    avgPlayers: statsMatches > 0 ? players / statsMatches : null,
    roundsConfigDist,
    votesCast,
    answersSubmitted,
    evolution,
    topQuestions: pickTop('question'),
    templateQuestions: pickTop('template'),
    incompleteQuestions: pickTop('incomplete'),
    notes: [
      'las partidas vivas no guardan fecha de inicio: el periodo usa updatedAt como última actividad (en finalizadas aproxima el fin)',
      'el historial archiva al pedir revancha: finishedAt es el momento del archivado',
      'abandonadas, salas expiradas y en curso son estados actuales, no series del periodo; una sala expirada puede estar completada o abandonada y se desglosa',
      'rondas, medias, respuestas, votos y top se calculan sobre partidas con actividad en el periodo; la distribución suma esa misma población',
      'las plantillas con hueco ____ de formato cartas/híbrido se separan del ranking de preguntas completas; las mal formadas se listan como incompletas',
    ],
  };
}
