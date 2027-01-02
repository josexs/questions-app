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
  /** La sala existe pero la partida ya ha empezado. */
  ROOM_IN_PROGRESS: 'ROOM_IN_PROGRESS',
  /** La sala existe pero la partida ya ha terminado. */
  ROOM_FINISHED: 'ROOM_FINISHED',
  /** La sala existe pero ha expirado. */
  ROOM_EXPIRED: 'ROOM_EXPIRED',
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
  maxPlayers: z.number().int().min(2).max(10),
  rounds: z.number().int().min(1).max(30),
  handSize: z.number().int().min(3).max(12),
  answerSeconds: z.number().int().min(15).max(180),
  voteSeconds: z.number().int().min(10).max(120),
  resultsSeconds: z.number().int().min(3).max(30),
  mode: z.enum(['familiar', 'adult', 'chaos']),
  adultHostConfirmed: z.boolean(),
});

export type RoomConfigPayload = z.infer<typeof RoomConfigSchema>;

/**
 * Historial local del dispositivo: ids de preguntas ya vistas por modo.
 * Solo ids, sin alias, ni datos de sesión ni IP. El servidor lo usa para
 * evitar repeticiones entre salas y no lo guarda más allá de la sala actual.
 */
export const QuestionHistoryByModeSchema = z.object({
  familiar: z.array(z.string().min(1).max(120)).max(200).optional(),
  adult: z.array(z.string().min(1).max(120)).max(200).optional(),
  chaos: z.array(z.string().min(1).max(120)).max(200).optional(),
});
export type QuestionHistoryByMode = z.infer<typeof QuestionHistoryByModeSchema>;

export const PlayerStateSchema = z.object({
  id: z.string(),
  alias: z.string(),
  isHost: z.boolean(),
  connectionStatus: z.enum(['connected', 'disconnected', 'left']),
  adultAccepted: z.boolean().optional(),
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
  /** Historial local del dispositivo, enviado al crear la sala. */
  recentQuestionIdsByMode: QuestionHistoryByModeSchema.optional(),
});
const RoomJoinPayloadSchema = z.object({
  code: RoomCodeSchema,
  alias: AliasSchema,
  // Required to join an adult (+18) room: the participant accepts the notice.
  adultAccepted: z.boolean().optional(),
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

// --- Match commands (server-authoritative game loop) ---
const MatchSessionPayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
});

const MatchStartPayloadSchema = MatchSessionPayloadSchema.extend({
  /** Historial local del dispositivo; el servidor lo usa al iniciar/revancha. */
  recentQuestionIdsByMode: QuestionHistoryByModeSchema.optional(),
});

const MatchSubmitAnswerPayloadSchema = MatchSessionPayloadSchema.extend({
  kind: z.enum(['card', 'free_text']),
  cardId: z.string().min(1).max(120).optional(),
  text: z.string().max(280).optional(),
});

const MatchCastVotePayloadSchema = MatchSessionPayloadSchema.extend({
  anonymousAnswerId: z.string().min(1).max(120),
});

const MatchDeckInfoPayloadSchema = z.object({
  mode: z.enum(['familiar', 'adult', 'chaos']).optional(),
});

// --- Valoraciones de preguntas (👍/👎): editoriales, nunca del juego ---
const RatingValueSchema = z.enum(['up', 'down']);

const MatchRateQuestionPayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
  value: RatingValueSchema,
});

const MatchMyRatingPayloadSchema = z.object({
  roomCode: RoomCodeSchema,
  sessionToken: SessionTokenSchema,
});

const TvWatchPayloadSchema = z.object({
  code: RoomCodeSchema,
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
  MessageEnvelopeSchema.extend({ type: z.literal('room.accept_adult'), requestId: z.string().min(1), payload: MatchSessionPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.start'), requestId: z.string().min(1), payload: MatchStartPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.rematch'), requestId: z.string().min(1), payload: MatchStartPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.submit_answer'), requestId: z.string().min(1), payload: MatchSubmitAnswerPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.cast_vote'), requestId: z.string().min(1), payload: MatchCastVotePayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.get_state'), requestId: z.string().min(1), payload: MatchSessionPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.deck_info'), payload: MatchDeckInfoPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.rate_question'), requestId: z.string().min(1), payload: MatchRateQuestionPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('match.my_rating'), requestId: z.string().min(1), payload: MatchMyRatingPayloadSchema }),
  MessageEnvelopeSchema.extend({ type: z.literal('tv.watch'), requestId: z.string().min(1), payload: TvWatchPayloadSchema }),
]);

export type ClientCommand = z.infer<typeof ClientCommandSchema>;

// --- Match wire format (mirrors @party/domain public projections; never leaks authorship) ---
const MatchConfigWireSchema = z.object({
  rounds: z.number().int(),
  handSize: z.number().int(),
  answerSeconds: z.number().int(),
  voteSeconds: z.number().int(),
  resultsSeconds: z.number().int(),
  mode: z.enum(['familiar', 'adult', 'chaos']),
});

const MatchPlayerWireSchema = z.object({
  playerId: z.string(),
  alias: z.string(),
  seat: z.number().int(),
  connected: z.boolean(),
  active: z.boolean(),
});

