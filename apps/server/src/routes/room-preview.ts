import { normalizeRoomCode } from '@party/domain';
import type { GameStore } from '../db/store.js';
import type { FastifyPluginAsync } from 'fastify';

export const roomPreviewRoutes = (store: GameStore): FastifyPluginAsync => async (app) => {
  // Preview mínimo para la entrada por invitación: solo expone el modo.
  // No devuelve jugadores, estado interno, host, config completa ni nada más.
  app.get<{ Params: { code: string } }>('/rooms/:code/preview', async (req, reply) => {
    const code = normalizeRoomCode(req.params.code);
    const room = await store.findRoomByCode(code);
    if (!room) return reply.status(404).send({ error: 'La sala no existe.', code: 'ROOM_NOT_FOUND' });
    return { mode: room.config.mode };
  });
};
