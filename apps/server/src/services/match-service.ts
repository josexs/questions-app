import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  advanceRound,
  canAdvanceFromResults,
  canCloseResponses,
  canCloseVotes,
  castVote,
  closeResponses,
  closeVotes,
  createMatch,
  dealHands,
  finishMatch,
  projectMatchPublic,
  resolveRound,
  revealAnswers,
  startMatch,
  submitAnswer,
  DomainError,
  type AnswerCard as EngineAnswerCard,
  type MatchState,
  type PublicMatchProjection,
  type QuestionCard as EngineQuestionCard,
} from '@party/domain';
import {
  getPackAnswerCards,
  getPackQuestions,
  parseContentPack,
  type ContentPack,
} from '@party/content';

export class MatchServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type DbPlayerRow = {
  id: string; room_id: string; alias: string; normalized_alias: string; is_host: number;
  connection_status: 'connected' | 'disconnected' | 'left';
  joined_at: string; last_seen_at: string; disconnected_at: string | null;
  adult_accepted: number;
};

type DbRoomRow = {
  id: string; code: string; status: string; host_player_id: string; config_json: string;
  created_at: string; updated_at: string; last_activity_at: string;
};

type DbSessionRow = {
  id: string; room_id: string; player_id: string; token_hash: string; created_at: string;
  expires_at: string | null; revoked_at: string | null;
};

export interface MatchHandCard { id: string; text: string; }

export interface MatchForPlayer {
  roomId: string;
  roomCode: string;
  match: PublicMatchProjection | null;
  hand: MatchHandCard[];
  roundIndex: number;
  playerId: string;
}

interface EngineDecks {
  questions: EngineQuestionCard[];
  answers: EngineAnswerCard[];
  answerTextById: Map<string, string>;
}

const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();

function anonymousIdFactory(roundIndex: number) {
  return (index: number) => `r${roundIndex}a${index}`;
}

/**
 * Server-authoritative match loop.
 *
 * - Match state is persisted as JSON in SQLite (`matches` table) on every mutation.
 * - Phase deadlines come from the engine (absolute ms). A lightweight in-memory
 *   scheduler calls `tick()` when the next deadline is due; `tick()` is also
 *   invoked after every player action so rounds can close early when everyone
 *   has submitted/voted.
 * - After every mutation the service invokes `onChange(roomCode)` so the WS
 *   layer can broadcast `match.state` + targeted `match.hand` events.
 * - The engine (`@party/domain`) remains the only place that decides scores,
 *   phases and validity. This service only authenticates, loads decks,
 *   persists and schedules.
 */
export class MatchService {
  onChange: ((roomCode: string) => void) | null = null;

  private timers = new Map<string, NodeJS.Timeout>();
  private decks = new Map<string, EngineDecks>();
  private rng: () => number;
  private now: () => number;

  constructor(
    private db: DatabaseSync,
    packs: ContentPack[],
    opts?: { rng?: () => number; now?: () => number },
  ) {
    this.rng = opts?.rng ?? Math.random;
    this.now = opts?.now ?? Date.now;
    // Packs with the same mode combine into a single deck (base + fixtures).
    const byMode = new Map<string, { questions: EngineQuestionCard[]; answers: EngineAnswerCard[] }>();
    for (const pack of packs) {
      let entry = byMode.get(pack.mode);
      if (!entry) {
        entry = { questions: [], answers: [] };
        byMode.set(pack.mode, entry);
      }
      for (const q of getPackQuestions(pack)) {
        entry.questions.push({ id: q.id, text: q.text, responseFormat: q.responseFormat, mode: pack.mode });
      }
      for (const a of getPackAnswerCards(pack)) {
        entry.answers.push({ id: a.id, text: a.text, mode: pack.mode });
      }
    }
    for (const [mode, entry] of byMode) {
      const seen = new Set<string>();
      const answers = entry.answers.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
      const seenQ = new Set<string>();
      const questions = entry.questions.filter((q) => (seenQ.has(q.id) ? false : (seenQ.add(q.id), true)));
      this.decks.set(mode as 'familiar' | 'adult' | 'chaos', {
        questions,
        answers,
        answerTextById: new Map(answers.map((a) => [a.id, a.text])),
      });
    }
  }

