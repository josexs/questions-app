import type { FastifyPluginAsync } from 'fastify';
import { getJournalMode, isDatabaseHealthy } from '../db/sqlite.js';
import type { SqliteDatabase } from '../db/sqlite.js';

export const healthRoutes = (sqlite: SqliteDatabase): FastifyPluginAsync => async (app) => {
  app.get('/health', async () => {
    const dbOk = isDatabaseHealthy(sqlite.db);
    const journalMode = getJournalMode(sqlite.db);
    return {
      status: dbOk ? 'ok' : 'degraded',
      service: 'party-server',
      timestamp: new Date().toISOString(),
      checks: {
        db: dbOk ? 'ok' : 'error',
        sqlite: {
          journalMode,
        },
      },
    };
  });
};
