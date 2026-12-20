import type { RoomHub } from '../ws/room-hub.js';
import type { RoomService } from './room-service.js';

/**
 * Barrido de sesiones expiradas: expira, actualiza sala y hace tick de la
 * partida (vía RoomHub) para que la votación pueda cerrar sin esperar al
 * deadline. Extraído para poder probarlo sin depender del intervalo real.
 */
export async function sweepExpiredSessions(deps: {
  roomService: Pick<RoomService, 'reconcileExpiredSessions'>;
  roomHub: Pick<RoomHub, 'handleExpiredSession'>;
}): Promise<number> {
  const expired = await deps.roomService.reconcileExpiredSessions();
  for (const item of expired) {
    await deps.roomHub.handleExpiredSession(item, 'expiry_sweep');
  }
  return expired.length;
}
