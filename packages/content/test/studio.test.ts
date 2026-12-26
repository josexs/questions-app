import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenCodeAssistPrompt,
  buildStudioPrompt,
  canTransitionStudioStatus,
  countBlanks,
  normalizeCardText,
  validateProposalImport,
  validateStudioCard,
} from '../src/studio.ts';

test('questions must be complete (no ____ blanks) in all formats', () => {
  const base = { id: 'fq-x-1', kind: 'question', mode: 'familiar', category: 'test', status: 'draft', source: 'manual' } as const;
  assert.equal(validateStudioCard({ ...base, responseFormat: 'cards', text: '¿Qué llevarías a una cena familiar para arreglarlo todo?' }).ok, true);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'hybrid', text: '¿Cómo se llamaría el superhéroe de tu barrio?' }).ok, true);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'free_text', text: 'Cuenta lo que sea sin huecos.' }).ok, true);
  // blanks rejected
  assert.equal(validateStudioCard({ ...base, responseFormat: 'cards', text: 'Hay ____ aquí.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'hybrid', text: 'Uno ____ y otro ____.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'free_text', text: 'Mal ____.' }).ok, false);
  const r = validateStudioCard({ ...base, responseFormat: 'cards', text: 'Llevó ____ a la cena.' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.issues[0]!.message, /huecos|____/);
});

test('answers must not contain blanks and respect length', () => {
  const base = { id: 'fa-x-1', kind: 'answer', mode: 'familiar', category: 'test', status: 'draft', source: 'manual' } as const;
  assert.equal(validateStudioCard({ ...base, text: 'Un tupper misterioso.' }).ok, true);
  assert.equal(validateStudioCard({ ...base, text: 'Mal ____.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, text: 'x' }).ok, false);
});

test('exact duplicates warn, IDs keep their format', () => {
  const base = { id: 'fq-x-2', kind: 'question', mode: 'familiar', responseFormat: 'cards', category: 't', status: 'draft', source: 'manual' } as const;
  const r = validateStudioCard({ ...base, text: '¿Qué llevarías a la cena familiar?' }, ['¿qué llevarías a la cena familiar?']);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.message.includes('Duplicado exacto')));
  assert.equal(countBlanks('a ____ b'), 1);
  assert.equal(normalizeCardText('  Hola   Mundo '), 'hola mundo');
});

test('editorial transitions guard the publish flow', () => {
  assert.equal(canTransitionStudioStatus('draft', 'pending'), true);
  assert.equal(canTransitionStudioStatus('draft', 'published'), false);
  assert.equal(canTransitionStudioStatus('pending', 'approved'), true);
  assert.equal(canTransitionStudioStatus('approved', 'published'), true);
  assert.equal(canTransitionStudioStatus('published', 'inactive'), true);
  assert.equal(canTransitionStudioStatus('rejected', 'published'), false);
  assert.equal(canTransitionStudioStatus('published', 'archived'), true);
  assert.equal(canTransitionStudioStatus('draft', 'archived'), true);
  assert.equal(canTransitionStudioStatus('archived', 'draft'), true);
  assert.equal(canTransitionStudioStatus('archived', 'published'), false);
  assert.equal(canTransitionStudioStatus('published', 'edited' as never), false);
});

test('proposal import rejects blank questions and requires combos for card questions', () => {
  const good = {
    version: 'studio-proposals/1',
    mode: 'familiar',
    title: 't',
    items: [{
      kind: 'question',
      text: '¿Qué llevarías a la feria para sorprender a todos?',
      responseFormat: 'cards',
      category: 'test',
      combos: [
        { answerText: 'Un tupper.', rendered: 'Un tupper.', note: 'ok' },
        { answerText: 'La boda.', rendered: 'La boda.', note: 'ok' },
        { answerText: 'El wifi.', rendered: 'El wifi.', note: 'ok' },
        { answerText: 'Un loro.', rendered: 'Un loro.', note: 'ok' },
        { answerText: 'La cola.', rendered: 'La cola.', note: 'ok' },
      ],
      note: '',
    }],
  };
  assert.equal(validateProposalImport(good).ok, true);
  const withBlank = { ...good, items: [{ ...good.items[0], text: 'En la feria hay ____.' }] };
  const rBlank = validateProposalImport(withBlank);
  assert.equal(rBlank.ok, false);
  const bad = { ...good, items: [{ ...good.items[0], combos: [] }] };
  const r = validateProposalImport(bad);
  assert.equal(r.ok, false);
  assert.equal(validateProposalImport({ version: 'nope' }).ok, false);
});

test('prompt builder embeds the real deck and the fundamental rule', () => {
  const p = buildStudioPrompt(
    { mode: 'familiar', contentType: 'questions', count: 5 },
    { questions: ['¿Qué llevarías a una cena familiar?'], answers: ['Un tupper misterioso.'] },
  );
  assert.ok(p.includes('Un tupper misterioso.'));
  assert.ok(p.includes('¿Qué llevarías a una cena familiar?'));
  assert.ok(p.includes('REGLA FUNDAMENTAL'));
  assert.ok(p.includes('studio-proposals/1'));
  assert.ok(p.includes('al menos 5 combinaciones'));
});

test('OpenCode assist prompt uses no-blanks model', () => {
  const p = buildOpenCodeAssistPrompt(
    { mode: 'familiar', topic: 'cocina', tone: 'cotidiano', context: 'cena en casa', preferences: 'sin ex', questionDraft: '¿Qué llevarías a cenar?', answerCount: 5 },
    { questions: ['¿Qué llevarías a una cena familiar?'], answers: ['Un tupper misterioso.'] },
  );
  assert.ok(p.includes('¿Qué llevarías a cenar?'));
  assert.ok(p.includes('studio-proposals/'));
  assert.ok(!p.includes('exactamente un ____'));
});
