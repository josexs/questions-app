import { MongoMemoryServer } from 'mongodb-memory-server';
import fs from 'node:fs';
import path from 'node:path';
import { connectMongo, type MongoConnection } from '../src/db/mongo.js';
import type { MatchService } from '../src/services/match-service.js';
import { MongoGameStore, MongoStudioStore } from '../src/db/store.js';
import { loadRetentionConfig, type ServerConfig } from '../src/config.ts';

let mongod: MongoMemoryServer | null = null;
let counter = 0;

/** Servidor MongoDB en memoria compartido (una sola descarga/binario por proceso). */
export async function mongoUri(): Promise<string> {
  if (!mongod) {
    mongod = await MongoMemoryServer.create();
  }
  return mongod.getUri();
}

export async function closeTestMongo(): Promise<void> {
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

/** Config de servidor apuntando a una BD aislada (única por llamada). */
export async function makeMongoConfig(): Promise<ServerConfig> {
  const uri = await mongoUri();
  counter += 1;
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    reconnectGraceMs: 120_000,
    expirySweepMs: 60_000,
    wsMaxPayloadBytes: 16_384,
    wsHeartbeatMs: 30_000,
    appVersion: 'test',
    allowedOrigins: ['http://localhost:5173'],
    allowNoOrigin: true,
    mongodbUri: uri,
    mongodbDb: `test_${process.pid}_${counter}_${Date.now()}`,
    retention: loadRetentionConfig({}),
    adminAuth: {
      cookieName: 'qm_admin',
      cookieSecure: false,
      cookieSameSite: 'lax',
      sessionTtlMs: 12 * 60 * 60 * 1000,
      loginMaxAttempts: 10,
      loginWindowMs: 15 * 60 * 1000,
      trustProxy: false,
    },
  };
}

export interface TestAdminAuth {
  cookie: string;
  headers: { cookie: string; origin: string };
  json: { cookie: string; origin: string; 'content-type': string };
}

