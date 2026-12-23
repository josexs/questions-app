import crypto from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { buildStudioPrompt, buildOpenCodeAssistPrompt, buildOpenCodeUnitPrompt } from '@party/content';
import type { Db } from 'mongodb';
import { MatchService } from '../services/match-service.js';
import { StudioService, StudioServiceError } from '../services/studio-service.js';
import { RatingsService, MIN_RATINGS_FOR_RANKING } from '../services/ratings-service.js';
import {
  getMetricsOverview,
  resolveMetricsRanges,
  type MetricsPeriod,
} from '../services/metrics-service.js';
import type { MongoStudioStore, RatingPreset, RatingSortField } from '../db/store.js';
import type { MongoMetricsSettingsStore } from '../db/metrics-settings-store.js';
import type { RoomPurgeOutcome } from '../services/retention-sweep.js';
import type { AdminAuthConfig } from '../config.js';
import { AdminAuthService } from '../services/admin-auth-service.js';

interface AdminDeps {
  studio: StudioService;
  ratings: RatingsService;
  studioStore: MongoStudioStore;
  matchService: MatchService;
  mongoDb: Db;
  metricsSettings: MongoMetricsSettingsStore;
  purgeRoom: (input: { code: string; allowInProgress?: boolean }) => Promise<RoomPurgeOutcome>;
  adminToken: string;
  authService: AdminAuthService;
  allowedOrigins: string[];
  adminAuthConfig: AdminAuthConfig;
}

function unauthorized(): never {
  const err = new StudioServiceError('UNAUTHORIZED', 'No autenticado.');
  throw err;
}

function tokenMatches(expected: string, presented: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getLegacyToken(headers: Record<string, string | string[] | undefined>): string {
  const header = headers['x-admin-token'];
  const auth = headers['authorization'];
  return (Array.isArray(header) ? header[0] : header)
    ?? (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : '')
    ?? '';
}

function isTrustedOrigin(origin: string | undefined, allowedOrigins: string[]): boolean {
  return typeof origin === 'string' && origin.length > 0 && allowedOrigins.includes(origin);
}

async function checkAuth(
  deps: AdminDeps,
  req: FastifyRequest,
): Promise<{ via: 'session' | 'legacy-token'; role: 'owner' | 'editor'; userId: string | null }> {
  // 1) Sesión admin por cookie (nuevo sistema).
  const cookies = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies;
  const cookieToken = cookies?.[deps.adminAuthConfig.cookieName];
  if (cookieToken) {
    const session = await deps.authService.validateSessionToken(cookieToken);
    if (session) {
      // CSRF: cualquier mutación autenticada por cookie exige Origin de confianza.
      const method = req.method.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        if (!isTrustedOrigin(req.headers.origin, deps.allowedOrigins)) {
          const err = new StudioServiceError('INVALID_ORIGIN', 'Origen no permitido.');
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        }
      }
      return { via: 'session', role: session.user.role === 'editor' ? 'editor' : 'owner', userId: session.user.id };
    }
    // Cookie presente pero inválida: seguimos para permitir token legado en transición.
  }

  // 2) Token legado (transición). Equivale a owner hasta su retirada explícita.
  const presented = getLegacyToken(req.headers as Record<string, string | string[] | undefined>);
  if (presented) {
    if (!deps.adminToken) {
      // Token presentado pero no configurado en servidor: no revelar estado.
      unauthorized();
    }
    if (tokenMatches(deps.adminToken, presented)) return { via: 'legacy-token', role: 'owner', userId: null };
    unauthorized();
  }

  // 3) Sin credenciales: diferenciar "no configurado" solo cuando no hay ningún método disponible.
  if (!deps.adminToken) {
    // Puede haber sesión válida (ya se comprobó arriba) o admins en BD; para no filtrar,
    // si no hay cookie válida ni token legado, devolvemos 401 genérico.
    throw new StudioServiceError('UNAUTHORIZED', 'No autenticado.');
  }
  unauthorized();
}

