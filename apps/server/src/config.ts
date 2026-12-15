export interface ServerConfig {
  host: string;
  port: number;
  logLevel: string;
  reconnectGraceMs: number;
  expirySweepMs: number;
  wsMaxPayloadBytes: number;
  allowedOrigins: string[];
  allowNoOrigin: boolean;
  /** Token del Content Studio. Vacío = área /admin deshabilitada (503). */
  adminToken: string;
  /** URI de MongoDB Atlas (obligatoria; sin valor por defecto a propósito). */
  mongodbUri: string;
  /** Base de datos MongoDB (por defecto 'party'; inofensiva sin URI). */
  mongodbDb: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 3002);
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

  const adminToken = env.ADMIN_TOKEN ?? '';
  const mongodbUri = env.MONGODB_URI ?? '';
  if (!mongodbUri) {
    throw new Error('Missing required MONGODB_URI (p. ej. mongodb+srv://usuario:***@cluster.mongodb.net). Sin base de datos no se arranca.');
  }
  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    logLevel: env.LOG_LEVEL ?? 'info',
    reconnectGraceMs,
    expirySweepMs,
    wsMaxPayloadBytes,
    allowedOrigins,
    allowNoOrigin,
    adminToken,
    mongodbUri,
    mongodbDb: env.MONGODB_DB ?? 'party',
  };
}
