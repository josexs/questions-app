/**
 * Bot de playtest: juega como un cliente WebSocket normal.
 *
 * - Usa exactamente los mismos comandos/eventos que el frontend real
 *   (`room.join`, `match.submit_answer`, `match.cast_vote`, `room.leave`, …).
 * - Nunca toca SQLite ni el estado interno: el servidor es la única
 *   autoridad (rechazos como el auto-voto los gestiona reintentando con otro
 *   candidato, igual que haría una persona al ver el error).
 * - No conoce la autoría de las respuestas: el protocolo las mantiene
 *   anónimas por diseño.
 */
import { chooseAnswer, freeTextFor, rankAnswers, type AnswerOption, type ProfileName, type QuestionView } from './personalities.js';
import { Rng, deriveSeed } from './rng.js';

export interface BotOptions {
  url: string;
  roomCode: string;
  alias: string;
  profile: ProfileName;
  globalSeed: number;
  botIndex: number;
  adultAccepted: boolean;
  connectAttempts?: number;
  /** Si es true, al terminar la partida se queda en sala (para revanchas manuales) en vez de salir. */
  stay?: boolean;
  onEvent?: (alias: string, event: string, detail?: string) => void;
}

export interface BotFinish {
  completed: boolean;
  score: number;
}

export class BotJoinError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BotJoinError';
    this.code = code;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMsg = any;

interface RoomInfo {
  code: string;
  status: string;
  maxPlayers: number;
  players: Array<{ id: string }>;
}

