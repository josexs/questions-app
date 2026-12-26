import Fastify from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ServerConfig } from './config.js';
import { connectMongo, type MongoConnection } from './db/mongo.js';
import { MongoGameStore, MongoStudioStore, MongoRatingsStore } from './db/store.js';
import { MongoMetricsSettingsStore } from './db/metrics-settings-store.js';
import { AdminAuthStore } from './db/admin-store.js';
import { healthRoutes } from './routes/health.js';
import { roomPreviewRoutes } from './routes/room-preview.js';
import { adminRoutes } from './routes/admin.js';
import { adminAuthRoutes } from './routes/admin-auth.js';
import { adminUsersRoutes } from './routes/admin-users.js';
import { StudioService } from './services/studio-service.js';
import { RatingsService } from './services/ratings-service.js';
import { wsPlugin } from './ws/ws-plugin.js';
import { RoomService } from './services/room-service.js';
import { MatchService } from './services/match-service.js';
import { RoomHub } from './ws/room-hub.js';
import { AdminAuthService } from './services/admin-auth-service.js';
import { RoomDiagnostics } from './services/room-diagnostics.js';
import { sweepExpiredSessions } from './services/expiry-sweep.js';
import { purgeRoomNow, runRetentionSweep } from './services/retention-sweep.js';
import { KeyedMutex } from './services/mutex.js';

function resolveContentPacksDir(): string {
  // apps/server/src|dist -> repo root -> packages/content/packs
  // Solo lo usa el seed de apoyo a tests (BDs aisladas). El motor de
  // partidas y el arranque de producción ya no los leen: su única
  // fuente es MongoDB (ver setPublishedCards).
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'packages', 'content', 'packs');
}

