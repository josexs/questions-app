import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { AdminAuthConfig } from '../config.js';
import {
  AdminAuthStore,
  hashAdminToken,
  makeAdminToken,
  normalizeUsername,
  type AdminRole,
  type AdminUserDoc,
  type PublicAdminUser,
} from '../db/admin-store.js';

export class AdminAuthError extends Error {
  code: string;
  statusCode: number;
  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface AdminSessionResult {
  token: string;
  expiresAt: string;
  user: PublicAdminUser;
}

export interface ValidatedAdminSession {
  sessionId: string;
  user: PublicAdminUser;
  expiresAt: string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

// Hash de referencia para igualar coste cuando el usuario no existe.
// Se genera de forma perezosa (no corresponde a ninguna contraseña real).

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(): string {
  return crypto.randomUUID();
}

function hashIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
}

function safeUserAgent(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const trimmed = ua.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 256);
}

export function toPublicAdminUser(user: AdminUserDoc): PublicAdminUser {
  const raw = (user as { role?: string }).role;
  const role: AdminRole = raw === 'editor' ? 'editor' : 'owner';
  return { id: user._id, username: user.username, role };
}

/** Rol efectivo (legado 'admin' = owner). */
export function effectiveRole(user: Pick<AdminUserDoc, 'role'>): AdminRole {
  const raw = (user as { role?: string }).role;
  return raw === 'editor' ? 'editor' : 'owner';
}

export class AdminAuthService {
  private loginBuckets = new Map<string, RateBucket>();
  private dummyHashPromise: Promise<string> | null = null;

  constructor(
    private store: AdminAuthStore,
    private config: AdminAuthConfig,
  ) {}

