import { MIN_RECONNECT_GRACE_MS } from './services/retention.js';

export interface AdminAuthConfig {
  /** Nombre de la cookie de sesión admin. */
  cookieName: string;
  /** Secure en la cookie (true en producción/HTTPS). */
  cookieSecure: boolean;
  /** SameSite: 'lax' en local same-origin, 'none' para cross-site Vercel->Render. */
  cookieSameSite: 'lax' | 'none';
  /** TTL de sesión admin en ms. */
  sessionTtlMs: number;
  /** Máx. intentos fallidos por ventana (por IP y por usuario). */
  loginMaxAttempts: number;
  /** Ventana de rate limit de login en ms. */
  loginWindowMs: number;
  /** Confía en X-Forwarded-* (Render/proxy TLS). */
  trustProxy: boolean;
}

/** Política de retención más la operación del barrido. */
export interface RetentionConfig {
  sweepMs: number;
  dryRun: boolean;
  singleInstance: boolean;
  waitingExpireMs: number;
  expiredPurgeMs: number;
  finishedPurgeMs: number;
  matchHistoryRetentionMs: number;
  /** Avisos y motivos de desactivación (fail-closed). */
  notes: string[];
}

/** Mínimos no reducibles de la política aprobada. */
export const RETENTION_MINIMUMS = {
  waitingExpireMs: 24 * 60 * 60 * 1000,
  expiredPurgeMs: 7 * 24 * 60 * 60 * 1000,
  finishedPurgeMs: 7 * 24 * 60 * 60 * 1000,
  matchHistoryRetentionMs: 90 * 24 * 60 * 60 * 1000,
} as const;

function parseBoolSafe(env: NodeJS.ProcessEnv, key: string, fallback: boolean, errors: string[]): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = raw.toLowerCase().trim();
  if (value === 'true' || value === '1' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'no') return false;
  errors.push(`Invalid ${key}`);
  return fallback;
}

/**
 * Configuración de retención.
 *
 * En producción (`NODE_ENV=production`) la limpieza corre a diario y borra de
 * verdad sin necesidad de variables en el dashboard: es el comportamiento
 * esperado del producto. En desarrollo y tests sigue apagada. Las variables
 * siguen existiendo como override y como interruptor de emergencia.
 * Fail-closed: con cualquier valor inválido `sweepMs` queda en 0.
 */
export function loadRetentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  const errors: string[] = [];
  const notes: string[] = [];
  const isProduction = (env.NODE_ENV ?? '').toLowerCase() === 'production';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const numeric = (key: string, fallback: number, minimum?: number): number => {
    const raw = env[key];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      errors.push(`Invalid ${key}`);
      return fallback;
    }
    // Un umbral de retención nunca puede bajar del mínimo aprobado; 0 no
    // desactiva ni reduce el umbral (distinto de RETENTION_SWEEP_MS=0, que
    // desactiva el scheduler).
    if (minimum !== undefined && value < minimum) {
      errors.push(`${key} must be >= ${minimum} ms`);
    }
    return value;
  };
  const sweepMs = numeric('RETENTION_SWEEP_MS', isProduction ? DAY_MS : 0);
  const waitingExpireMs = numeric('RETENTION_WAITING_EXPIRE_MS', RETENTION_MINIMUMS.waitingExpireMs, RETENTION_MINIMUMS.waitingExpireMs);
  const expiredPurgeMs = numeric('RETENTION_EXPIRED_PURGE_MS', RETENTION_MINIMUMS.expiredPurgeMs, RETENTION_MINIMUMS.expiredPurgeMs);
  const finishedPurgeMs = numeric('RETENTION_FINISHED_PURGE_MS', RETENTION_MINIMUMS.finishedPurgeMs, RETENTION_MINIMUMS.finishedPurgeMs);
  const matchHistoryRetentionMs = numeric('RETENTION_MATCH_HISTORY_MS', RETENTION_MINIMUMS.matchHistoryRetentionMs, RETENTION_MINIMUMS.matchHistoryRetentionMs);
  const dryRun = parseBoolSafe(env, 'RETENTION_DRY_RUN', !isProduction, errors);
  const singleInstance = parseBoolSafe(env, 'RETENTION_SINGLE_INSTANCE', isProduction, errors);
  let effectiveDryRun = dryRun;
  if (sweepMs > 0 && !dryRun && !singleInstance) {
    // Sin declaración de instancia única no se permite una purga real:
    // el barrido sigue, pero en dry-run.
    effectiveDryRun = true;
    notes.push('RETENTION_DRY_RUN=false requires RETENTION_SINGLE_INSTANCE=true');
  }
  return {
    sweepMs: errors.length > 0 ? 0 : sweepMs,
    dryRun: effectiveDryRun,
    singleInstance,
    waitingExpireMs,
    expiredPurgeMs,
    finishedPurgeMs,
    matchHistoryRetentionMs,
    notes: [...errors, ...notes],
  };
}

