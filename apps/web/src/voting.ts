/**
 * Regla de voto visible en la UI (la autoridad es el servidor).
 *
 * Con exactamente 2 votantes elegibles el autovoto está permitido;
 * con 3 o más sigue prohibido. Sin framework: cubierto por node:test.
 */
export function selfVoteAllowed(eligibleVoterCount: number): boolean {
  return eligibleVoterCount === 2;
}

/**
 * Habilitación del botón de confirmar voto.
 *
 * Usa un indicador de carga propio de la acción de votar (`busy`), no el
 * global compartido con responder/iniciar: así un envío de respuesta previo
 * no deja el botón deshabilitado al abrirse la votación.
 */
export function canConfirmVote(votedId: string | null, busy: boolean, alreadyVoted: boolean): boolean {
  return votedId !== null && !busy && !alreadyVoted;
}

/** Recuento de votos con singular/plural correcto: «1 voto», «2 votos». */
export function votesLabel(count: number): string {
  return `${count} ${count === 1 ? 'voto' : 'votos'}`;
}

/**
 * Política de revelación: los recuentos por respuesta solo se muestran cuando
 * la votación ya se cerró. El servidor los omite durante 'voting'; esto es
 * solo la parte visual.
 */
export function voteCountsVisible(phase: string | null | undefined): boolean {
  return phase !== 'voting';
}
