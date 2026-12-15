import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MatchService } from '../src/services/match-service.js';

const realDir = () => path.resolve(import.meta.dirname, '..', '..', '..', 'packages', 'content', 'packs');

function summarize(packs: Array<{ mode: string; cards: Array<{ id: string; type: string }> }>) {
  const perMode: Record<string, number> = {};
  const ids = new Set<string>();
  let dups = 0;
  for (const p of packs) {
    perMode[p.mode] = (perMode[p.mode] ?? 0) + p.cards.length;
    for (const c of p.cards) {
      if (ids.has(c.id)) dups++;
      ids.add(c.id);
    }
  }
  return { perMode, total: ids.size, dups };
}

function allIds(packs: Array<{ cards: Array<{ id: string }> }>): string[] {
  return packs.flatMap((p) => p.cards.map((c) => c.id));
}

test('normal loader excludes dev fixtures: only legit cards', () => {
  const packs = MatchService.loadPacksFromDir(realDir());
  const { perMode, total, dups } = summarize(packs as never);
  assert.equal(total, 312);
  assert.deepEqual(perMode, { familiar: 124, adult: 93, chaos: 95 });
  assert.equal(dups, 0);
  const ids = allIds(packs);
  assert.ok(!ids.some((id) => id === 'fq1' || id.startsWith('TEST-FIX-')), 'sin ids de fixtures');
  assert.ok(!ids.includes('q-sample-1'), 'sin sample');
});

test('dev loader includes fixtures only when asked explicitly', () => {
  const packs = MatchService.loadPacksFromDir(realDir(), { includeDev: true });
  const { total, dups } = summarize(packs as never);
  assert.equal(total, 342, '312 legítimas + 28 fixtures + 2 sample');
  assert.equal(dups, 0);
  const ids = allIds(packs);
  assert.ok(ids.includes('fq1'), 'fixture familiar presente con opt-in');
  assert.ok(ids.includes('q-sample-1'), 'sample presente con opt-in');
});

test('three modes keep their legit questions; file packs carry no unit answers', () => {
  // Fase G: los packs de disco son legado (tests/herramientas). Sus preguntas
  // planas no traen respuestas propias: el motor las cuenta pero no puede
  // iniciar partidas con ellas (solo las unidades publicadas de Mongo inician).
  const svc = new MatchService({} as never, MatchService.loadPacksFromDir(realDir()));
  const info = new Map(svc.getDeckInfo().map((d) => [d.mode, d]));
  assert.deepEqual(info.get('familiar'), { mode: 'familiar', questions: 24, answers: 0 });
  assert.deepEqual(info.get('adult'), { mode: 'adult', questions: 18, answers: 0 });
  assert.deepEqual(info.get('chaos'), { mode: 'chaos', questions: 18, answers: 0 });
});

test('missing dev dir does not break explicit loading', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-packs-nodev-'));
  try {
    for (const f of ['base-familiar.json', 'base-adult.json', 'base-chaos.json']) {
      fs.copyFileSync(path.join(realDir(), f), path.join(dir, f));
    }
    const packs = MatchService.loadPacksFromDir(dir, { includeDev: true });
    assert.equal(summarize(packs as never).total, 312);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dev subdir present but flag off: fixtures stay out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-packs-flagoff-'));
  try {
    for (const f of ['base-familiar.json', 'base-adult.json', 'base-chaos.json']) {
      fs.copyFileSync(path.join(realDir(), f), path.join(dir, f));
    }
    fs.mkdirSync(path.join(dir, 'dev'));
    fs.writeFileSync(
      path.join(dir, 'dev', 'dev-fixture-test.json'),
      JSON.stringify({
        id: 'dev-fixture-test', name: 'Dev Fixture Test', mode: 'familiar', language: 'es', version: '1.0.0',
        cards: [
          { id: 'TEST-FIX-Q1', type: 'question', text: 'TEST fixture sin huecos', modes: ['familiar'], contentRating: 'familiar', responseFormat: 'free_text', tags: ['dev'], active: true },
          { id: 'TEST-FIX-A1', type: 'answer', text: 'TEST fixture respuesta', modes: ['familiar'], contentRating: 'familiar', tags: ['dev'], active: true },
        ],
      }),
    );
    const normalIds = allIds(MatchService.loadPacksFromDir(dir));
    assert.ok(!normalIds.some((id) => id.startsWith('TEST-FIX-')), 'sin flag no hay activación accidental');
    const devIds = allIds(MatchService.loadPacksFromDir(dir, { includeDev: true }));
    assert.ok(devIds.includes('TEST-FIX-Q1') && devIds.includes('TEST-FIX-A1'), 'con flag sí cargan');
    assert.equal(new Set(devIds).size, devIds.length, 'sin duplicados al combinar');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
