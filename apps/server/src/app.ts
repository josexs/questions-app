import Fastify from 'fastify';
import cors from '@fastify/cors';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ServerConfig } from './config.js';
import { openDatabase } from './db/sqlite.js';
import { healthRoutes } from './routes/health.js';
import { wsPlugin } from './ws/ws-plugin.js';
import { RoomService } from './services/room-service.js';
import { MatchService } from './services/match-service.js';
import { RoomHub } from './ws/room-hub.js';

function resolveContentPacksDir(): string {
  // apps/server/src|dist -> repo root -> packages/content/packs
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'packages', 'content', 'packs');
}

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

  // Server-authoritative match loop (content packs validated at startup).
  const matchService = new MatchService(sqlite.db, MatchService.loadPacksFromDir(resolveContentPacksDir()));
  roomHub.setMatchService(matchService);
  matchService.onChange = (roomCode: string) => roomHub.broadcastMatch(roomCode);

  // Resume in-progress matches after a restart (deadlines re-armed from stored state).
  try {
    const resumed = matchService.resumeAll();
    if (resumed.length > 0) app.log.info({ count: resumed.length }, 'resumed in-progress matches');
    for (const code of resumed) roomHub.broadcastMatch(code);
  } catch (err) {
    app.log.error({ err }, 'match resume failed');
  }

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
    matchService.close();
    sqlite.close();
  });

  return { app, sqlite, roomService, roomHub, matchService };
}
