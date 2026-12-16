import crypto from 'node:crypto';
import type { MatchState } from '@party/domain';
import {
  MongoRatingsStore,
  ratingStatsOf,
  type GameStore,
  type RatingStats,
  type RatingValue,
} from '../db/store.js';
import { KeyedMutex } from './mutex.js';

export class RatingsServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Mínimo de valoraciones para los rankings «mejor/peor valoradas»: desde el primer voto. */
export const MIN_RATINGS_FOR_RANKING = 1;

const nowIso = () => new Date().toISOString();
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Valoraciones editoriales 👍/👎 por pregunta y partida.
 *
 * - Identidad: `playerId` (estable por sala), nunca el alias ni la IP.
 * - Solo se puede valorar la pregunta revelada de la ronda en curso y
 *   únicamente con la partida `in_progress`. La pregunta la deriva el
 *   servidor del estado autoritativo: el cliente nunca la indica.
 * - Persistencia separada de partidas y snapshots: `question_ratings` es la
 *   fuente de verdad; `studio_question_stats` es solo un agregado de lectura.
 * - Consistencia sin transacciones: el upsert (por `_id` determinista) y el
 *   ajuste de contadores (pipeline `$inc` atómica) son operaciones de un solo
 *   documento; cualquier deriva intermedia se repara con `reconcileStats()`,
 *   idempotente y derivada de la fuente de verdad.
 */
export class RatingsService {
  private locks = new KeyedMutex();

  constructor(
    private gameStore: GameStore,
    private ratingsStore: MongoRatingsStore,
  ) {}

  /** Valora (o cambia la valoración de) la pregunta revelada actual. Idempotente por clave. */
  async rateQuestion(roomCodeRaw: string, token: string, value: RatingValue): Promise<{ questionCardId: string; value: RatingValue; changed: boolean }> {
    const code = roomCodeRaw.trim().toUpperCase();
    return this.locks.run(code, async () => {
      const { room, player } = await this.authenticate(code, token);
      const state = await this.requireInProgressMatch(room._id);
      const round = state.rounds[state.currentRoundIndex];
      if (!round || round.revealOrder.length === 0) {
        throw new RatingsServiceError('INVALID_COMMAND', 'Aún no se ha revelado la pregunta de esta ronda.');
      }
      const questionCardId = round.question.id;
      const { previous } = await this.ratingsStore.upsertRating({
        matchId: state.id,
        questionCardId,
        playerId: player._id,
        value,
        nowIso: nowIso(),
      });
      if (previous === value) {
        return { questionCardId, value, changed: false };
      }
      // Delta respecto al valor previo: nueva (null→value) o cambio (up↔down).
      const dUp = (value === 'up' ? 1 : 0) - (previous === 'up' ? 1 : 0);
      const dDown = (value === 'down' ? 1 : 0) - (previous === 'down' ? 1 : 0);
      await this.ratingsStore.applyStatsDelta(questionCardId, dUp, dDown, nowIso());
      return { questionCardId, value, changed: true };
    });
  }

  /** Valoración propia de la ronda actual (para repintar tras reconexión). Solo lectura. */
  async myRating(roomCodeRaw: string, token: string): Promise<{ questionCardId: string | null; value: RatingValue | null }> {
    const code = roomCodeRaw.trim().toUpperCase();
    const { room, player } = await this.authenticate(code, token);
    const doc = await this.gameStore.findMatch(room._id);
    if (!doc) return { questionCardId: null, value: null };
    const state = doc.state;
    const round = state.rounds[state.currentRoundIndex];
    if (!round || round.revealOrder.length === 0) return { questionCardId: null, value: null };
    const found = await this.ratingsStore.getRating(state.id, round.question.id, player._id);
    if (!found) return { questionCardId: round.question.id, value: null };
    return { questionCardId: round.question.id, value: found.value };
  }

  async getCardStats(cardId: string): Promise<RatingStats> {
    const [stats] = await this.ratingsStore.getStats([cardId]);
    return stats ?? ratingStatsOf(cardId, 0, 0);
  }

  /** Repara `studio_question_stats` desde `question_ratings`. Idempotente. */
  async reconcileStats(): Promise<{ cards: number; ratings: number }> {
    return this.ratingsStore.reconcileStats();
  }

  private async authenticate(code: string, token: string): Promise<{ room: { _id: string; code: string }; player: { _id: string } }> {
    const room = await this.gameStore.findRoomByCode(code);
    if (!room) throw new RatingsServiceError('ROOM_NOT_FOUND', 'La sala no existe.');
    const session = await this.gameStore.findSessionByTokenHash(hashToken(token));
    if (!session || session.roomId !== room._id) throw new RatingsServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (session.revokedAt) throw new RatingsServiceError('INVALID_SESSION', 'Sesión inválida.');
    const now = nowIso();
    if (session.expiresAt !== null && session.expiresAt <= now) {
      throw new RatingsServiceError('SESSION_EXPIRED', 'La sesión ha expirado.');
    }
    const player = await this.gameStore.findPlayerById(session.playerId);
    if (!player || player.roomId !== room._id) throw new RatingsServiceError('INVALID_SESSION', 'Sesión inválida.');
    if (player.connectionStatus === 'left') throw new RatingsServiceError('INVALID_SESSION', 'La sesión ya no es válida.');
    return { room, player };
  }

  private async requireInProgressMatch(roomId: string): Promise<MatchState> {
    const doc = await this.gameStore.findMatch(roomId);
    if (!doc) throw new RatingsServiceError('INVALID_COMMAND', 'No hay partida en esta sala.');
    if (doc.state.status !== 'in_progress') {
      throw new RatingsServiceError('INVALID_COMMAND', 'La partida ya terminó: no admite más valoraciones.');
    }
    return doc.state;
  }
}