function requireOwner(auth: { role: 'owner' | 'editor' }): void {
  if (auth.role !== 'owner') {
    const err = new StudioServiceError('FORBIDDEN', 'Solo el propietario puede hacer esto.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
}

function statusCode(err: unknown): number {
  if (err instanceof ZodError) return 400;
  if (err instanceof StudioServiceError) {
    switch (err.code) {
      case 'UNAUTHORIZED': return 401;
      case 'FORBIDDEN': return 403;
      case 'INVALID_ORIGIN': return 403;
      case 'ADMIN_NOT_CONFIGURED': return 503;
      case 'NOT_FOUND': return 404;
      case 'DUPLICATE_ID': return 409;
      case 'ID_COLLISION': return 503;
      default: return 400;
    }
  }
  return 500;
}

const CardBodySchema = z.object({
  kind: z.enum(['question', 'answer']),
  mode: z.enum(['familiar', 'adult', 'chaos']),
  responseFormat: z.enum(['cards', 'free_text', 'hybrid']).optional(),
  text: z.string().min(1).max(280),
  category: z.string().min(1).max(40).default('general'),
  id: z.string().max(120).optional(),
  answers: z.array(z.object({ text: z.string().min(1).max(140), category: z.string().min(1).max(40).optional() })).max(20).optional(),
  allowFreeText: z.boolean().optional(),
});

const UnitAnswerBodySchema = z.object({
  text: z.string().min(1).max(140),
  category: z.string().min(1).max(40).optional(),
});

const PromptBodySchema = z.object({
  mode: z.enum(['familiar', 'adult', 'chaos']),
  contentType: z.enum(['questions', 'answers', 'both']).default('questions'),
  count: z.number().int().min(1).max(50).default(10),
  category: z.string().max(80).optional(),
  humorStyle: z.string().max(200).optional(),
  absurdity: z.string().max(120).optional(),
  extraConstraints: z.string().max(500).optional(),
});

const AssistPromptBodySchema = z.object({
  mode: z.enum(['familiar', 'adult', 'chaos']),
  topic: z.string().max(120).optional(),
  tone: z.string().max(200).optional(),
  context: z.string().max(500).optional(),
  preferences: z.string().max(500).optional(),
  questionDraft: z.string().max(280).optional(),
  answerCount: z.number().int().min(5).max(10).default(6),
});

const MetricsBaselineBodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('now') }).strict(),
  z.object({
    action: z.literal('set'),
    baselineAt: z.string().datetime({ offset: true }),
  }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
]);

const PurgeRoomBodySchema = z
  .object({
    code: z.string().trim().min(1).max(10),
    confirmCode: z.string().trim().min(1).max(10),
    allowInProgress: z.boolean().optional(),
  })
  .strict();

