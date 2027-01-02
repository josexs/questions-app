import type { WebSocket } from 'ws';
import { PROTOCOL_VERSION, makeServerEvent, type ProtocolErrorCode, type RoomStatePayload, type ServerEvent } from '@party/protocol';
import type { RoomService } from '../services/room-service.js';
import { RoomServiceError } from '../services/room-service.js';
import { MatchService, MatchServiceError } from '../services/match-service.js';
import type { RatingsService } from '../services/ratings-service.js';
import { RatingsServiceError } from '../services/ratings-service.js';
import { safeErrorCode, safeErrorName, type RoomDiagnostics } from '../services/room-diagnostics.js';

export type ExpirySource = 'expiry_timer' | 'expiry_sweep';

type SocketContext = {
  roomCode?: string;
  sessionToken?: string;
  playerId?: string;
  /** Generación de conexión con la que este socket quedó vinculado. */
  connectionEpoch?: number;
  /** Socket de solo lectura (pantalla TV): no es jugador. */
  spectator?: boolean;
};

export class RoomHub {
  private rooms = new Map<string, Set<WebSocket>>();
  private ctx = new WeakMap<WebSocket, SocketContext>();
  private expiryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private roomService: RoomService,
    private reconnectGraceMs: number = 120_000,
    private diagnostics: RoomDiagnostics | null = null,
  ) {}

  private matchService: MatchService | null = null;

  setMatchService(svc: MatchService): void {
    this.matchService = svc;
  }

  private ratingsService: RatingsService | null = null;

  setRatingsService(svc: RatingsService): void {
    this.ratingsService = svc;
  }

  bind(socket: WebSocket, info: { roomCode: string; sessionToken: string; playerId: string; connectionEpoch?: number }) {
    const prev = this.ctx.get(socket) ?? {};
    // remove from previous room if any
    if (prev.roomCode && prev.roomCode !== info.roomCode) this.rooms.get(prev.roomCode)?.delete(socket);
    this.ctx.set(socket, { ...prev, ...info, spectator: false });
    let set = this.rooms.get(info.roomCode);
    if (!set) { set = new Set(); this.rooms.set(info.roomCode, set); }
    // prevent duplicate connections for same player: detach old socket context BEFORE closing
    // so its close handler cannot mark the new socket's session as disconnected.
    for (const other of set) {
      if (other === socket) continue;
      const octx = this.ctx.get(other);
      if (octx?.playerId === info.playerId) {
        this.diagnostics?.duplicateSessionDetected({
          roomCode: info.roomCode,
          playerId: info.playerId,
          detail: 'socket_replaced',
        });
        set.delete(other);
        // Invalidate replaced socket context so handleDisconnect ignores it.
        this.ctx.delete(other);
        try { other.close(4001, 'replaced'); } catch {}
      }
    }
    set.add(socket);
  }

  /** Binds a read-only spectator socket to room broadcasts (no player session). */
  bindSpectator(socket: WebSocket, roomCode: string) {
    const prev = this.ctx.get(socket) ?? {};
    if (prev.roomCode && prev.roomCode !== roomCode) this.rooms.get(prev.roomCode)?.delete(socket);
    this.ctx.set(socket, { roomCode, spectator: true });
    let set = this.rooms.get(roomCode);
    if (!set) { set = new Set(); this.rooms.set(roomCode, set); }
    set.add(socket);
  }

  getContext(socket: WebSocket): SocketContext {
    return this.ctx.get(socket) ?? {};
  }

  /** Identidad previa del socket (si la hay) capturada antes de reasignarlo. */
  private previousIdentity(socket: WebSocket): { roomCode: string; sessionToken: string; playerId: string } | null {
    const c = this.ctx.get(socket);
    if (!c?.roomCode || !c?.sessionToken || !c?.playerId) return null;
    return { roomCode: c.roomCode, sessionToken: c.sessionToken, playerId: c.playerId };
  }

  /**
   * Cierra la identidad anterior tras establecer una nueva en el mismo socket.
   *
   * Usa los datos capturados, nunca el contexto actual, y no desvincula el
   * socket: una respuesta tardía de la sala antigua no puede tocar la nueva.
   */
  private async closePreviousIdentity(prev: { roomCode: string; sessionToken: string; playerId: string }): Promise<void> {
    try {
      const result = await this.roomService.leaveRoom(prev.roomCode, prev.sessionToken);
      const timerKey = `${prev.roomCode}:${result.playerId}`;
      const t = this.expiryTimers.get(timerKey);
      if (t) { clearTimeout(t); this.expiryTimers.delete(timerKey); }
      // Solo a la sala antigua: el socket ya no pertenece a ella.
      this.broadcast(prev.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room: result.room, playerId: result.playerId } }));
      this.broadcast(prev.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }));
      try {
        await this.matchService?.tick(prev.roomCode);
        await this.broadcastMatch(prev.roomCode);
      } catch { /* best-effort */ }
    } catch {
      // La sesión anterior ya no era válida: no queda identidad viva que cerrar.
    }
  }

  /** Desvincula el socket solo si sigue representando la sesión que se fue. */
  private unbindIfSession(socket: WebSocket, sessionToken: string) {
    const c = this.ctx.get(socket);
    if (c?.sessionToken !== sessionToken) return;
    this.unbind(socket);
  }

  unbind(socket: WebSocket) {
    const c = this.ctx.get(socket);
    if (c?.roomCode) {
      const set = this.rooms.get(c.roomCode);
      if (set) {
        set.delete(socket);
        if (set.size === 0) this.rooms.delete(c.roomCode);
      }
    }
    this.ctx.delete(socket);
  }

  private isCurrentSocket(socket: WebSocket, roomCode: string, playerId: string): boolean {
    const c = this.ctx.get(socket);
    if (!c || c.roomCode !== roomCode || c.playerId !== playerId) return false;
    const set = this.rooms.get(roomCode);
    return !!set?.has(socket);
  }

  async handleDisconnect(socket: WebSocket) {
    const c = this.ctx.get(socket);
    // If context was already removed (replaced socket), ignore.
    if (!c?.roomCode || !c?.sessionToken || !c?.playerId) {
      this.unbind(socket);
      return;
    }
    // Only the current owning socket may trigger disconnect side effects.
    if (!this.isCurrentSocket(socket, c.roomCode, c.playerId)) {
      this.unbind(socket);
      return;
    }
    this.unbind(socket);
    try {
      const result = await this.roomService.disconnectBySocket(c.sessionToken, c.roomCode, c.connectionEpoch);
      if (!result) return;
      this.diagnostics?.playerDisconnected({
        roomCode: c.roomCode,
        playerId: result.playerId,
        roomStatus: result.room.status,
        playerCount: result.room.players.length,
      });
      if (result.room.hostPlayerId === result.playerId) {
        this.diagnostics?.hostDisconnected({
          roomCode: c.roomCode,
          playerId: result.playerId,
          roomStatus: result.room.status,
          playerCount: result.room.players.length,
        });
      }
      this.broadcast(c.roomCode, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'room.player_disconnected',
        payload: { room: result.room, playerId: result.playerId },
      }));
      this.broadcast(c.roomCode, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'room.state',
        payload: { room: result.room },
      }));
      this.scheduleExpiry(c.roomCode, result.playerId, c.sessionToken);
      // A departure may unblock a waiting round (eligibility shrinks) or end deadlines early.
      try {
        await this.matchService?.tick(c.roomCode);
        await this.broadcastMatch(c.roomCode);
      } catch { /* best-effort */ }
    } catch {
      // ignore disconnect cleanup errors (e.g. DB already closed during shutdown)
    }
  }

  /**
   * Sesión expirada definitivamente: la sala ya está actualizada en la BD.
   * Se hace tick para que la partida pueda cerrar la fase si ya no queda nadie
   * que pueda actuar, y se difunde el estado resultante. Idempotente: tick y
   * broadcasts repetidos no cambian la partida.
   */
  async handleExpiredSession(
    item: { roomCode: string; room: RoomStatePayload; playerId: string },
    source: ExpirySource,
  ): Promise<void> {
    try {
      await this.matchService?.tick(item.roomCode);
    } catch (err) {
      // El deadline sigue siendo la red de seguridad, pero el fallo no se oculta.
      try {
        this.diagnostics?.expiryTickFailed({
          roomCode: item.roomCode,
          playerId: item.playerId,
          roomStatus: item.room.status,
          playerCount: item.room.players.length,
          source,
          errorName: safeErrorName((err as { name?: unknown } | null)?.name),
          errorCode: safeErrorCode((err as { code?: unknown } | null)?.code),
        });
      } catch {
        // El propio logging no puede romper la expiración.
      }
    }
    this.broadcastRoomEvent(item.roomCode, item.room, item.playerId);
    await this.broadcastMatch(item.roomCode);
  }

  private scheduleExpiry(roomCode: string, playerId: string, sessionToken: string) {
    const key = `${roomCode}:${playerId}`;
    const prev = this.expiryTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      void (async () => {
        this.expiryTimers.delete(key);
        try {
          const expired = await this.roomService.expireSessionIfNeeded(roomCode, sessionToken);
          if (expired) {
            await this.handleExpiredSession({ roomCode, room: expired.room, playerId: expired.playerId }, 'expiry_timer');
          }
        } catch {}
      })();
    }, this.reconnectGraceMs);
    timer.unref?.();
    this.expiryTimers.set(key, timer);
  }

  broadcastRoomEvent(roomCode: string, room: any, playerId: string) {
    this.broadcast(roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room, playerId } }));
    this.broadcast(roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room } }));
  }

  send(socket: WebSocket, event: ServerEvent) {
    if (socket.readyState === 1) socket.send(JSON.stringify(event));
  }

  sendToPlayer(roomCode: string, playerId: string, event: ServerEvent) {
    const set = this.rooms.get(roomCode);
    if (!set) return;
    const msg = JSON.stringify(event);
    for (const s of set) {
      const c = this.ctx.get(s);
      if (c?.playerId === playerId && s.readyState === 1) s.send(msg);
    }
  }

  /** Broadcast public match state + room state + targeted hands. Best-effort. */
  async broadcastMatch(roomCode: string) {
    const svc = this.matchService;
    if (!svc) return;
    try {
      const room = await this.roomService.getRoomStateByCode(roomCode);
      const match = await svc.getPublicMatch(room.id);
      this.broadcast(roomCode, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'room.state',
        payload: { room },
      }));
      this.broadcast(roomCode, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'match.state',
        payload: { room, match },
      }));
      const set = this.rooms.get(roomCode);
      if (set) {
        for (const s of set) {
          const c = this.ctx.get(s);
          if (!c?.playerId) continue;
          try {
            const view = await svc.forPlayer(roomCode, c.playerId);
            this.send(s, makeServerEvent({
              v: PROTOCOL_VERSION,
              type: 'match.hand',
              payload: { roomCode, roundIndex: view.roundIndex, hand: view.hand },
            }));
          } catch { /* player not in match; skip */ }
        }
      }
    } catch { /* room gone; ignore */ }
  }

  /** Send match.state + match.hand to a single socket (reconnect/get_state). */
  async sendMatchToSocket(socket: WebSocket, roomCode: string, playerId: string) {
    const svc = this.matchService;
    if (!svc) return;
    try {
      const room = await this.roomService.getRoomStateByCode(roomCode);
      const match = await svc.getPublicMatch(room.id);
      this.send(socket, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'match.state',
        payload: { room, match },
      }));
      const view = await svc.forPlayer(roomCode, playerId);
      this.send(socket, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'match.hand',
        payload: { roomCode, roundIndex: view.roundIndex, hand: view.hand },
      }));
    } catch { /* ignore */ }
  }

  broadcast(roomCode: string, event: ServerEvent, except?: WebSocket) {
    const set = this.rooms.get(roomCode);
    if (!set) return;
    const msg = JSON.stringify(event);
    for (const s of set) {
      if (s !== except && s.readyState === 1) s.send(msg);
    }
  }

  sendError(socket: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string) {
    // El requestId viaja en el envelope (igual que en los éxitos), no en el
    // payload: el cliente puede correlacionar cualquier respuesta.
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'room.error',
      ...(requestId ? { requestId } : {}),
      payload: { code, message },
    }));
  }

  close() {
    for (const t of this.expiryTimers.values()) clearTimeout(t);
    this.expiryTimers.clear();
  }

  async handleCommand(socket: WebSocket, command: any) {
    try {
      switch (command.type) {
        case 'room.create': return await this.onCreate(socket, command);
        case 'room.join': return await this.onJoin(socket, command);
        case 'room.leave': return await this.onLeave(socket, command);
        case 'room.get_state': return await this.onGetState(socket, command);
        case 'room.reconnect': return await this.onReconnect(socket, command);
        case 'room.update_config': return await this.onUpdateConfig(socket, command);
        case 'room.accept_adult': return await this.onAcceptAdult(socket, command);
        case 'match.start': return await this.onMatchStart(socket, command);
        case 'match.rematch': return await this.onMatchRematch(socket, command);
        case 'match.submit_answer': return await this.onMatchSubmit(socket, command);
        case 'match.cast_vote': return await this.onMatchVote(socket, command);
        case 'match.get_state': return await this.onMatchGetState(socket, command);
        case 'match.deck_info': return await this.onMatchDeckInfo(socket, command);
        case 'match.rate_question': return await this.onRateQuestion(socket, command);
        case 'match.my_rating': return await this.onMyRating(socket, command);
        case 'tv.watch': return await this.onTvWatch(socket, command);
        default:
          this.sendError(socket, 'INVALID_COMMAND', 'Comando no soportado.', command.requestId);
      }
    } catch (e) {
      if (e instanceof RoomServiceError || e instanceof MatchServiceError || e instanceof RatingsServiceError) {
        this.sendError(socket, e.code, e.message, command.requestId);
        // If session expired, also emit room.error (already sent) and try to publish updated state when possible.
        if (e.code === 'SESSION_EXPIRED') {
          const ctx = this.ctx.get(socket);
          if (ctx?.roomCode && ctx?.sessionToken) {
            try {
              const expired = await this.roomService.expireSessionIfNeeded(ctx.roomCode, ctx.sessionToken);
              if (expired) {
                this.broadcast(ctx.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room: expired.room, playerId: expired.playerId } }));
                this.broadcast(ctx.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: expired.room } }));
              }
            } catch { /* best-effort */ }
          }
        }
        return;
      }
      this.sendError(socket, 'INTERNAL_ERROR', 'Error interno.', command.requestId);
    }
  }

  private async onCreate(socket: WebSocket, command: any) {
    const previous = this.previousIdentity(socket);
    const result = await this.roomService.createRoom(
      command.payload.alias,
      command.payload.config,
      command.payload.recentQuestionIdsByMode,
    );
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId, connectionEpoch: result.connectionEpoch });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.created', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
    // La identidad anterior se cierra solo tras el éxito de la nueva.
    if (previous && previous.playerId !== result.session.playerId) await this.closePreviousIdentity(previous);
  }

  private async onJoin(socket: WebSocket, command: any) {
    const previous = this.previousIdentity(socket);
    let result: Awaited<ReturnType<RoomService['joinRoom']>>;
    try {
      result = await this.roomService.joinRoom(command.payload.code, command.payload.alias, {
        adultAccepted: command.payload.adultAccepted,
      });
    } catch (e) {
      // Aviso discreto al lobby: sin alias, solo el motivo del rechazo.
      if (e instanceof RoomServiceError && e.code !== 'ROOM_NOT_FOUND') {
        const roomCode = String(command.payload.code).trim().toUpperCase();
        this.broadcast(roomCode, makeServerEvent({
          v: PROTOCOL_VERSION,
          type: 'room.join_rejected',
          payload: { roomCode, code: e.code, message: e.message },
        }));
      }
      throw e;
    }
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId, connectionEpoch: result.connectionEpoch });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.joined', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_joined', payload: { room: result.room, player: result.player } }), socket);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
    // La identidad anterior se cierra solo tras el éxito de la nueva: un join
    // fallido conserva intacta la sala y la sesión previas.
    if (previous && previous.playerId !== result.session.playerId) await this.closePreviousIdentity(previous);
  }

  private async onLeave(socket: WebSocket, command: any) {
    const result = await this.roomService.leaveRoom(command.payload.roomCode, command.payload.sessionToken);
    const code = command.payload.roomCode.toUpperCase().trim();
    const timerKey = `${code}:${result.playerId}`;
    const t = this.expiryTimers.get(timerKey);
    if (t) { clearTimeout(t); this.expiryTimers.delete(timerKey); }
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room: result.room, playerId: result.playerId } }), socket);
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
    // A departure may unblock a waiting round.
    try {
      await this.matchService?.tick(code);
      await this.broadcastMatch(code);
    } catch { /* best-effort */ }
    // Una unión posterior pudo reasignar el socket: no desvincularla.
    this.unbindIfSession(socket, command.payload.sessionToken);
  }

  private async onGetState(socket: WebSocket, command: any) {
    const room = await this.roomService.getRoomStateForSession(command.payload.roomCode, command.payload.sessionToken);
    // Refresh binding if needed
    const ctx = this.ctx.get(socket);
    if (!ctx?.sessionToken) {
      // cannot safely infer playerId without auth return; skip bind
    }
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room } }));
  }

  private async onReconnect(socket: WebSocket, command: any) {
    const result = await this.roomService.reconnectRoom(command.payload.roomCode, command.payload.sessionToken);
    const timerKey = `${result.session.roomCode}:${result.session.playerId}`;
    const t = this.expiryTimers.get(timerKey);
    if (t) { clearTimeout(t); this.expiryTimers.delete(timerKey); }
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId, connectionEpoch: result.connectionEpoch });
    this.diagnostics?.playerReconnected({
      roomCode: result.session.roomCode,
      playerId: result.session.playerId,
      roomStatus: result.room.status,
      playerCount: result.room.players.length,
    });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.joined', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
    // Restore in-progress match view after reconnect (answers/votes survive disconnect).
    await this.sendMatchToSocket(socket, result.session.roomCode, result.session.playerId);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_reconnected', payload: { room: result.room, playerId: result.playerId } }), socket);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
  }

  private async onUpdateConfig(socket: WebSocket, command: any) {
    const room = await this.roomService.updateConfig(command.payload.roomCode, command.payload.sessionToken, command.payload.config);
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.config_updated', requestId: command.requestId, payload: { room } }));
    const code = command.payload.roomCode.toUpperCase().trim();
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.config_updated', payload: { room } }), socket);
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room } }), socket);
  }

  private async onAcceptAdult(socket: WebSocket, command: any) {
    const room = await this.roomService.acceptAdult(command.payload.roomCode, command.payload.sessionToken);
    const code = command.payload.roomCode.toUpperCase().trim();
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room } }));
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room } }), socket);
  }

  private requireMatchService(): MatchService {
    if (!this.matchService) throw new RoomServiceError('INTERNAL_ERROR', 'Partida no disponible.');
    return this.matchService;
  }

  private async onMatchStart(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    await svc.startMatch(command.payload.roomCode, command.payload.sessionToken, command.payload.recentQuestionIdsByMode);
    const code = command.payload.roomCode.toUpperCase().trim();
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId,
      payload: { room: await this.roomService.getRoomStateByCode(code) },
    }));
    await this.broadcastMatch(code);
  }

  private async onMatchRematch(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    await svc.rematch(command.payload.roomCode, command.payload.sessionToken, command.payload.recentQuestionIdsByMode);
    const code = command.payload.roomCode.toUpperCase().trim();
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId,
      payload: { room: await this.roomService.getRoomStateByCode(code) },
    }));
    await this.broadcastMatch(code);
  }

  private async onMatchSubmit(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    await svc.submitAnswer(command.payload.roomCode, command.payload.sessionToken, {
      kind: command.payload.kind, cardId: command.payload.cardId, text: command.payload.text,
    });
    await this.broadcastMatch(command.payload.roomCode.toUpperCase().trim());
  }

  private async onMatchVote(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    await svc.castVote(command.payload.roomCode, command.payload.sessionToken, command.payload.anonymousAnswerId);
    await this.broadcastMatch(command.payload.roomCode.toUpperCase().trim());
  }

  private async onMatchGetState(socket: WebSocket, command: any) {
    const ctx = this.ctx.get(socket);
    const code = command.payload.roomCode.toUpperCase().trim();
    if (ctx?.playerId && ctx?.roomCode === code) {
      await this.sendMatchToSocket(socket, code, ctx.playerId);
    }
  }

  /** Read-only spectator (TV): subscribes to public room/match broadcasts. */
  private async onTvWatch(socket: WebSocket, command: any) {
    const code = String(command.payload.code).toUpperCase().trim();
    const room = await this.roomService.getRoomStateByCode(code);
    this.bindSpectator(socket, code);
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room } }));
    try {
      const svc = this.matchService;
      if (svc) {
        const match = await svc.getPublicMatch(room.id);
        this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'match.state', payload: { room, match } }));
      }
    } catch {
      // best-effort: room state was already sent
    }
  }

  private onMatchDeckInfo(socket: WebSocket, command: any) {
    // Public endpoint (no session): lets the create-room UI clamp the config
    // to what the decks can actually deal, before a game is configured.
    const svc = this.requireMatchService();
    const mode = command.payload?.mode as 'familiar' | 'adult' | 'chaos' | undefined;
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION, type: 'match.deck_info',
      payload: { decks: svc.getDeckInfo(mode) },
    }));
  }

  private requireRatingsService(): RatingsService {
    if (!this.ratingsService) throw new RatingsServiceError('INTERNAL_ERROR', 'Valoraciones no disponibles.');
    return this.ratingsService;
  }

  /**
   * Valora la pregunta revelada actual (👍/👎). El servidor deriva la
   * pregunta del estado autoritativo; el cliente solo envía el valor.
   */
  private async onRateQuestion(socket: WebSocket, command: any) {
    const svc = this.requireRatingsService();
    const payload = command.payload as { roomCode: string; sessionToken: string; value: 'up' | 'down' };
    const result = await svc.rateQuestion(payload.roomCode, payload.sessionToken, payload.value);
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'match.rating_confirmed',
      requestId: command.requestId as string,
      payload: { questionCardId: result.questionCardId, value: result.value },
    }));
  }

  /** Valoración propia de la ronda actual (recuperación tras reconexión). Solo lectura. */
  private async onMyRating(socket: WebSocket, command: any) {
    const svc = this.requireRatingsService();
    const payload = command.payload as { roomCode: string; sessionToken: string };
    const result = await svc.myRating(payload.roomCode, payload.sessionToken);
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'match.my_rating',
      requestId: command.requestId as string,
      payload: { questionCardId: result.questionCardId, value: result.value },
    }));
  }
}
