import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<{ config: ServerConfig; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-admin-auth-'));
  const base = await makeMongoConfig();
  return {
    dir,
    config: {
      ...base,
      ...overrides,
      adminAuth: { ...base.adminAuth, ...(overrides.adminAuth ?? {}) },
    },
  };
}

function cookieFrom(setCookie: string | string[] | undefined, name: string): string | null {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const line = arr.find((c) => c.startsWith(`${name}=`));
  if (!line) return null;
  return line.split(';')[0] ?? null;
}

function headerValue(value: string | number | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  if (typeof value === 'number') return String(value);
  return value;
}

test('login por sesión crea cookie HttpOnly y permite /admin/status + /me; logout revoca', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  await built.adminAuthService.createUser({ username: 'Owner', password: 'super-secret-password' });

  const bad = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner', password: 'wrong-password-1234' },
  });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.json().code, 'INVALID_CREDENTIALS');

  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner', password: 'super-secret-password' },
  });
  assert.equal(login.statusCode, 200);
  const setCookie = login.headers['set-cookie'];
  const cookie = cookieFrom(setCookie, 'qm_admin');
  assert.ok(cookie);
  const cookieLine = (Array.isArray(setCookie) ? setCookie[0] : setCookie) as string;
  assert.match(cookieLine, /HttpOnly/i);
  assert.match(cookieLine, /SameSite=Lax/i);
  assert.match(cookieLine, /Path=\//);
  assert.doesNotMatch(cookieLine, /super-secret-password/);
  const loginBody = login.json() as { user: { username: string; role: string } };
  assert.equal(loginBody.user.username, 'Owner');
  assert.equal(loginBody.user.role, 'owner');

  const me = await built.app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: cookie! } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.username, 'Owner');

  const status = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { cookie: cookie! } });
  assert.equal(status.statusCode, 200);

  // Mutación con cookie y Origin válido: OK.
  const create = await built.app.inject({
    method: 'POST', url: '/admin/cards',
    headers: { cookie: cookie!, origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { kind: 'question', mode: 'familiar', text: '¿Quién trajo el postre sorpresa?', responseFormat: 'cards', category: 'test' },
  });
  assert.equal(create.statusCode, 201);

  const logout = await built.app.inject({
    method: 'POST', url: '/admin/auth/logout',
    headers: { cookie: cookie!, origin: 'http://localhost:5173' },
  });
  assert.equal(logout.statusCode, 200);

  const meAfter = await built.app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: cookie! } });
  assert.equal(meAfter.statusCode, 401);
  const statusAfter = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { cookie: cookie! } });
  assert.equal(statusAfter.statusCode, 401);
});

test('token legado ADMIN_TOKEN/x-admin-token ya no autentica (solo sesión)', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const legacyHeader = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { 'x-admin-token': 'legacy-secret' } });
  assert.equal(legacyHeader.statusCode, 401);

  const legacyBearer = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { authorization: 'Bearer legacy-secret' } });
  assert.equal(legacyBearer.statusCode, 401);

  await built.adminAuthService.createUser({ username: 'admin2', password: 'super-secret-password' });
  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'admin2', password: 'super-secret-password' },
  });
  assert.equal(login.statusCode, 200);
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  const viaSession = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { cookie: cookie! } });
  assert.equal(viaSession.statusCode, 200);
});

test('CSRF/origen: mutación con cookie rechaza Origin inválido o ausente', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await built.adminAuthService.createUser({ username: 'owner2', password: 'super-secret-password' });
  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner2', password: 'super-secret-password' },
  });
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');

  const badOrigin = await built.app.inject({
    method: 'POST', url: '/admin/cards',
    headers: { cookie: cookie!, origin: 'https://evil.example', 'content-type': 'application/json' },
    payload: { kind: 'question', mode: 'familiar', text: '¿Quién trajo el postre sorpresa?', responseFormat: 'cards', category: 'test' },
  });
  assert.equal(badOrigin.statusCode, 403);

  const noOrigin = await built.app.inject({
    method: 'POST', url: '/admin/cards',
    headers: { cookie: cookie!, 'content-type': 'application/json' },
    payload: { kind: 'question', mode: 'familiar', text: '¿Quién trajo el postre sorpresa?', responseFormat: 'cards', category: 'test' },
  });
  assert.equal(noOrigin.statusCode, 403);

  // GET con cookie no exige Origin (lectura).
  const read = await built.app.inject({ method: 'GET', url: '/admin/status', headers: { cookie: cookie! } });
  assert.equal(read.statusCode, 200);
});