export const adminRoutes = (deps: AdminDeps): FastifyPluginAsync => async (app) => {
  app.addHook('preHandler', async (req) => {
    try {
      const auth = await checkAuth(deps, req);
      (req as { adminAuth?: typeof auth }).adminAuth = auth;
    } catch (err) {
      const status = statusCode(err);
      const e = Object.assign(new Error((err as Error).message), {
        statusCode: status,
        code: (err as { code?: string }).code ?? 'UNAUTHORIZED',
      });
      throw e;
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    // Errores de validación de esquema: 400 estructurado con los issues de zod.
    // Sin información interna: solo path y mensaje por issue.
    if (err instanceof ZodError) {
      reply.code(400).send({
        error: 'Datos inválidos.',
        code: 'INVALID_INPUT',
        issues: err.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message })),
      });
      return;
    }
    const code = typeof (err as { statusCode?: number }).statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : statusCode(err);
    reply.code(code).send({ error: (err as Error).message ?? 'Error', code: (err as { code?: string }).code ?? 'INTERNAL' });
  });

  // ---- estado ----
  app.get('/admin/status', async () => ({
    counts: await deps.studio.countsByStatus(),
    decks: deps.matchService.getDeckInfo(),
  }));

  // ---- biblioteca ----
  // Sin `limit`: array legacy (compatibilidad). Con `limit`: sobre con total.
  app.get('/admin/cards', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    const offset = q.offset !== undefined ? Number(q.offset) : 0;
    const filters: Record<string, string | number> = {};
    for (const k of ['mode', 'kind', 'status', 'category', 'rating', 'search']) {
      if (q[k]) filters[k] = q[k] as string;
    }
    if (Number.isFinite(limit)) {
      const { cards, total } = await deps.studio.listCards({ ...filters, limit: limit as number, offset: Number.isFinite(offset) ? offset : 0 });
      return { cards, total, limit, offset: Number.isFinite(offset) ? offset : 0 };
    }
    return (await deps.studio.listCards(filters)).cards;
  });
  app.get('/admin/categories', async (req) => await deps.studio.listCategories((req.query as { mode?: string }).mode));
  app.post('/admin/cards', async (req, reply) => {
    const body = CardBodySchema.parse((req as { body: unknown }).body);
    const result = await deps.studio.createCard(body);
    reply.code(201);
    return result;
  });
  app.get('/admin/cards/:id', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    return { card: await deps.studio.getCard(id), history: await deps.studio.getHistory(id) };
  });
  app.delete('/admin/cards/:id', async (req, reply) => {
    const { id } = (req as { params: { id: string } }).params;
    const result = await deps.studio.deleteCard(id);
    reply.code(200);
    return { ok: true, ...result };
  });
  app.get('/admin/cards/:id/combos', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    const q = req.query as Record<string, string | undefined>;
    return await deps.studio.previewCombos(id, q.count !== undefined ? Number(q.count) : 5);
  });
  // ---- respuestas propias de una pregunta unidad ----
  app.post('/admin/cards/:id/answers', async (req, reply) => {
    const { id } = (req as { params: { id: string } }).params;
    const body = UnitAnswerBodySchema.parse((req as { body: unknown }).body);
    const result = await deps.studio.addAnswer(id, body);
    // La unidad puede estar publicada: resincronizar mazos para nuevas partidas.
    await reloadDecksFromStudio(deps);
    reply.code(201);
    return result;
  });
  app.patch('/admin/cards/:id/answers/:answerId', async (req) => {
    const { id, answerId } = (req as { params: { id: string; answerId: string } }).params;
    const body = z.object({ text: z.string().min(1).max(140).optional(), category: z.string().min(1).max(40).optional() }).parse((req as { body: unknown }).body);
    const result = await deps.studio.updateAnswer(id, answerId, body);
    await reloadDecksFromStudio(deps);
    return result;
  });
  app.delete('/admin/cards/:id/answers/:answerId', async (req) => {
    const { id, answerId } = (req as { params: { id: string; answerId: string } }).params;
    const result = await deps.studio.deleteAnswer(id, answerId);
    await reloadDecksFromStudio(deps);
    return result;
  });
  app.patch('/admin/cards/:id', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    const body = z.object({
      text: z.string().min(1).max(280).optional(),
      category: z.string().min(1).max(40).optional(),
      responseFormat: z.enum(['cards', 'free_text', 'hybrid']).optional(),
      allowFreeText: z.boolean().optional(),
    }).parse((req as { body: unknown }).body);
    const result = await deps.studio.updateCard(id, body);
    await reloadDecksFromStudio(deps);
    return result;
  });
  app.post('/admin/cards/:id/duplicate', async (req, reply) => {
    const { id } = (req as { params: { id: string } }).params;
    reply.code(201);
    return { card: await deps.studio.duplicateCard(id) };
  });
  app.post('/admin/cards/:id/status', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    const body = z.object({ status: z.enum(['draft', 'pending', 'approved', 'published', 'rejected', 'inactive', 'archived']) }).parse((req as { body: unknown }).body);
    // Solo el propietario publica. El resto del flujo (proponer, aprobar,
    // archivar) lo puede mover cualquier editor autenticado.
    if (body.status === 'published') {
      requireOwner((req as unknown as { adminAuth: { role: 'owner' | 'editor' } }).adminAuth);
    }
    const card = await deps.studio.setStatus(id, body.status);
    // El conjunto publicado puede haber cambiado: resincronizar mazos.
    await reloadDecksFromStudio(deps);
    return { card };
  });

  // ---- métricas operativas (solo lectura, datos propios) ----
  // Sin proveedores externos ni cookies: agregaciones sobre rooms, matches
  // y match_history. Accesible a propietario y editor autenticados.
  app.get('/admin/metrics/overview', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const period = (['7d', '30d', '90d', 'all'] as const).includes(q.period as never)
      ? (q.period as MetricsPeriod)
      : '30d';
    // Una única lectura de settings: si falla, el error se propaga y nunca se
    // continúa como si no hubiera baseline.
    const settings = await deps.metricsSettings.getActivitySettings();
    const baselineAt = settings.baselineAt;
    const { current, previous } = resolveMetricsRanges(period, new Date(), baselineAt);
    return getMetricsOverview(deps.mongoDb, current, period, previous, baselineAt);
  });

  // ---- baseline de actividad (configuración aplicada a las métricas) ----
  // Lectura para owner y editor; mutación solo owner.
  app.get('/admin/metrics/baseline', async () => deps.metricsSettings.getActivitySettings());

  app.put('/admin/metrics/baseline', async (req) => {
    const auth = (req as unknown as { adminAuth: { role: 'owner' | 'editor'; userId: string | null } }).adminAuth;
    requireOwner(auth);
    const body = MetricsBaselineBodySchema.parse((req as { body: unknown }).body);

    const now = new Date();
    const updatedAt = now.toISOString();
    let baselineAt: string | null;
    if (body.action === 'now') {
      baselineAt = updatedAt;
    } else if (body.action === 'set') {
      const parsed = new Date(body.baselineAt);
      if (parsed.getTime() > now.getTime()) {
        throw new StudioServiceError('INVALID_INPUT', 'La fecha del baseline no puede ser futura.');
      }
      baselineAt = parsed.toISOString();
    } else {
      baselineAt = null;
    }

    return deps.metricsSettings.setActivityBaseline({
      baselineAt,
      updatedAt,
      updatedBy: auth.userId,
    });
  });

  // ---- purga anticipada de una sala (borrado a petición) ----
  // Solo owner autenticado por el preHandler. El código identifica la sala,
  // pero la autorización es la sesión (nunca un id predecible). La respuesta
  // solo lleva recuentos; el log no incluye alias ni contenido.
  app.post('/admin/rooms/purge', async (req, reply) => {
    const auth = (req as unknown as { adminAuth: { role: 'owner' | 'editor'; userId: string | null } }).adminAuth;
    requireOwner(auth);
    const body = PurgeRoomBodySchema.parse((req as { body: unknown }).body);
    if (body.code.trim().toUpperCase() !== body.confirmCode.trim().toUpperCase()) {
      reply.code(400);
      return { error: 'El código de confirmación no coincide.', code: 'CONFIRM_MISMATCH' };
    }
    const outcome = await deps.purgeRoom({
      code: body.code,
      allowInProgress: body.allowInProgress === true,
    });
    if (!outcome.purged) {
      if (outcome.reason === 'not_found') {
        reply.code(404);
        return { error: 'La sala no existe.', code: 'ROOM_NOT_FOUND' };
      }
      if (outcome.reason === 'concurrent') {
        reply.code(409);
        return {
          error: 'Otra purga está en curso para esa sala.',
          code: 'ROOM_PURGE_CONCURRENT',
        };
      }
      reply.code(409);
      return {
        error: 'La partida está en curso. Repite con allowInProgress para forzar el borrado.',
        code: 'ROOM_IN_PROGRESS',
      };
    }
    req.log.info(
      {
        event: 'admin_room_purged',
        roomCode: outcome.roomCode,
        adminUserId: auth.userId,
        matchesPurged: outcome.matchesPurged,
        playersPurged: outcome.playersPurged,
        sessionsPurged: outcome.sessionsPurged,
        historyPurged: outcome.historyPurged,
        ratingsPurged: outcome.ratingsPurged,
      },
      'admin room purged',
    );
    return { ok: true, ...outcome };
  });

  // ---- generador de prompts ----
  app.post('/admin/prompt', async (req) => {
    const body = PromptBodySchema.parse((req as { body: unknown }).body);
    const published = (await deps.studio.listCards({ mode: body.mode, status: 'published' })).cards;
    const questions = published.filter((c) => c.kind === 'question').map((c) => c.text);
    const answers = published.filter((c) => c.kind === 'answer').map((c) => c.text);
    const prompt = buildStudioPrompt(body, { questions, answers });
    return { prompt, counts: { questions: questions.length, answers: answers.length } };
  });

  // ---- asistencia editorial bajo demanda (OpenCode, copiar/pegar) ----
  // Solo lectura: genera un prompt contextual con contrato JSON validable.
  // No inserta, aprueba ni publica nada; el propietario pega la respuesta
  // de OpenCode en Propuestas > Importar y revisa ítem por ítem.
  app.post('/admin/assist-prompt', async (req) => {
    const body = AssistPromptBodySchema.parse((req as { body: unknown }).body);
    const published = (await deps.studio.listCards({ mode: body.mode, status: 'published' })).cards;
    const questions = published.filter((c) => c.kind === 'question').map((c) => c.text);
    const answers = published.filter((c) => c.kind === 'answer').map((c) => c.text);
    const prompt = buildOpenCodeAssistPrompt(body, { questions, answers });
    return { prompt, counts: { questions: questions.length, answers: answers.length } };
  });

  // ---- asistencia por unidades (pregunta + respuestas propias) ----
  // Solo lectura: el propietario lo usa en OpenCode y pega el JSON
  // studio-proposals/2 en Propuestas > Importar. Nada se inserta solo.
  app.post('/admin/assist-unit', async (req) => {
    const body = z.object({
      mode: z.enum(['familiar', 'adult', 'chaos']),
      topic: z.string().max(120).optional(),
      tone: z.string().max(200).optional(),
      context: z.string().max(500).optional(),
      preferences: z.string().max(500).optional(),
      questionDraft: z.string().max(280).optional(),
      allowFreeText: z.boolean().optional(),
      answerCount: z.number().int().min(5).max(10).default(6),
    }).parse((req as { body: unknown }).body);
    return { prompt: buildOpenCodeUnitPrompt(body) };
  });

  // ---- propuestas ----
  app.get('/admin/proposals', async () => await deps.studio.listProposals());
  app.post('/admin/proposals/import', async (req, reply) => {
    const body = (req as { body: unknown }).body as { proposal?: unknown } | unknown;
    const payload = (body as { proposal?: unknown }).proposal ?? body;
    const result = await deps.studio.importProposal(payload);
    reply.code(201);
    return result;
  });
  app.get('/admin/proposals/:id', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    return await deps.studio.getProposal(id);
  });
  app.patch('/admin/proposals/items/:itemId', async (req) => {
    const { itemId } = (req as { params: { itemId: string } }).params;
    // Contrato estricto: solo campos soportados. `answers` es reemplazo completo
    // de la unidad y cada respuesta debe incluir metadatos explícitos.
    const body = z.strictObject({
      text: z.string().min(1).max(280).optional(),
      category: z.string().min(1).max(40).optional(),
      allowFreeText: z.boolean().optional(),
      answers: z.array(z.strictObject({
        text: z.string().min(1).max(140),
        category: z.string().min(1).max(40),
        note: z.string().max(280),
      })).min(1).max(20).optional(),
    }).parse((req as { body: unknown }).body);
    return { item: await deps.studio.updateProposalItem(itemId, body) };
  });
  app.post('/admin/proposals/items/:itemId/approve', async (req, reply) => {
    const { itemId } = (req as { params: { itemId: string } }).params;
    const result = await deps.studio.approveProposalItem(itemId);
    reply.code(201);
    return result;
  });
  app.post('/admin/proposals/items/:itemId/reject', async (req) => {
    const { itemId } = (req as { params: { itemId: string } }).params;
    await deps.studio.rejectProposalItem(itemId);
    return { ok: true };
  });

  app.delete('/admin/proposals/:id', async (req, reply) => {
    const { id } = (req as { params: { id: string } }).params;
    const result = await deps.studio.deleteProposal(id);
    reply.code(200);
    return { ok: true, ...result };
  });

  // ---- valoraciones editoriales (👍/👎) ----
  // Solo lectura agregada desde `studio_question_stats` (única proyección;
  // nada duplicado en `studio_cards`; ausentes = «Sin valoraciones»).
  app.get('/admin/ratings/cards', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const preset = (['all', 'best', 'worst', 'most_up', 'most_down', 'unrated'] as const).includes(q.preset as never)
      ? (q.preset as RatingPreset)
      : 'all';
    const presetDefaultSort: RatingSortField =
      preset === 'most_up' ? 'up' : preset === 'most_down' ? 'down' : 'approval';
    const sort: RatingSortField = (['approval', 'total', 'up', 'down'] as const).includes(q.sort as never)
      ? (q.sort as RatingSortField)
      : presetDefaultSort;
    const order = q.order === 'asc' ? 'asc' : q.order === 'desc' ? 'desc' : undefined;
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    const offset = q.offset !== undefined ? Number(q.offset) : 0;
    const { cards, total } = await deps.studioStore.listCardsWithRatings({
      mode: q.mode || undefined,
      status: q.status || undefined,
      category: q.category || undefined,
      search: q.search || undefined,
      preset,
      sort,
      order,
      limit: Number.isFinite(limit) ? limit as number : undefined,
      offset: Number.isFinite(offset) ? offset : 0,
      minRankings: MIN_RATINGS_FOR_RANKING,
    });
    return { cards, total, limit: limit ?? 50, offset: Number.isFinite(offset) ? offset : 0, minRankings: MIN_RATINGS_FOR_RANKING };
  });
  app.get('/admin/cards/:id/ratings', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    // 404 si la tarjeta no existe; tarjeta existente sin votos = ceros.
    await deps.studio.getCard(id);
    return { ratings: await deps.ratings.getCardStats(id) };
  });
  // Reconciliación manual: reconstruye contadores desde `question_ratings`
  // (fuente de verdad). Idempotente y segura; cualquier editor puede lanzarla.
  app.post('/admin/ratings/reconcile', async () => {
    return { ok: true, ...(await deps.ratings.reconcileStats()) };
  });
};

/**
 * Sincroniza los mazos del motor con las tarjetas publicadas de MongoDB.
 * Pagina hasta agotar el total (el listado por defecto está topado) para
 * no dejar fuera publicadas si la biblioteca crece.
 */
async function reloadDecksFromStudio(deps: AdminDeps): Promise<void> {
  const all: Array<{
    id: string; kind: string; mode: string; text: string; response_format: string | null;
    answers?: Array<{ id: string; text: string }>; allow_free_text?: boolean | null; is_unit?: boolean;
  }> = [];
  let offset = 0;
  for (;;) {
    const page = await deps.studio.listCards({ status: 'published', limit: 200, offset });
    all.push(...page.cards);
    offset += page.cards.length;
    if (offset >= page.total || page.cards.length === 0) break;
  }
  deps.matchService.setPublishedCards(all);
}
