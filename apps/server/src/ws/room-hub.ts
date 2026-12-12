import type { WebSocket } from 'ws';
import { PROTOCOL_VERSION, makeServerEvent, type ServerEvent } from '@party/protocol';
import type { RoomService } from '../services/room-service.js';
import { RoomServiceError } from '../services/room-service.js';
import { MatchService, MatchServiceError } from '../services/match-service.js';

type SocketContext = {
  roomCode?: string;
  sessionToken?: string;
  playerId?: string;
};

export class RoomHub {
  private rooms = new Map<string, Set<WebSocket>>();
  private ctx = new WeakMap<WebSocket, SocketContext>();
  private expiryTimers = new Map<string, NodeJS.Timeout>();

  constructor(private roomService: RoomService, private reconnectGraceMs: number = 120_000) {}

  private matchService: MatchService | null = null;

  setMatchService(svc: MatchService): void {
    this.matchService = svc;
  }

  bind(socket: WebSocket, info: { roomCode: string; sessionToken: string; playerId: string }) {
    const prev = this.ctx.get(socket) ?? {};
    // remove from previous room if any
    if (prev.roomCode && prev.roomCode !== info.roomCode) this.rooms.get(prev.roomCode)?.delete(socket);
    this.ctx.set(socket, { ...prev, ...info });
    let set = this.rooms.get(info.roomCode);
    if (!set) { set = new Set(); this.rooms.set(info.roomCode, set); }
    // prevent duplicate connections for same player: detach old socket context BEFORE closing
    // so its close handler cannot mark the new socket's session as disconnected.
    for (const other of set) {
      if (other === socket) continue;
      const octx = this.ctx.get(other);
      if (octx?.playerId === info.playerId) {
        set.delete(other);
        // Invalidate replaced socket context so handleDisconnect ignores it.
        this.ctx.delete(other);
        try { other.close(4001, 'replaced'); } catch {}
      }
    }
    set.add(socket);
  }