export interface ServerConfig {
  host: string;
  port: number;
  logLevel: string;
  reconnectGraceMs: number;
  expirySweepMs: number;
  wsMaxPayloadBytes: number;
  /** Intervalo del heartbeat ping/pong del WebSocket (0 lo desactiva). */
  wsHeartbeatMs: number;
  /** Versión/commit desplegado, solo para diagnóstico. */
  appVersion: string;
  allowedOrigins: string[];
  allowNoOrigin: boolean;
  /** Token del Content Studio (legado, transición). Vacío = deshabilitado para auth por token. */
  adminToken: string;
  /** URI de MongoDB Atlas (obligatoria; sin valor por defecto a propósito). */
  mongodbUri: string;
  /** Base de datos MongoDB (por defecto 'party'; inofensiva sin URI). */
  mongodbDb: string;
  adminAuth: AdminAuthConfig;
  retention: RetentionConfig;
}

function parseBool(env: NodeJS.ProcessEnv, key: string, defaultValue: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return defaultValue;
  const v = raw.toLowerCase().trim();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw new Error(`Invalid ${key}`);
}

function parseSameSite(raw: string | undefined): 'lax' | 'none' {
  const v = (raw ?? 'lax').toLowerCase().trim();
  if (v === 'lax' || v === 'none') return v;
  throw new Error('Invalid ADMIN_COOKIE_SAMESITE (use "lax" or "none")');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 3002);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${env.PORT ?? ''}`);
  }
  const reconnectGraceMs = Number(env.RECONNECT_GRACE_MS ?? MIN_RECONNECT_GRACE_MS);
  if (!Number.isInteger(reconnectGraceMs) || reconnectGraceMs < MIN_RECONNECT_GRACE_MS) {
    // La privacidad declara 2 minutos de ventana de reconexión: no se permite
    // configurar menos (antes el mínimo era 5 s).
    throw new Error(`Invalid RECONNECT_GRACE_MS: minimum ${MIN_RECONNECT_GRACE_MS}`);
  }
  const expirySweepMs = Number(env.EXPIRY_SWEEP_MS ?? 30_000);
  if (!Number.isInteger(expirySweepMs) || expirySweepMs < 1_000) {
    throw new Error('Invalid EXPIRY_SWEEP_MS');
  }
  const wsMaxPayloadBytes = Number(env.WS_MAX_PAYLOAD_BYTES ?? 16_384);
  if (!Number.isInteger(wsMaxPayloadBytes) || wsMaxPayloadBytes < 1_024) {
    throw new Error('Invalid WS_MAX_PAYLOAD_BYTES');
  }
  const wsHeartbeatMs = Number(env.WS_HEARTBEAT_MS ?? 30_000);
  if (!Number.isInteger(wsHeartbeatMs) || (wsHeartbeatMs !== 0 && wsHeartbeatMs < 5_000)) {
    throw new Error('Invalid WS_HEARTBEAT_MS (0 to disable or >= 5000)');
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

  const nodeEnv = (env.NODE_ENV ?? '').toLowerCase();
  const cookieSecure = parseBool(env, 'ADMIN_COOKIE_SECURE', nodeEnv === 'production');
  const cookieSameSite = parseSameSite(env.ADMIN_COOKIE_SAMESITE);
  if (cookieSameSite === 'none' && !cookieSecure) {
    throw new Error('ADMIN_COOKIE_SAMESITE=none requires ADMIN_COOKIE_SECURE=true');
  }
  const sessionTtlMs = Number(env.ADMIN_SESSION_TTL_MS ?? 12 * 60 * 60 * 1000);
  if (!Number.isInteger(sessionTtlMs) || sessionTtlMs < 60_000 || sessionTtlMs > 30 * 24 * 60 * 60 * 1000) {
    throw new Error('Invalid ADMIN_SESSION_TTL_MS');
  }
  const loginMaxAttempts = Number(env.ADMIN_LOGIN_MAX_ATTEMPTS ?? 10);
  if (!Number.isInteger(loginMaxAttempts) || loginMaxAttempts < 3 || loginMaxAttempts > 100) {
    throw new Error('Invalid ADMIN_LOGIN_MAX_ATTEMPTS');
  }
  const loginWindowMs = Number(env.ADMIN_LOGIN_WINDOW_MS ?? 15 * 60 * 1000);
  if (!Number.isInteger(loginWindowMs) || loginWindowMs < 60_000 || loginWindowMs > 24 * 60 * 60 * 1000) {
    throw new Error('Invalid ADMIN_LOGIN_WINDOW_MS');
  }
  const trustProxy = parseBool(env, 'TRUST_PROXY', nodeEnv === 'production');

  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    logLevel: env.LOG_LEVEL ?? 'info',
    reconnectGraceMs,
    expirySweepMs,
    wsMaxPayloadBytes,
    wsHeartbeatMs,
    appVersion: env.APP_VERSION ?? env.npm_package_version ?? 'dev',
    allowedOrigins,
    allowNoOrigin,
    adminToken,
    mongodbUri,
    mongodbDb: env.MONGODB_DB ?? 'party',
    adminAuth: {
      cookieName: env.ADMIN_COOKIE_NAME?.trim() || 'qm_admin',
      cookieSecure,
      cookieSameSite,
      sessionTtlMs,
      loginMaxAttempts,
      loginWindowMs,
      trustProxy,
    },
    retention: loadRetentionConfig(env),
  };
}
