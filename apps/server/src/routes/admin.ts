import crypto from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z, ZodError } from 'zod';
import { buildStudioPrompt, buildOpenCodeAssistPrompt, buildOpenCodeUnitPrompt } from '@party/content';
import { MatchService } from '../services/match-service.js';
import { StudioService, StudioServiceError } from '../services/studio-service.js';

interface AdminDeps {
  studio: StudioService;
  matchService: MatchService;
  adminToken: string;
}

function unauthorized(): never {
  const err = new StudioServiceError('UNAUTHORIZED', 'Token de administración inválido.');
  throw err;
}

function checkAuth(deps: AdminDeps, headers: Record<string, string | string[] | undefined>): void {
  if (!deps.adminToken) {
    throw new StudioServiceError('ADMIN_NOT_CONFIGURED', 'Content Studio deshabilitado: configura ADMIN_TOKEN en el servidor.');
  }
  const header = headers['x-admin-token'];
  const auth = headers['authorization'];
  const presented = (Array.isArray(header) ? header[0] : header)
    ?? (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : '');
  const a = Buffer.from(presented ?? '');
  const b = Buffer.from(deps.adminToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) unauthorized();
}

function statusCode(err: unknown): number {
  if (err instanceof ZodError) return 400;
  if (err instanceof StudioServiceError) {
    switch (err.code) {
      case 'UNAUTHORIZED': return 401;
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

export const adminRoutes = (deps: AdminDeps): FastifyPluginAsync => async (app) => {
  app.addHook('preHandler', (req, _reply, done) => {
    try {
      checkAuth(deps, req.headers as Record<string, string | string[] | undefined>);
      done();
    } catch (err) {
      done(Object.assign(new Error((err as Error).message), { statusCode: statusCode(err), code: (err as StudioServiceError).code }));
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
    reply.code(201);
    return result;
  });
  app.patch('/admin/cards/:id/answers/:answerId', async (req) => {
    const { id, answerId } = (req as { params: { id: string; answerId: string } }).params;
    const body = z.object({ text: z.string().min(1).max(140).optional(), category: z.string().min(1).max(40).optional() }).parse((req as { body: unknown }).body);
    return await deps.studio.updateAnswer(id, answerId, body);
  });
  app.delete('/admin/cards/:id/answers/:answerId', async (req) => {
    const { id, answerId } = (req as { params: { id: string; answerId: string } }).params;
    return await deps.studio.deleteAnswer(id, answerId);
  });
  app.patch('/admin/cards/:id', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    const body = z.object({
      text: z.string().min(1).max(280).optional(),
      category: z.string().min(1).max(40).optional(),
      responseFormat: z.enum(['cards', 'free_text', 'hybrid']).optional(),
      allowFreeText: z.boolean().optional(),
    }).parse((req as { body: unknown }).body);
    return await deps.studio.updateCard(id, body);
  });
  app.post('/admin/cards/:id/duplicate', async (req, reply) => {
    const { id } = (req as { params: { id: string } }).params;
    reply.code(201);
    return { card: await deps.studio.duplicateCard(id) };
  });
  app.post('/admin/cards/:id/status', async (req) => {
    const { id } = (req as { params: { id: string } }).params;
    const body = z.object({ status: z.enum(['draft', 'pending', 'approved', 'published', 'rejected', 'inactive', 'archived']) }).parse((req as { body: unknown }).body);
    const card = await deps.studio.setStatus(id, body.status);
    // El conjunto publicado puede haber cambiado: resincronizar mazos.
    await reloadDecksFromStudio(deps);
    return { card };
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
    const body = z.object({ text: z.string().min(1).max(280).optional(), category: z.string().min(1).max(40).optional() }).parse((req as { body: unknown }).body);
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
