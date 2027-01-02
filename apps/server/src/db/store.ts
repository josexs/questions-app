import type { Db, ObjectId } from 'mongodb';
import type { RoomConfig } from '@party/domain';
import type { QuestionHistoryByMode } from '@party/protocol';
import type { MatchState } from '@party/domain';
import type { CardKind, StudioStatus } from '@party/content';

// ---------------------------------------------------------------------------
// Documentos (camelCase; _id = id estable heredado de SQLite)
// ---------------------------------------------------------------------------

export interface RoomDoc {
  _id: string;
  code: string;
  status: string;
  hostPlayerId: string;
  config: RoomConfig;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  /** IDs de preguntas ya vistas por modo, sembrados por el dispositivo del anfitrión. Solo ids; nunca alias/IP. */
  recentQuestionIdsByMode?: QuestionHistoryByMode;
  /** Reclamación temporal del barrido de retención (token y fecha). */
  retentionClaim?: string | null;
  retentionClaimedAt?: string | null;
  /**
   * Purga anticipada en curso: marca persistente para reanudar tras un fallo
   * parcial. Guarda los ids capturados en la solicitud original.
   */
  adminPurgeToken?: string | null;
  adminPurgeStartedAt?: string | null;
  adminPurgeMatchIds?: string[];
  adminPurgeHistoryIds?: string[];
}

export interface PlayerDoc {
  _id: string;
  roomId: string;
  alias: string;
  normalizedAlias: string;
  isHost: boolean;
  connectionStatus: 'connected' | 'disconnected' | 'left';
  /** true salvo 'left': alimenta el índice único parcial de alias. */
  active: boolean;
  joinedAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
  adultAccepted: boolean;
  /**
   * Generación de conexión: incrementa en cada bind/reconnect. Una
   * desconexión solo se aplica si su generación sigue siendo la vigente.
   * Opcional para documentos anteriores al campo (se tratan como legado).
   */
  connectionEpoch?: number;
}