test('login rechaza origen inválido y aplica rate limit', async (t) => {
  const base = await makeMongoConfig();
  const { config, dir } = await makeConfig({ adminAuth: { ...base.adminAuth, loginMaxAttempts: 3, loginWindowMs: 60_000 } });
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await built.adminAuthService.createUser({ username: 'owner3', password: 'super-secret-password' });

  const badOrigin = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    payload: { username: 'owner3', password: 'super-secret-password' },
  });
  assert.equal(badOrigin.statusCode, 403);

  for (let i = 0; i < 3; i++) {
    const r = await built.app.inject({
      method: 'POST', url: '/admin/auth/login',
      headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
      payload: { username: 'owner3', password: 'wrong-password-1234' },
    });
    assert.equal(r.statusCode, 401);
  }
  const limited = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner3', password: 'super-secret-password' },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().code, 'RATE_LIMITED');
});

test('usuario deshabilitado no puede iniciar sesión ni usar sesión existente', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = await built.adminAuthService.createUser({ username: 'owner4', password: 'super-secret-password' });

  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner4', password: 'super-secret-password' },
  });
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  assert.equal((await built.app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: cookie! } })).statusCode, 200);

  await built.adminAuthStore.updateUser(user.id, { disabledAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

  const me = await built.app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: cookie! } });
  assert.equal(me.statusCode, 401);
  const relogin = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner4', password: 'super-secret-password' },
  });
  assert.equal(relogin.statusCode, 401);
});

test('sesión expirada no autentica', async (t) => {
  const { config, dir } = await makeConfig({ adminAuth: { ...((await makeMongoConfig()).adminAuth), sessionTtlMs: 60_000 } });
  // makeConfig recalcula base; ajustamos a mano para TTL mínimo permitido en config schema (60s).
  config.adminAuth.sessionTtlMs = 60_000;
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await built.adminAuthService.createUser({ username: 'owner5', password: 'super-secret-password' });
  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner5', password: 'super-secret-password' },
  });
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  assert.ok(cookie);

  // Forzar expiración en BD.
  const session = await built.adminAuthStore.findSessionByTokenHash(
    (await import('node:crypto')).createHash('sha256').update(cookie!.split('=')[1]!).digest('hex'),
  );
  assert.ok(session);
  await built.mongo.db.collection('admin_sessions').updateOne({ _id: session!._id }, { $set: { expiresAt: new Date(Date.now() - 1000).toISOString() } });

  const me = await built.app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: cookie! } });
  assert.equal(me.statusCode, 401);
});

test('cookie de sesión admin no interfiere con sesiones de jugador (WS)', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await built.adminAuthService.createUser({ username: 'owner6', password: 'super-secret-password' });
  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner6', password: 'super-secret-password' },
  });
  assert.equal(login.statusCode, 200);
  // La sesión de jugador se crea por WS/servicio, no por cookie; endpoint de salud sigue público.
  const health = await built.app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);
  // El store de sesiones admin está separado de game sessions.
  assert.equal(await built.mongo.db.collection('sessions').countDocuments(), 0);
  assert.equal(await built.mongo.db.collection('admin_sessions').countDocuments(), 1);
});

test('config cross-site: cookie SameSite=None; Secure cuando se configura', async (t) => {
  const base = await makeMongoConfig();
  const { config, dir } = await makeConfig({
    adminAuth: { ...base.adminAuth, cookieSecure: true, cookieSameSite: 'none' },
  });
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await built.adminAuthService.createUser({ username: 'owner7', password: 'super-secret-password' });
  const login = await built.app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'owner7', password: 'super-secret-password' },
  });
  assert.equal(login.statusCode, 200);
  const cookieLine = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) as string;
  assert.match(cookieLine, /HttpOnly/i);
  assert.match(cookieLine, /Secure/i);
  assert.match(cookieLine, /SameSite=None/i);
});
