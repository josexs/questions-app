import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  advanceRound,
  canAdvanceFromResults,
  canCloseResponses,
  canCloseVotes,
  castVote,
  closeResponses,
  closeVotes,
  createMatch,
  finishMatch,
  pickChaosMutator,
  projectMatchPublic,
  resolveRound,
  revealAnswers,
  startMatch,
  submitAnswer,
  DomainError,
  type MatchState,
  type PublicMatchProjection,
  type QuestionCard as EngineQuestionCard,
} from '@party/domain';
import {
  getPackQuestions,
  parseContentPack,
  type ContentPack,
} from '@party/content';
import type { ProtocolErrorCode, QuestionHistoryByMode } from '@party/protocol';
import type { GameStore, MongoRatingsStore, PlayerDoc, RoomDoc, SessionDoc } from '../db/store.js';
import { KeyedMutex } from './mutex.js';
import { appendQuestionsToHistory, mergeQuestionHistory } from './question-history.js';
import { authenticateSession } from './session-auth.js';
import type { RoomDiagnostics } from './room-diagnostics.js';
import { safeRecordAnalyticsEvent, type AnalyticsService } from './analytics-service.js';

import { renderPlayerNameTemplate, PLAYER_NAME_TOKEN } from './player-name-template.js';

export class MatchServiceError extends Error {
  code: ProtocolErrorCode;
  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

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
}

const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();

function collectPackCards(packs: ContentPack[]): { questions: EngineQuestionCard[] } {
  // Packs en disco (solo tests/herramientas): las preguntas planas no traen
  // respuestas propias, así que el motor las rechaza al iniciar (solo las
  // unidades publicadas de MongoDB inician partidas). Sin mazo compartido.
  const questions: EngineQuestionCard[] = [];
  for (const pack of packs) {
    for (const q of getPackQuestions(pack)) {
      questions.push({
        id: q.id,
        text: q.text,
        responseFormat: q.responseFormat,
        mode: pack.mode,
        answers: [],
        allowFreeText: q.responseFormat !== 'cards',
      });
    }
  }
  return { questions };
}

/**
 * Unidad publicada de Content Studio tal como la consume el motor.
 * Solo las preguntas con respuestas propias (`is_unit`) entran en los mazos:
 * las planas legadas, las respuestas sueltas y las especiales se ignoran.
 */
export interface PublishedCardLike {
  id: string;
  kind: string;
  mode: string;
  text: string;
  responseFormat?: string | null;
  response_format?: string | null;
  answers?: Array<{ id: string; text: string }> | null;
  allow_free_text?: boolean | null;
  is_unit?: boolean | null;
}

function anonymousIdFactory(roundIndex: number) {
  return (index: number) => `r${roundIndex}a${index}`;
}

/**
 * Server-authoritative match loop.
 *
 * - Match state persists as a document in MongoDB (`matches`, _id = roomId)
 *   on every mutation. Phase deadlines come from the engine (absolute ms);
 *   a lightweight in-memory scheduler calls `tick()` when the next deadline
 *   is due, and `tick()` also runs after every player action.
 * - Mutating operations serialize per room (KeyedMutex): with async
 *   persistence the event loop can interleave, so the lock replaces the old
 *   BEGIN IMMEDIATE serialization.
 * - The engine (`@party/domain`) remains the only place that decides scores,
 *   phases and validity.
 */
export class MatchService {
  onChange: ((roomCode: string) => void) | null = null;

  private timers = new Map<string, NodeJS.Timeout>();
  private decks = new Map<string, EngineDecks>();
  private rng: () => number;
  private now: () => number;
  private locks: KeyedMutex;
  private analytics: AnalyticsService | null;
  private ratingsStore: MongoRatingsStore | null;