/** Crea un owner de test y devuelve cabeceras de sesión autenticada. */
export async function loginTestOwner(
  app: { inject: (opts: any) => Promise<any> },
  adminAuthService: { createUser: (input: any) => Promise<any> },
  opts: { username?: string; password?: string } = {},
): Promise<TestAdminAuth> {
  const username = opts.username ?? 'owner';
  const password = opts.password ?? 'super-secret-password';
  await adminAuthService.createUser({ username, password, role: 'owner' });
  const login = await app.inject({
    method: 'POST',
    url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username, password },
  });
  if (login.statusCode !== 200) throw new Error(`login failed: ${login.statusCode}`);
  const raw = login.headers['set-cookie'];
  let arr: string[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (raw) arr = [raw];
  const cookie = arr.find((c) => c.startsWith('qm_admin='))?.split(';')[0];
  if (!cookie) throw new Error('missing admin session cookie');
  return {
    cookie,
    headers: { cookie, origin: 'http://localhost:5173' },
    json: { cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' },
  };
}

/** URI + BD aislada para probar servicios directamente (sin HTTP). */
export async function makeTestDb(): Promise<{ uri: string; dbName: string }> {
  const uri = await mongoUri();
  counter += 1;
  return { uri, dbName: `test_${process.pid}_${counter}_${Date.now()}` };
}

/** Conexión directa a una BD de test (para manipular datos entre reinicios). */
export async function openTestStores(uri: string, dbName: string): Promise<{ mongo: MongoConnection; gameStore: MongoGameStore; studioStore: MongoStudioStore }> {
  const mongo = await connectMongo(uri, dbName);
  return { mongo, gameStore: new MongoGameStore(mongo.db), studioStore: new MongoStudioStore(mongo.db) };
}

const PACK_FILES: Record<string, string> = {
  familiar: 'base-familiar.json',
  adult: 'base-adult.json',
  chaos: 'base-chaos.json',
};

/**
 * Publica la base EXPLÍCITAMENTE para tests (no es el seed del servidor:
 * ese inserta borradores). Replica el mapeo del seed histórico (IDs y
 * contenido intactos) con `status: 'published'`, es idempotente y recarga
 * los mazos del motor al final.
 */
export async function publishBaseDeck(
  studioStore: MongoStudioStore,
  matchService: Pick<MatchService, 'setPublishedCards'> | null,
  packsDir: string,
): Promise<number> {
  let n = 0;
  const ts = new Date().toISOString();
  for (const [mode, file] of Object.entries(PACK_FILES)) {
    const raw = JSON.parse(fs.readFileSync(path.join(packsDir, file), 'utf8')) as {
      cards: Array<{ id: string; type: string; text: string; tags?: string[]; responseFormat?: string; contentRating?: string; effect?: unknown }>;
    };
    for (const c of raw.cards) {
      if (c.type !== 'question' && c.type !== 'answer' && c.type !== 'special') continue;
      const doc = {
        kind: c.type as 'question' | 'answer' | 'special',
        mode: mode as 'familiar' | 'adult' | 'chaos',
        responseFormat: (c.type === 'question' ? (c.responseFormat ?? null) : null) as 'cards' | 'free_text' | 'hybrid' | null,
        text: c.text,
        category: c.tags?.[0] ?? 'general',
        status: 'published' as const,
        source: 'base' as const,
        effect: c.type === 'special' ? (c.effect ?? null) : undefined,
        contentRating: (c.contentRating ?? (mode === 'adult' ? 'adult' : 'familiar')) as 'familiar' | 'adult',
        tags: c.tags ?? [],
        createdAt: ts,
        updatedAt: ts,
      };
      const existing = await studioStore.findCard(c.id);
      if (existing) {
        if (existing.status !== 'published') await studioStore.updateCard(c.id, { status: 'published', updatedAt: ts });
      } else {
        await studioStore.insertCard({ _id: c.id, ...doc });
      }
      n++;
    }
  }
  const cards: Array<{ id: string; kind: string; mode: string; text: string; responseFormat: string | null; answers?: Array<{ id: string; text: string }>; allow_free_text?: boolean | null; is_unit?: boolean }> = [];
  let offset = 0;
  for (;;) {
    const page = await studioStore.listCards({ status: 'published', limit: 200, offset });
    for (const d of page.cards) {
      cards.push({
        id: d._id, kind: d.kind, mode: d.mode, text: d.text,
        responseFormat: (d as { responseFormat?: string | null }).responseFormat ?? null,
        answers: (d.answers ?? []).map((a) => ({ id: a.id, text: a.text })),
        allow_free_text: d.allowFreeText ?? null,
        is_unit: d.kind === 'question' && Array.isArray(d.answers),
      });
    }
    offset += page.cards.length;
    if (offset >= page.total || page.cards.length === 0) break;
  }
  matchService?.setPublishedCards(cards);
  return n;
}

/**
 * Publica unidades editoriales deterministas para tests del motor (Fase G):
 * `count` preguntas con `answersPerUnit` respuestas propias cada una, en
 * estado `published`, y recarga los mazos. Los textos son únicos por índice
 * para detectar mezclas entre preguntas.
 */
export async function publishUnits(
  studioStore: MongoStudioStore,
  matchService: Pick<MatchService, 'setPublishedCards'> | null,
  opts?: { mode?: 'familiar' | 'adult' | 'chaos'; count?: number; answersPerUnit?: number; allowFreeText?: boolean; prefix?: string },
): Promise<string[]> {
  const { mode = 'familiar', count = 4, answersPerUnit = 6, allowFreeText = true, prefix = 'tu' } = opts ?? {};
  const ts = new Date().toISOString();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const qid = `${prefix}-${mode}-q${i + 1}`;
    await studioStore.insertCard({
      _id: qid,
      kind: 'question',
      mode,
      responseFormat: null,
      text: `¿Unidad de prueba ${prefix} ${i + 1}?`,
      category: 'test',
      status: 'published',
      source: 'manual',
      effect: undefined,
      contentRating: mode === 'adult' ? 'adult' : 'familiar',
      tags: ['test'],
      answers: Array.from({ length: answersPerUnit }, (_, j) => ({
        id: `${qid}-a${j + 1}`,
        text: `Respuesta ${j + 1} de la unidad ${i + 1}.`,
        category: 'test',
        createdAt: ts,
        updatedAt: ts,
      })),
      allowFreeText,
      createdAt: ts,
      updatedAt: ts,
    });
    ids.push(qid);
  }
  if (matchService) {
    const cards: Array<{ id: string; kind: string; mode: string; text: string; responseFormat: string | null; answers: Array<{ id: string; text: string }>; allow_free_text: boolean; is_unit: boolean }> = [];
    let offset = 0;
    for (;;) {
      const page = await studioStore.listCards({ status: 'published', limit: 200, offset });
      for (const d of page.cards) {
        cards.push({
          id: d._id, kind: d.kind, mode: d.mode, text: d.text, responseFormat: null,
          answers: (d.answers ?? []).map((a) => ({ id: a.id, text: a.text })),
          allow_free_text: d.allowFreeText ?? true,
          is_unit: d.kind === 'question' && Array.isArray(d.answers),
        });
      }
      offset += page.cards.length;
      if (offset >= page.total || page.cards.length === 0) break;
    }
    matchService.setPublishedCards(cards);
  }
  return ids;
}