export async function buildApp(config: ServerConfig) {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.adminAuth.trustProxy,
  });

  // Única base de datos: MongoDB (Atlas). Sin URI válida no se arranca.
  const mongo: MongoConnection = await connectMongo(config.mongodbUri, config.mongodbDb);
  const gameStore = new MongoGameStore(mongo.db);
  const studioStore = new MongoStudioStore(mongo.db);
  const metricsSettingsStore = new MongoMetricsSettingsStore(mongo.db);
  const diagnostics = new RoomDiagnostics(app.log, config.appVersion);
  // Un único lock por sala para todos los servicios y el barrido de retención.
  const roomLocks = new KeyedMutex();
  const roomService = new RoomService(gameStore, config.reconnectGraceMs, diagnostics, roomLocks);

  // Startup reconciliation: clean up expired/disconnected sessions from previous runs.
  const reconciled = await roomService.reconcileOnStartup();
  if (reconciled.length > 0) {
    app.log.info({ count: reconciled.length }, 'reconciled expired sessions on startup');
  }

  const roomHub = new RoomHub(roomService, config.reconnectGraceMs, diagnostics);

  // Valoraciones editoriales: índices de las colecciones nuevas (idempotente).
  const ratingsStore = new MongoRatingsStore(mongo.db);
  const ratingsService = new RatingsService(gameStore, ratingsStore, roomLocks);
  try {
    await ratingsStore.ensureRatingIndexes();
  } catch (err) {
    app.log.error({ err }, 'rating indexes could not be ensured');
  }
  roomHub.setRatingsService(ratingsService);

  // Server-authoritative match loop. Decks come exclusively from MongoDB
  // published cards (Content Studio); no JSON fallback at runtime.
  const matchService = new MatchService(gameStore, [], { diagnostics, locks: roomLocks });
  roomHub.setMatchService(matchService);
  matchService.onChange = (roomCode: string) => { void roomHub.broadcastMatch(roomCode); };

  // Resume in-progress matches after a restart (deadlines re-armed from stored state).
  try {
    const resumed = await matchService.resumeAll();
    if (resumed.length > 0) app.log.info({ count: resumed.length }, 'resumed in-progress matches');
    for (const code of resumed) void roomHub.broadcastMatch(code);
  } catch (err) {
    app.log.error({ err }, 'match resume failed');
  }

  const sweepTimer = setInterval(() => {
    void (async () => {
      try {
        await sweepExpiredSessions({ roomService, roomHub });
      } catch (err) {
        app.log.error({ err }, 'expiry sweep failed');
      }
    })();
  }, config.expirySweepMs);
  // Do not keep the Node process alive only because of the sweeper.
  sweepTimer.unref?.();

  // Retención: desactivada por defecto (RETENTION_SWEEP_MS=0) y fail-closed.
  if (config.retention.sweepMs > 0) {
    const retentionPolicy = {
      waitingExpireMs: config.retention.waitingExpireMs,
      expiredPurgeMs: config.retention.expiredPurgeMs,
      finishedPurgeMs: config.retention.finishedPurgeMs,
      matchHistoryRetentionMs: config.retention.matchHistoryRetentionMs,
      reconnectGraceMs: config.reconnectGraceMs,
    };
    if (config.retention.notes.length > 0) {
      app.log.warn({ notes: config.retention.notes }, 'retention sweep constrained');
    }
    let retentionRunning = false;
    const retentionTimer = setInterval(() => {
      if (retentionRunning) return;
      retentionRunning = true;
      void runRetentionSweep({
        store: gameStore,
        locks: roomLocks,
        dryRun: config.retention.dryRun,
        policy: retentionPolicy,
      })
        .then((result) => app.log.info({ retention: result }, 'retention sweep'))
        .catch((err) => app.log.error({ err }, 'retention sweep failed'))
        .finally(() => { retentionRunning = false; });
    }, config.retention.sweepMs);
    retentionTimer.unref?.();
    app.addHook('onClose', async () => { clearInterval(retentionTimer); });
  } else if (config.retention.notes.length > 0) {
    app.log.error({ reasons: config.retention.notes }, 'retention sweep disabled');
  }

  await app.register(cors, {
    origin: config.allowedOrigins,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(wsPlugin(roomHub, {
    maxPayloadBytes: config.wsMaxPayloadBytes,
    heartbeatMs: config.wsHeartbeatMs,
    allowedOrigins: config.allowedOrigins,
    allowNoOrigin: config.allowNoOrigin,
  }));
  await app.register(healthRoutes(mongo, config.appVersion));
  await app.register(roomPreviewRoutes(gameStore));

  // Content Studio: biblioteca editorial + propuestas.
  // Sin file-seed en producción: MongoDB es la única fuente editorial.
  // Los base-*.json son formato portable legado y nunca se leen en arranque:
  // una base vacía permanece vacía y el contenido nuevo nace exclusivamente
  // en Content Studio (crear borrador → aprobar → publicar).
  const studioService = new StudioService(studioStore, resolveContentPacksDir());
  // Única fuente del motor: publicadas de MongoDB. Sin fallback a JSON.
  // Paginado como en admin reload: listCards topa en 200/500 por página y
  // la biblioteca puede crecer por encima.
  try {
    const all: Array<{
      id: string; kind: string; mode: string; text: string; response_format: string | null;
      answers?: Array<{ id: string; text: string }>; allow_free_text?: boolean | null; is_unit?: boolean;
    }> = [];
    let offset = 0;
    for (;;) {
      const page = await studioService.listCards({ status: 'published', limit: 200, offset });
      all.push(...page.cards);
      offset += page.cards.length;
      if (offset >= page.total || page.cards.length === 0) break;
    }
    matchService.setPublishedCards(all);
    app.log.info({ count: all.length }, 'match decks loaded from published studio cards');
  } catch (err) {
    app.log.error({ err }, 'match decks could not load published cards; games cannot start until publish');
  }
  const adminAuthStore = new AdminAuthStore(mongo.db);
  const adminAuthService = new AdminAuthService(adminAuthStore, config.adminAuth);

  await app.register(adminAuthRoutes({
    authService: adminAuthService,
    allowedOrigins: config.allowedOrigins,
    config: config.adminAuth,
  }));
  await app.register(adminUsersRoutes({
    authService: adminAuthService,
    cookieName: config.adminAuth.cookieName,
    allowedOrigins: config.allowedOrigins,
  }));
  await app.register(adminRoutes({
    studio: studioService,
    ratings: ratingsService,
    studioStore,
    matchService,
    mongoDb: mongo.db,
    metricsSettings: metricsSettingsStore,
    purgeRoom: (input) =>
      purgeRoomNow({
        store: gameStore,
        locks: roomLocks,
        code: input.code,
        allowInProgress: input.allowInProgress === true,
      }),
    authService: adminAuthService,
    allowedOrigins: config.allowedOrigins,
    adminAuthConfig: config.adminAuth,
  }));

  app.addHook('onClose', async () => {
    clearInterval(sweepTimer);
    roomHub.close();
    matchService.close();
    await mongo.close();
  });

  return { app, mongo, gameStore, studioStore, roomService, roomHub, matchService, studioService, ratingsStore, ratingsService, metricsSettingsStore, adminAuthStore, adminAuthService };
}
