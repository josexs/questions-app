import path from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  logLevel: string;
  databasePath: string;
  reconnectGraceMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${env.PORT ?? ''}`);
  }
  const reconnectGraceMs = Number(env.RECONNECT_GRACE_MS ?? 120_000);
  if (!Number.isInteger(reconnectGraceMs) || reconnectGraceMs < 5_000) {
    throw new Error('Invalid RECONNECT_GRACE_MS');
  }

  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    logLevel: env.LOG_LEVEL ?? 'info',
    databasePath: path.resolve(env.DATABASE_PATH ?? './data/party-game.db'),
    reconnectGraceMs,
  };
}