  constructor(
    private store: GameStore,
    packs: ContentPack[],
    opts?: { rng?: () => number; now?: () => number; diagnostics?: RoomDiagnostics; locks?: KeyedMutex; analytics?: AnalyticsService | null; ratingsStore?: MongoRatingsStore | null },
  ) {
    this.rng = opts?.rng ?? Math.random;
    this.now = opts?.now ?? Date.now;
    this.diagnostics = opts?.diagnostics ?? null;
    // Compartido con RoomService y el barrido de retención cuando se inyecta.
    this.locks = opts?.locks ?? new KeyedMutex();
    this.analytics = opts?.analytics ?? null;
    this.ratingsStore = opts?.ratingsStore ?? null;
    this.setDecks(collectPackCards(packs));
  }

  private diagnostics: RoomDiagnostics | null;

  /**
   * Fuente de contenido del runtime: unidades publicadas de MongoDB
   * (Content Studio). Sin fallback a JSON: si no hay unidades para un
   * modo, ese modo no puede iniciar partidas hasta que se publique.
   *
   * Solo entran preguntas unidad (con respuestas propias). Se ignoran:
   * preguntas planas legadas (sin `answers`), respuestas sueltas y
   * especiales. El formato se deriva: `hybrid` si admite texto libre,
   * `cards` en caso contrario (las unidades siempre ofrecen elegir carta).
   */
  setPublishedCards(cards: PublishedCardLike[]): void {
    const questions: EngineQuestionCard[] = [];
    for (const c of cards) {
      if (c.kind !== 'question') continue;
      if (c.is_unit === false) continue;
      const answers = Array.isArray(c.answers) ? c.answers : [];
      if (answers.length === 0) continue;
      const allowFreeText = c.allow_free_text ?? true;
      questions.push({
        id: c.id,
        text: c.text,
        responseFormat: allowFreeText ? 'hybrid' : 'cards',
        mode: c.mode as EngineQuestionCard['mode'],
        answers: answers.map((a) => ({ id: a.id, text: a.text })),
        allowFreeText,
      });
    }
    this.setDecks({ questions });
  }

  private setDecks(collected: { questions: EngineQuestionCard[] }): void {
    // Cards with the same mode combine into a single deck.
    const byMode = new Map<string, { questions: EngineQuestionCard[] }>();
    for (const q of collected.questions) {
      let entry = byMode.get(q.mode);
      if (!entry) { entry = { questions: [] }; byMode.set(q.mode, entry); }
      entry.questions.push(q);
    }
    this.decks.clear();
    for (const [mode, entry] of byMode) {
      const seenQ = new Set<string>();
      const questions = entry.questions.filter((q) => (seenQ.has(q.id) ? false : (seenQ.add(q.id), true)));
      this.decks.set(mode as 'familiar' | 'adult' | 'chaos', { questions });
    }
  }

  /**
   * Load and validate every `*.json` pack in a directory (solo tests y
   * herramientas: el runtime de producción ya no lee packs del disco,
   * MongoDB es la única fuente editorial y de juego).
   * Files under `dev/` are dev fixtures: they never load implicitly.
   * Pass `{ includeDev: true }` to load them explicitly (tests/dev tools).
   * A missing `dev/` directory is fine: production works without fixtures.
   */
  static loadPacksFromDir(dir: string, opts?: { includeDev?: boolean }): ContentPack[] {
    const packs: ContentPack[] = [];
    const loadFile = (directory: string, file: string) => {
      const raw = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      packs.push(parseContentPack(raw));
    };
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      loadFile(dir, entry.name);
    }
    if (opts?.includeDev) {
      const devDir = path.join(dir, 'dev');
      if (fs.existsSync(devDir)) {
        for (const entry of fs.readdirSync(devDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
          loadFile(devDir, entry.name);
        }
      }
    }
    return packs;
  }

  // ---------- public API ----------

