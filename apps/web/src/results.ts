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
