import { createHash } from 'node:crypto';

/**
 * Diagnóstico de ciclo de vida de salas y sesiones.
 *
 * Solo datos operativos: código de sala, ids anonimizados, códigos de error y
 * estado. Nunca alias, respuestas, tokens, cookies ni credenciales.
 */
export interface DiagnosticLogger {
  info(obj: Record<string, unknown>, msg?: string): void;
}

export interface DiagnosticFields {
  roomCode?: string | undefined;
  playerId?: string | undefined;
  sessionId?: string | undefined;
  code?: string | undefined;
  roomStatus?: string | undefined;
  phase?: string | undefined;
  playerCount?: number | undefined;
  detail?: string | undefined;
}

/** Identificador estable y no reversible para logs. */
export function hashId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

export class RoomDiagnostics {
  constructor(
    private logger: DiagnosticLogger,
    private appVersion: string,
  ) {}

  private emit(event: string, fields: DiagnosticFields): void {
    const entry: Record<string, unknown> = {
      event,
      appVersion: this.appVersion,
    };
    // El código de sala es un código de invitación: se registra hasheado.
    if (fields.roomCode) entry.room = hashId(fields.roomCode);
    if (fields.playerId) entry.playerId = hashId(fields.playerId);
    if (fields.sessionId) entry.sessionId = hashId(fields.sessionId);
    if (fields.code) entry.code = fields.code;
    if (fields.roomStatus) entry.roomStatus = fields.roomStatus;
    if (fields.phase) entry.phase = fields.phase;
    if (fields.playerCount !== undefined)
      entry.playerCount = fields.playerCount;
    if (fields.detail) entry.detail = fields.detail;
    this.logger.info(entry, event);
  }

  roomCreated(fields: DiagnosticFields): void {
    this.emit('room_created', fields);
  }
  roomExpired(fields: DiagnosticFields): void {
    this.emit('room_expired', fields);
  }
  roomClosed(fields: DiagnosticFields): void {
    this.emit('room_closed', fields);
  }
  joinAttempt(fields: DiagnosticFields): void {
    this.emit('join_attempt', fields);
  }
  joinAccepted(fields: DiagnosticFields): void {
    this.emit('join_accepted', fields);
  }
  joinRejected(fields: DiagnosticFields): void {
    this.emit('join_rejected', fields);
  }
  sessionRestored(fields: DiagnosticFields): void {
    this.emit('session_restored', fields);
  }
  sessionInvalidated(fields: DiagnosticFields): void {
    this.emit('session_invalidated', fields);
  }
  duplicateSessionDetected(fields: DiagnosticFields): void {
    this.emit('duplicate_session_detected', fields);
  }
  playerDisconnected(fields: DiagnosticFields): void {
    this.emit('player_disconnected', fields);
  }
  playerReconnected(fields: DiagnosticFields): void {
    this.emit('player_reconnected', fields);
  }
  hostDisconnected(fields: DiagnosticFields): void {
    this.emit('host_disconnected', fields);
  }
}
