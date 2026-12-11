import path from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  logLevel: string;
  databasePath: string;
  reconnectGraceMs: number;
  expirySweepMs: number;
  wsMaxPayloadBytes: number;
  allowedOrigins: string[];
  allowNoOrigin: boolean;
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
  const expirySweepMs = Number(env.EXPIRY_SWEEP_MS ?? 30_000);
  if (!Number.isInteger(expirySweepMs) || expirySweepMs < 1_000) {
    throw new Error('Invalid EXPIRY_SWEEP_MS');
  }
  const wsMaxPayloadBytes = Number(env.WS_MAX_PAYLOAD_BYTES ?? 16_384);
  if (!Number.isInteger(wsMaxPayloadBytes) || wsMaxPayloadBytes < 1_024) {
    throw new Error('Invalid WS_MAX_PAYLOAD_BYTES');
  }
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedOrigins.includes('*')) {
    throw new Error('Invalid ALLOWED_ORIGINS: wildcard "*" is not allowed; configure explicit origins');
  }
  const allowNoOrigin = (env.ALLOW_NO_ORIGIN ?? 'true').toLowerCase() !== 'false';

  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    logLevel: env.LOG_LEVEL ?? 'info',
    databasePath: path.resolve(env.DATABASE_PATH ?? './data/party-game.db'),
    reconnectGraceMs,
    expirySweepMs,
    wsMaxPayloadBytes,
    allowedOrigins,
    allowNoOrigin,
  };
}