  async startMatch(
    roomCodeRaw: string,
    token: string,
    recentQuestionIdsByMode?: QuestionHistoryByMode,
  ): Promise<MatchForPlayer> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => {
      const auth = await this.authenticate(code, token);
      if (auth.room.hostPlayerId !== auth.player._id) {
        throw new MatchServiceError('UNAUTHORIZED', 'Solo el anfitrión puede iniciar la partida.');
      }
      if (auth.room.status !== 'waiting') {
        throw new MatchServiceError('ROOM_NOT_AVAILABLE', 'La sala no está esperando jugadores.');
      }
      if (await this.loadMatch(auth.room._id)) {
        throw new MatchServiceError('INVALID_COMMAND', 'La partida ya existe.');
      }
      const startable = await this.validateStartable(auth.room);
      await this.createNewMatch(auth.room, startable, code, recentQuestionIdsByMode);
      this.scheduleTick(code);
      this.emit(code);
      return this.forPlayer(code, auth.player._id);
    });
  }

  /**
   * Revancha: el anfitrión inicia otra partida en la misma sala conservando
   * código, jugadores, alias, sesiones y configuración.
   *
   * La partida terminada se archiva en `match_history` ANTES de mutar nada:
   * si el archivado falla, la terminada sigue intacta como partida activa.
   * Las validaciones de inicio van antes del archivado, así que un rechazo
   * habitual (<2 conectados, mazo insuficiente) deja sala y partida intactas.
   * Todo corre dentro del lock de sala: dos revanchas concurrentes se
   * serializan y la segunda ve la sala ya en `in_progress`.
   */
  async rematch(
    roomCodeRaw: string,
    token: string,
    recentQuestionIdsByMode?: QuestionHistoryByMode,
  ): Promise<MatchForPlayer> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => {
      const auth = await this.authenticate(code, token);
      if (auth.room.hostPlayerId !== auth.player._id) {
        throw new MatchServiceError('UNAUTHORIZED', 'Solo el anfitrión puede pedir la revancha.');
      }
      if (auth.room.status !== 'finished') {
        throw new MatchServiceError('ROOM_NOT_AVAILABLE', 'Solo se puede pedir revancha cuando la partida ha terminado.');
      }
      const loaded = await this.loadMatch(auth.room._id);
      if (!loaded || loaded.state.status !== 'finished') {
        throw new MatchServiceError('INVALID_COMMAND', 'No hay partida terminada en esta sala.');
      }
      const startable = await this.validateStartable(auth.room);
      await this.store.insertMatchHistory({
        _id: loaded.state.id,
        roomId: auth.room._id,
        // `finishedAt` es el momento de archivado (nombre legado), no el fin real.
        finishedAt: nowIso(),
        ...(loaded.startedAt ? { startedAt: loaded.startedAt } : {}),
        ...(loaded.completedAt ? { completedAt: loaded.completedAt } : {}),
        state: loaded.state,
      });
      await this.store.deleteMatch(auth.room._id);
      await this.setRoomStatus(auth.room._id, 'waiting');
      await this.createNewMatch(auth.room, startable, code, recentQuestionIdsByMode);
      this.scheduleTick(code);
      this.emit(code);
      return this.forPlayer(code, auth.player._id);
    });
  }

  /** Condiciones de inicio compartidas por startMatch y rematch (mismos errores). */
  private async validateStartable(room: RoomDoc): Promise<{
    activePlayers: PlayerDoc[]; config: {
      rounds: number; handSize: number; answerSeconds: number;
      voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos';
    }; decks: EngineDecks;
  }> {
    const activePlayers = await this.activePlayers(room._id);
    if (activePlayers.length < 2) {
      throw new MatchServiceError('INVALID_COMMAND', 'Se necesitan al menos 2 jugadores conectados.');
    }
    const config = room.config as {
      rounds: number; handSize: number; answerSeconds: number;
      voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos';
    };
    if (config.mode === 'adult') {
      const missing = activePlayers.filter((p) => !p.adultAccepted);
      if (missing.length > 0) {
        throw new MatchServiceError('INVALID_COMMAND', 'Todos los participantes deben aceptar el aviso +18.');
      }
    }
    const decks = this.decksFor(config.mode);
    // Fail fast with an actionable message before persisting anything:
    // the user must never configure a game that cannot start.
    // Cada ronda consume una unidad editorial distinta (sin repeticiones
    // mientras haya disponibles); las respuestas viajan con su pregunta,
    // así que no hay requisito de manos ni de mazo compartido.
    if (decks.questions.length < config.rounds) {
      throw new MatchServiceError(
        'INVALID_COMMAND',
        `El modo ${config.mode} tiene ${decks.questions.length} unidades publicadas: insuficientes para ${config.rounds} rondas. Reduce el número de rondas o publica más unidades.`,
      );
    }
    return { activePlayers, config, decks };
  }

  /** Crea y persiste una partida nueva con id y datos transitorios frescos. */
  private async createNewMatch(room: RoomDoc, startable: {
    activePlayers: PlayerDoc[]; config: {
      rounds: number; handSize: number; answerSeconds: number;
      voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos';
    }; decks: EngineDecks;
  }, code: string, recentQuestionIdsByMode?: QuestionHistoryByMode): Promise<void> {
    const { activePlayers, config, decks } = startable;
    const nowMs = this.now();
    const startedAt = new Date(nowMs).toISOString();
    // Historial efectivo: lo sembrado por el dispositivo al crear la sala + lo
    // que el cliente envía al iniciar/revancha + el historial de la sala.
    // Solo ids de pregunta; nunca alias ni datos de sesión.
    const seededHistory = mergeQuestionHistory(room.recentQuestionIdsByMode, recentQuestionIdsByMode);
    const recentIds = await this.recentQuestionIds(room, config.mode, seededHistory);
    const seats = activePlayers
      .slice()
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a._id.localeCompare(b._id));

    let state = createMatch({
      id: id(),
      roomId: room._id,
      config: {
        rounds: config.rounds, handSize: config.handSize, answerSeconds: config.answerSeconds,
        voteSeconds: config.voteSeconds, resultsSeconds: config.resultsSeconds, mode: config.mode,
      },
      players: seats.map((p, i) => ({ playerId: p._id, alias: p.alias, seat: i, connected: true })),
    });
    // Sin reparto de manos (Fase G): cada ronda ofrece las respuestas
    // propias de su unidad y los envíos las referencian sin consumirlas.
    // CAOS-17: si existe alguna pregunta con plantilla {jugador} publicada en el
    // modo, garantizamos al menos 1 en la partida (sin romper anti-repetición).
    // CAOS-16: la selección evita recientes del dispositivo/sala cuando hay alternativas.
    const hasTemplateInMode = decks.questions.some(
      (q) => q.mode === config.mode && q.text.includes(PLAYER_NAME_TOKEN),
    );
    let hasTemplateSelected = false;
    const used: string[] = [];
    const pickOne = async (remainingAfterThis: number): Promise<EngineQuestionCard> => {
      const mustBeTemplate = hasTemplateInMode && !hasTemplateSelected && remainingAfterThis === 0;
      const q = await this.pickQuestion(
        decks,
        used,
        config.mode,
        recentIds,
        mustBeTemplate ? { onlyTemplate: true } : undefined,
      );
      used.push(q.id);
      if (q.text.includes(PLAYER_NAME_TOKEN)) hasTemplateSelected = true;
      return q;
    };

    const pickedQuestion = await pickOne(config.rounds - 1);
    // Snapshot del mazo para esta partida: las rondas restantes se eligen ya,
    // así un cambio de contenido no altera una partida en curso.
    const pickedQueue = [];
    for (let i = 1; i < config.rounds; i += 1) {
      const next = await pickOne(config.rounds - 1 - i);
      pickedQueue.push(next);
    }
    // Renderiza plantillas {jugador} con alias reales (sin repetir protagonista si hay alternativas).
    const question = this.renderQuestionForState(state, pickedQuestion);
    const questionQueue = pickedQueue.map((q) => this.renderQuestionForState(state, q));
    const mutator = config.mode === 'chaos' ? pickChaosMutator({ question, rng: this.rng }) : null;
    state = startMatch(state, { nowMs, question, questionQueue, mutator, rng: this.rng });

    try {
      await this.saveMatch(room._id, state, undefined, startedAt);
      await this.setRoomStatus(room._id, 'in_progress');
    } catch (e) {
      // Compensa: sin estado de sala coherente, la partida no debe quedar a medias.
      await this.store.deleteMatch(room._id).catch(() => undefined);
      throw e;
    }
    // Sembra el historial de la sala con las preguntas usadas para la próxima
    // revancha. Si este ajuste falla, la partida ya está válida: el historial
    // de la sala y el del dispositivo siguen cubriendo la selección siguiente.
    try {
      await this.store.updateRoom(room._id, {
        recentQuestionIdsByMode: appendQuestionsToHistory(seededHistory, [pickedQuestion, ...pickedQueue]),
      });
    } catch { /* best-effort: no bloquea el inicio */ }
    // CAOS-7: evento anónimo (sin código/alias/playerId).
    void safeRecordAnalyticsEvent(this.analytics, 'match_started');
  }

  async submitAnswer(
    roomCodeRaw: string, token: string,
    input: { kind: 'card' | 'free_text'; cardId?: string; text?: string },
  ): Promise<MatchForPlayer> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => {
      const auth = await this.authenticate(code, token);
      const loaded = await this.requireMatch(auth.room._id);
      const nowMs = this.now();
      let state = await this.syncConnections(loaded.state, auth.room._id);

      if (input.kind === 'card') {
        if (!input.cardId) throw new MatchServiceError('INVALID_COMMAND', 'Falta la carta.');
        // El dominio valida que la carta pertenezca a la pregunta activa;
        // el texto se toma de la unidad, nunca del cliente.
        state = this.applyDomain(() => submitAnswer(state, {
          playerId: auth.player._id, nowMs, kind: 'card', cardId: input.cardId as string,
        }));
      } else {
        state = this.applyDomain(() => submitAnswer(state, {
          playerId: auth.player._id, nowMs, kind: 'free_text', text: input.text ?? '',
        }));
      }
      await this.saveMatch(auth.room._id, state);
      await this.tickInner(code, this.now());
      return this.forPlayer(code, auth.player._id);
    });
  }

  async castVote(roomCodeRaw: string, token: string, anonymousAnswerId: string): Promise<MatchForPlayer> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => {
      const auth = await this.authenticate(code, token);
      const loaded = await this.requireMatch(auth.room._id);
      const nowMs = this.now();
      let state = await this.syncConnections(loaded.state, auth.room._id);
      state = this.applyDomain(() => castVote(state, {
        voterPlayerId: auth.player._id, anonymousAnswerId, nowMs,
      }));
      await this.saveMatch(auth.room._id, state);
      await this.tickInner(code, this.now());
      return this.forPlayer(code, auth.player._id);
    });
  }

  /** Player-scoped view: public projection + legacy hand slot (always empty
   * since Fase G: round options travel in the public projection as
   * `offeredAnswers`, identical for every player). */
  async forPlayer(roomCodeRaw: string, playerId: string): Promise<MatchForPlayer>;
  async forPlayer(code: string, token: string, byToken: true): Promise<MatchForPlayer>;
  async forPlayer(roomCodeRaw: string, playerOrToken: string, byToken?: true): Promise<MatchForPlayer> {
    const code = roomCodeRaw.trim().toUpperCase();
    let playerId = playerOrToken;
    let roomId: string;
    if (byToken) {
      const auth = await this.authenticate(code, playerOrToken);
      playerId = auth.player._id;
      roomId = auth.room._id;
    } else {
      const room = await this.getRoomRow(code);
      if (!room) throw new MatchServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
      roomId = room._id;
    }
    const loaded = await this.loadMatch(roomId);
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

  async getPublicMatch(roomId: string): Promise<PublicMatchProjection | null> {
    const loaded = await this.loadMatch(roomId);
    return loaded ? projectMatchPublic(loaded.state) : null;
  }

  /**
   * Run every due phase transition for a room (idempotent).
   * Returns true when the state changed.
   */
  async tick(roomCodeRaw: string, nowMs = this.now()): Promise<boolean> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => this.tickInner(code, nowMs));
  }

  /** Transiciones de fase sin adquirir el lock (llamar solo con el lock tomado). */
  private async tickInner(code: string, nowMs: number): Promise<boolean> {
      const room = await this.getRoomRow(code);
      if (!room) return false;
      const loaded = await this.loadMatch(room._id);
      if (!loaded) return false;
      let state = await this.syncConnections(loaded.state, room._id);
      let changed = state !== loaded.state;
      let completedAt: string | undefined;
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
            const isLast = state.currentRoundIndex + 1 >= state.config.rounds;
            let next: MatchState;
            if (isLast) {
              next = finishMatch(state);
              completedAt = nowIso();
            } else {
              // Con cola fijada no se consulta el mazo mutable: la partida
              // termina con el contenido con el que empezó.
              const queued = state.questionQueue?.[0];
              const recentIds = await this.recentQuestionIds(room, state.config.mode, room.recentQuestionIdsByMode ?? {});
              const picked = queued ?? await this.pickQuestion(this.decksFor(state.config.mode), state.usedQuestionIds, state.config.mode, recentIds);
              const question = this.renderQuestionForState(state, picked);
              // advanceRound toma queue[0] cuando existe: actualizamos la copia local.
              if (queued && state.questionQueue) {
                state.questionQueue = [question, ...state.questionQueue.slice(1)];
              }
              const mutator = state.config.mode === 'chaos' ? pickChaosMutator({ question, rng: this.rng }) : null;
              next = advanceRound(state, { nowMs, question, mutator });
            }
            persistIfChanged(next);
            if (next.status === 'finished') {
              await this.setRoomStatus(room._id, 'finished');
              this.diagnostics?.roomClosed({
                roomCode: code,
                roomStatus: 'finished',
                phase: 'results',
                playerCount: next.players.length,
              });
            }
            continue;
          } catch { break; }
        }
        break;
      }

      if (changed) {
        await this.saveMatch(room._id, state, completedAt);
        if (completedAt) {
          // CAOS-7: evento anónimo (sin código/alias/playerId).
          void safeRecordAnalyticsEvent(this.analytics, 'match_finished');
        }
        this.emit(code);
      }
      this.scheduleTick(code);
      return changed;
  }

  /** Resume timers after a restart for rooms with an in-progress match. */
  async resumeAll(): Promise<string[]> {
    const codes: string[] = [];
    for (const roomId of await this.store.listMatchRoomIds()) {
      const room = await this.store.findRoomById(roomId);
      if (room && room.status === 'in_progress') {
        try { await this.tick(room.code); codes.push(room.code); } catch { /* keep other rooms going */ }
      }
    }
    return codes;
  }

  /** Recarga los mazos publicados (nuevas partidas). Las partidas en curso no se tocan. */
  reloadPacks(packs: ContentPack[]): void {
    this.setDecks(collectPackCards(packs));
  }

  /** Deck sizes per mode (for feasibility checks and client hints).
   *
   * questions = published units (each round consumes a distinct one).
   * answers = total nested answers across those units (informational:
   * every unit already guarantees its own minimum at publish time).
   */
  getDeckInfo(mode?: 'familiar' | 'adult' | 'chaos'): Array<{ mode: 'familiar' | 'adult' | 'chaos'; questions: number; answers: number }> {
    const modes = mode ? [mode] : (['familiar', 'adult', 'chaos'] as const);
    return modes.map((m) => {
      const decks = this.decks.get(m);
      const questions = decks?.questions ?? [];
      return {
        mode: m,
        questions: questions.length,
        answers: questions.reduce((n, q) => n + q.answers.length, 0),
      };
    });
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
    void (async () => {
      const room = await this.getRoomRow(roomCode).catch(() => null);
      if (!room) return;
      const loaded = await this.loadMatch(room._id).catch(() => null);
      if (!loaded || loaded.state.status !== 'in_progress') return;
      const dueAt = nextDueAtMs(loaded.state);
      if (dueAt === null) return;
      const delay = Math.max(0, dueAt - this.now());
      const timer = setTimeout(() => {
        this.timers.delete(roomCode);
        this.tick(roomCode).catch(() => { /* next tick reschedules */ });
      }, Math.min(delay, 2_147_483_647));
      // Do not keep the Node process alive only because of game timers in tests.
      timer.unref?.();
      this.timers.set(roomCode, timer);
    })();
  }

  private applyDomain(fn: () => MatchState): MatchState {
    try {
      return fn();
    } catch (e) {
      if (e instanceof DomainError) throw new MatchServiceError('INVALID_COMMAND', e.message);
      throw e;
    }
  }

  private renderQuestionForState(state: MatchState, question: EngineQuestionCard): EngineQuestionCard {
    const rendered = renderPlayerNameTemplate({
      text: question.text,
      players: state.players.map((p) => ({ playerId: p.playerId, alias: p.alias, active: p.active })),
      usedProtagonistPlayerIds: state.usedProtagonistPlayerIds ?? [],
      rng: this.rng,
    });
    if (rendered.protagonistPlayerId) {
      state.usedProtagonistPlayerIds = [...(state.usedProtagonistPlayerIds ?? []), rendered.protagonistPlayerId];
    }
    if (rendered.text === question.text) return question;
    return { ...question, text: rendered.text };
  }

  private decksFor(mode: 'familiar' | 'adult' | 'chaos'): EngineDecks {
    const decks = this.decks.get(mode);
    if (!decks || decks.questions.length === 0) {
      throw new MatchServiceError('INVALID_COMMAND', `No hay unidades publicadas para el modo ${mode}. Publica unidades desde Content Studio.`);
    }
    return decks;
  }

  private async recentQuestionIds(
    room: RoomDoc,
    mode: keyof QuestionHistoryByMode,
    history: QuestionHistoryByMode,
  ): Promise<Set<string>> {
    const ids = new Set(history[mode] ?? []);
    try {
      // Compatibilidad con salas/partidas antiguas que no tenían el campo:
      // el historial archivado de la sala también cuenta como reciente.
      for (const id of await this.store.listRecentQuestionIdsByRoom(room._id, mode, 20)) ids.add(id);
    } catch { /* sin historial consultable: se usa lo que venga del dispositivo/sala */ }
    return ids;
  }

  private async pickQuestion(
    decks: EngineDecks,
    usedIds: string[],
    mode: string,
    recentIds: Set<string>,
    opts?: { onlyTemplate?: boolean },
  ): Promise<EngineQuestionCard> {
    const available = decks.questions.filter((q) => {
      if (q.mode !== mode || usedIds.includes(q.id)) return false;
      if (opts?.onlyTemplate && !q.text.includes(PLAYER_NAME_TOKEN)) return false;
      return true;
    });
    if (available.length === 0) {
      throw new MatchServiceError('INVALID_COMMAND', 'No quedan preguntas en el mazo.');
    }

    // Evita preguntas recientes cuando quedan alternativas. Si el mazo es
    // corto (todas las disponibles ya fueron recientes), usa el pool disponible
    // de esta partida: nunca hay repeticiones intra-partida y la partida
    // puede completarse con el mazo corto.
    const fresh = available.filter((q) => !recentIds.has(q.id));
    const pool = fresh.length > 0 ? fresh : available;
    return this.weightedPick(pool);
  }

  /**
   * Elige una pregunta ponderando por valoración editorial sin sesgar demasiado.
   * - Sin votos (o sin store de ratings): peso neutro 1.0.
   * - Con votos: peso en [0.75, 1.25] según aprobación y confianza (satura en 5 votos).
   * Así las mejor valoradas salen algo más, pero ninguna domina el mazo.
   */
  private async weightedPick(pool: EngineQuestionCard[]): Promise<EngineQuestionCard> {
    if (pool.length === 1) {
      // Preserva la secuencia de RNG respecto a la selección uniforme previa.
      this.rng();
      return pool[0]!;
    }

    let weights = pool.map(() => 1);
    if (this.ratingsStore) {
      try {
        const stats = await this.ratingsStore.getStats(pool.map((q) => q.id));
        weights = stats.map((s) => {
          if (s.total <= 0) return 1;
          const confidence = Math.min(s.total, 5) / 5;
          const ratingSignal = s.approvalPct / 100 - 0.5; // -0.5..0.5
          const w = 1 + 0.5 * ratingSignal * confidence;  // 0.75..1.25
          return Math.max(0.25, w);
        });
      } catch {
        // Sin stats disponibles, selección uniforme.
      }
    }

    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let r = this.rng() * (totalWeight > 0 ? totalWeight : pool.length);
    for (let i = 0; i < pool.length; i += 1) {
      r -= totalWeight > 0 ? (weights[i] ?? 1) : 1;
      if (r <= 0) return pool[i]!;
    }
    return pool[pool.length - 1]!;
  }

  /** Mirror connection/leave state from the rooms store into the match snapshot. */
  private async syncConnections(state: MatchState, roomId: string): Promise<MatchState> {
    const players = await this.store.findPlayersByRoom(roomId);
    const byId = new Map(players.map((p) => [p._id, p.connectionStatus]));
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

  private handFor(state: MatchState, _playerId: string): MatchHandCard[] {
    void state;
    // Sin manos desde Fase G: se conserva el evento `match.hand` vacío por
    // compatibilidad de protocolo; las opciones están en la proyección.
    return [];
  }

  private async loadMatch(
    roomId: string,
  ): Promise<{ state: MatchState; completedAt?: string | null; startedAt?: string | null } | null> {
    const doc = await this.store.findMatch(roomId);
    if (!doc) return null;
    return {
      state: doc.state,
      completedAt: doc.completedAt ?? null,
      startedAt: doc.startedAt ?? null,
    };
  }

  private async requireMatch(
    roomId: string,
  ): Promise<{ state: MatchState; completedAt?: string | null; startedAt?: string | null }> {
    const loaded = await this.loadMatch(roomId);
    if (!loaded) throw new MatchServiceError('INVALID_COMMAND', 'No hay partida en esta sala.');
    return loaded;
  }

  private async saveMatch(
    roomId: string,
    state: MatchState,
    completedAt?: string,
    startedAt?: string,
  ): Promise<void> {
    const updatedAt = completedAt ?? nowIso();
    await this.store.upsertMatch(roomId, state, updatedAt, completedAt ?? null, startedAt);
  }

  private async setRoomStatus(roomId: string, status: string): Promise<void> {
    const ts = nowIso();
    await this.store.updateRoom(roomId, { status, updatedAt: ts, lastActivityAt: ts });
  }

  private async inProgressRoomCodes(): Promise<string[]> {
    // Escaneo acotado a salas en curso: el motor solo reanuda esas.
    // (Sin índice compuesto matches+rooms; el volumen de salas es bajo y la
    // operación ocurre una vez por arranque.)
    return [];
  }

  private getRoomRow(code: string): Promise<RoomDoc | null> {
    return this.store.findRoomByCode(code);
  }

  private async activePlayers(roomId: string): Promise<PlayerDoc[]> {
    const players = await this.store.findPlayersByRoom(roomId);
    return players.filter((p) => p.connectionStatus === 'connected');
  }

  private async authenticate(code: string, token: string): Promise<{ room: RoomDoc; player: PlayerDoc; session: SessionDoc }> {
    const room = await this.getRoomRow(code);
    return authenticateSession({
      store: this.store,
      room,
      token,
      makeError: (errorCode, message) => new MatchServiceError(errorCode, message),
    });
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