  getContext(socket: WebSocket): SocketContext {
    return this.ctx.get(socket) ?? {};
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
      const result = this.roomService.disconnectBySocket(c.sessionToken, c.roomCode);
      if (!result) return;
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
        this.matchService?.tick(c.roomCode);
        this.broadcastMatch(c.roomCode);
      } catch { /* best-effort */ }
    } catch {
      // ignore disconnect cleanup errors (e.g. DB already closed during shutdown)
    }
  }

  private scheduleExpiry(roomCode: string, playerId: string, sessionToken: string) {
    const key = `${roomCode}:${playerId}`;
    const prev = this.expiryTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.expiryTimers.delete(key);
      try {
        const expired = this.roomService.expireSessionIfNeeded(roomCode, sessionToken);
        if (expired) {
          this.broadcastRoomEvent(roomCode, expired.room, expired.playerId);
        }
      } catch {}
    }, this.reconnectGraceMs);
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
  broadcastMatch(roomCode: string) {
    const svc = this.matchService;
    if (!svc) return;
    try {
      const room = this.roomService.getRoomStateByCode(roomCode);
      const match = svc.getPublicMatch(room.id);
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
            const view = svc.forPlayer(roomCode, c.playerId);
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
  sendMatchToSocket(socket: WebSocket, roomCode: string, playerId: string) {
    const svc = this.matchService;
    if (!svc) return;
    try {
      const room = this.roomService.getRoomStateByCode(roomCode);
      const match = svc.getPublicMatch(room.id);
      this.send(socket, makeServerEvent({
        v: PROTOCOL_VERSION,
        type: 'match.state',
        payload: { room, match },
      }));
      const view = svc.forPlayer(roomCode, playerId);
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

  sendError(socket: WebSocket, code: any, message: string, requestId?: string) {
    const payload = { code, message, ...(requestId ? { requestId } : {}) };
    this.send(socket, { v: PROTOCOL_VERSION, type: 'room.error', payload } as ServerEvent);
  }

  close() {
    for (const t of this.expiryTimers.values()) clearTimeout(t);
    this.expiryTimers.clear();
  }

  handleCommand(socket: WebSocket, command: any) {
    try {
      switch (command.type) {
        case 'room.create': return this.onCreate(socket, command);
        case 'room.join': return this.onJoin(socket, command);
        case 'room.leave': return this.onLeave(socket, command);
        case 'room.get_state': return this.onGetState(socket, command);
        case 'room.reconnect': return this.onReconnect(socket, command);
        case 'room.update_config': return this.onUpdateConfig(socket, command);
        case 'room.accept_adult': return this.onAcceptAdult(socket, command);
        case 'match.start': return this.onMatchStart(socket, command);
        case 'match.submit_answer': return this.onMatchSubmit(socket, command);
        case 'match.cast_vote': return this.onMatchVote(socket, command);
        case 'match.get_state': return this.onMatchGetState(socket, command);
        case 'match.deck_info': return this.onMatchDeckInfo(socket, command);
        default:
          this.sendError(socket, 'INVALID_COMMAND', 'Comando no soportado.', command.requestId);
      }
    } catch (e) {
      if (e instanceof RoomServiceError || e instanceof MatchServiceError) {
        this.sendError(socket, e.code, e.message, command.requestId);
        // If session expired, also emit room.error (already sent) and try to publish updated state when possible.
        if (e.code === 'SESSION_EXPIRED') {
          const ctx = this.ctx.get(socket);
          if (ctx?.roomCode && ctx?.sessionToken) {
            const expired = this.roomService.expireSessionIfNeeded(ctx.roomCode, ctx.sessionToken);
            if (expired) {
              this.broadcast(ctx.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room: expired.room, playerId: expired.playerId } }));
              this.broadcast(ctx.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: expired.room } }));
            }
          }
        }
        return;
      }
      this.sendError(socket, 'INTERNAL_ERROR', 'Error interno.', command.requestId);
    }
  }

  private onCreate(socket: WebSocket, command: any) {
    const result = this.roomService.createRoom(command.payload.alias, command.payload.config);
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.created', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
  }

  private onJoin(socket: WebSocket, command: any) {
    const result = this.roomService.joinRoom(command.payload.code, command.payload.alias, {
      adultAccepted: command.payload.adultAccepted,
    });
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.joined', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_joined', payload: { room: result.room, player: result.player } }), socket);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
  }

  private onLeave(socket: WebSocket, command: any) {
    const result = this.roomService.leaveRoom(command.payload.roomCode, command.payload.sessionToken);
    const code = command.payload.roomCode.toUpperCase().trim();
    const timerKey = `${code}:${result.playerId}`;
    const t = this.expiryTimers.get(timerKey);
    if (t) { clearTimeout(t); this.expiryTimers.delete(timerKey); }
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_left', payload: { room: result.room, playerId: result.playerId } }), socket);
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
    // A departure may unblock a waiting round.
    try {
      this.matchService?.tick(code);
      this.broadcastMatch(code);
    } catch { /* best-effort */ }
    this.unbind(socket);
  }

  private onGetState(socket: WebSocket, command: any) {
    const room = this.roomService.getRoomStateForSession(command.payload.roomCode, command.payload.sessionToken);
    // Refresh binding if needed
    const ctx = this.ctx.get(socket);
    if (!ctx?.sessionToken) {
      // cannot safely infer playerId without auth return; skip bind
    }
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room } }));
  }

  private onReconnect(socket: WebSocket, command: any) {
    const result = this.roomService.reconnectRoom(command.payload.roomCode, command.payload.sessionToken);
    const timerKey = `${result.session.roomCode}:${result.session.playerId}`;
    const t = this.expiryTimers.get(timerKey);
    if (t) { clearTimeout(t); this.expiryTimers.delete(timerKey); }
    this.bind(socket, { roomCode: result.session.roomCode, sessionToken: result.session.sessionToken, playerId: result.session.playerId });
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.joined', requestId: command.requestId, payload: { session: result.session, room: result.room } }));
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room: result.room } }));
    // Restore in-progress match view after reconnect (answers/votes survive disconnect).
    this.sendMatchToSocket(socket, result.session.roomCode, result.session.playerId);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.player_reconnected', payload: { room: result.room, playerId: result.playerId } }), socket);
    this.broadcast(result.session.roomCode, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room: result.room } }), socket);
  }

  private onUpdateConfig(socket: WebSocket, command: any) {
    const room = this.roomService.updateConfig(command.payload.roomCode, command.payload.sessionToken, command.payload.config);
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.config_updated', requestId: command.requestId, payload: { room } }));
    const code = command.payload.roomCode.toUpperCase().trim();
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.config_updated', payload: { room } }), socket);
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room } }), socket);
  }

  private onAcceptAdult(socket: WebSocket, command: any) {
    const room = this.roomService.acceptAdult(command.payload.roomCode, command.payload.sessionToken);
    const code = command.payload.roomCode.toUpperCase().trim();
    this.send(socket, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId, payload: { room } }));
    this.broadcast(code, makeServerEvent({ v: PROTOCOL_VERSION, type: 'room.state', payload: { room } }), socket);
  }

  private requireMatchService(): MatchService {
    if (!this.matchService) throw new RoomServiceError('INTERNAL_ERROR', 'Partida no disponible.');
    return this.matchService;
  }

  private onMatchStart(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    svc.startMatch(command.payload.roomCode, command.payload.sessionToken);
    const code = command.payload.roomCode.toUpperCase().trim();
    this.send(socket, makeServerEvent({
      v: PROTOCOL_VERSION, type: 'room.state', requestId: command.requestId,
      payload: { room: this.roomService.getRoomStateByCode(code) },
    }));
    this.broadcastMatch(code);
  }

  private onMatchSubmit(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    svc.submitAnswer(command.payload.roomCode, command.payload.sessionToken, {
      kind: command.payload.kind, cardId: command.payload.cardId, text: command.payload.text,
    });
    this.broadcastMatch(command.payload.roomCode.toUpperCase().trim());
  }

  private onMatchVote(socket: WebSocket, command: any) {
    const svc = this.requireMatchService();
    svc.castVote(command.payload.roomCode, command.payload.sessionToken, command.payload.anonymousAnswerId);
    this.broadcastMatch(command.payload.roomCode.toUpperCase().trim());
  }

  private onMatchGetState(socket: WebSocket, command: any) {
    const ctx = this.ctx.get(socket);
    const code = command.payload.roomCode.toUpperCase().trim();
    if (ctx?.playerId && ctx?.roomCode === code) {
      this.sendMatchToSocket(socket, code, ctx.playerId);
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
}
