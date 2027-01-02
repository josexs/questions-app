import crypto from 'node:crypto';
import {
  DEFAULT_ROOM_CONFIG,
  ROOM_LIMITS,
  canJoinRoom,
  generateRoomCode,
  normalizeAlias,
  normalizeRoomCode,
  pickNextHost,
  validateAlias,
  validateRoomConfig,
  type Player,
  type Room,
  type RoomConfig,
} from '@party/domain';
import type { ProtocolErrorCode, RoomStatePayload } from '@party/protocol';
import type { GameStore, PlayerDoc, RoomDoc, SessionDoc } from '../db/store.js';
import type { QuestionHistoryByMode } from '@party/protocol';
import { normalizeQuestionHistory } from './question-history.js';
import { isDuplicateKeyError } from '../db/store.js';
import { KeyedMutex } from './mutex.js';
import { authenticateSession } from './session-auth.js';
import type { RoomDiagnostics } from './room-diagnostics.js';
import { safeRecordAnalyticsEvent, type AnalyticsService } from './analytics-service.js';

export class RoomServiceError extends Error {
  code: ProtocolErrorCode;
  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Motivo específico del rechazo de unión según el estado real de la sala.
 * El lobby del anfitrión no muestra ese estado, así que códigos distintos
 * permiten al cliente explicar si la partida ya empezó, terminó o expiró.
 */
function joinRejectionForStatus(status: string): RoomServiceError {
  switch (status) {
    case 'in_progress':
      return new RoomServiceError('ROOM_IN_PROGRESS', 'La partida ya ha empezado.');
    case 'finished':
      return new RoomServiceError('ROOM_FINISHED', 'La partida ya ha terminado.');
    case 'expired':
      return new RoomServiceError('ROOM_EXPIRED', 'La sala ha expirado.');
    default:
      return new RoomServiceError('ROOM_NOT_AVAILABLE', 'La sala no está disponible.');
  }
}
const makeToken = () => crypto.randomBytes(32).toString('base64url');

export interface SessionCredentials {
  sessionToken: string;
  playerId: string;
  roomCode: string;
}

type AuthResult = { room: RoomDoc; session: SessionDoc; player: PlayerDoc };

export class RoomService {
  private locks: KeyedMutex;
  private analytics: AnalyticsService | null;

  constructor(
    private store: GameStore,
    private reconnectGraceMs: number,
    private diagnostics: RoomDiagnostics | null = null,
    // Instancia compartida entre servicios y el barrido de retención: el lock
    // solo protege dentro de este proceso (una instancia de Render).
    locks: KeyedMutex = new KeyedMutex(),
    analytics: AnalyticsService | null = null,
  ) {
    this.locks = locks;
    this.analytics = analytics;
  }

  /**
   * Concurrencia: las operaciones que mutan una sala se serializan por
   * código de sala (sustituye al BEGIN IMMEDIATE de SQLite). La creación usa
   * el índice único de código + reintento ante colisión.
   */

  async createRoom(
    alias: string,
    configInput?: Partial<RoomConfig>,
    recentQuestionIdsByMode?: QuestionHistoryByMode,
  ): Promise<{ session: SessionCredentials; room: RoomStatePayload; connectionEpoch: number }> {
    const aliasResult = validateAlias(alias);
    if (!aliasResult.ok) throw new RoomServiceError('INVALID_ALIAS', aliasResult.reason);
    const configResult = validateRoomConfig(configInput ?? {});
    if (!configResult.ok) throw new RoomServiceError('INVALID_COMMAND', configResult.reason);
    const history = normalizeQuestionHistory(recentQuestionIdsByMode);

    const createdAt = nowIso();
    const roomId = id();
    const playerId = id();
    const sessionId = id();
    const token = makeToken();
    const tokenHash = hashToken(token);
    const config = configResult.config;
    const hostAdultAccepted = config.mode === 'adult';

    for (let i = 0; i < 20; i++) {
      const code = generateRoomCode(crypto.randomBytes(ROOM_LIMITS.roomCodeLength));
      if (await this.store.roomCodeExists(code)) continue;
      try {
        await this.store.insertRoom({
          _id: roomId, code, status: 'waiting', hostPlayerId: playerId, config,
          createdAt, updatedAt: createdAt, lastActivityAt: createdAt,
          ...(history ? { recentQuestionIdsByMode: history } : {}),
        });
        await this.store.insertPlayer({
          _id: playerId, roomId, alias: aliasResult.display, normalizedAlias: aliasResult.normalized,
          isHost: true, connectionStatus: 'connected', active: true, joinedAt: createdAt, lastSeenAt: createdAt,
          disconnectedAt: null, adultAccepted: hostAdultAccepted, connectionEpoch: 1,
        });
        await this.store.insertSession({
          _id: sessionId, roomId, playerId, tokenHash, createdAt, expiresAt: null, revokedAt: null,
        });
      } catch (e) {
        if (isDuplicateKeyError(e)) continue; // colisión de código: reintentar
        throw e;
      }
      this.diagnostics?.roomCreated({
        roomCode: code,
        playerId,
        sessionId,
        roomStatus: 'waiting',
        playerCount: 1,
      });
      // CAOS-7: evento anónimo (sin código/alias/playerId).
      void safeRecordAnalyticsEvent(this.analytics, 'room_created');
      return { session: { sessionToken: token, playerId, roomCode: code }, room: await this.getRoomStateByCode(code), connectionEpoch: 1 };
    }
    throw new RoomServiceError('INTERNAL_ERROR', 'No se pudo generar código de sala.');
  }

