import type { FastifyPluginAsync } from 'fastify';
import type { MongoConnection } from '../db/mongo.js';

export const healthRoutes = (mongo: MongoConnection, version = 'dev'): FastifyPluginAsync => async (app) => {
  app.get('/health', async () => {
    const ok = await mongo.ping();
    return {
      status: ok ? 'ok' : 'degraded',
      service: 'party-server',
      version,
      timestamp: new Date().toISOString(),
      checks: {
        db: ok ? 'ok' : 'error',
        mongo: await mongo.db.command({ buildInfo: 1 }).then(
          (info) => ({ version: (info as { version?: string }).version ?? 'unknown' }),
          () => ({ version: 'unreachable' as const }),
        ),
      },
    };
  });
};
