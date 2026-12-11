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
  const roomHub = new RoomHub(roomService, config.reconnectGraceMs);

  await app.register(cors, { origin: true });
  await app.register(wsPlugin(roomHub));
  await app.register(healthRoutes(sqlite));

  app.addHook('onClose', async () => {
    roomHub.close();
    sqlite.close();
  });

  return { app, sqlite, roomService, roomHub };
}
