import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';
import { effectiveRole, toPublicAdminUser } from '../src/services/admin-auth-service.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(): Promise<{ config: ServerConfig; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-admin-users-'));
  const base = await makeMongoConfig('');
  return { dir, config: { ...base, adminToken: '' } };
}

function cookieFrom(setCookie: string | string[] | undefined, name: string): string | null {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const line = arr.find((c) => c.startsWith(`${name}=`));
  if (!line) return null;
  return line.split(';')[0] ?? null;
}

async function loginAs(app: Awaited<ReturnType<typeof buildApp>>['app'], username: string, password: string): Promise<string> {
  const login = await app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username, password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  assert.ok(cookie);
  return cookie!;
}

const H = (cookie: string) => ({ cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' });

test('roles legado: admin equivale a owner', () => {
  assert.equal(effectiveRole({ role: 'admin' } as never), 'owner');
  assert.equal(effectiveRole({ role: 'owner' }), 'owner');
  assert.equal(effectiveRole({ role: 'editor' }), 'editor');
  assert.equal(toPublicAdminUser({ _id: '1', username: 'X', role: 'admin' } as never).role, 'owner');
});

test('owner gestiona editores; editor no publica ni gestiona usuarios', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { app } = built;

  await built.adminAuthService.createUser({ username: 'owner', password: 'super-secret-password', role: 'owner' });
  const ownerCookie = await loginAs(app, 'owner', 'super-secret-password');

  // Alta de editor por el owner.
  const created = await app.inject({
    method: 'POST', url: '/admin/users', headers: H(ownerCookie),
    payload: { username: 'colab', password: 'super-secret-password', role: 'editor' },
  });
  assert.equal(created.statusCode, 201);
  assert.equal((created.json() as { user: { role: string } }).user.role, 'editor');
  // Sin secreto expuesto.
  assert.doesNotMatch(created.body, /super-secret/);

  const editorCookie = await loginAs(app, 'colab', 'super-secret-password');
  assert.equal((await app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: editorCookie } })).json().user.role, 'editor');

  // Editor: puede crear borrador y mover a pending/approved, pero NO publicar.
  const card = (await app.inject({
    method: 'POST', url: '/admin/cards', headers: H(editorCookie),
    payload: {
      kind: 'question', mode: 'familiar', text: '¿Qué hay en la nevera a las 3am?',
      category: 'cocina', answers: [{ text: 'Un tupper' }, { text: 'Luz' }, { text: 'Nada' }, { text: 'Un gato' }, { text: 'Risus' }],
      allowFreeText: true,
    },
  })).json() as { card: { id: string } };
  for (const st of ['pending', 'approved'] as const) {
    const r = await app.inject({ method: 'POST', url: `/admin/cards/${card.card.id}/status`, headers: H(editorCookie), payload: { status: st } });
    assert.equal(r.statusCode, 200);
  }
  const denied = await app.inject({ method: 'POST', url: `/admin/cards/${card.card.id}/status`, headers: H(editorCookie), payload: { status: 'published' } });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, 'FORBIDDEN');

  // Editor: no puede listar ni crear usuarios ni cambiar roles (ni el suyo).
  assert.equal((await app.inject({ method: 'GET', url: '/admin/users', headers: { cookie: editorCookie } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/admin/users', headers: H(editorCookie), payload: { username: 'otro', password: 'super-secret-password', role: 'editor' } })).statusCode, 403);
  const selfPromo = await built.adminAuthStore.findUserByUsernameNormalized('colab');
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/users/${selfPromo!._id}`, headers: H(editorCookie), payload: { role: 'owner' } })).statusCode, 403);

  // Owner sí publica.
  const pub = await app.inject({ method: 'POST', url: `/admin/cards/${card.card.id}/status`, headers: H(ownerCookie), payload: { status: 'published' } });
  assert.equal(pub.statusCode, 200);

  // Owner lista usuarios sin hashes ni tokens.
  const list = await app.inject({ method: 'GET', url: '/admin/users', headers: { cookie: ownerCookie } });
  assert.equal(list.statusCode, 200);
  const users = (list.json() as { users: Array<Record<string, unknown>> }).users;
  assert.equal(users.length, 2);
  for (const u of users) {
    assert.ok(!('passwordHash' in u) && !('tokenHash' in u) && !('token' in u));
  }
});

test('protecciones: último owner, auto-deshabilitado y revocación', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { app } = built;

  const owner = await built.adminAuthService.createUser({ username: 'solo', password: 'super-secret-password', role: 'owner' });
  const ownerCookie = await loginAs(app, 'solo', 'super-secret-password');
  const editor = await built.adminAuthService.createUser({ username: 'ayuda', password: 'super-secret-password', role: 'editor' });

  // No degradar al último owner.
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/users/${owner.id}`, headers: H(ownerCookie), payload: { role: 'editor' } })).statusCode, 400);
  // No auto-deshabilitarse.
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/users/${owner.id}`, headers: H(ownerCookie), payload: { disabled: true } })).statusCode, 400);
  // No deshabilitar al último owner activo.
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/users/${owner.id}`, headers: H(ownerCookie), payload: { disabled: true } })).statusCode, 400);

  // Deshabilitar editor revoca sesiones: ya no entra.
  const editorCookie = await loginAs(app, 'ayuda', 'super-secret-password');
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/users/${editor.id}`, headers: H(ownerCookie), payload: { disabled: true } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: editorCookie } })).statusCode, 401);
  const relogin = await app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'ayuda', password: 'super-secret-password' },
  });
  assert.equal(relogin.statusCode, 401);

  // Revocar sesiones del owner cierra su sesión.
  const rev = await app.inject({ method: 'POST', url: `/admin/users/${owner.id}/revoke-sessions`, headers: { cookie: ownerCookie, origin: 'http://localhost:5173' } });
  assert.equal(rev.statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/admin/auth/me', headers: { cookie: ownerCookie } })).statusCode, 401);
});

test('cambio de contraseña propia', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { app } = built;

  await built.adminAuthService.createUser({ username: 'cambio', password: 'super-secret-password', role: 'editor' });
  const cookie = await loginAs(app, 'cambio', 'super-secret-password');

  const wrong = await app.inject({
    method: 'POST', url: '/admin/auth/change-password', headers: H(cookie),
    payload: { currentPassword: 'no-es-esta-1234', newPassword: 'nueva-password-1234' },
  });
  assert.equal(wrong.statusCode, 401);

  const short = await app.inject({
    method: 'POST', url: '/admin/auth/change-password', headers: H(cookie),
    payload: { currentPassword: 'super-secret-password', newPassword: 'corta' },
  });
  assert.equal(short.statusCode, 400);

  const ok = await app.inject({
    method: 'POST', url: '/admin/auth/change-password', headers: H(cookie),
    payload: { currentPassword: 'super-secret-password', newPassword: 'nueva-password-1234' },
  });
  assert.equal(ok.statusCode, 200);

  const relogin = await app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username: 'cambio', password: 'nueva-password-1234' },
  });
  assert.equal(relogin.statusCode, 200);
});