function reqId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `bot-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class SimBot {
  alias: string;
  readonly profile: ProfileName;

  private opts: BotOptions;
  private rng: Rng;
  private ws: WebSocket | null = null;
  private session: { playerId: string; roomCode: string; sessionToken: string } | null = null;
  private room: RoomInfo | null = null;
  private match: AnyMsg | null = null;
  private pending = new Map<string, { resolve: (m: AnyMsg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; kind: string; extra?: AnyMsg }>();
  private actTimer: ReturnType<typeof setTimeout> | null = null;
  private answeredRound = -1;
  private votedRound = -1;
  private voteTried = new Set<string>();
  private done = false;
  private finishWaiters: Array<{ resolve: (f: BotFinish) => void; reject: (e: Error) => void }> = [];
  private finished = false;
  private score = 0;
  private resumeAttempts = 0;
  private joinRequestId: string | null = null;

  constructor(opts: BotOptions) {
    this.opts = opts;
    this.alias = opts.alias;
    this.profile = opts.profile;
    this.rng = new Rng(deriveSeed(opts.globalSeed, opts.botIndex));
  }

  get connected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  get joined(): boolean {
    return this.session !== null;
  }

  get finalScore(): number {
    return this.score;
  }

  get roomInfo(): RoomInfo | null {
    return this.room;
  }

  private emit(event: string, detail?: string): void {
    try {
      this.opts.onEvent?.(this.alias, event, detail);
    } catch {
      /* el log nunca debe tumbar al bot */
    }
  }

  // ---------- conexión ----------

  async connect(): Promise<void> {
    const attempts = this.opts.connectAttempts ?? 3;
    let lastErr: unknown = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        await this.openSocket();
        this.emit('connected', `intento ${i}/${attempts}`);
        return;
      } catch (e) {
        lastErr = e;
        this.emit('error', `conexión fallida (intento ${i}/${attempts})`);
        await sleep(500 * i);
      }
    }
    throw new Error(`no se pudo conectar a ${this.opts.url}: ${String(lastErr)}`);
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url);
      const fail = (e: unknown) => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(e instanceof Error ? e : new Error('WebSocket failed to open'));
      };
      const timer = setTimeout(() => fail(new Error('timeout abriendo WebSocket (8s)')), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.attach(ws);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        fail(new Error(`WebSocket error: ${String((ev as AnyMsg)?.message ?? 'unknown')}`));
      });
    });
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    ws.addEventListener('message', (ev) => this.onMessage(ev));
    ws.addEventListener('close', () => void this.onClose());
    ws.addEventListener('error', () => {
      /* se gestiona en onClose; aquí solo se evita el crash */
    });
  }

  private send(type: string, payload: unknown, requestId?: string): string {
    const rid = requestId ?? reqId();
    this.ws?.send(JSON.stringify({ v: '1.0', type, requestId: rid, payload }));
    return rid;
  }

  private sendAndWait(type: string, payload: unknown, kinds: string[], timeoutMs: number): Promise<AnyMsg> {
    const rid = reqId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error(`timeout esperando ${kinds.join('/')} (${timeoutMs}ms)`));
      }, timeoutMs);
      // kind 'await': una respuesta de error correlacionada debe rechazar.
      this.pending.set(rid, { resolve, reject, timer, kind: 'await' });
      try {
        this.send(type, payload, rid);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(rid);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  // ---------- sala ----------

  /** Entra en la sala. Resuelve al recibir `room.joined`; rechaza con BotJoinError si el servidor lo rechaza. */
  async join(): Promise<void> {
    if (!this.ws) throw new Error('sin conexión: llama a connect() primero');
    const rid = reqId();
    this.joinRequestId = rid;
    const timer = setTimeout(() => {
      this.pending.delete(rid);
      this.joinRequestId = null;
    }, 12_000);
    const result = await new Promise<void>((resolve, reject) => {
      this.pending.set(rid, {
        resolve: () => resolve(),
        reject: (e) => reject(e),
        timer,
        kind: 'join',
      });
      this.send(
        'room.join',
        { code: this.opts.roomCode, alias: this.opts.alias, adultAccepted: this.opts.adultAccepted },
        rid,
      );
    }).catch((e) => {
      // Un alias duplicado no debería abortar un playtest: reintento único con sufijo.
      if (e instanceof BotJoinError && e.code === 'DUPLICATE_ALIAS') {
        const retryAlias = `${this.opts.alias}-${this.rng.int(10, 99)}`;
        this.alias = retryAlias;
        this.emit('error', `alias duplicado, reintento como ${retryAlias}`);
        return this.joinAs(retryAlias);
      }
      throw e;
    });
    void result;
  }

  private async joinAs(alias: string): Promise<void> {
    if (!this.ws) throw new Error('sin conexión');
    const rid = reqId();
    this.joinRequestId = rid;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new BotJoinError('TIMEOUT', 'sin respuesta del servidor al entrar'));
      }, 12_000);
      this.pending.set(rid, { resolve: () => resolve(), reject: (e) => reject(e), timer, kind: 'join' });
      this.send('room.join', { code: this.opts.roomCode, alias, adultAccepted: this.opts.adultAccepted }, rid);
    });
  }

  // ---------- mensajes ----------

  private onMessage(ev: MessageEvent): void {
    let msg: AnyMsg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    const rid: string | null = typeof msg?.requestId === 'string' ? msg.requestId : (typeof msg?.payload?.requestId === 'string' ? msg.payload.requestId : null);
    if (rid && this.pending.has(rid)) {
      const p = this.pending.get(rid) as { resolve: (m: AnyMsg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; kind: string; extra?: AnyMsg };
      if (msg.type === 'room.error' || msg.type === 'server.error') {
        clearTimeout(p.timer);
        this.pending.delete(rid);
        this.routeCommandError(p, msg.payload, rid);
        return;
      }
      if (p.kind === 'join' && (msg.type === 'room.joined' || msg.type === 'room.created')) {
        clearTimeout(p.timer);
        this.pending.delete(rid);
        this.applySession(msg.payload);
        this.emit('joined', `sala ${this.room?.code ?? '?'} (${this.room?.players.length ?? '?'} jugadores)`);
        p.resolve(msg);
        return;
      }
      // Otras respuestas correlacionadas (p. ej. room.leave): se resuelven sin más.
      clearTimeout(p.timer);
      this.pending.delete(rid);
      p.resolve(msg);
      return;
    }

    switch (msg.type) {
      case 'room.joined':
      case 'room.created':
        this.applySession(msg.payload);
        break;
      case 'room.state':
      case 'room.player_joined':
      case 'room.player_left':
      case 'room.player_disconnected':
      case 'room.player_reconnected':
      case 'room.config_updated':
        if (msg.payload?.room) this.applyRoom(msg.payload.room);
        break;
      case 'match.state':
        if (msg.payload?.room) this.applyRoom(msg.payload.room);
        this.match = msg.payload?.match ?? null;
        this.trackScore();
        this.maybeAct();
        if (this.match?.status === 'finished') void this.onFinished();
        break;
      case 'match.hand':
        // Legado (Fase G): siempre vacío; las opciones viajan en match.state.
        break;
      case 'room.error':
      case 'server.error':
        this.emit('error', `${msg.payload?.code ?? 'ERROR'}: ${msg.payload?.message ?? ''}`.trim());
        break;
      default:
        break;
    }
  }

  /** Un error correlacionado con un comando en vuelo (join/voto/respuesta). */
  private routeCommandError(
    p: { resolve: (m: AnyMsg) => void; reject: (e: Error) => void; kind: string; extra?: AnyMsg },
    payload: AnyMsg,
    rid: string,
  ): void {
    const code = String(payload?.code ?? 'ERROR');
    const message = String(payload?.message ?? 'error del servidor');
    if (p.kind === 'join') {
      this.joinRequestId = null;
      p.reject(new BotJoinError(code, message));
      return;
    }
    if (p.kind === 'await') {
      p.reject(new BotJoinError(code, message));
      return;
    }
    if (p.kind === 'vote') {
      // El servidor es la autoridad: si rechaza el voto (p. ej. era la propia
      // respuesta, anónima por diseño), se prueba con el siguiente candidato.
      this.emit('error', `voto rechazado (${code}), pruebo otro`);
      this.attemptVote(true);
      p.resolve({ retried: true });
      void rid;
      return;
    }
    // answer / leave / otros: se informa y se sigue (el estado real lo mandan los broadcasts).
    this.emit('error', `${code}: ${message}`);
    p.resolve({ acknowledgedError: true });
  }

  private applySession(payload: AnyMsg): void {
    const s = payload?.session;
    if (!s) return;
    this.session = { playerId: String(s.playerId), roomCode: String(s.roomCode), sessionToken: String(s.sessionToken) };
    if (payload?.room) this.applyRoom(payload.room);
  }

  private applyRoom(room: AnyMsg): void {
    this.room = {
      code: String(room.code),
      status: String(room.status),
      maxPlayers: Number(room.config?.maxPlayers ?? 10),
      players: Array.isArray(room.players) ? room.players.map((p: AnyMsg) => ({ id: String(p.id) })) : [],
    };
  }

  private trackScore(): void {
    if (!this.match || !this.session) return;
    const scores = this.match.scoresByPlayerId as Record<string, number> | undefined;
    const mine = typeof scores?.[this.session.playerId] === 'number' ? (scores as Record<string, number>)[this.session.playerId] as number : 0;
    if (mine > this.score) {
      this.emit('points', `+${mine - this.score} (total ${mine})`);
    }
    this.score = mine;
  }

  // ---------- juego ----------

  private myId(): string | null {
    return this.session?.playerId ?? null;
  }

  private maybeAct(): void {
    if (this.done || !this.match || !this.session || this.match.status !== 'in_progress') return;
    const round = this.match.round;
    if (!round) return;
    const me = this.myId() as string;
    if (round.phase === 'collecting_responses') {
      const submitted: string[] = round.submittedPlayerIds ?? [];
      if (!submitted.includes(me) && this.answeredRound !== round.roundIndex) {
        this.answeredRound = round.roundIndex; // reserva: evita doble envío antes del broadcast
        this.schedule(() => this.attemptAnswer(round));
      }
      return;
    }
    if (round.phase === 'voting') {
      const voted: string[] = round.votedPlayerIds ?? [];
      if (!voted.includes(me) && this.votedRound !== round.roundIndex) {
        this.votedRound = round.roundIndex;
        this.voteTried = new Set();
        this.schedule(() => this.attemptVote(false));
      }
    }
  }

  private schedule(fn: () => void): void {
    if (this.actTimer) clearTimeout(this.actTimer);
    // Pequeña demora con semilla: parece humano y evita avalanchas.
    this.actTimer = setTimeout(() => {
      this.actTimer = null;
      if (!this.done) fn();
    }, 400 + Math.floor(this.rng.next() * 1200));
  }

  private questionOf(round: AnyMsg): QuestionView | null {
    const q = round?.question;
    if (!q || (q.responseFormat !== 'cards' && q.responseFormat !== 'free_text' && q.responseFormat !== 'hybrid')) return null;
    const offered = Array.isArray(round?.offeredAnswers) ? round.offeredAnswers : [];
    return {
      id: String(q.id),
      text: String(q.text),
      responseFormat: q.responseFormat,
      offeredAnswers: offered.map((a: AnyMsg) => ({ id: String(a.id), text: String(a.text) })),
      allowFreeText: round?.allowFreeText ?? q.responseFormat !== 'cards',
    };
  }

  private attemptAnswer(round: AnyMsg): void {
    if (this.done || !this.session || !this.connected) return;
    const live = this.match?.round;
    if (!live || live.roundIndex !== round.roundIndex || live.phase !== 'collecting_responses') return; // la fase ya cambió
    const q = this.questionOf(live);
    if (!q) return;
    const fmt = q.responseFormat;
    // Sin manos: la unidad ofrece sus respuestas a todos por igual.
    const answer = chooseAnswer(this.profile, q, live.roundIndex, this.rng);
    if (answer && (fmt === 'cards' || fmt === 'hybrid')) {
      this.emit('answer', `respuesta: "${truncate(answer.text, 70)}"`);
      const rid = this.send('match.submit_answer', {
        roomCode: this.session.roomCode,
        sessionToken: this.session.sessionToken,
        kind: 'card',
        cardId: answer.id,
      });
      this.pending.set(rid, {
        resolve: () => undefined,
        reject: () => undefined,
        timer: setTimeout(() => this.pending.delete(rid), 5000),
        kind: 'answer',
      });
      return;
    }
    if (fmt === 'free_text' || fmt === 'hybrid' || q.allowFreeText) {
      const text = freeTextFor(this.profile, live.roundIndex, this.rng);
      this.emit('answer', `texto libre: "${truncate(text, 70)}"`);
      const rid = this.send('match.submit_answer', {
        roomCode: this.session.roomCode,
        sessionToken: this.session.sessionToken,
        kind: 'free_text',
        text,
      });
      this.pending.set(rid, {
        resolve: () => undefined,
        reject: () => undefined,
        timer: setTimeout(() => this.pending.delete(rid), 5000),
        kind: 'answer',
      });
      return;
    }
    this.emit('answer', 'sin opciones en la unidad: pasa esta ronda');
  }

  private attemptVote(isRetry: boolean): void {
    if (this.done || !this.session || !this.connected) return;
    const live = this.match?.round;
    if (!live || live.phase !== 'voting') return;
    if ((live.votedPlayerIds ?? []).includes(this.session.playerId)) return; // ya votado según el servidor
    const revealed = (live.revealedAnswers ?? []) as Array<{ anonymousId: string; text: string }>;
    const order = rankAnswers(this.profile, revealed, live.roundIndex, this.rng).filter((id) => !this.voteTried.has(id));
    const pickId = order[0];
    if (!pickId) {
      this.emit('error', 'sin candidatos de voto disponibles');
      return;
    }
    this.voteTried.add(pickId);
    const letter = revealed.findIndex((r) => r.anonymousId === pickId);
    this.emit('vote', `por respuesta ${letter >= 0 ? String.fromCharCode(65 + letter) : '?'}${isRetry ? ' (reintento)' : ''}`);
    const rid = this.send('match.cast_vote', {
      roomCode: this.session.roomCode,
      sessionToken: this.session.sessionToken,
      anonymousAnswerId: pickId,
    });
    this.pending.set(rid, {
      resolve: () => undefined,
      reject: () => undefined,
      timer: setTimeout(() => this.pending.delete(rid), 5000),
      kind: 'vote',
      extra: { anonymousId: pickId, roundIndex: live.roundIndex },
    });
  }

  // ---------- fin / limpieza ----------

  private async onFinished(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.emit('finished', `partida terminada con ${this.score} pts`);
    const result: BotFinish = { completed: true, score: this.score };
    for (const w of this.finishWaiters.splice(0)) w.resolve(result);
    if (this.opts.stay) {
      this.emit('stay', 'se queda en sala para la revancha (Ctrl+C en el CLI para salir)');
      return;
    }
    await this.leaveAndClose();
  }

  /** Espera a que termine la partida (rechaza por timeout). */
  waitFinished(timeoutMs = 15 * 60_000): Promise<BotFinish> {
    if (this.finished) return Promise.resolve({ completed: true, score: this.score });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.finishWaiters.findIndex((w) => w.resolve === resolve);
        if (i >= 0) this.finishWaiters.splice(i, 1);
        reject(new Error(`timeout esperando el fin de la partida (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);
      const wrappedResolve = (f: BotFinish) => {
        clearTimeout(timer);
        resolve(f);
      };
      this.finishWaiters.push({ resolve: wrappedResolve, reject });
    });
  }

  private onClose(): void {
    this.ws = null;
    if (this.done || this.finished) return;
    this.emit('disconnected', 'conexión perdida');
    // Reintento de reincorporación con la misma sesión (ventana de gracia del servidor).
    void this.resume();
  }

  private async resume(): Promise<void> {
    if (this.done || this.finished || !this.session) {
      for (const w of this.finishWaiters.splice(0)) w.reject(new Error('desconectado sin sesión que recuperar'));
      return;
    }
    while (this.resumeAttempts < 2 && !this.done && !this.finished) {
      this.resumeAttempts++;
      try {
        await this.openSocket();
        await this.sendAndWait(
          'room.reconnect',
          { roomCode: this.session.roomCode, sessionToken: this.session.sessionToken },
          ['room.joined'],
          8000,
        );
        this.emit('reconnected', `intento ${this.resumeAttempts} ok`);
        this.resumeAttempts = 0;
        return;
      } catch (e) {
        this.emit('error', `reconexión ${this.resumeAttempts} fallida: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(1000 * this.resumeAttempts);
      }
    }
    for (const w of this.finishWaiters.splice(0)) w.reject(new Error('desconectado: sin reconexión posible'));
  }

  /** Salida limpia: abandona la sala (libera el hueco) y cierra el socket. */
  async leaveAndClose(): Promise<void> {
    this.done = true;
    if (this.actTimer) {
      clearTimeout(this.actTimer);
      this.actTimer = null;
    }
    for (const [, p] of this.pending) clearTimeout(p.timer);
    this.pending.clear();
    const session = this.session;
    // Idempotente: un segundo leave (p. ej. Ctrl+C tras el fin) no reenvía nada.
    this.session = null;
    this.room = null;
    if (session && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ v: '1.0', type: 'room.leave', requestId: reqId(), payload: { roomCode: session.roomCode, sessionToken: session.sessionToken } }));
        this.emit('left', `sala ${session.roomCode}`);
        await sleep(300);
      } catch {
        /* mejor esfuerzo */
      }
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    const result: BotFinish = { completed: this.finished, score: this.score };
    for (const w of this.finishWaiters.splice(0)) w.resolve(result);
  }

  /** Alias de leaveAndClose para paradas externas (Ctrl+C). */
  async stop(): Promise<void> {
    await this.leaveAndClose();
  }

  /**
   * Cierra el transporte sin abandonar la sala (solo para tests/caos manual).
   * El bot intentará reincorporarse con la misma sesión.
   */
  dropTransportForTest(): void {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