  /** Load and validate every `*.json` pack in a directory. */
  static loadPacksFromDir(dir: string): ContentPack[] {
    const packs: ContentPack[] = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      packs.push(parseContentPack(raw));
    }
    return packs;
  }

  // ---------- public API ----------

  startMatch(roomCodeRaw: string, token: string): MatchForPlayer {
    const code = roomCodeRaw.trim().toUpperCase();
    const auth = this.authenticate(code, token);
    if (auth.room.host_player_id !== auth.player.id) {
      throw new MatchServiceError('UNAUTHORIZED', 'Solo el anfitrión puede iniciar la partida.');
    }
    if (auth.room.status !== 'waiting') {
      throw new MatchServiceError('ROOM_NOT_AVAILABLE', 'La sala no está esperando jugadores.');
    }
    if (this.loadMatch(auth.room.id)) {
      throw new MatchServiceError('INVALID_COMMAND', 'La partida ya existe.');
    }
    const activePlayers = this.activePlayers(auth.room.id);
    if (activePlayers.length < 2) {
      throw new MatchServiceError('INVALID_COMMAND', 'Se necesitan al menos 2 jugadores conectados.');
    }
    const config = JSON.parse(auth.room.config_json) as {
      rounds: number; handSize: number; answerSeconds: number;
      voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos';
    };
    if (config.mode === 'adult') {
      const missing = activePlayers.filter((p) => p.adult_accepted !== 1);
      if (missing.length > 0) {
        throw new MatchServiceError('INVALID_COMMAND', 'Todos los participantes deben aceptar el aviso +18.');
      }
    }
    const decks = this.decksFor(config.mode);
    // Fail fast with an actionable message before persisting anything:
    // the user must never configure a game that cannot start.
    const needed = activePlayers.length * config.handSize;
    if (decks.answers.length < needed) {
      throw new MatchServiceError(
        'INVALID_COMMAND',
        `El mazo ${config.mode} tiene ${decks.answers.length} cartas: insuficientes para ${activePlayers.length} jugadores con mano de ${config.handSize} (necesitas ${needed}). Reduce jugadores o tamaño de mano.`,
      );
    }
    if (decks.questions.length < config.rounds) {
      throw new MatchServiceError(
        'INVALID_COMMAND',
        `El mazo ${config.mode} tiene ${decks.questions.length} preguntas: insuficientes para ${config.rounds} rondas. Reduce el número de rondas.`,
      );
    }
    const nowMs = this.now();
    const seats = activePlayers
      .slice()
      .sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.id.localeCompare(b.id));

    let state = createMatch({
      id: id(),
      roomId: auth.room.id,
      config: {
        rounds: config.rounds, handSize: config.handSize, answerSeconds: config.answerSeconds,
        voteSeconds: config.voteSeconds, resultsSeconds: config.resultsSeconds, mode: config.mode,
      },
      players: seats.map((p, i) => ({ playerId: p.id, alias: p.alias, seat: i, connected: true })),
    });
    state = dealHands(state, decks.answers, this.rng);
    const question = this.pickQuestion(decks, [], config.mode);
    state = startMatch(state, { nowMs, question, rng: this.rng });

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.saveMatch(auth.room.id, state);
      this.setRoomStatus(auth.room.id, 'in_progress');
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.scheduleTick(code);
    this.emit(code);
    return this.forPlayer(code, auth.player.id);
  }

  submitAnswer(
    roomCodeRaw: string, token: string,
    input: { kind: 'card' | 'free_text'; cardId?: string; text?: string },
  ): MatchForPlayer {
    const code = roomCodeRaw.trim().toUpperCase();
    const auth = this.authenticate(code, token);
    const loaded = this.requireMatch(auth.room.id);
    const decks = this.decksFor(loaded.state.config.mode);
    const nowMs = this.now();
    let state = this.syncConnections(loaded.state, auth.room.id);

    if (input.kind === 'card') {
      if (!input.cardId) throw new MatchServiceError('INVALID_COMMAND', 'Falta la carta.');
      const cardText = decks.answerTextById.get(input.cardId);
      if (!cardText) throw new MatchServiceError('INVALID_COMMAND', 'Carta desconocida.');
      state = this.applyDomain(() => submitAnswer(state, {
        playerId: auth.player.id, nowMs, kind: 'card', cardId: input.cardId as string, cardText,
      }));
    } else {
      state = this.applyDomain(() => submitAnswer(state, {
        playerId: auth.player.id, nowMs, kind: 'free_text', text: input.text ?? '',
      }));
    }
    this.saveMatch(auth.room.id, state);
    this.tick(code);
    return this.forPlayer(code, auth.player.id);
  }

  castVote(roomCodeRaw: string, token: string, anonymousAnswerId: string): MatchForPlayer {
    const code = roomCodeRaw.trim().toUpperCase();
    const auth = this.authenticate(code, token);
    const loaded = this.requireMatch(auth.room.id);
    const nowMs = this.now();
    let state = this.syncConnections(loaded.state, auth.room.id);
    state = this.applyDomain(() => castVote(state, {
      voterPlayerId: auth.player.id, anonymousAnswerId, nowMs,
    }));
    this.saveMatch(auth.room.id, state);
    this.tick(code);
    return this.forPlayer(code, auth.player.id);
  }

  /** Player-scoped view: public projection + private hand (card texts). */
  forPlayer(roomCodeRaw: string, playerId: string): MatchForPlayer;
  forPlayer(code: string, token: string, byToken: true): MatchForPlayer;
  forPlayer(roomCodeRaw: string, playerOrToken: string, byToken?: true): MatchForPlayer {
    const code = roomCodeRaw.trim().toUpperCase();
    let playerId = playerOrToken;
    let roomId: string;
    if (byToken) {
      const auth = this.authenticate(code, playerOrToken);
      playerId = auth.player.id;
      roomId = auth.room.id;
    } else {
      const room = this.getRoomRow(code);
      if (!room) throw new MatchServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
      roomId = room.id;
    }
    const loaded = this.loadMatch(roomId);
    if (!loaded) {
      return { roomId, roomCode: code, match: null, hand: [], roundIndex: -1, playerId };
    }
    return {
      roomId, roomCode: code,
      match: projectMatchPublic(loaded.state),
      hand: this.handFor(loaded.state, playerId),
      roundIndex: loaded.state.currentRoundIndex,
      playerId,
    };
  }

  getPublicMatch(roomId: string): PublicMatchProjection | null {
    const loaded = this.loadMatch(roomId);
    return loaded ? projectMatchPublic(loaded.state) : null;
  }

  /**
   * Run every due phase transition for a room (idempotent).
   * Returns true when the state changed.
   */
  tick(roomCodeRaw: string, nowMs = this.now()): boolean {
    const code = roomCodeRaw.trim().toUpperCase();
    const room = this.getRoomRow(code);
    if (!room) return false;
    const loaded = this.loadMatch(room.id);
    if (!loaded) return false;
    let state = this.syncConnections(loaded.state, room.id);
    let changed = state !== loaded.state;
    const persistIfChanged = (next: MatchState) => {
      if (next !== state) { state = next; changed = true; }
    };

    // Loop: one tick may cascade (close -> reveal -> close -> resolve -> advance).
    for (let i = 0; i < 10; i++) {
      if (state.status === 'finished') break;
      if (canCloseResponses(state, nowMs)) {
        try {
          let next = closeResponses(state, { nowMs });
          next = revealAnswers(next, { nowMs, rng: this.rng, anonymousIdFactory: anonymousIdFactory(next.currentRoundIndex) });
          persistIfChanged(next);
          continue;
        } catch { break; }
      }
      if (canCloseVotes(state, nowMs)) {
        try {
          let next = closeVotes(state, { nowMs });
          next = resolveRound(next, { nowMs });
          persistIfChanged(next);
          continue;
        } catch { break; }
      }
      if (canAdvanceFromResults(state, nowMs)) {
        try {
          const decks = this.decksFor(state.config.mode);
          const isLast = state.currentRoundIndex + 1 >= state.config.rounds;
          let next: MatchState;
          if (isLast) {
            next = finishMatch(state);
          } else {
            const question = this.pickQuestion(decks, state.usedQuestionIds, state.config.mode);
            next = advanceRound(state, { nowMs, question });
            next = this.replenishHands(next, decks);
          }
          persistIfChanged(next);
          if (next.status === 'finished') {
            this.setRoomStatus(room.id, 'finished');
          }
          continue;
        } catch { break; }
      }
      break;
    }

    if (changed) {
      this.saveMatch(room.id, state);
      this.emit(code);
    }
    this.scheduleTick(code);
    return changed;
  }

  /** Resume timers after a restart for rooms with an in-progress match. */
  resumeAll(): string[] {
    const rows = this.db.prepare(
      `SELECT r.code as code FROM matches m JOIN rooms r ON r.id = m.room_id WHERE r.status = 'in_progress'`,
    ).all() as Array<{ code: string }>;
    for (const row of rows) {
      try { this.tick(row.code); } catch { /* keep other rooms going */ }
    }
    return rows.map((r) => r.code);
  }

  close(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ---------- internals ----------

  private emit(roomCode: string): void {
    try { this.onChange?.(roomCode); } catch { /* broadcast is best-effort */ }
  }

  private scheduleTick(roomCode: string): void {
    const prev = this.timers.get(roomCode);
    if (prev) clearTimeout(prev);
    this.timers.delete(roomCode);
    const room = this.getRoomRow(roomCode);
    if (!room) return;
    const loaded = this.loadMatch(room.id);
    if (!loaded || loaded.state.status !== 'in_progress') return;
    const dueAt = nextDueAtMs(loaded.state);
    if (dueAt === null) return;
    const delay = Math.max(0, dueAt - this.now());
    const timer = setTimeout(() => {
      this.timers.delete(roomCode);
      try {
        this.tick(roomCode);
      } catch { /* next tick reschedules */ }
    }, Math.min(delay, 2_147_483_647));
    // Do not keep the process alive only for game timers in tests.
    timer.unref?.();
    this.timers.set(roomCode, timer);
  }

  private applyDomain(fn: () => MatchState): MatchState {
    try {
      return fn();
    } catch (e) {
      if (e instanceof DomainError) throw new MatchServiceError('INVALID_COMMAND', e.message);
      throw e;
    }
  }

  private decksFor(mode: 'familiar' | 'adult' | 'chaos'): EngineDecks {
    const decks = this.decks.get(mode);
    if (!decks) throw new MatchServiceError('INVALID_COMMAND', `Sin contenido para el modo ${mode}.`);
    return decks;
  }

  private pickQuestion(decks: EngineDecks, usedIds: string[], mode: string): EngineQuestionCard {
    const available = decks.questions.filter((q) => q.mode === mode && !usedIds.includes(q.id));
    if (available.length === 0) {
      throw new MatchServiceError('INVALID_COMMAND', 'No quedan preguntas en el mazo.');
    }
    const idx = Math.floor(this.rng() * available.length);
    const question = available[idx];
    if (!question) throw new MatchServiceError('INVALID_COMMAND', 'No quedan preguntas en el mazo.');
    return question;
  }

  /** Deck sizes per mode (for feasibility checks and client hints). */
  getDeckInfo(mode?: 'familiar' | 'adult' | 'chaos'): Array<{ mode: 'familiar' | 'adult' | 'chaos'; questions: number; answers: number }> {
    const modes = mode ? [mode] : (['familiar', 'adult', 'chaos'] as const);
    return modes.map((m) => {
      const decks = this.decks.get(m);
      return { mode: m, questions: decks?.questions.length ?? 0, answers: decks?.answers.length ?? 0 };
    });
  }

  /** Top up hands after advancing a round (deck management, not a scoring transition).
   *
   * Draws from cards never dealt first. When those run out, discarded cards are
   * recycled (shuffled with the injected RNG): a discarded id goes back into
   * circulation only after leaving `discardPileCardIds`, and cards currently
   * held in any hand are never drawn. Submitted answers keep their stored text
   * copies, so recycling ids never alters history.
   */
  private replenishHands(state: MatchState, decks: EngineDecks): MatchState {
    const inHands = new Set<string>();
    for (const hand of Object.values(state.handsByPlayerId)) for (const id of hand) inHands.add(id);
    const fresh = decks.answers.map((a) => a.id).filter((id) => !inHands.has(id) && !state.discardPileCardIds.includes(id));
    const pool = this.shuffled(fresh);
    const draw = (): string | null => {
      if (pool.length > 0) {
        const id = pool.pop() as string;
        inHands.add(id);
        return id;
      }
      // Recycle discards that are not currently held in any hand.
      const recycled = this.shuffled(state.discardPileCardIds.filter((id) => !inHands.has(id)));
      if (recycled.length === 0) return null;
      state.discardPileCardIds = state.discardPileCardIds.filter((id) => inHands.has(id));
      for (const id of recycled) pool.push(id);
      const id = pool.pop() as string;
      inHands.add(id);
      return id;
    };
    for (const playerId of state.playerOrder) {
      const player = state.players.find((p) => p.playerId === playerId);
      if (!player || !player.active) continue;
      const hand = state.handsByPlayerId[playerId] ?? [];
      while (hand.length < state.config.handSize) {
        const id = draw();
        if (id === null) break; // deck (including discards) exhausted: keep the smaller hand
        hand.push(id);
      }
      state.handsByPlayerId[playerId] = hand;
    }
    return state;
  }

  private shuffled(ids: string[]): string[] {
    const arr = [...new Set(ids)];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const tmp = arr[i] as string;
      arr[i] = arr[j] as string;
      arr[j] = tmp;
    }
    return arr;
  }

  /** Mirror connection/leave state from the rooms DB into the match snapshot. */
  private syncConnections(state: MatchState, roomId: string): MatchState {
    const rows = this.db.prepare(`SELECT id, connection_status FROM players WHERE room_id = ?`).all(roomId) as Array<{
      id: string; connection_status: 'connected' | 'disconnected' | 'left';
    }>;
    const byId = new Map(rows.map((r) => [r.id, r.connection_status]));
    let next = state;
    for (const p of state.players) {
      const status = byId.get(p.playerId);
      if (status === undefined) continue;
      if (status === 'left' && p.active) {
        const copy: MatchState = structuredClone(next);
        const target = copy.players.find((x) => x.playerId === p.playerId);
        if (target) { target.connected = false; target.active = false; }
        next = copy;
      } else if (status !== 'left' && !p.active) {
        // Re-joined players stay inactive for the running match (snapshot at start).
        continue;
      } else if ((status === 'connected') !== p.connected) {
        const copy: MatchState = structuredClone(next);
        const target = copy.players.find((x) => x.playerId === p.playerId);
        if (target) target.connected = status === 'connected';
        next = copy;
      }
    }
    return next;
  }

  private handFor(state: MatchState, playerId: string): MatchHandCard[] {
    const decks = this.decks.get(state.config.mode);
    if (!decks) return [];
    const ids = state.handsByPlayerId[playerId] ?? [];
    return ids
      .map((id) => ({ id, text: decks.answerTextById.get(id) ?? '' }))
      .filter((c) => c.text !== '');
  }

  private loadMatch(roomId: string): { state: MatchState } | null {
    const row = this.db.prepare(`SELECT state_json FROM matches WHERE room_id = ?`).get(roomId) as
      | { state_json: string } | undefined;
    if (!row) return null;
    return { state: JSON.parse(row.state_json) as MatchState };
  }

  private requireMatch(roomId: string): { state: MatchState } {
    const loaded = this.loadMatch(roomId);
    if (!loaded) throw new MatchServiceError('INVALID_COMMAND', 'No hay partida en esta sala.');
    return loaded;
  }

  private saveMatch(roomId: string, state: MatchState): void {
    const ts = nowIso();
    this.db.prepare(
      `INSERT INTO matches (room_id, state_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
    ).run(roomId, JSON.stringify(state), ts);
  }

  private setRoomStatus(roomId: string, status: string): void {
    const ts = nowIso();
    this.db.prepare(`UPDATE rooms SET status = ?, updated_at = ?, last_activity_at = ? WHERE id = ?`)
      .run(status, ts, ts, roomId);
  }

  private getRoomRow(code: string): DbRoomRow | undefined {
    return this.db.prepare(`SELECT * FROM rooms WHERE code = ?`).get(code) as DbRoomRow | undefined;
  }

  private activePlayers(roomId: string): DbPlayerRow[] {
    return this.db.prepare(
      `SELECT * FROM players WHERE room_id = ? AND connection_status = 'connected' ORDER BY joined_at ASC`,
    ).all(roomId) as DbPlayerRow[];
  }

  private authenticate(code: string, token: string): { room: DbRoomRow; player: DbPlayerRow } {
    const room = this.getRoomRow(code);
    if (!room) throw new MatchServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as DbSessionRow | undefined;
    if (!session || session.room_id !== room.id) throw new MatchServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (session.revoked_at) throw new MatchServiceError('INVALID_SESSION', 'Sesión inválida.');
    const now = nowIso();
    if (session.expires_at !== null && session.expires_at <= now) {
      throw new MatchServiceError('SESSION_EXPIRED', 'La sesión ha expirado.');
    }
    const player = this.db.prepare(`SELECT * FROM players WHERE id = ?`).get(session.player_id) as DbPlayerRow | undefined;
    if (!player || player.room_id !== room.id) throw new MatchServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (player.connection_status === 'left') throw new MatchServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
    return { room, player };
  }
}

function nextDueAtMs(state: MatchState): number | null {
  const round = state.rounds[state.currentRoundIndex];
  if (!round || state.status !== 'in_progress') return null;
  if (round.phase === 'collecting_responses') return round.responseDeadlineAtMs;
  if (round.phase === 'voting') return round.voteDeadlineAtMs;
  if (round.phase === 'results') return round.resultsDeadlineAtMs;
  // Transitional phases resolve immediately.
  return Date.now();
}
