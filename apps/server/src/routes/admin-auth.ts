import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminAuthConfig } from '../config.js';
import { AdminAuthError, AdminAuthService } from '../services/admin-auth-service.js';

interface AdminAuthRoutesDeps {
  authService: AdminAuthService;
  allowedOrigins: string[];
  config: AdminAuthConfig;
}

const LoginBodySchema = z.object({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
});

export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return false;
  return allowedOrigins.includes(origin);
}

export function assertTrustedOrigin(req: FastifyRequest, allowedOrigins: string[]): void {
  const origin = req.headers.origin;
  if (!isOriginAllowed(origin, allowedOrigins)) {
    throw new AdminAuthError('INVALID_ORIGIN', 'Origen no permitido.', 403);
  }
}

function cookieOptions(config: AdminAuthConfig) {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
  } as const;
}

export function setAdminSessionCookie(reply: FastifyReply, config: AdminAuthConfig, token: string, expiresAt: string): void {
  reply.setCookie(config.cookieName, token, {
    ...cookieOptions(config),
    expires: new Date(expiresAt),
  });
}

export function clearAdminSessionCookie(reply: FastifyReply, config: AdminAuthConfig): void {
  reply.clearCookie(config.cookieName, cookieOptions(config));
}

function getTokenFromRequest(req: FastifyRequest, config: AdminAuthConfig): string | undefined {
  const cookies = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies;
  return cookies?.[config.cookieName];
}

export const adminAuthRoutes = (deps: AdminAuthRoutesDeps): FastifyPluginAsync => async (app) => {
  app.post('/admin/auth/login', async (req, reply) => {
    assertTrustedOrigin(req, deps.allowedOrigins);
    const body = LoginBodySchema.parse((req as { body: unknown }).body);
    const ip = req.ip || null;
    const ua = req.headers['user-agent'] ?? null;
    const result = await deps.authService.login({
      username: body.username,
      password: body.password,
      ip,
      userAgent: typeof ua === 'string' ? ua : null,
    });
    setAdminSessionCookie(reply, deps.config, result.token, result.expiresAt);
    reply.code(200);
    return { ok: true, user: result.user, expiresAt: result.expiresAt };
  });

  app.post('/admin/auth/logout', async (req, reply) => {
    assertTrustedOrigin(req, deps.allowedOrigins);
    const token = getTokenFromRequest(req, deps.config);
    await deps.authService.logout(token);
    clearAdminSessionCookie(reply, deps.config);
    reply.code(200);
    return { ok: true };
  });

  app.get('/admin/auth/me', async (req, reply) => {
    const token = getTokenFromRequest(req, deps.config);
    const session = await deps.authService.validateSessionToken(token);
    if (!session) {
      clearAdminSessionCookie(reply, deps.config);
      reply.code(401);
      return { error: 'No autenticado.', code: 'UNAUTHENTICATED' };
    }
    return { user: session.user, expiresAt: session.expiresAt };
  });

  app.post('/admin/auth/change-password', async (req, reply) => {
    assertTrustedOrigin(req, deps.allowedOrigins);
    const token = getTokenFromRequest(req, deps.config);
    const session = await deps.authService.validateSessionToken(token);
    if (!session) {
      clearAdminSessionCookie(reply, deps.config);
      reply.code(401);
      return { error: 'No autenticado.', code: 'UNAUTHENTICATED' };
    }
    const body = z.object({
      currentPassword: z.string().min(1).max(256),
      newPassword: z.string().min(12).max(256),
    }).parse((req as { body: unknown }).body);
    await deps.authService.changePassword(session.user.id, body.currentPassword, body.newPassword);
    reply.code(200);
    return { ok: true };
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      reply.code(400).send({ error: 'Datos inválidos.', code: 'INVALID_INPUT' });
      return;
    }
    if (err instanceof AdminAuthError) {
      reply.code(err.statusCode).send({ error: err.message, code: err.code });
      return;
    }
    const status = typeof (err as { statusCode?: number }).statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : 500;
    reply.code(status).send({ error: status >= 500 ? 'Error interno.' : ((err as Error).message ?? 'Error'), code: 'INTERNAL' });
  });
};