  async hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });
  }

  private getDummyHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise = this.hashPassword('dummy-password-not-used');
    }
    return this.dummyHashPromise;
  }

  async verifyPassword(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      // Hash malformado o incompatibilidad: tratar como credencial inválida.
      return false;
    }
  }

  private rateLimitKey(kind: 'ip' | 'user', value: string): string {
    return `${kind}:${value}`;
  }

  private checkAndConsumeRateLimit(key: string): void {
    const now = Date.now();
    if (this.loginBuckets.size > 5000) this.sweepRateLimits();
    const existing = this.loginBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.loginBuckets.set(key, { count: 1, resetAt: now + this.config.loginWindowMs });
      return;
    }
    if (existing.count >= this.config.loginMaxAttempts) {
      throw new AdminAuthError('RATE_LIMITED', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.', 429);
    }
    existing.count += 1;
  }

  private resetRateLimit(key: string): void {
    this.loginBuckets.delete(key);
  }

  // Limpieza oportunista para evitar crecimiento infinito en memoria.
  sweepRateLimits(): void {
    const now = Date.now();
    for (const [k, v] of this.loginBuckets) {
      if (v.resetAt <= now) this.loginBuckets.delete(k);
    }
  }

  async login(input: {
    username: string;
    password: string;
    ip?: string | null;
    userAgent?: string | null;
  }): Promise<AdminSessionResult> {
    const usernameNormalized = normalizeUsername(input.username ?? '');
    const password = input.password ?? '';
    if (!usernameNormalized || !password) {
      throw new AdminAuthError('INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.', 401);
    }

    const ip = input.ip ?? null;
    const ipKey = this.rateLimitKey('ip', ip ?? 'unknown');
    const userKey = this.rateLimitKey('user', usernameNormalized);
    this.checkAndConsumeRateLimit(ipKey);
    this.checkAndConsumeRateLimit(userKey);

    const user = await this.store.findUserByUsernameNormalized(usernameNormalized);
    const passwordOk = user
      ? await this.verifyPassword(user.passwordHash, password)
      : (await this.verifyPassword(await this.getDummyHash(), password), false);

    if (!user || !passwordOk || user.disabledAt) {
      throw new AdminAuthError('INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.', 401);
    }

    const token = makeAdminToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.sessionTtlMs).toISOString();
    const sessionId = makeId();
    await this.store.insertSession({
      _id: sessionId,
      userId: user._id,
      tokenHash: hashAdminToken(token),
      createdAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
      lastSeenAt: now.toISOString(),
      ipHash: hashIp(ip),
      userAgent: safeUserAgent(input.userAgent),
    });
    await this.store.updateUser(user._id, { lastLoginAt: now.toISOString(), updatedAt: now.toISOString() });

    // Éxito: reinicia el contador por usuario (la IP conserva señal de abuso).
    this.resetRateLimit(userKey);

    return { token, expiresAt, user: toPublicAdminUser(user) };
  }

  async validateSessionToken(token: string | undefined | null): Promise<ValidatedAdminSession | null> {
    if (!token) return null;
    const tokenHash = hashAdminToken(token);
    const session = await this.store.findSessionByTokenHash(tokenHash);
    if (!session) return null;
    if (session.revokedAt) return null;
    const expiresAtMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null;
    const user = await this.store.findUserById(session.userId);
    if (!user || user.disabledAt) return null;
    // Actualiza lastSeenAt de forma oportunista (sin bloquear la respuesta).
    void this.store.touchSession(session._id, nowIso()).catch(() => undefined);
    return { sessionId: session._id, expiresAt: session.expiresAt, user: toPublicAdminUser(user) };
  }

  async logout(token: string | undefined | null): Promise<void> {
    if (!token) return;
    const session = await this.store.findSessionByTokenHash(hashAdminToken(token));
    if (!session || session.revokedAt) return;
    await this.store.revokeSession(session._id, nowIso());
  }

  async createUser(input: { username: string; password: string; role?: AdminRole }): Promise<PublicAdminUser> {
    const username = input.username.trim();
    const usernameNormalized = normalizeUsername(username);
    if (usernameNormalized.length < 3 || usernameNormalized.length > 64) {
      throw new AdminAuthError('INVALID_USERNAME', 'El usuario debe tener entre 3 y 64 caracteres.', 400);
    }
    if (!/^[a-z0-9._-]+$/.test(usernameNormalized)) {
      throw new AdminAuthError('INVALID_USERNAME', 'El usuario solo puede contener letras, números, punto, guion y guion bajo.', 400);
    }
    if (input.password.length < 12 || input.password.length > 256) {
      throw new AdminAuthError('INVALID_PASSWORD', 'La contraseña debe tener entre 12 y 256 caracteres.', 400);
    }
    const role: AdminRole = input.role === 'editor' ? 'editor' : 'owner';
    const existing = await this.store.findUserByUsernameNormalized(usernameNormalized);
    if (existing) {
      throw new AdminAuthError('USER_EXISTS', 'El usuario ya existe.', 409);
    }
    const now = nowIso();
    const user: AdminUserDoc = {
      _id: makeId(),
      username,
      usernameNormalized,
      passwordHash: await this.hashPassword(input.password),
      role,
      createdAt: now,
      updatedAt: now,
      disabledAt: null,
      lastLoginAt: null,
    };
    await this.store.insertUser(user);
    return toPublicAdminUser(user);
  }

  async listUsers(): Promise<Array<PublicAdminUser & { disabledAt: string | null; lastLoginAt: string | null; createdAt: string }>> {
    const docs = await this.store.listUsers();
    return docs.map((u) => ({ ...toPublicAdminUser(u), disabledAt: u.disabledAt, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt }));
  }

  /** Cambia el rol. Solo owner (comprobado en la ruta). Nunca deja cero owners activos. */
  async setUserRole(id: string, role: AdminRole): Promise<PublicAdminUser> {
    if (role !== 'owner' && role !== 'editor') {
      throw new AdminAuthError('INVALID_ROLE', 'Rol inválido (owner o editor).', 400);
    }
    const user = await this.store.findUserById(id);
    if (!user) throw new AdminAuthError('NOT_FOUND', 'Usuario no encontrado.', 404);
    if (effectiveRole(user) === role) return toPublicAdminUser(user);
    if (role !== 'owner') {
      const remaining = await this.store.countActiveOwnersIncludingLegacy(id);
      if (remaining < 1) {
        throw new AdminAuthError('LAST_OWNER', 'No se puede degradar al último propietario activo.', 400);
      }
    }
    await this.store.updateUser(id, { role, updatedAt: nowIso() });
    const updated = await this.store.findUserById(id);
    return toPublicAdminUser(updated!);
  }

  /** Deshabilita o rehabilita. Deshabilitar revoca sesiones y bloquea login. */
  async setUserDisabled(id: string, disabled: boolean, opts?: { selfId?: string }): Promise<PublicAdminUser> {
    const user = await this.store.findUserById(id);
    if (!user) throw new AdminAuthError('NOT_FOUND', 'Usuario no encontrado.', 404);
    if (disabled && opts?.selfId === id) {
      throw new AdminAuthError('SELF_DISABLE', 'No puedes deshabilitar tu propia cuenta.', 400);
    }
    if (disabled && effectiveRole(user) !== 'editor') {
      const remaining = await this.store.countActiveOwnersIncludingLegacy(id);
      if (remaining < 1) {
        throw new AdminAuthError('LAST_OWNER', 'No se puede deshabilitar al último propietario activo.', 400);
      }
    }
    const now = nowIso();
    await this.store.updateUser(id, { disabledAt: disabled ? now : null, updatedAt: now });
    if (disabled) await this.store.revokeSessionsByUserId(id, now);
    const updated = await this.store.findUserById(id);
    return toPublicAdminUser(updated!);
  }

  async revokeUserSessions(id: string): Promise<number> {
    const user = await this.store.findUserById(id);
    if (!user) throw new AdminAuthError('NOT_FOUND', 'Usuario no encontrado.', 404);
    return this.store.revokeSessionsByUserId(id, nowIso());
  }

  /** Cada admin cambia su propia contraseña (nunca se devuelve ni se registra). */
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.store.findUserById(userId);
    if (!user) throw new AdminAuthError('NOT_FOUND', 'Usuario no encontrado.', 404);
    if (newPassword.length < 12 || newPassword.length > 256) {
      throw new AdminAuthError('INVALID_PASSWORD', 'La nueva contraseña debe tener entre 12 y 256 caracteres.', 400);
    }
    const ok = await this.verifyPassword(user.passwordHash, currentPassword);
    if (!ok) throw new AdminAuthError('INVALID_CREDENTIALS', 'La contraseña actual no es correcta.', 401);
    await this.store.updateUser(userId, { passwordHash: await this.hashPassword(newPassword), updatedAt: nowIso() });
    // Las demás sesiones se revocan por seguridad; la actual se mantiene (se re-emite en la ruta).
    const sessions = await this.store.findUserById(userId);
    void sessions;
  }
}
