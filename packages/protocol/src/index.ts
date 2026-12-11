import { z } from 'zod';

export const PROTOCOL_VERSION = '1.0' as const;

export const PROTOCOL_ERROR_CODES = {
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  UNSUPPORTED_VERSION: 'UNSUPPORTED_VERSION',
  UNSUPPORTED_TYPE: 'UNSUPPORTED_TYPE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  INVALID_ALIAS: 'INVALID_ALIAS',
  DUPLICATE_ALIAS: 'DUPLICATE_ALIAS',
  INVALID_SESSION: 'INVALID_SESSION',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  INVALID_COMMAND: 'INVALID_COMMAND',
  UNAUTHORIZED: 'UNAUTHORIZED',
  ROOM_NOT_AVAILABLE: 'ROOM_NOT_AVAILABLE',
} as const;

export type ProtocolErrorCode =
  (typeof PROTOCOL_ERROR_CODES)[keyof typeof PROTOCOL_ERROR_CODES];

export const MessageEnvelopeSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  type: z.string().min(1),
  requestId: z.string().min(1).optional(),
  payload: z.unknown().optional(),
});

export type MessageEnvelope = z.infer<typeof MessageEnvelopeSchema>;

const AliasSchema = z.string().trim().min(2).max(20);
const RoomCodeSchema = z.string().trim().min(4).max(10).transform((s) => s.toUpperCase());
const SessionTokenSchema = z.string().min(20).max(200);

export const RoomConfigSchema = z.object({
  maxPlayers: z.number().int().min(3).max(10),
  rounds: z.number().int().min(1).max(30),
  handSize: z.number().int().min(3).max(12),
  answerSeconds: z.number().int().min(15).max(180),
  voteSeconds: z.number().int().min(10).max(120),
  resultsSeconds: z.number().int().min(3).max(30),
  mode: z.enum(['familiar', 'adult', 'chaos']),
  adultHostConfirmed: z.boolean(),
});

export type RoomConfigPayload = z.infer<typeof RoomConfigSchema>;

export const PlayerStateSchema = z.object({
  id: z.string(),
  alias: z.string(),
  isHost: z.boolean(),
  connectionStatus: z.enum(['connected', 'disconnected', 'left']),
});

export const RoomStateSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(['waiting', 'in_progress', 'finished', 'expired']),
  config: RoomConfigSchema,
  hostPlayerId: z.string(),
  players: z.array(PlayerStateSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RoomStatePayload = z.infer<typeof RoomStateSchema>;

// --- Client -> Server commands ---
export const ClientHelloPayloadSchema = z.object({ clientName: z.string().min(1).max(50) });
export const PingPayloadSchema = z.object({ ts: z.number().int().nonnegative() });

const RoomCreatePayloadSchema = z.object({
  alias: AliasSchema,
  config: RoomConfigSchema.partial().optional(),
});
const RoomJoinPayloadSchema = z.object({
  code: RoomCodeSchema,
  alias: AliasSchema,
});
const RoomLeavePayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
});
const RoomGetStatePayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
});
const RoomReconnectPayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
});
const RoomUpdateConfigPayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
  config: RoomConfigSchema.partial(),
});

export const ClientCommandSchema = z.discriminatedUnion('type', [
  MessageEnvelopeSchema.extend({ type: z.literal('client.hello'), payload: ClientHelloPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('client.ping'), payload: PingPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.create'), requestId: z.string().min(1), payload: RoomCreatePayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.join'), requestId: z.string().min(1), payload: RoomJoinPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.leave'), requestId: z.string().min(1), payload: RoomLeavePayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.get_state'), requestId: z.string().min(1), payload: RoomGetStatePayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.reconnect'), requestId: z.string().min(1), payload: RoomReconnectPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('room.update_config'), requestId: z.string().min(1), payload: RoomUpdateConfigPayloadSchema }),
]);

export type ClientCommand = z.infer<typeof ClientCommandSchema>;

// --- Server -> Client events ---
export const ServerErrorPayloadSchema = z.object({
  code: z.enum([
    'INVALID_MESSAGE', 'UNSUPPORTED_VERSION', 'UNSUPPORTED_TYPE', 'INTERNAL_ERROR',
    'ROOM_NOT_FOUND', 'ROOM_FULL', 'INVALID_ALIAS', 'DUPLICATE_ALIAS',
    'INVALID_SESSION', 'SESSION_EXPIRED', 'INVALID_COMMAND', 'UNAUTHORIZED', 'ROOM_NOT_AVAILABLE',
  ]),
  message: z.string().min(1),
  requestId: z.string().optional(),
  details: z.unknown().optional(),
});
export type ServerErrorPayload = z.infer<typeof ServerErrorPayloadSchema>;

const SessionPayloadSchema = z.object({
  sessionToken: z.string().min(1),
  playerId: z.string().min(1),
  roomCode: z.string().min(1),
});

export const ServerEventSchema = z.discriminatedUnion('type', [
  MessageEnvelopeSchema.extend({
    type: z.literal('server.welcome'),
    payload: z.object({ serverTime: z.string().datetime(), protocolVersion: z.literal(PROTOCOL_VERSION) }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('server.pong'),
    payload: z.object({ ts: z.number().int().nonnegative(), serverTime: z.string().datetime() }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('server.error'),
    payload: ServerErrorPayloadSchema,
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.error'),
    payload: ServerErrorPayloadSchema,
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.created'),
    payload: z.object({ session: SessionPayloadSchema, room: RoomStateSchema }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.joined'),
    payload: z.object({ session: SessionPayloadSchema, room: RoomStateSchema }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.state'),
    payload: z.object({ room: RoomStateSchema }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.player_joined'),
    payload: z.object({ room: RoomStateSchema, player: PlayerStateSchema }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.player_left'),
    payload: z.object({ room: RoomStateSchema, playerId: z.string() }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.player_disconnected'),
    payload: z.object({ room: RoomStateSchema, playerId: z.string() }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.player_reconnected'),
    payload: z.object({ room: RoomStateSchema, playerId: z.string() }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('room.config_updated'),
    payload: z.object({ room: RoomStateSchema }),
  }),
]);

export type ServerEvent = z.infer<typeof ServerEventSchema>;

export function parseClientCommand(input: unknown):
  | { ok: true; data: ClientCommand }
  | { ok: false; error: string; code: ProtocolErrorCode } {
  const base = MessageEnvelopeSchema.safeParse(input);
  if (!base.success) {
    return { ok: false, code: PROTOCOL_ERROR_CODES.INVALID_MESSAGE, error: base.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  const parsed = ClientCommandSchema.safeParse(input);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, code: PROTOCOL_ERROR_CODES.INVALID_COMMAND, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
}

export function makeServerEvent<T extends ServerEvent>(event: T): T {
  return ServerEventSchema.parse(event) as T;
}
