import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { StudioServiceError } from '../services/studio-service.js';
import { AdminAuthError, AdminAuthService } from '../services/admin-auth-service.js';

interface AdminUsersDeps {
  authService: AdminAuthService;
  cookieName: string;
  allowedOrigins: string[];
}

function statusCode(err: unknown): number {
  if (err instanceof z.ZodError) return 400;
  if (err instanceof AdminAuthError) return err.statusCode;
  if (err instanceof StudioServiceError) return err.code === 'FORBIDDEN' ? 403 : 400;
  return 500;
}

function assertTrustedOrigin(req: FastifyRequest, allowedOrigins: string[]): void {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) {
    throw new AdminAuthError('INVALID_ORIGIN', 'Origen no permitido.', 403);
  }
}

async function requireOwnerSession(req: FastifyRequest, deps: AdminUsersDeps): Promise<{ id: string }> {
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    assertTrustedOrigin(req, deps.allowedOrigins);
  }
  const token = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies?.[deps.cookieName];
  const session = await deps.authService.validateSessionToken(token);
  if (!session) {
    throw new AdminAuthError('UNAUTHENTICATED', 'No autenticado.', 401);
  }
  if (session.user.role !== 'owner') {
    throw new AdminAuthError('FORBIDDEN', 'Solo el propietario puede gestionar administradores.', 403);
  }
  return { id: session.user.id };
}

export const adminUsersRoutes = (deps: AdminUsersDeps): FastifyPluginAsync => async (app) => {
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
      : statusCode(err);
    reply.code(status).send({ error: (err as Error).message ?? 'Error', code: (err as { code?: string }).code ?? 'INTERNAL' });
  });

  // Lista (solo owner). Nunca incluye hashes ni tokens.
  app.get('/admin/users', async (req) => {
    await requireOwnerSession(req, deps);
    return { users: await deps.authService.listUsers() };
  });

  // Alta segura: el owner crea la cuenta con contraseña temporal.
  // El nuevo admin la cambia con POST /admin/auth/change-password.
  app.post('/admin/users', async (req, reply) => {
    await requireOwnerSession(req, deps);
    const body = z.object({
      username: z.string().min(3).max(64),
      password: z.string().min(12).max(256),
      role: z.enum(['owner', 'editor']).default('editor'),
    }).parse((req as { body: unknown }).body);
    const user = await deps.authService.createUser(body);
    reply.code(201);
    return { user };
  });

  app.patch('/admin/users/:id', async (req) => {
    const self = await requireOwnerSession(req, deps);
    const { id } = (req as { params: { id: string } }).params;
    const body = z.object({
      role: z.enum(['owner', 'editor']).optional(),
      disabled: z.boolean().optional(),
    }).parse((req as { body: unknown }).body);
    if (body.role === undefined && body.disabled === undefined) {
      throw new AdminAuthError('INVALID_INPUT', 'Nada que actualizar.', 400);
    }
    let user = null as unknown as { id: string; username: string; role: string };
    if (body.role !== undefined) {
      if (id === self.id && body.role !== 'owner') {
        throw new AdminAuthError('SELF_DEMOTE', 'No puedes quitarte el rol de propietario a ti mismo.', 400);
      }
      user = await deps.authService.setUserRole(id, body.role);
    }
    if (body.disabled !== undefined) {
      user = await deps.authService.setUserDisabled(id, body.disabled, { selfId: self.id });
    }
    return { user };
  });

  app.post('/admin/users/:id/revoke-sessions', async (req) => {
    await requireOwnerSession(req, deps);
    const { id } = (req as { params: { id: string } }).params;
    const revoked = await deps.authService.revokeUserSessions(id);
    return { ok: true, revoked };
  });
};
