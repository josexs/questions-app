import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeConfig(): Promise<{ config: ServerConfig; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-prop-edit-'));
  const base = await makeMongoConfig();
  return { dir, config: base };
}

let H: Record<string, string> = {};
async function auth(built: Awaited<ReturnType<typeof buildApp>>) {
  const password = 'super-secret-password';
  await built.adminAuthService.createUser({ username: 'owner', password, role: 'owner' });
  const login = await built.app.inject({ method: 'POST', url: '/admin/auth/login', headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' }, payload: { username: 'owner', password } });
  assert.equal(login.statusCode, 200);
  const raw = login.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = arr.find((c: string) => c.startsWith('qm_admin='))?.split(';')[0];
  assert.ok(cookie);
  H = { cookie: cookie!, origin: 'http://localhost:5173' };
  return H;
}

function unitProposal() {
  return {
    version: 'studio-proposals/2',
    mode: 'familiar',
    title: 'Lote edición',
    items: [
      {
        kind: 'question',
        text: '¿Qué aviso encontrarías en el ascensor?',
        category: 'vida_cotidiana',
        allowFreeText: true,
        answers: [
          { text: 'Respuesta 1', category: 'vida_cotidiana', note: 'n1' },
          { text: 'Respuesta 2', category: 'vida_cotidiana', note: 'n2' },
          { text: 'Respuesta 3', category: 'vida_cotidiana', note: 'n3' },
          { text: 'Respuesta 4', category: 'vida_cotidiana', note: 'n4' },
          { text: 'Respuesta 5', category: 'vida_cotidiana', note: 'n5' },
          { text: 'Respuesta 6', category: 'vida_cotidiana', note: 'n6' },
        ],
      },
      {
        kind: 'question',
        text: '¿Qué regla absurda pondrías en casa?',
        category: 'ocio',
        allowFreeText: true,
        answers: [
          { text: 'Regla 1', category: 'ocio', note: '' },
          { text: 'Regla 2', category: 'ocio', note: '' },
          { text: 'Regla 3', category: 'ocio', note: '' },
          { text: 'Regla 4', category: 'ocio', note: '' },
          { text: 'Regla 5', category: 'ocio', note: '' },
          { text: 'Regla 6', category: 'ocio', note: '' },
        ],
      },
    ],
  };
}

async function importUnit(app: Awaited<ReturnType<typeof buildApp>>['app']) {
  const res = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: unitProposal() } });
  assert.equal(res.statusCode, 201);
  return res.json() as { proposalId: string; accepted: number };
}

async function getProposal(app: Awaited<ReturnType<typeof buildApp>>['app'], id: string) {
  const res = await app.inject({ method: 'GET', url: `/admin/proposals/${id}`, headers: H });
  assert.equal(res.statusCode, 200);
  return res.json() as { proposal: { id: string; status: string }; items: Array<any> };
}

test('PATCH propuesta: edita pregunta y respuestas en una sola operación y no toca otras unidades', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const other = before.items[1];

  const patch = await app.inject({
    method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H,
    payload: {
      text: '¿Qué aviso raro verías en el ascensor?',
      category: 'vida_cotidiana',
      allowFreeText: false,
      answers: [
        { text: 'Nueva 1', category: 'vida_cotidiana', note: 'x' },
        { text: 'Nueva 2', category: 'vida_cotidiana', note: '' },
        { text: 'Nueva 3', category: 'vida_cotidiana', note: '' },
        { text: 'Nueva 4', category: 'vida_cotidiana', note: '' },
        { text: 'Nueva 5', category: 'vida_cotidiana', note: '' },
        { text: 'Nueva 6', category: 'vida_cotidiana', note: '' },
      ],
    },
  });
  assert.equal(patch.statusCode, 200);
  const body = patch.json() as { item: any };
  assert.equal(body.item.text, '¿Qué aviso raro verías en el ascensor?');
  assert.equal(body.item.allow_free_text, false);
  const answers = JSON.parse(body.item.answers_json);
  assert.equal(answers.length, 6);
  assert.deepEqual(answers.map((a: any) => a.text), ['Nueva 1','Nueva 2','Nueva 3','Nueva 4','Nueva 5','Nueva 6']);

  const afterGet = await getProposal(app, imported.proposalId);
  const otherAfter = afterGet.items.find((it: any) => it.id === other.id);
  assert.equal(otherAfter.text, other.text);
  assert.deepEqual(JSON.parse(otherAfter.answers_json).map((a:any)=>a.text), JSON.parse(other.answers_json).map((a:any)=>a.text));
});

