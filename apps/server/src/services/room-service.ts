import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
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
import type { RoomStatePayload } from '@party/protocol';

export class RoomServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type RoomRow = {
  id: string; code: string; status: Room['status']; host_player_id: string; config_json: string;
  created_at: string; updated_at: string; last_activity_at: string;
};
type PlayerRow = {
  id: string; room_id: string; alias: string; normalized_alias: string; is_host: number;
  connection_status: Player['connectionStatus']; joined_at: string; last_seen_at: string; disconnected_at: string | null;
  adult_accepted: number;
};
type SessionRow = {
  id: string; room_id: string; player_id: string; token_hash: string; created_at: string; expires_at: string | null; revoked_at: string | null;
};

const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const makeToken = () => crypto.randomBytes(32).toString('base64url');

export interface SessionCredentials {
  sessionToken: string;
  playerId: string;
  roomCode: string;
}

export class RoomService {
  constructor(private db: DatabaseSync, private reconnectGraceMs: number) {}

  createRoom(alias: string, configInput?: Partial<RoomConfig>): { session: SessionCredentials; room: RoomStatePayload } {
    const aliasResult = validateAlias(alias);
    if (!aliasResult.ok) throw new RoomServiceError('INVALID_ALIAS', aliasResult.reason);
    const configResult = validateRoomConfig(configInput ?? {});
    if (!configResult.ok) throw new RoomServiceError('INVALID_COMMAND', configResult.reason);

    const createdAt = nowIso();
    const roomId = id();
    const playerId = id();
    const sessionId = id();
    const token = makeToken();
    const tokenHash = hashToken(token);
    const code = this.generateUniqueCode();
    const config = configResult.config;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO rooms (id, code, status, host_player_id, config_json, created_at, updated_at, last_activity_at)
        VALUES (?, ?, 'waiting', ?, ?, ?, ?, ?)`).run(roomId, code, playerId, JSON.stringify(config), createdAt, createdAt, createdAt);
      // The host confirms 18+ at creation time when the room is adult mode.
      const hostAdultAccepted = config.mode === 'adult' ? 1 : 0;
      this.db.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at, adult_accepted)
        VALUES (?, ?, ?, ?, 1, 'connected', ?, ?, NULL, ?)`).run(playerId, roomId, aliasResult.display, aliasResult.normalized, createdAt, createdAt, hostAdultAccepted);
      this.db.prepare(`INSERT INTO sessions (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, NULL, NULL)`).run(sessionId, roomId, playerId, tokenHash, createdAt);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }

    return { session: { sessionToken: token, playerId, roomCode: code }, room: this.getRoomStateByCode(code) };
  }

  joinRoom(codeRaw: string, alias: string, opts?: { adultAccepted?: boolean }): { session: SessionCredentials; room: RoomStatePayload; player: RoomStatePayload['players'][number] } {
    const aliasResult = validateAlias(alias);
    if (!aliasResult.ok) throw new RoomServiceError('INVALID_ALIAS', aliasResult.reason);
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    const playerId = id();
    const sessionId = id();
    const token = makeToken();
    const tokenHash = hashToken(token);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const room = this.getRoomRowByCode(code);
      if (!room) throw new RoomServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
      if (room.status !== 'waiting') throw new RoomServiceError('ROOM_NOT_AVAILABLE', 'La sala no está disponible.');

      const countRow = this.db.prepare(`SELECT COUNT(*) as c FROM players WHERE room_id = ? AND connection_status != 'left'`).get(room.id) as { c: number };
      const joinCheck = canJoinRoom({ status: room.status }, countRow.c, (JSON.parse(room.config_json) as RoomConfig).maxPlayers);
      if (!joinCheck.ok) throw new RoomServiceError(joinCheck.reason, joinCheck.reason === 'ROOM_FULL' ? 'La sala está llena.' : 'La sala no está disponible.');

      const dup = this.db.prepare(`SELECT 1 FROM players WHERE room_id = ? AND normalized_alias = ? AND connection_status != 'left'`).get(room.id, aliasResult.normalized);
      if (dup) throw new RoomServiceError('DUPLICATE_ALIAS', 'Ese alias ya está en uso en la sala.');

      const roomConfig = JSON.parse(room.config_json) as RoomConfig;
      // Every participant in an adult room must individually accept the +18 notice.
      if (roomConfig.mode === 'adult' && opts?.adultAccepted !== true) {
        throw new RoomServiceError('INVALID_COMMAND', 'Debes aceptar el aviso de contenido +18 para entrar.');
      }
      const playerAdultAccepted = roomConfig.mode === 'adult' ? 1 : 0;
      this.db.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at, adult_accepted)
        VALUES (?, ?, ?, ?, 0, 'connected', ?, ?, NULL, ?)`).run(playerId, room.id, aliasResult.display, aliasResult.normalized, ts, ts, playerAdultAccepted);
      this.db.prepare(`INSERT INTO sessions (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, NULL, NULL)`).run(sessionId, room.id, playerId, tokenHash, ts);
      this.db.prepare(`UPDATE rooms SET updated_at = ?, last_activity_at = ? WHERE id = ?`).run(ts, ts, room.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      if (e instanceof RoomServiceError) throw e;
      const msg = String(e);
      if (msg.includes('UNIQUE') && msg.includes('players.room_id')) throw new RoomServiceError('DUPLICATE_ALIAS', 'Ese alias ya está en uso en la sala.');
      throw e;
    }

    const room = this.getRoomStateByCode(code);
    const player = room.players.find((p) => p.id === playerId)!;
    return { session: { sessionToken: token, playerId, roomCode: code }, room, player };
  }

  leaveRoom(codeRaw: string, token: string): { room: RoomStatePayload; playerId: string } {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    let playerId = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const auth = this.authenticate(code, token);
      playerId = auth.player.id;
      this.revokeSession(auth.session.id, ts);
      this.markPlayerLeft(auth.player.id, ts);
      this.transferHostIfNeeded(auth.room.id, auth.player.id, ts);
      this.maybeExpireEmptyRoom(auth.room.id, ts);
      this.touchRoom(auth.room.id, ts);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { room: this.getRoomStateByCode(code), playerId };
  }

  disconnectBySocket(sessionToken: string | null, roomCode: string | null): { roomCode: string; room: RoomStatePayload; playerId: string } | null {
    if (!sessionToken || !roomCode) return null;
    const code = normalizeRoomCode(roomCode);
    const ts = nowIso();
    let playerId = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const auth = this.authenticateForDisconnect(code, sessionToken);
      if (!auth) { this.db.exec('ROLLBACK'); return null; }
      playerId = auth.player.id;
      // Mark disconnected and start reconnect grace window now.
      const deadline = new Date(Date.now() + this.reconnectGraceMs).toISOString();
      this.db.prepare(`UPDATE players SET connection_status = 'disconnected', disconnected_at = ?, last_seen_at = ? WHERE id = ? AND connection_status = 'connected'`).run(ts, ts, playerId);
      this.db.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ? AND revoked_at IS NULL`).run(deadline, auth.session.id);
      this.touchRoom(auth.room.id, ts);
      this.db.exec('COMMIT');
    } catch {
      this.db.exec('ROLLBACK');
      return null;
    }
    return { roomCode: code, room: this.getRoomStateByCode(code), playerId };
  }

  reconnectRoom(codeRaw: string, token: string): { session: SessionCredentials; room: RoomStatePayload; playerId: string } {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    let playerId = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const auth = this.authenticate(code, token, { allowDisconnected: true });
      playerId = auth.player.id;
      if (auth.player.connection_status === 'left') throw new RoomServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
      // Session must not be expired (authenticate enforces), and we restore active connected state.
      this.db.prepare(`UPDATE players SET connection_status = 'connected', disconnected_at = NULL, last_seen_at = ? WHERE id = ?`).run(ts, playerId);
      this.db.prepare(`UPDATE sessions SET expires_at = NULL WHERE id = ? AND revoked_at IS NULL`).run(auth.session.id);
      this.touchRoom(auth.room.id, ts);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { session: { sessionToken: token, playerId, roomCode: code }, room: this.getRoomStateByCode(code), playerId };
  }

  getRoomStateForSession(codeRaw: string, token: string): RoomStatePayload {
    const code = normalizeRoomCode(codeRaw);
    this.authenticate(code, token, { allowDisconnected: true });
    return this.getRoomStateByCode(code);
  }

  updateConfig(codeRaw: string, token: string, partial: Partial<RoomConfig>): RoomStatePayload {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const auth = this.authenticate(code, token);
      if (auth.room.host_player_id !== auth.player.id) throw new RoomServiceError('UNAUTHORIZED', 'Solo el anfitrión puede cambiar la configuración.');
      if (auth.room.status !== 'waiting') throw new RoomServiceError('ROOM_NOT_AVAILABLE', 'La sala no acepta cambios ahora.');
      const current = JSON.parse(auth.room.config_json) as RoomConfig;
      const validated = validateRoomConfig({ ...current, ...partial });
      if (!validated.ok) throw new RoomServiceError('INVALID_COMMAND', validated.reason);
      this.db.prepare(`UPDATE rooms SET config_json = ?, updated_at = ?, last_activity_at = ? WHERE id = ?`).run(JSON.stringify(validated.config), ts, ts, auth.room.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.getRoomStateByCode(code);
  }

  acceptAdult(codeRaw: string, token: string): RoomStatePayload {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    let playerId = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const auth = this.authenticate(code, token, { allowDisconnected: true });
      playerId = auth.player.id;
      if (auth.player.connection_status === 'left') throw new RoomServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
      this.db.prepare(`UPDATE players SET adult_accepted = 1, last_seen_at = ? WHERE id = ?`).run(ts, playerId);
      this.touchRoom(auth.room.id, ts);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.getRoomStateByCode(code);
  }

  expireSessionIfNeeded(codeRaw: string, token: string): { room: RoomStatePayload; playerId: string } | null {
    const code = normalizeRoomCode(codeRaw);
    const ts = nowIso();
    const tokenHash = hashToken(token);
    const session = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as SessionRow | undefined;
    if (!session || session.revoked_at) return null;
    if (session.expires_at === null) return null; // active connected session
    if (session.expires_at > ts) return null;
    let playerId = session.player_id;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Re-read under transaction to avoid races with reconnect.
      const fresh = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(session.id) as SessionRow | undefined;
      if (!fresh || fresh.revoked_at) { this.db.exec('ROLLBACK'); return null; }
      if (fresh.expires_at === null || fresh.expires_at > ts) { this.db.exec('ROLLBACK'); return null; }
      const room = this.db.prepare(`SELECT * FROM rooms WHERE id = ?`).get(fresh.room_id) as RoomRow | undefined;
      if (!room || normalizeRoomCode(room.code) !== code) { this.db.exec('ROLLBACK'); return null; }
      this.revokeSession(fresh.id, ts);
      this.markPlayerLeft(fresh.player_id, ts);
      this.transferHostIfNeeded(fresh.room_id, fresh.player_id, ts);
      this.maybeExpireEmptyRoom(fresh.room_id, ts);
      this.touchRoom(fresh.room_id, ts);
      this.db.exec('COMMIT');
      playerId = fresh.player_id;
    } catch {
      this.db.exec('ROLLBACK');
      return null;
    }
    return { room: this.getRoomStateByCode(code), playerId };
  }

  /**
   * Startup reconciliation (idempotent).
   * - Converts orphaned "connected" sessions (no WS after restart) into disconnected sessions
   *   with a reconnect deadline starting now.
   * - Expires disconnected sessions whose reconnect deadline has already passed.
   * Safe to run at startup. SQLite is the source of truth.
   */
  reconcileOnStartup(nowMs = Date.now()): Array<{ roomCode: string; room: RoomStatePayload; playerId: string }> {
    const now = new Date(nowMs).toISOString();
    const deadline = new Date(nowMs + this.reconnectGraceMs).toISOString();

    // 1) Orphaned active sessions: player marked connected but server has no live socket (restart).
    //    Move them to disconnected with a fresh reconnect window.
    const orphaned = this.db.prepare(
      `SELECT s.id as session_id, s.room_id, s.player_id
       FROM sessions s
       JOIN players p ON p.id = s.player_id
       JOIN rooms r ON r.id = s.room_id
       WHERE s.revoked_at IS NULL AND s.expires_at IS NULL
         AND p.connection_status = 'connected' AND r.status = 'waiting'`
    ).all() as Array<{ session_id: string; room_id: string; player_id: string }>;

    for (const row of orphaned) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const fresh = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(row.session_id) as SessionRow | undefined;
        const player = this.db.prepare(`SELECT * FROM players WHERE id = ?`).get(row.player_id) as PlayerRow | undefined;
        if (!fresh || fresh.revoked_at || fresh.expires_at !== null || !player || player.connection_status !== 'connected') {
          this.db.exec('ROLLBACK');
          continue;
        }
        this.db.prepare(`UPDATE players SET connection_status = 'disconnected', disconnected_at = ?, last_seen_at = ? WHERE id = ? AND connection_status = 'connected'`).run(now, now, row.player_id);
        this.db.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at IS NULL`).run(deadline, row.session_id);
        this.touchRoom(row.room_id, now);
        this.db.exec('COMMIT');
      } catch {
        this.db.exec('ROLLBACK');
      }
    }

    // 2) Expire disconnected sessions whose deadline passed.
    return this.reconcileExpiredSessions(now);
  }

  /**
   * Idempotent reconciliation: expires disconnected sessions whose reconnect deadline passed.
   * Safe to run periodically. Does NOT touch active connected sessions.
   */
  reconcileExpiredSessions(now = nowIso()): Array<{ roomCode: string; room: RoomStatePayload; playerId: string }> {
    const expired = this.db.prepare(
      `SELECT s.id as session_id, s.room_id, s.player_id, r.code as room_code
       FROM sessions s
       JOIN rooms r ON r.id = s.room_id
       WHERE s.revoked_at IS NULL AND s.expires_at IS NOT NULL AND s.expires_at <= ?
       ORDER BY s.expires_at ASC`
    ).all(now) as Array<{ session_id: string; room_id: string; player_id: string; room_code: string }>;

    const results: Array<{ roomCode: string; room: RoomStatePayload; playerId: string }> = [];
    for (const row of expired) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const fresh = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(row.session_id) as SessionRow | undefined;
        if (!fresh || fresh.revoked_at || fresh.expires_at === null || fresh.expires_at > now) {
          this.db.exec('ROLLBACK');
          continue;
        }
        const player = this.db.prepare(`SELECT * FROM players WHERE id = ?`).get(row.player_id) as PlayerRow | undefined;
        // Idempotent: only act if still disconnected / not already left.
        if (!player || player.connection_status === 'left') {
          // Session expired but player already left; just revoke session.
          if (fresh && !fresh.revoked_at) this.revokeSession(fresh.id, now);
          this.db.exec('COMMIT');
          continue;
        }
        if (player.connection_status === 'connected') {
          // Should not happen (connected sessions have NULL expires_at), but be safe: clear deadline.
          this.db.prepare(`UPDATE sessions SET expires_at = NULL WHERE id = ?`).run(fresh.id);
          this.db.exec('COMMIT');
          continue;
        }
        this.revokeSession(fresh.id, now);
        this.markPlayerLeft(row.player_id, now);
        this.transferHostIfNeeded(row.room_id, row.player_id, now);
        this.maybeExpireEmptyRoom(row.room_id, now);
        this.touchRoom(row.room_id, now);
        this.db.exec('COMMIT');
        results.push({ roomCode: row.room_code, room: this.getRoomStateByCode(row.room_code), playerId: row.player_id });
      } catch {
        this.db.exec('ROLLBACK');
        // continue with other sessions
      }
    }
    return results;
  }

  getRoomStateByCode(codeRaw: string): RoomStatePayload {
    const code = normalizeRoomCode(codeRaw);
    const room = this.getRoomRowByCode(code);
    if (!room) throw new RoomServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
    const players = this.db.prepare(`SELECT * FROM players WHERE room_id = ? ORDER BY joined_at ASC`).all(room.id) as PlayerRow[];
    return {
      id: room.id,
      code: room.code,
      status: room.status,
      config: JSON.parse(room.config_json) as RoomConfig,
      hostPlayerId: room.host_player_id,
      players: players.filter((p) => p.connection_status !== 'left').map((p) => ({
        id: p.id,
        alias: p.alias,
        isHost: p.is_host === 1,
        connectionStatus: p.connection_status,
        adultAccepted: p.adult_accepted === 1,
      })),
      createdAt: room.created_at,
      updatedAt: room.updated_at,
    };
  }

  private getRoomRowByCode(code: string): RoomRow | undefined {
    return this.db.prepare(`SELECT * FROM rooms WHERE code = ?`).get(code) as RoomRow | undefined;
  }

  private authenticate(code: string, token: string, opts?: { allowDisconnected?: boolean }) {
    const room = this.getRoomRowByCode(code);
    if (!room) throw new RoomServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
    const tokenHash = hashToken(token);
    const session = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as SessionRow | undefined;
    if (!session || session.room_id !== room.id) throw new RoomServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (session.revoked_at) throw new RoomServiceError('INVALID_SESSION', 'Sesión inválida.');
    const now = nowIso();
    // expires_at NULL => active connected session (no reconnect deadline).
    // expires_at in future => disconnected, within reconnect grace window.
    // expires_at in past => reconnect window expired.
    if (session.expires_at !== null && session.expires_at <= now) throw new RoomServiceError('SESSION_EXPIRED', 'La sesión ha expirado.');
    const player = this.db.prepare(`SELECT * FROM players WHERE id = ?`).get(session.player_id) as PlayerRow | undefined;
    if (!player || player.room_id !== room.id) throw new RoomServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (player.connection_status === 'left' && !opts?.allowDisconnected) throw new RoomServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
    return { room, session, player };
  }

  // For disconnect handling: do not treat expired sessions as a valid disconnect source,
  // and ignore sessions already revoked/left. Returns null when there is nothing to do.
  private authenticateForDisconnect(code: string, token: string) {
    const room = this.getRoomRowByCode(code);
    if (!room) return null;
    const tokenHash = hashToken(token);
    const session = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as SessionRow | undefined;
    if (!session || session.room_id !== room.id) return null;
    if (session.revoked_at) return null;
    const now = nowIso();
    if (session.expires_at !== null && session.expires_at <= now) return null;
    const player = this.db.prepare(`SELECT * FROM players WHERE id = ?`).get(session.player_id) as PlayerRow | undefined;
    if (!player || player.room_id !== room.id) return null;
    if (player.connection_status !== 'connected') return null;
    return { room, session, player };
  }

  private revokeSession(sessionId: string, ts: string) {
    this.db.prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(ts, sessionId);
  }

  private markPlayerLeft(playerId: string, ts: string) {
    this.db.prepare(`UPDATE players SET connection_status = 'left', disconnected_at = ?, last_seen_at = ? WHERE id = ?`).run(ts, ts, playerId);
  }

  private transferHostIfNeeded(roomId: string, departingPlayerId: string, ts: string) {
    const room = this.db.prepare(`SELECT * FROM rooms WHERE id = ?`).get(roomId) as RoomRow | undefined;
    if (!room || room.host_player_id !== departingPlayerId) return;
    const players = this.db.prepare(`SELECT * FROM players WHERE room_id = ? ORDER BY joined_at ASC`).all(roomId) as PlayerRow[];
    const mapped: Player[] = players.map((p) => ({
      id: p.id, roomId: p.room_id, alias: p.alias, normalizedAlias: p.normalized_alias,
      isHost: p.is_host === 1, connectionStatus: p.connection_status, joinedAt: p.joined_at, lastSeenAt: p.last_seen_at, disconnectedAt: p.disconnected_at,
    }));
    const nextHostId = pickNextHost(mapped, departingPlayerId);
    if (nextHostId) {
      this.db.prepare(`UPDATE players SET is_host = 0 WHERE room_id = ?`).run(roomId);
      this.db.prepare(`UPDATE players SET is_host = 1 WHERE id = ?`).run(nextHostId);
      this.db.prepare(`UPDATE rooms SET host_player_id = ?, updated_at = ? WHERE id = ?`).run(nextHostId, ts, roomId);
    }
  }

  private maybeExpireEmptyRoom(roomId: string, ts: string) {
    const row = this.db.prepare(`SELECT COUNT(*) as c FROM players WHERE room_id = ? AND connection_status != 'left'`).get(roomId) as { c: number };
    if (row.c === 0) {
      this.db.prepare(`UPDATE rooms SET status = 'expired', updated_at = ?, last_activity_at = ? WHERE id = ?`).run(ts, ts, roomId);
    }
  }

  private touchRoom(roomId: string, ts: string) {
    this.db.prepare(`UPDATE rooms SET updated_at = ?, last_activity_at = ? WHERE id = ?`).run(ts, ts, roomId);
  }

  private generateUniqueCode(): string {
    for (let i = 0; i < 20; i++) {
      const code = generateRoomCode(crypto.randomBytes(ROOM_LIMITS.roomCodeLength));
      const exists = this.db.prepare(`SELECT 1 FROM rooms WHERE code = ?`).get(code);
      if (!exists) return code;
    }
    throw new RoomServiceError('INTERNAL_ERROR', 'No se pudo generar código de sala.');
  }
}
