/**
 * Lógica pura del widget de valoración de preguntas (👍/👎).
 * Sin estado de red ni DOM: testeable de forma aislada.
 */

export type RatingValue = 'up' | 'down';
export type MatchStatus = 'pending' | 'in_progress' | 'finished';

export interface RateableRound {
  roundIndex: number;
  question: { id: string };
  revealedAnswers: unknown[];
}

/** El widget solo existe tras el reveal y con la partida en curso. */
export function shouldShowRating(
  round: RateableRound | null | undefined,
  matchStatus: MatchStatus | null | undefined,
): boolean {
  if (!round || matchStatus !== 'in_progress') return false;
  return (round.revealedAnswers?.length ?? 0) > 0;
}

/**
 * Valor a enviar al pulsar un botón. No existe "retirar": pulsar el mismo
 * valor lo reenvía (idempotente en servidor); pulsar el otro lo cambia.
 */
export function ratingToSend(clicked: RatingValue): RatingValue {
  return clicked;
}

/** Clave para detectar cambio de pregunta/ronda y resetear el estado local. */
export function ratingScopeKey(round: RateableRound | null | undefined): string | null {
  if (!round) return null;
  return `${round.roundIndex}:${round.question.id}`;
}