export interface SessionDoc {
  _id: string;
  roomId: string;
  playerId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface MatchDoc {
  /** _id = roomId */
  _id: string;
  state: MatchState;
  updatedAt: string;
  /** Momento server-side de inicio de la partida (solo partidas nuevas). */
  startedAt?: string;
  /** Momento server-side en que la partida pasó a `finished` (solo partidas nuevas). */
  completedAt?: string | null;
}

export interface MatchHistoryDoc {
  /** _id = id de la partida archivada (UUID único por partida) */
  _id: string;
  roomId: string;
  /**
   * Momento de archivado al pedir revancha (nombre legado). NO es la fecha
   * de finalización de la partida.
   */
  finishedAt: string;
  /** Momento real de inicio, copiado de `matches.startedAt` si existe. */
  startedAt?: string;
  /** Momento real de finalización, copiado de `matches.completedAt` si existe. */
  completedAt?: string | null;
  state: MatchState;
}

export interface StudioUnitAnswer {
  id: string;
  text: string;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudioCardDoc {
  _id: string;
  kind: CardKind;
  mode: 'familiar' | 'adult' | 'chaos';
  responseFormat: 'cards' | 'free_text' | 'hybrid' | null;
  text: string;
  category: string;
  status: StudioStatus;
  source: 'base' | 'manual' | 'ai' | 'import';
  effect: unknown;
  contentRating: 'familiar' | 'adult';
  tags: string[];
  /** Unidad editorial (nuevo modelo): respuestas propias anidadas. Ausente = tarjeta plana legada. */
  answers?: StudioUnitAnswer[];
  /** Si la pregunta admite respuesta libre además de elegir carta. Solo preguntas unidad. */
  allowFreeText?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StudioHistoryDoc {
  _id?: ObjectId;
  cardId: string;
  changedAt: string;
  change: string;
  note: string;
}

export interface StudioProposalDoc {
  _id: string;
  mode: string;
  title: string;
  status: string;
  raw: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface StudioProposalItemDoc {
  _id: string;
  proposalId: string;
  kind: 'question' | 'answer';
  text: string;
  responseFormat: 'cards' | 'free_text' | 'hybrid' | null;
  category: string;
  status: string;
  combos: unknown[];
  note: string;
  cardId: string | null;
  /** Unidad editorial v2: respuestas propias propuestas con la pregunta. */
  answers?: Array<{ text: string; category?: string | undefined; note?: string | undefined }> | undefined;
  allowFreeText?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

// ---------------------------------------------------------------------------
// Valoraciones editoriales de preguntas (👍/👎). Separadas de partidas y
// snapshots: sobreviven al cierre de partidas y a reinicios del servidor.
// ---------------------------------------------------------------------------

export type RatingValue = 'up' | 'down';

export interface QuestionRatingDoc {
  /** _id determinista `${matchId}:${questionCardId}:${playerId}`: el upsert es atómico e idempotente. */
  _id: string;
  matchId: string;
  questionCardId: string;
  playerId: string;
  value: RatingValue;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionRatingStatsDoc {
  /** _id = questionCardId. Agregado de lectura; la fuente de verdad es question_ratings. */
  _id: string;
  up: number;
  down: number;
  total: number;
  /** up / (up + down) * 100 con 1 decimal; 0 cuando no hay valoraciones. */
  approvalPct: number;
  updatedAt: string;
}

export interface RatingStats {
  cardId: string;
  up: number;
  down: number;
  total: number;
  approvalPct: number;
}

export function ratingStatsOf(cardId: string, up: number, down: number): RatingStats {
  const total = up + down;
  return {
    cardId,
    up,
    down,
    total,
    approvalPct: total === 0 ? 0 : Math.round((up / total) * 1000) / 10,
  };
}

export class MongoRatingsStore {
  constructor(private db: Db) {}

  async ensureRatingIndexes(): Promise<void> {
    await this.db.collection<QuestionRatingDoc>('question_ratings').createIndex(
      { matchId: 1, questionCardId: 1, playerId: 1 }, { unique: true },
    );
    await this.db.collection<QuestionRatingDoc>('question_ratings').createIndex({ questionCardId: 1 });
  }

  /**
   * Upsert atómico de una valoración. Devuelve el valor previo (o null si es
   * nueva) para que el llamador ajuste contadores solo por el delta.
   */
  async upsertRating(input: { matchId: string; questionCardId: string; playerId: string; value: RatingValue; nowIso: string }): Promise<{ previous: RatingValue | null; value: RatingValue }> {
    const _id = `${input.matchId}:${input.questionCardId}:${input.playerId}`;
    const res = await this.db.collection<QuestionRatingDoc>('question_ratings').findOneAndUpdate(
      { _id },
      {
        $set: { matchId: input.matchId, questionCardId: input.questionCardId, playerId: input.playerId, value: input.value, updatedAt: input.nowIso },
        $setOnInsert: { createdAt: input.nowIso },
      },
      { upsert: true, returnDocument: 'before', includeResultMetadata: true },
    );
    const before = res.value?.value ?? null;
    return { previous: before, value: input.value };
  }

  async getRating(matchId: string, questionCardId: string, playerId: string): Promise<QuestionRatingDoc | null> {
    return this.db.collection<QuestionRatingDoc>('question_ratings').findOne({
      _id: `${matchId}:${questionCardId}:${playerId}`,
    });
  }

  async getStats(cardIds: string[]): Promise<RatingStats[]> {
    if (cardIds.length === 0) return [];
    const rows = await this.db.collection<QuestionRatingStatsDoc>('studio_question_stats')
      .find({ _id: { $in: cardIds } }).toArray();
    const byId = new Map(rows.map((r) => [r._id, r]));
    return cardIds.map((id) => {
      const r = byId.get(id);
      return r ? ratingStatsOf(id, r.up, r.down) : ratingStatsOf(id, 0, 0);
    });
  }

  /** Ajuste atómico de contadores por delta (p. ej. nueva: +1 up; cambio: +1 up, -1 down). */
  async applyStatsDelta(cardId: string, dUp: number, dDown: number, nowIso: string): Promise<void> {
    if (dUp === 0 && dDown === 0) return;
    await this.db.collection<QuestionRatingStatsDoc>('studio_question_stats').updateOne(
      { _id: cardId },
      [
        {
          $set: {
            up: { $add: [{ $ifNull: ['$up', 0] }, dUp] },
            down: { $add: [{ $ifNull: ['$down', 0] }, dDown] },
            updatedAt: nowIso,
          },
        },
        {
          $set: {
            total: { $add: ['$up', '$down'] },
            approvalPct: {
              $cond: [
                { $eq: [{ $add: ['$up', '$down'] }, 0] },
                0,
                { $round: [{ $multiply: [{ $divide: ['$up', { $add: ['$up', '$down'] }] }, 100] }, 1] },
              ],
            },
          },
        },
      ],
      { upsert: true },
    );
  }

  /**
   * Reconciliación: reconstruye `studio_question_stats` desde la fuente de
   * verdad (`question_ratings`). Idempotente; repara cualquier deriva causada
   * por un fallo entre el upsert y el ajuste de contadores.
   */
  async reconcileStats(): Promise<{ cards: number; ratings: number }> {
    const grouped = await this.db.collection<QuestionRatingDoc>('question_ratings').aggregate<{ _id: string; up: number; down: number }>([
      {
        $group: {
          _id: '$questionCardId',
          up: { $sum: { $cond: [{ $eq: ['$value', 'up'] }, 1, 0] } },
          down: { $sum: { $cond: [{ $eq: ['$value', 'down'] }, 1, 0] } },
        },
      },
    ]).toArray();
    const now = new Date().toISOString();
    if (grouped.length > 0) {
      await this.db.collection<QuestionRatingStatsDoc>('studio_question_stats').bulkWrite(
        grouped.map((g) => ({
          updateOne: {
            filter: { _id: g._id },
            update: { $set: { ...ratingStatsOf(g._id, g.up, g.down), updatedAt: now } },
            upsert: true,
          },
        })),
      );
    }
    // Limpia contadores de tarjetas sin ninguna valoración (quedaron a cero).
    await this.db.collection<QuestionRatingStatsDoc>('studio_question_stats').deleteMany({ total: 0 });
    const ratings = await this.db.collection('question_ratings').countDocuments();
    return { cards: grouped.length, ratings };
  }

  async countRatings(): Promise<number> {
    return this.db.collection('question_ratings').countDocuments();
  }
}

// ---------------------------------------------------------------------------
// GameStore: toda la persistencia del juego, sin SQL en los servicios
// ---------------------------------------------------------------------------

export interface GameStore {
  // rooms
  insertRoom(doc: RoomDoc): Promise<void>;
  findRoomByCode(code: string): Promise<RoomDoc | null>;
  findRoomById(id: string): Promise<RoomRowLite | null>;
  updateRoom(id: string, patch: Partial<RoomDoc>): Promise<void>;
  roomCodeExists(code: string): Promise<boolean>;
  // players
  insertPlayer(doc: PlayerDoc): Promise<void>;
  findPlayersByRoom(roomId: string): Promise<PlayerDoc[]>;
  findPlayerById(id: string): Promise<PlayerDoc | null>;
  countActivePlayers(roomId: string): Promise<number>;
  findActiveAlias(roomId: string, normalizedAlias: string): Promise<PlayerDoc | null>;
  updatePlayer(id: string, patch: Partial<PlayerDoc>): Promise<void>;
  /**
   * Marca la conexión como vigente e incrementa su generación de forma
   * atómica. Devuelve la generación nueva.
   */
  claimPlayerConnection(id: string, ts: string): Promise<number>;
  /**
   * Aplica una desconexión solo si `epoch` sigue siendo la generación
   * vigente del jugador (o si es undefined: socket legado sin generación).
   * Devuelve true si la desconexión se aplicó.
   */
  disconnectPlayerIfCurrent(id: string, epoch: number | undefined, ts: string): Promise<boolean>;
  /** Marca salida definitiva (connectionStatus 'left' + active=false, atómico). */
  markPlayerLeft(id: string, ts: string): Promise<void>;
  clearHosts(roomId: string): Promise<void>;
  // sessions
  insertSession(doc: SessionDoc): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionDoc | null>;
  findSessionById(id: string): Promise<SessionDoc | null>;
  findSessionByPlayerId(playerId: string): Promise<SessionDoc | null>;
  updateSession(id: string, patch: Partial<SessionDoc>): Promise<void>;
  findExpiredSessions(nowIso: string): Promise<Array<{ session: SessionDoc; roomCode: string }>>;
  findOrphanedSessions(): Promise<SessionDoc[]>;
  // matches
  findMatch(roomId: string): Promise<MatchDoc | null>;
  upsertMatch(
    roomId: string,
    state: MatchState,
    updatedAt: string,
    completedAt?: string | null,
    startedAt?: string,
  ): Promise<void>;
  deleteMatch(roomId: string): Promise<void>;
  listMatchRoomIds(): Promise<string[]>;
  /** Archiva una partida terminada antes de reemplazarla (historial, nunca se muta). */
  insertMatchHistory(doc: MatchHistoryDoc): Promise<void>;
  listMatchHistoryIds(roomId: string): Promise<string[]>;
  /**
   * IDs de preguntas usadas en partidas recientes de esta sala y modo
   * (historial archivado). Se usa para evitar repeticiones entre partidas.
   */
  listRecentQuestionIdsByRoom(roomId: string, mode: string, limitMatches: number): Promise<string[]>;

  // --- Retención (solo barrido; nunca operaciones de juego) ---
  /** Salas terminales antiguas, solo ids y código. */
  findRoomRetentionCandidates(opts: { statuses: string[]; cutoffIso: string; limit: number }): Promise<Array<{ _id: string; code: string }>>;
  /** Salas `waiting` sin actividad suficiente para expirar. */
  findWaitingRetentionCandidates(cutoffIso: string, limit: number): Promise<Array<{ _id: string; code: string }>>;
  /** Reclama una sala terminal con token caducable. */
  claimRoomForRetention(id: string, cutoffIso: string, token: string, ts: string): Promise<boolean>;
  /** Borra el padre solo si sigue terminal y con la reclamación vigente. */
  deleteClaimedRoom(id: string, token: string, cutoffIso: string): Promise<boolean>;
  /** Marca `expired` una sala `waiting` si sigue sin actividad. */
  markWaitingRoomExpired(id: string, cutoffIso: string, ts: string): Promise<boolean>;
  deletePlayersByRoom(roomId: string): Promise<number>;
  deleteSessionsByRoom(roomId: string): Promise<number>;
  /** Borra la sala por id (purga anticipada autorizada). */
  deleteRoomById(id: string): Promise<boolean>;
  /** Marca la sala para purga anticipada solo si aún no tiene marca. */
  markRoomForAdminPurge(id: string, token: string, ts: string, matchIds: string[], historyIds: string[]): Promise<boolean>;
  /** Borra la sala solo si conserva la marca de purga indicada. */
  deleteRoomWithPurgeMarker(id: string, token: string): Promise<boolean>;
  /** Valoraciones 👍/👎 de las partidas indicadas (ids de partida). */
  deleteRatingsByMatchIds(matchIds: string[]): Promise<number>;
  /** Grupos (matchId y nº de valoraciones) sin partida ni historial. */
  listOrphanRatingGroups(limit: number): Promise<Array<{ matchId: string; count: number }>>;
  /** Revalidación puntual antes de borrar un grupo huérfano. */
  matchOrHistoryExists(matchId: string): Promise<boolean>;
  /** roomIds con hijos pero sin sala (para limpieza de huérfanos). */
  listOrphanRoomIds(limit: number): Promise<string[]>;
  /** Borra hijos de una sala inexistente; revalida justo antes. */
  purgeOrphanChildren(roomId: string): Promise<boolean>;
  listMatchHistoryBefore(cutoffIso: string, limit: number): Promise<string[]>;
  deleteMatchHistoryByIds(ids: string[]): Promise<number>;
  /** Borra todo el historial archivado de una sala (purga anticipada). */
  deleteMatchHistoryByRoomId(roomId: string): Promise<number>;
  listAdminSessionsExpired(nowIso: string, limit: number): Promise<string[]>;
  deleteAdminSessionsByIds(ids: string[]): Promise<number>;
}

/** Vista mínima de sala. */
export interface RoomRowLite {
  _id: string;
  code: string;
  status: string;
  hostPlayerId: string;
  /** Actividad de la sala: base de las decisiones de retención. */
  lastActivityAt: string;
}

export class MongoGameStore implements GameStore {
  constructor(private db: Db) {}

  async insertRoom(doc: RoomDoc): Promise<void> {
    await this.db.collection<RoomDoc>('rooms').insertOne(doc);
  }
  async findRoomByCode(code: string): Promise<RoomDoc | null> {
    return this.db.collection<RoomDoc>('rooms').findOne({ code });
  }
  async findRoomById(id: string): Promise<RoomRowLite | null> {
    const d = await this.db.collection<RoomDoc>('rooms').findOne(
      { _id: id },
      { projection: { code: 1, status: 1, hostPlayerId: 1, lastActivityAt: 1 } },
    );
    return d ? { _id: d._id, code: d.code, status: d.status, hostPlayerId: d.hostPlayerId, lastActivityAt: d.lastActivityAt } : null;
  }
  async updateRoom(id: string, patch: Partial<RoomDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.db.collection<RoomDoc>('rooms').updateOne({ _id: id }, { $set: rest });
  }
  async roomCodeExists(code: string): Promise<boolean> {
    return (await this.db.collection('rooms').countDocuments({ code }, { limit: 1 })) > 0;
  }

  async insertPlayer(doc: PlayerDoc): Promise<void> {
    await this.db.collection<PlayerDoc>('players').insertOne(doc);
  }
  async findPlayersByRoom(roomId: string): Promise<PlayerDoc[]> {
    return this.db.collection<PlayerDoc>('players').find({ roomId }).sort({ joinedAt: 1 }).toArray();
  }
  async findPlayerById(id: string): Promise<PlayerDoc | null> {
    return this.db.collection<PlayerDoc>('players').findOne({ _id: id });
  }
  async countActivePlayers(roomId: string): Promise<number> {
    return this.db.collection('players').countDocuments({ roomId, connectionStatus: { $ne: 'left' } });
  }
  async findActiveAlias(roomId: string, normalizedAlias: string): Promise<PlayerDoc | null> {
    return this.db.collection<PlayerDoc>('players').findOne({ roomId, normalizedAlias, connectionStatus: { $ne: 'left' } });
  }
  async updatePlayer(id: string, patch: Partial<PlayerDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.db.collection<PlayerDoc>('players').updateOne({ _id: id }, { $set: rest });
  }
  async claimPlayerConnection(id: string, ts: string): Promise<number> {
    // $inc atómico: dos binds concurrentes nunca comparten generación.
    const doc = await this.db.collection<PlayerDoc>('players').findOneAndUpdate(
      { _id: id },
      {
        $inc: { connectionEpoch: 1 },
        $set: { connectionStatus: 'connected', disconnectedAt: null, lastSeenAt: ts },
      },
      { returnDocument: 'after' },
    );
    return doc?.connectionEpoch ?? 1;
  }
  async disconnectPlayerIfCurrent(id: string, epoch: number | undefined, ts: string): Promise<boolean> {
    // Socket legado (sin generación): solo puede desconectar un documento que
    // siga siendo legacy. Si la versión nueva ya renovó la conexión (el campo
    // existe), su cierre tardío no debe pisarla.
    const filter: Record<string, unknown> =
      epoch === undefined
        ? { _id: id, connectionStatus: 'connected', connectionEpoch: { $exists: false } }
        : { _id: id, connectionStatus: 'connected', connectionEpoch: epoch };
    const res = await this.db.collection<PlayerDoc>('players').updateOne(
      filter,
      { $set: { connectionStatus: 'disconnected', disconnectedAt: ts, lastSeenAt: ts } },
    );
    return res.modifiedCount === 1;
  }
  async markPlayerLeft(id: string, ts: string): Promise<void> {
    await this.db.collection<PlayerDoc>('players').updateOne(
      { _id: id },
      { $set: { connectionStatus: 'left', active: false, disconnectedAt: ts, lastSeenAt: ts } },
    );
  }
  async clearHosts(roomId: string): Promise<void> {
    await this.db.collection<PlayerDoc>('players').updateMany({ roomId }, { $set: { isHost: false } });
  }

  async insertSession(doc: SessionDoc): Promise<void> {
    await this.db.collection<SessionDoc>('sessions').insertOne(doc);
  }
  async findSessionByTokenHash(tokenHash: string): Promise<SessionDoc | null> {
    return this.db.collection<SessionDoc>('sessions').findOne({ tokenHash });
  }
  async findSessionById(id: string): Promise<SessionDoc | null> {
    return this.db.collection<SessionDoc>('sessions').findOne({ _id: id });
  }
  async findSessionByPlayerId(playerId: string): Promise<SessionDoc | null> {
    return this.db.collection<SessionDoc>('sessions').findOne({ playerId });
  }
  async updateSession(id: string, patch: Partial<SessionDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.db.collection<SessionDoc>('sessions').updateOne({ _id: id }, { $set: rest });
  }
  async findExpiredSessions(nowIso: string): Promise<Array<{ session: SessionDoc; roomCode: string }>> {
    const rows = await this.db
      .collection<SessionDoc>('sessions')
      .find({ revokedAt: null, expiresAt: { $ne: null, $lte: nowIso } })
      .sort({ expiresAt: 1 })
      .toArray();
    const out: Array<{ session: SessionDoc; roomCode: string }> = [];
    for (const s of rows) {
      const room = await this.db.collection<RoomDoc>('rooms').findOne({ _id: s.roomId }, { projection: { code: 1 } });
      if (room) out.push({ session: s, roomCode: room.code });
    }
    return out;
  }
  async findOrphanedSessions(): Promise<SessionDoc[]> {
    // Sesiones activas (sin deadline) cuyo jugador figura conectado en una
    // sala en espera: tras un reinicio no hay sockets vivos para ellas.
    const players = await this.db
      .collection<PlayerDoc>('players')
      .find({ connectionStatus: 'connected' })
      .project({ _id: 1, roomId: 1 })
      .toArray();
    if (players.length === 0) return [];
    const byPlayer = new Map(players.map((p) => [p._id as string, p.roomId as string]));
    const waitingRooms = new Set(
      (
        await this.db
          .collection<RoomDoc>('rooms')
          .find({ status: 'waiting' })
          .project({ _id: 1 })
          .toArray()
      ).map((r) => r._id as string),
    );
    const sessions = await this.db
      .collection<SessionDoc>('sessions')
      .find({ revokedAt: null, expiresAt: null })
      .toArray();
    return sessions.filter((s) => {
      const roomId = byPlayer.get(s.playerId);
      return roomId !== undefined && roomId === s.roomId && waitingRooms.has(roomId);
    });
  }

  async findMatch(roomId: string): Promise<MatchDoc | null> {
    return this.db.collection<MatchDoc>('matches').findOne({ _id: roomId });
  }
  async upsertMatch(
    roomId: string,
    state: MatchState,
    updatedAt: string,
    completedAt?: string | null,
    startedAt?: string,
  ): Promise<void> {
    const set: Record<string, unknown> = { state, updatedAt };
    if (state.status === 'finished' && completedAt) set.completedAt = completedAt;
    const update: Record<string, unknown> = { $set: set };
    // Solo se escribe al insertar: actualizaciones posteriores no lo pisan y
    // los documentos legados existentes no reciben fechas inventadas.
    if (startedAt) update.$setOnInsert = { startedAt };
    if (state.status !== 'finished') update.$unset = { completedAt: '' };
    await this.db.collection<MatchDoc>('matches').updateOne(
      { _id: roomId },
      update,
      { upsert: true },
    );
  }
  async deleteMatch(roomId: string): Promise<void> {
    await this.db.collection<MatchDoc>('matches').deleteOne({ _id: roomId });
  }
  async insertMatchHistory(doc: MatchHistoryDoc): Promise<void> {
    await this.db.collection<MatchHistoryDoc>('match_history').insertOne(doc);
  }
  async listMatchHistoryIds(roomId: string): Promise<string[]> {
    const rows = await this.db.collection<MatchHistoryDoc>('match_history').find({ roomId }, { projection: { _id: 1 } }).toArray();
    return rows.map((r) => r._id);
  }

  async listRecentQuestionIdsByRoom(roomId: string, mode: string, limitMatches: number): Promise<string[]> {
    if (limitMatches <= 0) return [];
    const rows = await this.db
      .collection<MatchHistoryDoc>('match_history')
      .find(
        { roomId, 'state.config.mode': mode },
        { projection: { _id: 0, 'state.usedQuestionIds': 1 } },
      )
      .sort({ finishedAt: -1 })
      .limit(limitMatches)
      .toArray();
    const ids: string[] = [];
    for (const row of rows) {
      const used = row.state?.usedQuestionIds;
      if (!Array.isArray(used)) continue;
      for (const qid of used) {
        if (typeof qid === 'string' && qid) ids.push(qid);
      }
    }
    return ids;
  }
  async listMatchRoomIds(): Promise<string[]> {
    const rows = await this.db.collection<MatchDoc>('matches').find({}, { projection: { _id: 1 } }).toArray();
    return rows.map((r) => r._id);
  }

  // --- Retención ---

  private async roomCandidates(filter: Record<string, unknown>, limit: number): Promise<Array<{ _id: string; code: string }>> {
    const rows = await this.db
      .collection<RoomDoc>('rooms')
      .find(filter as never, { projection: { _id: 1, code: 1 } })
      .sort({ lastActivityAt: 1 })
      .limit(limit)
      .toArray();
    return rows.map((r) => ({ _id: r._id, code: r.code }));
  }

  async findRoomRetentionCandidates(opts: { statuses: string[]; cutoffIso: string; limit: number }): Promise<Array<{ _id: string; code: string }>> {
    return this.roomCandidates({ status: { $in: opts.statuses }, lastActivityAt: { $lte: opts.cutoffIso } }, opts.limit);
  }

  async findWaitingRetentionCandidates(cutoffIso: string, limit: number): Promise<Array<{ _id: string; code: string }>> {
    return this.roomCandidates({ status: 'waiting', lastActivityAt: { $lte: cutoffIso } }, limit);
  }

  async claimRoomForRetention(id: string, cutoffIso: string, token: string, ts: string): Promise<boolean> {
    // Una reclamación de un proceso caído caduca en 1 h.
    const staleBefore = new Date(Date.parse(ts) - 60 * 60 * 1000).toISOString();
    const res = await this.db.collection<RoomDoc>('rooms').updateOne(
      {
        _id: id,
        status: { $in: ['expired', 'finished'] },
        lastActivityAt: { $lte: cutoffIso },
        $or: [
          { retentionClaim: { $exists: false } },
          { retentionClaim: null },
          { retentionClaimedAt: { $lt: staleBefore } },
        ],
      } as never,
      { $set: { retentionClaim: token, retentionClaimedAt: ts } },
    );
    return res.modifiedCount === 1;
  }

  async deleteClaimedRoom(id: string, token: string, cutoffIso: string): Promise<boolean> {
    const res = await this.db.collection<RoomDoc>('rooms').deleteOne({
      _id: id,
      retentionClaim: token,
      status: { $in: ['expired', 'finished'] },
      lastActivityAt: { $lte: cutoffIso },
    } as never);
    return res.deletedCount === 1;
  }

  async markWaitingRoomExpired(id: string, cutoffIso: string, ts: string): Promise<boolean> {
    const res = await this.db.collection<RoomDoc>('rooms').updateOne(
      { _id: id, status: 'waiting', lastActivityAt: { $lte: cutoffIso } },
      { $set: { status: 'expired', updatedAt: ts, lastActivityAt: ts } },
    );
    return res.modifiedCount === 1;
  }

  async deletePlayersByRoom(roomId: string): Promise<number> {
    const res = await this.db.collection('players').deleteMany({ roomId });
    return res.deletedCount;
  }

  async deleteSessionsByRoom(roomId: string): Promise<number> {
    const res = await this.db.collection('sessions').deleteMany({ roomId });
    return res.deletedCount;
  }

  async deleteRoomById(id: string): Promise<boolean> {
    const res = await this.db.collection<RoomDoc>('rooms').deleteOne({ _id: id });
    return res.deletedCount === 1;
  }

  async markRoomForAdminPurge(
    id: string,
    token: string,
    ts: string,
    matchIds: string[],
    historyIds: string[],
  ): Promise<boolean> {
    // Idempotente: si ya hay marca (reintento u otra petición), no se pisa.
    // `expired` bloquea unión/revancha y lastActivityAt evita que el barrido
    // de retención borre la sala antes de poder reintentar la purga.
    const res = await this.db.collection<RoomDoc>('rooms').updateOne(
      { _id: id, adminPurgeToken: { $exists: false } },
      {
        $set: {
          status: 'expired',
          adminPurgeToken: token,
          adminPurgeStartedAt: ts,
          adminPurgeMatchIds: matchIds,
          adminPurgeHistoryIds: historyIds,
          updatedAt: ts,
          lastActivityAt: ts,
        },
      },
    );
    return res.modifiedCount === 1;
  }

  async deleteRoomWithPurgeMarker(id: string, token: string): Promise<boolean> {
    const res = await this.db
      .collection<RoomDoc>('rooms')
      .deleteOne({ _id: id, adminPurgeToken: token });
    return res.deletedCount === 1;
  }

  /**
   * Borra las valoraciones de esas partidas. `matchId` es el id de la partida
   * (`MatchState.id`), no el id de sala; el historial archivado usa ese mismo
   * id como `_id`.
   */
  async deleteRatingsByMatchIds(matchIds: string[]): Promise<number> {
    const ids = [...new Set(matchIds.filter((id) => id.trim() !== ''))];
    if (ids.length === 0) return 0;
    const res = await this.db
      .collection('question_ratings')
      .deleteMany({ matchId: { $in: ids } });
    return res.deletedCount;
  }

  /**
   * Valoraciones huérfanas agrupadas por `matchId`: no están ni en la partida
   * vigente de una sala (`matches.state.id`) ni en el historial archivado
   * (`match_history._id`). Devuelve como máximo `limit` grupos por ejecución.
   */
  async listOrphanRatingGroups(
    limit: number,
  ): Promise<Array<{ matchId: string; count: number }>> {
    const rows = await this.db
      .collection('question_ratings')
      .aggregate<{ matchId: string; count: number }>([
        { $group: { _id: '$matchId', count: { $sum: 1 } } },
        {
          $lookup: {
            from: 'matches',
            let: { mid: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$state.id', '$$mid'] } } },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'currentMatch',
          },
        },
        {
          $lookup: {
            from: 'match_history',
            localField: '_id',
            foreignField: '_id',
            pipeline: [{ $limit: 1 }, { $project: { _id: 1 } }],
            as: 'archivedMatch',
          },
        },
        { $match: { currentMatch: { $size: 0 }, archivedMatch: { $size: 0 } } },
        { $limit: limit },
        { $project: { _id: 0, matchId: '$_id', count: 1 } },
      ])
      .toArray();
    return rows.map((row) => ({ matchId: String(row.matchId), count: row.count }));
  }

  /** Última comprobación antes de borrar: la partida pudo aparecer entretanto. */
  async matchOrHistoryExists(matchId: string): Promise<boolean> {
    const [match, history] = await Promise.all([
      this.db
        .collection<MatchDoc>('matches')
        .findOne({ 'state.id': matchId }, { projection: { _id: 1 } }),
      this.db
        .collection<MatchHistoryDoc>('match_history')
        .findOne({ _id: matchId }, { projection: { _id: 1 } }),
    ]);
    return match !== null || history !== null;
  }

  async listOrphanRoomIds(limit: number): Promise<string[]> {
    // Los ids de sala son UUID irrepetibles: si no existe la sala, sus hijos
    // son huérfanos y no pueden pertenecer a una sala nueva.
    const ids = new Set<string>();
    for (const roomId of await this.db.collection('players').distinct('roomId')) ids.add(String(roomId));
    for (const roomId of await this.db.collection('sessions').distinct('roomId')) ids.add(String(roomId));
    for (const roomId of await this.db.collection<MatchDoc>('matches').distinct('_id')) ids.add(String(roomId));
    if (ids.size === 0) return [];
    const existing = await this.db.collection<RoomDoc>('rooms').find({ _id: { $in: [...ids] } }, { projection: { _id: 1 } }).toArray();
    const alive = new Set(existing.map((r) => String(r._id)));
    return [...ids].filter((id) => !alive.has(id)).slice(0, limit);
  }

  async purgeOrphanChildren(roomId: string): Promise<boolean> {
    // Revalidación inmediata: nunca borrar hijos de una sala viva. Como los
    // ids no se reutilizan, una sala ausente no puede reaparecer con ese id.
    const room = await this.db.collection<RoomDoc>('rooms').findOne({ _id: roomId }, { projection: { _id: 1 } });
    if (room) return false;
    // Las valoraciones también son hijas: se borran con su partida/historial.
    const matchIds = new Set<string>();
    const match = await this.db.collection<MatchDoc>('matches').findOne({ _id: roomId }, { projection: { 'state.id': 1 } });
    if (match?.state?.id) matchIds.add(match.state.id);
    const history = await this.db.collection<MatchHistoryDoc>('match_history').find({ roomId }, { projection: { _id: 1 } }).toArray();
    for (const h of history) matchIds.add(h._id);
    await this.deleteRatingsByMatchIds([...matchIds]);
    await this.db.collection<MatchDoc>('matches').deleteOne({ _id: roomId });
    await this.db.collection('players').deleteMany({ roomId });
    await this.db.collection('sessions').deleteMany({ roomId });
    return true;
  }

  async listMatchHistoryBefore(cutoffIso: string, limit: number): Promise<string[]> {
    const rows = await this.db
      .collection<MatchHistoryDoc>('match_history')
      .find({ finishedAt: { $lte: cutoffIso } }, { projection: { _id: 1 } })
      .limit(limit)
      .toArray();
    return rows.map((r) => r._id);
  }

  async deleteMatchHistoryByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.db.collection<MatchHistoryDoc>('match_history').deleteMany({ _id: { $in: ids } });
    return res.deletedCount;
  }

  async deleteMatchHistoryByRoomId(roomId: string): Promise<number> {
    const res = await this.db
      .collection<MatchHistoryDoc>('match_history')
      .deleteMany({ roomId });
    return res.deletedCount;
  }

  async listAdminSessionsExpired(nowIso: string, limit: number): Promise<string[]> {
    const rows = await this.db
      .collection<{ _id: string; expiresAt: string }>('admin_sessions')
      .find({ expiresAt: { $lte: nowIso } }, { projection: { _id: 1 } })
      .limit(limit)
      .toArray();
    return rows.map((r) => String(r._id));
  }

  async deleteAdminSessionsByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.db.collection<{ _id: string }>('admin_sessions').deleteMany({ _id: { $in: ids } });
    return res.deletedCount;
  }
}

// ---------------------------------------------------------------------------
// StudioStore: toda la persistencia editorial
// ---------------------------------------------------------------------------

export interface StudioCardFilters {
  mode?: string;
  kind?: string;
  status?: string;
  category?: string;
  rating?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export type RatingPreset = 'all' | 'best' | 'worst' | 'most_up' | 'most_down' | 'unrated';
export type RatingSortField = 'approval' | 'total' | 'up' | 'down';

export interface RatedCardRow {
  id: string;
  mode: string;
  text: string;
  category: string;
  status: string;
  rating: RatingStats;
}

export interface RatedCardsQuery {
  mode?: string | undefined;
  status?: string | undefined;
  category?: string | undefined;
  search?: string | undefined;
  preset?: RatingPreset | undefined;
  sort?: RatingSortField | undefined;
  order?: 'asc' | 'desc' | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  /** Mínimo de valoraciones para los rankings mejor/peor valoradas. */
  minRankings?: number | undefined;
}

export interface StudioStore {
  countCards(): Promise<number>;
  insertCard(doc: StudioCardDoc): Promise<void>;
  findCard(id: string): Promise<StudioCardDoc | null>;
  listCards(f: StudioCardFilters): Promise<{ cards: StudioCardDoc[]; total: number }>;
  listCategories(mode?: string): Promise<string[]>;
  countsByStatus(): Promise<Array<{ status: string; count: number }>>;
  updateCard(id: string, patch: Partial<StudioCardDoc>): Promise<void>;
  deleteCard(id: string): Promise<void>;
  existingTexts(mode: string, kind: string, excludeId?: string): Promise<string[]>;
  addHistory(cardId: string, changedAt: string, change: string, note: string): Promise<void>;
  listHistory(cardId: string): Promise<StudioHistoryDoc[]>;
  /** Borra el historial asociado a una tarjeta (al eliminarla). Devuelve borrados. */
  deleteHistoryByCard(cardId: string): Promise<number>;
  // proposals
  insertProposal(doc: StudioProposalDoc): Promise<void>;
  listProposals(): Promise<Array<StudioProposalDoc & { itemCount: number; pendingCount: number }>>;
  findProposal(id: string): Promise<StudioProposalDoc | null>;
  refreshProposalStatus(proposalId: string): Promise<string>;
  insertProposalItem(doc: StudioProposalItemDoc): Promise<void>;
  listProposalItems(proposalId: string): Promise<StudioProposalItemDoc[]>;
  findProposalItem(id: string): Promise<StudioProposalItemDoc | null>;
  updateProposalItem(id: string, patch: Partial<StudioProposalItemDoc>): Promise<void>;
  /** Ítems de propuesta vinculados a una tarjeta (linaje de aprobación). */
  countProposalItemsByCardId(cardId: string): Promise<number>;
  /** Borra una propuesta y todos sus ítems. Devuelve ítems borrados. */
  deleteProposal(id: string): Promise<number>;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class MongoStudioStore implements StudioStore {
  constructor(private db: Db) {}

  async countCards(): Promise<number> {
    return this.db.collection('studio_cards').countDocuments();
  }
  async insertCard(doc: StudioCardDoc): Promise<void> {
    await this.db.collection<StudioCardDoc>('studio_cards').insertOne(doc);
  }
  async findCard(id: string): Promise<StudioCardDoc | null> {
    return this.db.collection<StudioCardDoc>('studio_cards').findOne({ _id: id });
  }
  private cardFilter(f: StudioCardFilters): Record<string, unknown> {
    const q: Record<string, unknown> = {};
    if (f.mode) q.mode = f.mode;
    if (f.kind) q.kind = f.kind;
    if (f.status) q.status = f.status;
    if (f.category) q.category = f.category;
    if (f.rating) q.contentRating = f.rating;
    if (f.search) q.text = { $regex: escapeRegex(f.search), $options: 'i' };
    return q;
  }
  async listCards(f: StudioCardFilters): Promise<{ cards: StudioCardDoc[]; total: number }> {
    const q = this.cardFilter(f);
    const total = await this.db.collection('studio_cards').countDocuments(q);
    let cursor = this.db.collection<StudioCardDoc>('studio_cards').find(q).sort({ mode: 1, kind: 1, updatedAt: -1, _id: 1 });
    if (f.limit !== undefined) {
      const limit = Math.min(Math.max(Math.floor(f.limit), 1), 200);
      const offset = Math.max(Math.floor(f.offset ?? 0), 0);
      cursor = cursor.limit(limit).skip(offset);
    } else {
      cursor = cursor.limit(500);
    }
    return { cards: await cursor.toArray(), total };
  }
  async listCategories(mode?: string): Promise<string[]> {
    const q = mode ? { mode } : {};
    return this.db.collection('studio_cards').distinct('category', q) as Promise<string[]>;
  }
  async countsByStatus(): Promise<Array<{ status: string; count: number }>> {
    const rows = await this.db
      .collection('studio_cards')
      .aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }])
      .toArray();
    return rows.map((r) => ({ status: r._id, count: r.n }));
  }
  async updateCard(id: string, patch: Partial<StudioCardDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.db.collection<StudioCardDoc>('studio_cards').updateOne({ _id: id }, { $set: rest });
  }
  async existingTexts(mode: string, kind: string, excludeId?: string): Promise<string[]> {
    const q: Record<string, unknown> = { mode, kind };
    if (excludeId) q._id = { $ne: excludeId };
    const rows = await this.db
      .collection<StudioCardDoc>('studio_cards')
      .find(q, { projection: { text: 1 } })
      .toArray();
    return rows.map((r) => r.text);
  }
  async addHistory(cardId: string, changedAt: string, change: string, note: string): Promise<void> {
    await this.db.collection<StudioHistoryDoc>('studio_card_history').insertOne({ cardId, changedAt, change, note });
  }
  async listHistory(cardId: string): Promise<StudioHistoryDoc[]> {
    return this.db.collection<StudioHistoryDoc>('studio_card_history').find({ cardId }).sort({ _id: 1 }).toArray();
  }
  async deleteCard(id: string): Promise<void> {
    await this.db.collection<StudioCardDoc>('studio_cards').deleteOne({ _id: id });
  }
  async deleteHistoryByCard(cardId: string): Promise<number> {
    const res = await this.db.collection<StudioHistoryDoc>('studio_card_history').deleteMany({ cardId });
    return res.deletedCount;
  }

  async insertProposal(doc: StudioProposalDoc): Promise<void> {
    await this.db.collection<StudioProposalDoc>('studio_proposals').insertOne(doc);
  }
  async listProposals(): Promise<Array<StudioProposalDoc & { itemCount: number; pendingCount: number }>> {
    const proposals = await this.db.collection<StudioProposalDoc>('studio_proposals').find().sort({ updatedAt: -1 }).limit(100).toArray();
    const out: Array<StudioProposalDoc & { itemCount: number; pendingCount: number }> = [];
    for (const p of proposals) {
      const items = await this.db.collection<StudioProposalItemDoc>('studio_proposal_items').find({ proposalId: p._id }, { projection: { status: 1 } }).toArray();
      out.push({ ...p, itemCount: items.length, pendingCount: items.filter((i) => i.status === 'pending').length });
    }
    return out;
  }
  async findProposal(id: string): Promise<StudioProposalDoc | null> {
    return this.db.collection<StudioProposalDoc>('studio_proposals').findOne({ _id: id });
  }
  async refreshProposalStatus(proposalId: string): Promise<string> {
    const items = await this.db.collection<StudioProposalItemDoc>('studio_proposal_items').find({ proposalId }, { projection: { status: 1 } }).toArray();
    let status = 'pending';
    if (items.length > 0 && items.every((r) => r.status === 'approved')) status = 'approved';
    else if (items.length > 0 && items.every((r) => r.status === 'rejected')) status = 'rejected';
    else if (items.some((r) => r.status !== 'pending')) status = 'edited';
    await this.db.collection<StudioProposalDoc>('studio_proposals').updateOne({ _id: proposalId }, { $set: { status, updatedAt: new Date().toISOString() } });
    return status;
  }
  async insertProposalItem(doc: StudioProposalItemDoc): Promise<void> {
    await this.db.collection<StudioProposalItemDoc>('studio_proposal_items').insertOne(doc);
  }
  async listProposalItems(proposalId: string): Promise<StudioProposalItemDoc[]> {
    return this.db.collection<StudioProposalItemDoc>('studio_proposal_items').find({ proposalId }).sort({ createdAt: 1 }).toArray();
  }
  async findProposalItem(id: string): Promise<StudioProposalItemDoc | null> {
    return this.db.collection<StudioProposalItemDoc>('studio_proposal_items').findOne({ _id: id });
  }
  async updateProposalItem(id: string, patch: Partial<StudioProposalItemDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.db.collection<StudioProposalItemDoc>('studio_proposal_items').updateOne({ _id: id }, { $set: rest });
  }
  async countProposalItemsByCardId(cardId: string): Promise<number> {
    return this.db.collection<StudioProposalItemDoc>('studio_proposal_items').countDocuments({ cardId });
  }
  async deleteProposal(id: string): Promise<number> {
    const items = await this.db.collection<StudioProposalItemDoc>('studio_proposal_items').deleteMany({ proposalId: id });
    await this.db.collection<StudioProposalDoc>('studio_proposals').deleteOne({ _id: id });
    return items.deletedCount;
  }

  /**
   * Listado administrativo de preguntas con sus estadísticas de valoración.
   * Las stats viven SOLO en `studio_question_stats` (única proyección: nada
   * duplicado en `studio_cards`); se unen con `$lookup` y los ausentes
   * cuentan como cero («Sin valoraciones»). Orden final siempre con
   * desempate determinista (`_id` asc).
   */
  async listCardsWithRatings(q: RatedCardsQuery): Promise<{ cards: RatedCardRow[]; total: number }> {
    const preset = q.preset ?? 'all';
    const minRankings = q.minRankings ?? 1;
    const match: Record<string, unknown> = { kind: 'question' };
    if (q.mode) match.mode = q.mode;
    if (q.status) match.status = q.status;
    if (q.category) match.category = q.category;
    if (q.search) match.text = { $regex: escapeRegex(q.search), $options: 'i' };

    const sortField: RatingSortField = q.sort ?? (
      preset === 'worst' ? 'approval'
      : preset === 'most_up' ? 'up'
      : preset === 'most_down' ? 'down'
      : 'approval'
    );
    const order = q.order ?? (preset === 'worst' ? 'asc' : 'desc');
    const dir = order === 'asc' ? 1 : -1;

    const pipeline: Record<string, unknown>[] = [
      { $match: match },
      {
        $lookup: {
          from: 'studio_question_stats',
          localField: '_id',
          foreignField: '_id',
          as: '_rs',
        },
      },
      {
        $addFields: {
          _up: { $ifNull: [{ $first: '$_rs.up' }, 0] },
          _down: { $ifNull: [{ $first: '$_rs.down' }, 0] },
        },
      },
      {
        $addFields: {
          _total: { $add: ['$_up', '$_down'] },
          _approval: {
            $cond: [
              { $eq: [{ $add: ['$_up', '$_down'] }, 0] },
              0,
              { $round: [{ $multiply: [{ $divide: ['$_up', { $add: ['$_up', '$_down'] }] }, 100] }, 1] },
            ],
          },
        },
      },
    ];
    if (preset === 'best' || preset === 'worst') {
      pipeline.push({ $match: { _total: { $gte: minRankings } } });
    } else if (preset === 'unrated') {
      pipeline.push({ $match: { _total: { $eq: 0 } } });
    }
    const sortKey = sortField === 'up' ? '_up' : sortField === 'down' ? '_down' : sortField === 'total' ? '_total' : '_approval';
    const sortSpec: Record<string, 1 | -1> = { [sortKey]: dir };
    // Desempates deterministas (sin pisar la clave principal).
    if (sortKey !== '_total') sortSpec._total = -1;
    if (sortKey !== '_approval') sortSpec._approval = dir;
    sortSpec._id = 1;
    pipeline.push({ $sort: sortSpec });
    const limit = Math.min(Math.max(Math.floor(q.limit ?? 50), 1), 200);
    const offset = Math.max(Math.floor(q.offset ?? 0), 0);
    pipeline.push({
      $facet: {
        rows: [{ $skip: offset }, { $limit: limit }],
        count: [{ $count: 'n' }],
      },
    });
    const [page] = await this.db.collection<StudioCardDoc>('studio_cards').aggregate<{
      rows: Array<StudioCardDoc & { _up: number; _down: number; _total: number; _approval: number }>;
      count: Array<{ n: number }>;
    }>(pipeline).toArray();
    const rows = page?.rows ?? [];
    return {
      cards: rows.map((r) => ({
        id: r._id,
        mode: r.mode,
        text: r.text,
        category: r.category,
        status: r.status,
        rating: { cardId: r._id, up: r._up, down: r._down, total: r._total, approvalPct: r._approval },
      })),
      total: page?.count[0]?.n ?? 0,
    };
  }
}
