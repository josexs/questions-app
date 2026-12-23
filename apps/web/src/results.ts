/**
 * Helpers de la pantalla final. La fuente de verdad del resumen es el
 * servidor (`match.summary`): aquí solo se prepara para renderizar, sin
 * recalcular ganadores, votos ni puntuaciones.
 */

export interface SummaryWinningAnswer {
  anonymousId: string;
  text: string;
  votes: number;
}

export interface SummaryRound {
  roundIndex: number;
  questionText: string;
  winningAnswers: SummaryWinningAnswer[];
}

export interface SummaryStanding {
  playerId: string;
  alias: string;
  score: number;
  /** Posición con empates compartidos (1, 1, 3...). */
  position: number;
}

export interface MatchSummaryLike {
  rounds: SummaryRound[];
  standings: SummaryStanding[];
}

export interface StandingRow extends SummaryStanding {
  /** La fila es del jugador de esta pestaña. */
  you: boolean;
  /** Hay más de un jugador en esta posición. */
  tied: boolean;
}

/** Marca las filas que comparten posición (empate). */
function tiedPositions<T extends { position: number }>(rows: T[]): Array<T & { tied: boolean }> {
  const perPosition = new Map<number, number>();
  for (const row of rows) perPosition.set(row.position, (perPosition.get(row.position) ?? 0) + 1);
  return rows.map((row) => ({ ...row, tied: (perPosition.get(row.position) ?? 0) > 1 }));
}

/**
 * Posición por competición (1, 1, 3...) a partir de puntuaciones.
 * Conserva el orden de entrada; el llamador decide el orden de presentación.
 */
export function rankByScore<T extends { score: number }>(
  rows: T[],
): Array<T & { position: number; tied: boolean }> {
  const scores = rows.map((row) => row.score);
  return tiedPositions(
    rows.map((row) => ({
      ...row,
      position: 1 + scores.filter((score) => score > row.score).length,
    })),
  );
}

/** Filas de clasificación con empate visible y marca de jugador propio. */
export function standingRows(summary: MatchSummaryLike, mePlayerId: string | null): StandingRow[] {
  return tiedPositions(
    summary.standings.map((row) => ({
      ...row,
      you: mePlayerId !== null && row.playerId === mePlayerId,
    })),
  );
}

export interface WinnerRow {
  playerId: string;
  alias: string;
  points: number;
  /** La fila es del jugador de esta pestaña. */
  you: boolean;
}

/**
 * Filas de ganadores de una ronda para los badges de puntos.
 *
 * `you` compara el id del jugador con el de la sesión de esta pestaña: nunca
 * con el alias, que puede repetirse o cambiar.
 */
export function winnerRows(
  winnerPlayerIds: readonly string[],
  aliases: ReadonlyMap<string, string>,
  pointsByPlayerId: Readonly<Record<string, number>>,
  mePlayerId: string | null,
): WinnerRow[] {
  return winnerPlayerIds.map((playerId) => ({
    playerId,
    alias: aliases.get(playerId) ?? '?',
    points: pointsByPlayerId[playerId] ?? 0,
    you: mePlayerId !== null && playerId === mePlayerId,
  }));
}

/** Primera posición (puede ser un empate múltiple). */
export function championRows(rows: StandingRow[]): StandingRow[] {
  return rows.filter((row) => row.position === 1);
}

/** Título de ganadores: nombre único o empate explícito. */
export function championTitle(rows: StandingRow[]): string {
  const champions = championRows(rows);
  if (champions.length === 0) return 'Partida terminada';
  if (champions.length === 1) return champions[0]!.alias;
  return `${champions.map((c) => c.alias).join(' y ')} · empate`;
}

/** Rondas con al menos una respuesta ganadora (para el bloque compacto). */
export function featuredRounds(summary: MatchSummaryLike): SummaryRound[] {
  return summary.rounds.filter((round) => round.winningAnswers.length > 0);
}

/** Texto de una ronda con empate en el primer puesto de votos. */
export function roundHasTie(round: SummaryRound): boolean {
  return round.winningAnswers.length > 1;
}

export interface TallyRow {
  anonymousId: string;
  /** Letra original de la respuesta (A, B, C…) según el orden de revelado. */
  letter: string;
  text: string;
  votes: number;
  /** Porcentaje entero sobre el total de votos (0 si no hubo ninguno). */
  share: number;
  /** La respuesta recibió el máximo de votos de la ronda. */
  winner: boolean;
}

/**
 * Recuento agregado y anónimo de una ronda para la pantalla de resultados.
 *
 * Solo usa datos ya públicos (`revealedAnswers` y `voteCountsByAnonymousId`):
 * nunca recibe votantes ni el destino individual de cada voto. Conserva la
 * letra original de cada respuesta y ordena por votos (estable en empates).
 */
export function tallyRows(
  revealedAnswers: Array<{ anonymousId: string; text: string }>,
  voteCounts: Record<string, number>,
  winningAnonymousIds: readonly string[],
): TallyRow[] {
  const total = revealedAnswers.reduce(
    (sum, answer) => sum + (voteCounts[answer.anonymousId] ?? 0),
    0,
  );
  const winners = new Set(winningAnonymousIds);
  return revealedAnswers
    .map((answer, index) => {
      const votes = voteCounts[answer.anonymousId] ?? 0;
      return {
        anonymousId: answer.anonymousId,
        letter: String.fromCharCode(65 + index),
        text: answer.text,
        votes,
        share: total === 0 ? 0 : Math.round((votes / total) * 100),
        winner: winners.has(answer.anonymousId),
      };
    })
    .sort((a, b) => b.votes - a.votes);
}