const RevealedAnswerWireSchema = z.object({
  anonymousId: z.string(),
  text: z.string(),
  kind: z.enum(['card', 'free_text']),
});

const RoundResultWireSchema = z.object({
  winningAnonymousIds: z.array(z.string()),
  winnerPlayerIds: z.array(z.string()),
  pointsByPlayerId: z.record(z.string(), z.number()),
  votesByAnonymousAnswerId: z.record(z.string(), z.number()),
  scoresAfterRound: z.record(z.string(), z.number()),
});

const PublicRoundProjectionSchema = z.object({
  roundIndex: z.number().int(),
  question: z.object({
    id: z.string(),
    text: z.string(),
    responseFormat: z.enum(['cards', 'free_text', 'hybrid']),
  }),
  /** Conjunto elegible de la unidad activa: visible para todos, sin autores. */
  offeredAnswers: z.array(z.object({ id: z.string(), text: z.string() })),
  /** Si la unidad admite respuesta libre además de elegir carta. */
  allowFreeText: z.boolean(),
  /** Mutador de modo Caos activo en esta ronda (null si no aplica). */
  mutator: z.enum(['surprise_x2', 'double_vote', 'mandatory_free_text']).nullable(),
  phase: z.enum(['collecting_responses', 'responses_closed', 'voting', 'votes_closed', 'results']),
  responseDeadlineAtMs: z.number(),
  voteDeadlineAtMs: z.number().nullable(),
  resultsDeadlineAtMs: z.number().nullable(),
  eligiblePlayerIds: z.array(z.string()),
  submittedPlayerIds: z.array(z.string()),
  revealedAnswers: z.array(RevealedAnswerWireSchema),
  voteCountsByAnonymousId: z.record(z.string(), z.number()),
  votedPlayerIds: z.array(z.string()),
  result: RoundResultWireSchema.nullable(),
});
export type PublicRoundProjectionPayload = z.infer<typeof PublicRoundProjectionSchema>;

const MatchSummaryRoundSchema = z.object({
  roundIndex: z.number().int(),
  questionText: z.string(),
  /** Ganadoras de la ronda (todas las empatadas), con texto y votos. */
  winningAnswers: z.array(z.object({
    anonymousId: z.string(),
    text: z.string(),
    votes: z.number().int(),
  })),
});

const MatchSummaryStandingSchema = z.object({
  playerId: z.string(),
  alias: z.string(),
  score: z.number().int(),
  /** Posición con empates compartidos: 1, 1, 3... */
  position: z.number().int(),
});

/**
 * Resumen final (solo partida terminada). Datos públicos: sin autores de
 * respuestas anónimas, sin mapa votante→respuesta y sin tokens de sesión.
 */
const MatchSummarySchema = z.object({
  rounds: z.array(MatchSummaryRoundSchema),
  standings: z.array(MatchSummaryStandingSchema),
});

const PublicMatchProjectionSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  status: z.enum(['pending', 'in_progress', 'finished']),
  config: MatchConfigWireSchema,
  players: z.array(MatchPlayerWireSchema),
  scoresByPlayerId: z.record(z.string(), z.number()),
  currentRoundIndex: z.number().int(),
  round: PublicRoundProjectionSchema.nullable(),
  /** Presente solo cuando la partida ha terminado. */
  summary: MatchSummarySchema.nullable(),
});
export type PublicMatchProjectionPayload = z.infer<typeof PublicMatchProjectionSchema>;

/** Mano del jugador (Fase G: legado, siempre vacía; las opciones viajan en round.offeredAnswers). Se conserva por compatibilidad de protocolo. */
const MatchHandCardSchema = z.object({ id: z.string(), text: z.string() });
export type MatchHandCardPayload = z.infer<typeof MatchHandCardSchema>;
export const ServerErrorPayloadSchema = z.object({
  code: z.enum(
    Object.values(PROTOCOL_ERROR_CODES) as [ProtocolErrorCode, ...ProtocolErrorCode[]],
  ),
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
  MessageEnvelopeSchema.extend({
    type: z.literal('room.join_rejected'),
    payload: z.object({
      roomCode: z.string(),
      code: ServerErrorPayloadSchema.shape.code,
      message: z.string().min(1),
    }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('match.state'),
    payload: z.object({ room: RoomStateSchema, match: PublicMatchProjectionSchema.nullable() }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('match.hand'),
    payload: z.object({
      roomCode: z.string(),
      roundIndex: z.number().int(),
      hand: z.array(MatchHandCardSchema),
    }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('match.deck_info'),
    payload: z.object({
      decks: z.array(z.object({
        mode: z.enum(['familiar', 'adult', 'chaos']),
        questions: z.number().int().nonnegative(),
        answers: z.number().int().nonnegative(),
      })),
    }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('match.rating_confirmed'),
    payload: z.object({
      questionCardId: z.string().min(1),
      value: z.enum(['up', 'down']),
    }),
  }),
  MessageEnvelopeSchema.extend({
    type: z.literal('match.my_rating'),
    payload: z.object({
      questionCardId: z.string().min(1).nullable(),
      value: z.enum(['up', 'down']).nullable(),
    }),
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
