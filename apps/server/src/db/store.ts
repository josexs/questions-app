import type { Db, ObjectId } from 'mongodb';
import type { RoomConfig } from '@party/domain';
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
}

export interface MatchHistoryDoc {
  /** _id = id de la partida archivada (UUID único por partida) */
  _id: string;
  roomId: string;
  finishedAt: string;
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
  upsertMatch(roomId: string, state: MatchState, updatedAt: string): Promise<void>;
  deleteMatch(roomId: string): Promise<void>;
  listMatchRoomIds(): Promise<string[]>;
  /** Archiva una partida terminada antes de reemplazarla (historial, nunca se muta). */
  insertMatchHistory(doc: MatchHistoryDoc): Promise<void>;
  listMatchHistoryIds(roomId: string): Promise<string[]>;
}

/** Vista mínima de sala. */
export interface RoomRowLite {
  _id: string;
  code: string;
  status: string;
  hostPlayerId: string;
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
      { projection: { code: 1, status: 1, hostPlayerId: 1 } },
    );
    return d ? { _id: d._id, code: d.code, status: d.status, hostPlayerId: d.hostPlayerId } : null;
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
  async upsertMatch(roomId: string, state: MatchState, updatedAt: string): Promise<void> {
    await this.db.collection<MatchDoc>('matches').updateOne(
      { _id: roomId },
      { $set: { state, updatedAt } },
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
  async listMatchRoomIds(): Promise<string[]> {
    const rows = await this.db.collection<MatchDoc>('matches').find({}, { projection: { _id: 1 } }).toArray();
    return rows.map((r) => r._id);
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
}
