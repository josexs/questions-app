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

/**
 * Etiqueta de una respuesta en la pantalla de votación.
 *
 * Seleccionar no es votar: hasta que el servidor confirma el voto, la
 * respuesta elegida se muestra como «SELECCIONADA». «TU VOTO» solo aparece
 * cuando el voto ya está registrado (`confirmed`).
 */
export function voteMark(
  anonymousId: string,
  selectedId: string | null,
  confirmed: boolean,
): 'TU VOTO' | 'SELECCIONADA' | null {
  if (selectedId === null || anonymousId !== selectedId) return null;
  return confirmed ? 'TU VOTO' : 'SELECCIONADA';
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

export interface RoomMemberLike {
  id: string;
}

/** Miembro de la sala tal como lo expone la proyección pública. */
export interface RoomMemberState extends RoomMemberLike {
  alias: string;
  connectionStatus: 'connected' | 'disconnected' | 'left';
}

/** Pendiente por votar, sin ningún dato del voto emitido. */
export interface PendingVoter {
  playerId: string;
  alias: string;
  disconnected: boolean;
}

/**
 * Elegibles de la ronda que siguen en la sala. `room.players` excluye a los
 * jugadores `left` e incluye a los desconectados dentro de la gracia, igual
 * que el criterio `active` del servidor.
 */
export function activeEligibleIds(
  eligiblePlayerIds: readonly string[],
  roomPlayers: readonly RoomMemberLike[],
): string[] {
  const present = new Set(roomPlayers.map((player) => player.id));
  return eligiblePlayerIds.filter((id) => present.has(id));
}

/** Progreso de votación contando solo votos de jugadores activos. */
export function activeVoteProgress(
  votedPlayerIds: readonly string[],
  activeIds: readonly string[],
): { voted: number; total: number } {
  const active = new Set(activeIds);
  return {
    voted: votedPlayerIds.filter((id) => active.has(id)).length,
    total: activeIds.length,
  };
}

/** Ids de elegibles activos que aún no han votado, en el orden de la ronda. */
export function pendingVoterIds(
  activeIds: readonly string[],
  votedIds: readonly string[],
): string[] {
  const voted = new Set(votedIds);
  return activeIds.filter((id) => !voted.has(id));
}

/**
 * Pendientes con alias y estado de conexión para la lista pública.
 *
 * Solo consume participación (`votedPlayerIds`), alias y `connectionStatus`:
 * nunca recibe respuestas, recuentos ni a quién votó cada jugador.
 */
export function pendingVoters(
  activeIds: readonly string[],
  votedIds: readonly string[],
  roomPlayers: readonly RoomMemberState[],
): PendingVoter[] {
  const byId = new Map(roomPlayers.map((player) => [player.id, player]));
  return pendingVoterIds(activeIds, votedIds).map((playerId) => {
    const player = byId.get(playerId);
    return {
      playerId,
      alias: player?.alias ?? '?',
      disconnected: player?.connectionStatus === 'disconnected',
    };
  });
}