  async joinRoom(codeRaw: string, alias: string, opts?: { adultAccepted?: boolean }): Promise<{ session: SessionCredentials; room: RoomStatePayload; player: RoomStatePayload['players'][number]; connectionEpoch: number }> {
    const aliasResult = validateAlias(alias);
    if (!aliasResult.ok) throw new RoomServiceError('INVALID_ALIAS', aliasResult.reason);
    const code = normalizeRoomCode(codeRaw);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const playerId = id();
      const sessionId = id();
      const token = makeToken();
      const tokenHash = hashToken(token);
      let seenRoom: RoomDoc | null = null;
      let seenCount: number | undefined;

      try {
        const room = await this.store.findRoomByCode(code);
        seenRoom = room;
        if (!room) throw new RoomServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
        this.diagnostics?.joinAttempt({ roomCode: code, roomStatus: room.status });
        if (room.status !== 'waiting') throw joinRejectionForStatus(room.status);

        const count = await this.store.countActivePlayers(room._id);
        seenCount = count;
        const joinCheck = canJoinRoom({ status: room.status }, count, room.config.maxPlayers);
        if (!joinCheck.ok) throw new RoomServiceError(joinCheck.reason, joinCheck.reason === 'ROOM_FULL' ? 'La sala está llena.' : 'La sala no está disponible.');

        const dup = await this.store.findActiveAlias(room._id, aliasResult.normalized);
        if (dup) throw new RoomServiceError('DUPLICATE_ALIAS', 'Ese alias ya está en uso en la sala.');

        if (room.config.mode === 'adult' && opts?.adultAccepted !== true) {
          throw new RoomServiceError('INVALID_COMMAND', 'Debes aceptar el aviso de contenido +18 para entrar.');
        }
        try {
          await this.store.insertPlayer({
            _id: playerId, roomId: room._id, alias: aliasResult.display, normalizedAlias: aliasResult.normalized,
            isHost: false, connectionStatus: 'connected', active: true, joinedAt: ts, lastSeenAt: ts,
            disconnectedAt: null, adultAccepted: room.config.mode === 'adult', connectionEpoch: 1,
          });
          await this.store.insertSession({
            _id: sessionId, roomId: room._id, playerId, tokenHash, createdAt: ts, expiresAt: null, revokedAt: null,
          });
          await this.store.updateRoom(room._id, { updatedAt: ts, lastActivityAt: ts });
        } catch (e) {
          if (isDuplicateKeyError(e)) throw new RoomServiceError('DUPLICATE_ALIAS', 'Ese alias ya está en uso en la sala.');
          throw e;
        }

        const state = await this.getRoomStateByCode(code);
        const player = state.players.find((p) => p.id === playerId)!;
        this.diagnostics?.joinAccepted({
          roomCode: code,
          playerId,
          sessionId,
          roomStatus: room.status,
          playerCount: state.players.length,
        });
        // CAOS-7: evento anónimo (sin código/alias/playerId).
        void safeRecordAnalyticsEvent(this.analytics, 'player_joined');
        return { session: { sessionToken: token, playerId, roomCode: code }, room: state, player, connectionEpoch: 1 };
      } catch (e) {
        if (e instanceof RoomServiceError) {
          this.diagnostics?.joinRejected({
            roomCode: code,
            code: e.code,
            roomStatus: seenRoom?.status,
            playerCount: seenCount,
          });
        }
        throw e;
      }
    });
  }

  async leaveRoom(codeRaw: string, token: string): Promise<{ room: RoomStatePayload; playerId: string }> {
    const code = normalizeRoomCode(codeRaw);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const auth = await this.authenticate(code, token);
      await this.store.updateSession(auth.session._id, { revokedAt: ts });
      await this.store.markPlayerLeft(auth.player._id, ts);
      this.diagnostics?.sessionInvalidated({
        roomCode: code,
        playerId: auth.player._id,
        sessionId: auth.session._id,
        code: 'LEFT',
        roomStatus: auth.room.status,
      });
      await this.transferHostIfNeeded(auth.room._id, auth.player._id, ts);
      await this.maybeExpireEmptyRoom(auth.room._id, ts, code);
      await this.touchRoom(auth.room._id, ts);
      // CAOS-7: evento anónimo (sin código/alias/playerId).
      void safeRecordAnalyticsEvent(this.analytics, 'player_left');
      return { room: await this.getRoomStateByCode(code), playerId: auth.player._id };
    });
  }

  async disconnectBySocket(sessionToken: string | null, roomCode: string | null, connectionEpoch?: number): Promise<{ roomCode: string; room: RoomStatePayload; playerId: string } | null> {
    if (!sessionToken || !roomCode) return null;
    const code = normalizeRoomCode(roomCode);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const auth = await this.authenticateForDisconnect(code, sessionToken);
      if (!auth) return null;
      // Un cierre del socket antiguo no puede marcar como desconectada una
      // conexión posterior: la actualización es condicional a la generación.
      const applied = await this.store.disconnectPlayerIfCurrent(auth.player._id, connectionEpoch, ts);
      if (!applied) return null;
      const deadline = new Date(Date.now() + this.reconnectGraceMs).toISOString();
      await this.store.updateSession(auth.session._id, { expiresAt: deadline });
      await this.touchRoom(auth.room._id, ts);
      // Migrar anfitrión al desconectar (no esperar al vencimiento de gracia):
      // mantiene la partida operable y permite revancha. Si vuelve, recupera
      // identidad/puntos pero no el rol (no se roba).
      await this.transferHostIfNeeded(auth.room._id, auth.player._id, ts);
      return { roomCode: code, room: await this.getRoomStateByCode(code), playerId: auth.player._id };
    });
  }

  async reconnectRoom(codeRaw: string, token: string): Promise<{ session: SessionCredentials; room: RoomStatePayload; playerId: string; connectionEpoch: number }> {
    const code = normalizeRoomCode(codeRaw);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const auth = await this.authenticate(code, token, { allowDisconnected: true });
      if (auth.player.connectionStatus === 'left') throw new RoomServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
      // Nueva generación ANTES de tocar la sesión: cualquier desconexión
      // antigua en vuelo quedará descartada por la comparación atómica.
      const connectionEpoch = await this.store.claimPlayerConnection(auth.player._id, ts);
      await this.store.updateSession(auth.session._id, { expiresAt: null });
      await this.touchRoom(auth.room._id, ts);
      this.diagnostics?.sessionRestored({
        roomCode: code,
        playerId: auth.player._id,
        sessionId: auth.session._id,
        roomStatus: auth.room.status,
      });
      return { session: { sessionToken: token, playerId: auth.player._id, roomCode: code }, room: await this.getRoomStateByCode(code), playerId: auth.player._id, connectionEpoch };
    });
  }

  async getRoomStateForSession(codeRaw: string, token: string): Promise<RoomStatePayload> {
    const code = normalizeRoomCode(codeRaw);
    await this.authenticate(code, token, { allowDisconnected: true });
    return this.getRoomStateByCode(code);
  }

  async updateConfig(codeRaw: string, token: string, partial: Partial<RoomConfig>): Promise<RoomStatePayload> {
    const code = normalizeRoomCode(codeRaw);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const auth = await this.authenticate(code, token);
      if (auth.room.hostPlayerId !== auth.player._id) throw new RoomServiceError('UNAUTHORIZED', 'Solo el anfitrión puede cambiar la configuración.');
      if (auth.room.status !== 'waiting') throw new RoomServiceError('ROOM_NOT_AVAILABLE', 'La sala no acepta cambios ahora.');
      const validated = validateRoomConfig({ ...auth.room.config, ...partial });
      if (!validated.ok) throw new RoomServiceError('INVALID_COMMAND', validated.reason);
      await this.store.updateRoom(auth.room._id, { config: validated.config, updatedAt: ts, lastActivityAt: ts });
      return this.getRoomStateByCode(code);
    });
  }

  async acceptAdult(codeRaw: string, token: string): Promise<RoomStatePayload> {
    const code = normalizeRoomCode(codeRaw);
    return this.locks.run(code, async () => {
      const ts = nowIso();
      const auth = await this.authenticate(code, token, { allowDisconnected: true });
      if (auth.player.connectionStatus === 'left') throw new RoomServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
      await this.store.updatePlayer(auth.player._id, { adultAccepted: true, lastSeenAt: ts });
      await this.touchRoom(auth.room._id, ts);
      return this.getRoomStateByCode(code);
    });
  }

  async expireSessionIfNeeded(codeRaw: string, token: string): Promise<{ room: RoomStatePayload; playerId: string } | null> {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    const tokenHash = hashToken(token);
    const session = await this.store.findSessionByTokenHash(tokenHash);
    if (!session || session.revokedAt) return null;
    if (session.expiresAt === null) return null;
    if (session.expiresAt > ts) return null;
    return this.locks.run(code, async () => {
      const fresh = await this.store.findSessionById(session._id);
      if (!fresh || fresh.revokedAt) return null;
      if (fresh.expiresAt === null || fresh.expiresAt > ts) return null;
      const room = await this.store.findRoomById(fresh.roomId);
      if (!room || normalizeRoomCode(room.code) !== code) return null;
      await this.store.updateSession(fresh._id, { revokedAt: ts });
      await this.store.markPlayerLeft(fresh.playerId, ts);
      this.diagnostics?.sessionInvalidated({
        roomCode: code,
        playerId: fresh.playerId,
        sessionId: fresh._id,
        code: 'EXPIRED',
        roomStatus: room.status,
      });
      await this.transferHostIfNeeded(fresh.roomId, fresh.playerId, ts);
      await this.maybeExpireEmptyRoom(fresh.roomId, ts, code);
      await this.touchRoom(fresh.roomId, ts);
      return { room: await this.getRoomStateByCode(code), playerId: fresh.playerId };
    });
  }

  /**
   * Startup reconciliation (idempotent). Misma semántica que antes; la fuente
   * de verdad ahora es MongoDB.
   */
  async reconcileOnStartup(nowMs = Date.now()): Promise<Array<{ roomCode: string; room: RoomStatePayload; playerId: string }>> {
    const now = new Date(nowMs).toISOString();
    const deadline = new Date(nowMs + this.reconnectGraceMs).toISOString();

    const orphaned = await this.store.findOrphanedSessions();
    for (const s of orphaned) {
      // Misma convención de clave que el resto de operaciones protegidas:
      // código de sala normalizado, nunca el roomId.
      const target = await this.store.findRoomById(s.roomId);
      if (!target) continue;
      await this.locks.run(normalizeRoomCode(target.code), async () => {
        const fresh = await this.store.findSessionById(s._id);
        const player = await this.store.findPlayerById(s.playerId);
        if (!fresh || fresh.revokedAt || fresh.expiresAt !== null || !player || player.connectionStatus !== 'connected') return;
        await this.store.updatePlayer(s.playerId, { connectionStatus: 'disconnected', disconnectedAt: now, lastSeenAt: now });
        await this.store.updateSession(s._id, { expiresAt: deadline });
        await this.touchRoom(s.roomId, now);
      });
    }
    return this.reconcileExpiredSessions(now);
  }

  async reconcileExpiredSessions(now = nowIso()): Promise<Array<{ roomCode: string; room: RoomStatePayload; playerId: string }>> {
    const expired = await this.store.findExpiredSessions(now);
    const results: Array<{ roomCode: string; room: RoomStatePayload; playerId: string }> = [];
    for (const row of expired) {
      const outcome = await this.locks.run(row.roomCode, async () => {
        const fresh = await this.store.findSessionById(row.session._id);
        if (!fresh || fresh.revokedAt || fresh.expiresAt === null || fresh.expiresAt > now) return null;
        const player = await this.store.findPlayerById(row.session.playerId);
        if (!player || player.connectionStatus === 'left') {
          if (fresh && !fresh.revokedAt) await this.store.updateSession(fresh._id, { revokedAt: now });
          return null;
        }
        if (player.connectionStatus === 'connected') {
          await this.store.updateSession(fresh._id, { expiresAt: null });
          return null;
        }
        await this.store.updateSession(fresh._id, { revokedAt: now });
        await this.store.markPlayerLeft(row.session.playerId, now);
        this.diagnostics?.sessionInvalidated({
          roomCode: row.roomCode,
          playerId: row.session.playerId,
          sessionId: row.session._id,
          code: 'EXPIRED',
        });
        await this.transferHostIfNeeded(row.session.roomId, row.session.playerId, now);
        await this.maybeExpireEmptyRoom(row.session.roomId, now, row.roomCode);
        await this.touchRoom(row.session.roomId, now);
        return { roomCode: row.roomCode, room: await this.getRoomStateByCode(row.roomCode), playerId: row.session.playerId };
      });
      if (outcome) results.push(outcome);
    }
    return results;
  }

  async getRoomStateByCode(codeRaw: string): Promise<RoomStatePayload> {
    const code = normalizeRoomCode(codeRaw);
    const room = await this.store.findRoomByCode(code);
    if (!room) throw new RoomServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
    const players = await this.store.findPlayersByRoom(room._id);
    return {
      id: room._id,
      code: room.code,
      status: room.status as Room['status'],
      config: room.config,
      hostPlayerId: room.hostPlayerId,
      players: players.filter((p) => p.connectionStatus !== 'left').map((p) => ({
        id: p._id,
        alias: p.alias,
        isHost: p.isHost,
        connectionStatus: p.connectionStatus,
        adultAccepted: p.adultAccepted,
      })),
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    };
  }

  private async authenticate(code: string, token: string, opts?: { allowDisconnected?: boolean }): Promise<AuthResult> {
    const room = await this.store.findRoomByCode(code);
    return authenticateSession({
      store: this.store,
      room,
      token,
      allowDisconnected: opts?.allowDisconnected,
      makeError: (errorCode, message) => new RoomServiceError(errorCode, message),
    });
  }

  private async authenticateForDisconnect(code: string, token: string): Promise<AuthResult | null> {
    const room = await this.store.findRoomByCode(code);
    if (!room) return null;
    const tokenHash = hashToken(token);
    const session = await this.store.findSessionByTokenHash(tokenHash);
    if (!session || session.roomId !== room._id) return null;
    if (session.revokedAt) return null;
    const now = nowIso();
    if (session.expiresAt !== null && session.expiresAt <= now) return null;
    const player = await this.store.findPlayerById(session.playerId);
    if (!player || player.roomId !== room._id) return null;
    if (player.connectionStatus !== 'connected') return null;
    return { room, session, player };
  }

  private async transferHostIfNeeded(roomId: string, departingPlayerId: string, ts: string): Promise<void> {
    const room = await this.store.findRoomById(roomId);
    if (!room || room.hostPlayerId !== departingPlayerId) return;
    const players = await this.store.findPlayersByRoom(roomId);
    const mapped: Player[] = players.map((p) => ({
      id: p._id, roomId: p.roomId, alias: p.alias, normalizedAlias: p.normalizedAlias,
      isHost: p.isHost, connectionStatus: p.connectionStatus, joinedAt: p.joinedAt, lastSeenAt: p.lastSeenAt, disconnectedAt: p.disconnectedAt,
    }));
    const nextHostId = pickNextHost(mapped, departingPlayerId);
    if (nextHostId) {
      await this.store.clearHosts(roomId);
      await this.store.updatePlayer(nextHostId, { isHost: true });
      await this.store.updateRoom(roomId, { hostPlayerId: nextHostId, updatedAt: ts });
    }
  }

  private async maybeExpireEmptyRoom(roomId: string, ts: string, roomCode?: string): Promise<void> {
    const row = await this.store.countActivePlayers(roomId);
    if (row === 0) {
      await this.store.updateRoom(roomId, { status: 'expired', updatedAt: ts, lastActivityAt: ts });
      this.diagnostics?.roomExpired({ roomCode, roomStatus: 'expired' });
    }
  }

  private async touchRoom(roomId: string, ts: string): Promise<void> {
    await this.store.updateRoom(roomId, { updatedAt: ts, lastActivityAt: ts });
  }
}