test('PATCH propuesta: solo pregunta conserva respuestas; solo respuestas conserva pregunta', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const originalAnswers = JSON.parse(item.answers_json);

  const onlyText = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: '¿Texto cambiado solo pregunta?' } });
  assert.equal(onlyText.statusCode, 200);
  const onlyTextBody = onlyText.json() as { item: any };
  assert.equal(onlyTextBody.item.text, '¿Texto cambiado solo pregunta?');
  assert.deepEqual(JSON.parse(onlyTextBody.item.answers_json), originalAnswers);
  assert.equal(onlyTextBody.item.allow_free_text, true);

  const onlyAnswers = await app.inject({
    method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H,
    payload: { answers: originalAnswers.map((a: any, i: number) => ({ ...a, text: i === 0 ? 'Respuesta 1 editada' : a.text })) },
  });
  assert.equal(onlyAnswers.statusCode, 200);
  const onlyAnswersBody = onlyAnswers.json() as { item: any };
  assert.equal(onlyAnswersBody.item.text, '¿Texto cambiado solo pregunta?');
  const changed = JSON.parse(onlyAnswersBody.item.answers_json);
  assert.equal(changed[0].text, 'Respuesta 1 editada');
  assert.equal(changed[1].text, originalAnswers[1].text);
});

test('PATCH propuesta: conserva allowFreeText si no se envía y lo actualiza si se envía', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];

  const keep = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: '¿Cambio texto manteniendo libre?' } });
  assert.equal(keep.statusCode, 200);
  assert.equal((keep.json() as any).item.allow_free_text, true);

  const setFalse = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { allowFreeText: false } });
  assert.equal(setFalse.statusCode, 200);
  assert.equal((setFalse.json() as any).item.allow_free_text, false);
});

test('PATCH propuesta: acepta nota vacía explícita y reemplazo completo con metadatos explícitos', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const original = JSON.parse(item.answers_json);

  const res = await app.inject({
    method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H,
    payload: {
      answers: original.map((a: any, i: number) => ({ text: `R${i + 1}`, category: `cat${i + 1}`, note: i === 0 ? '' : `nota ${i + 1}` })),
    },
  });
  assert.equal(res.statusCode, 200);
  const answers = JSON.parse((res.json() as any).item.answers_json);
  assert.equal(answers[0].note, '');
  assert.equal(answers[1].note, 'nota 2');
  assert.equal(answers[0].category, 'cat1');
});

test('PATCH propuesta: rechaza payloads inválidos y no persiste cambios', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const original = JSON.parse(item.answers_json);

  const cases = [
    { name: 'respuesta vacía', payload: { answers: original.map((a: any, i: number) => ({ ...a, text: i === 0 ? '' : a.text })) }, code: 400 },
    { name: 'respuesta sin categoría', payload: { answers: original.map((a: any, i: number) => i === 0 ? ({ text: a.text, note: a.note ?? '' }) : a) }, code: 400 },
    { name: 'respuesta sin nota', payload: { answers: original.map((a: any, i: number) => i === 0 ? ({ text: a.text, category: a.category }) : a) }, code: 400 },
    { name: 'marcador', payload: { text: '¿Qué ____ pasa aquí?' }, code: 400 },
    { name: 'demasiadas respuestas', payload: { answers: Array.from({length:21}, (_,i)=>({text:`Resp ${i+1}`, category:'x', note:''})) }, code: 400 },
    { name: 'campo desconocido', payload: { text: '¿Texto válido?', hack: true }, code: 400 },
    { name: 'allowFreeText tipo inválido', payload: { allowFreeText: 'yes' }, code: 400 },
  ];

  for (const c of cases) {
    const res = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: c.payload });
    assert.equal(res.statusCode, c.code, c.name);
  }

  const after = await getProposal(app, imported.proposalId);
  const same = after.items.find((it: any) => it.id === item.id);
  assert.equal(same.text, item.text);
  assert.deepEqual(JSON.parse(same.answers_json), original);
});

