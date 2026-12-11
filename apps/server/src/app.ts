import Fastify from 'fastify';
import cors from '@fastify/cors';
import type { ServerConfig } from './config.js';
import { openDatabase } from './db/sqlite.js';
import { healthRoutes } from './routes/health.js';
import { wsPlugin } from './ws/ws-plugin.js';
import { RoomService } from './services/room-service.js';
import { RoomHub } from './ws/room-hub.js';

export async function buildApp(config: ServerConfig) {
  const app = Fastify({
    logger: { level: config.logLevel },
  });

  const sqlite = openDatabase(config.databasePath);
  const roomService = new RoomService(sqlite.db, config.reconnectGraceMs);

  // Startup reconciliation: clean up expired/disconnected sessions from previous runs.
  const reconciled = roomService.reconcileOnStartup();
  if (reconciled.length > 0) {
    app.log.info({ count: reconciled.length }, 'reconciled expired sessions on startup');
  }

  const roomHub = new RoomHub(roomService, config.reconnectGraceMs);

  const sweepTimer = setInterval(() => {
    try {
      const expired = roomService.reconcileExpiredSessions();
      for (const item of expired) {
        // No live socket is guaranteed to be in the room after restart; broadcast is best-effort.
        roomHub.broadcastRoomEvent(item.roomCode, item.room, item.playerId);
      }
    } catch (err) {
      app.log.error({ err }, 'expiry sweep failed');
    }
  }, config.expirySweepMs);
  // Do not keep the Node process alive only because of the sweeper.
  sweepTimer.unref?.();

  await app.register(cors, { origin: true });
  await app.register(wsPlugin(roomHub, {
    maxPayloadBytes: config.wsMaxPayloadBytes,
    allowedOrigins: config.allowedOrigins,
    allowNoOrigin: config.allowNoOrigin,
  }));
  await app.register(healthRoutes(sqlite));

  app.addHook('onClose', async () => {
    clearInterval(sweepTimer);
    roomHub.close();
    sqlite.close();
  });

  return { app, sqlite, roomService, roomHub };
}