test('PATCH propuesta: añadir/quitar respuesta funciona; publicar sigue exigiendo mínimo 5', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const original = JSON.parse(item.answers_json);

  // añadir
  const add = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { answers: [...original, { text: 'Respuesta 7', category: 'vida_cotidiana', note: '' }] } });
  assert.equal(add.statusCode, 200);
  assert.equal(JSON.parse((add.json() as any).item.answers_json).length, 7);

  // quitar hasta 4 en edición: permitido (mínimo 5 se exige al publicar)
  const four = original.slice(0,4);
  const remove = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { answers: four } });
  assert.equal(remove.statusCode, 200);
  assert.equal(JSON.parse((remove.json() as any).item.answers_json).length, 4);

  // aprobar con 4 puede pasar (approved != published), pero publicar debe exigir 5
  const approve = await app.inject({ method: 'POST', url: `/admin/proposals/items/${item.id}/approve`, headers: H });
  assert.equal(approve.statusCode, 201);
  const cardId = (approve.json() as any).card.id;
  const publish = await app.inject({ method: 'POST', url: `/admin/cards/${cardId}/status`, headers: H, payload: { status: 'published' } });
  assert.equal(publish.statusCode, 400);
  assert.match((publish.json() as any).error || JSON.stringify(publish.json()), /al menos 5|5 respuestas/i);
});

test('PATCH propuesta: compatibilidad payload antiguo (text / text+category) y conserva respuestas al omitir answers', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];
  const original = JSON.parse(item.answers_json);

  const onlyText = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: '¿Compat texto antiguo?' } });
  assert.equal(onlyText.statusCode, 200);
  assert.equal((onlyText.json() as any).item.text, '¿Compat texto antiguo?');
  assert.deepEqual(JSON.parse((onlyText.json() as any).item.answers_json), original);

  const textCat = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: '¿Compat texto y categoría?', category: 'nueva-cat' } });
  assert.equal(textCat.statusCode, 200);
  const body = textCat.json() as any;
  assert.equal(body.item.text, '¿Compat texto y categoría?');
  assert.equal(body.item.category, 'nueva-cat');
  assert.deepEqual(JSON.parse(body.item.answers_json), original);
});

test('PATCH propuesta: rechaza edición en estados approved/rejected y respeta auth/CSRF', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const imported = await importUnit(app);
  const before = await getProposal(app, imported.proposalId);
  const item = before.items[0];

  // sin auth
  const noAuth = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, payload: { text: 'x' } });
  assert.equal(noAuth.statusCode, 401);

  // rechazar item y luego intentar editar
  const rej = await app.inject({ method: 'POST', url: `/admin/proposals/items/${item.id}/reject`, headers: H });
  assert.equal(rej.statusCode, 200);
  const editRejected = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: 'No debería editarse' } });
  assert.equal(editRejected.statusCode, 400);

  // aprobado
  const item2 = before.items[1];
  const approve = await app.inject({ method: 'POST', url: `/admin/proposals/items/${item2.id}/approve`, headers: H });
  assert.equal(approve.statusCode, 201);
  const editApproved = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item2.id}`, headers: H, payload: { text: 'Tampoco debería editarse' } });
  assert.equal(editApproved.statusCode, 400);
});

test('PATCH propuesta: compatibilidad en ítem legacy v1 (solo text/category)', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await auth(built);

  const legacy = {
    version: 'studio-proposals/1',
    mode: 'familiar',
    title: 'legacy',
    items: [
      {
        kind: 'question', text: '¿Qué pasó en la reunión?', responseFormat: 'cards', category: 'general',
        combos: [1,2,3,4,5].map((i) => ({ answerText: `Resp ${i}`, rendered: `Pregunta legacy Resp ${i}?`, note: '' })),
        note: '',
      },
    ],
  };
  const imp = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: legacy } });
  assert.equal(imp.statusCode, 201);
  const proposalId = (imp.json() as any).proposalId;
  const before = await getProposal(app, proposalId);
  const item = before.items[0];

  const res = await app.inject({ method: 'PATCH', url: `/admin/proposals/items/${item.id}`, headers: H, payload: { text: '¿Qué pasó en la reunión editada?', category: 'editada' } });
  assert.equal(res.statusCode, 200);
  const body = (res.json() as any).item;
  assert.equal(body.text, '¿Qué pasó en la reunión editada?');
  assert.equal(body.category, 'editada');
  assert.equal(body.answers_json, null);
});
