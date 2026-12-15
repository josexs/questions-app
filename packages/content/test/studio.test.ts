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

test('question markers: cards/hybrid need exactly one blank, free_text none', () => {
  const base = { id: 'fq-x-1', kind: 'question', mode: 'familiar', category: 'test', status: 'draft', source: 'manual' } as const;
  assert.equal(validateStudioCard({ ...base, responseFormat: 'cards', text: 'Hay ____ aquí.' }).ok, true);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'cards', text: 'Sin marcador.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'cards', text: 'Uno ____ y otro ____.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'free_text', text: 'Cuenta lo que sea.' }).ok, true);
  assert.equal(validateStudioCard({ ...base, responseFormat: 'free_text', text: 'Mal ____.' }).ok, false);
});

test('answers must not contain blanks and respect length', () => {
  const base = { id: 'fa-x-1', kind: 'answer', mode: 'familiar', category: 'test', status: 'draft', source: 'manual' } as const;
  assert.equal(validateStudioCard({ ...base, text: 'Un tupper misterioso.' }).ok, true);
  assert.equal(validateStudioCard({ ...base, text: 'Mal ____.' }).ok, false);
  assert.equal(validateStudioCard({ ...base, text: 'x' }).ok, false);
});

test('exact duplicates warn, IDs keep their format', () => {
  const base = { id: 'fq-x-2', kind: 'question', mode: 'familiar', responseFormat: 'cards', category: 't', status: 'draft', source: 'manual' } as const;
  const r = validateStudioCard({ ...base, text: 'En la feria hay ____.' }, ['en la feria hay ____.']);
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

test('proposal import requires combos for card questions', () => {
  const good = {
    version: 'studio-proposals/1',
    mode: 'familiar',
    title: 't',
    items: [{
      kind: 'question',
      text: 'En la feria hay ____.',
      responseFormat: 'cards',
      category: 'test',
      combos: [
        { answerText: 'Un tupper.', rendered: 'En la feria hay un tupper.', note: 'ok' },
        { answerText: 'La boda.', rendered: 'En la feria hay la boda.', note: 'ok' },
        { answerText: 'El wifi.', rendered: 'En la feria hay el wifi.', note: 'ok' },
        { answerText: 'Un loro.', rendered: 'En la feria hay un loro.', note: 'ok' },
        { answerText: 'La cola.', rendered: 'En la feria hay la cola.', note: 'ok' },
      ],
      note: '',
    }],
  };
  assert.equal(validateProposalImport(good).ok, true);
  const bad = { ...good, items: [{ ...good.items[0], combos: [] }] };
  const r = validateProposalImport(bad);
  assert.equal(r.ok, false);
  assert.equal(validateProposalImport({ version: 'nope' }).ok, false);
});

test('prompt builder embeds the real deck and the fundamental rule', () => {
  const p = buildStudioPrompt(
    { mode: 'familiar', contentType: 'questions', count: 5 },
    { questions: ['En la feria hay ____.'], answers: ['Un tupper misterioso.'] },
  );
  assert.ok(p.includes('Un tupper misterioso.'));
  assert.ok(p.includes('En la feria hay ____.'));
  assert.ok(p.includes('REGLA FUNDAMENTAL'));
  assert.ok(p.includes('studio-proposals/1'));
  assert.ok(p.includes('al menos 5 combinaciones'));
});

test('assist prompt: contexto, directrices y contrato validable, sin mazo', () => {
  const p = buildOpenCodeAssistPrompt(
    { mode: 'familiar', topic: 'cocina', tone: 'cotidiano', context: 'cena en casa', preferences: 'sin ex', questionDraft: 'Para cenar traigo ___.' },
    { questions: [], answers: [] },
  );
  assert.ok(p.includes('familiar'));
  assert.ok(p.includes('cocina'));
  assert.ok(p.includes('cotidiano'));
  assert.ok(p.includes('cena en casa'));
  assert.ok(p.includes('sin ex'));
  assert.ok(p.includes('Para cenar traigo ___.'));
  assert.ok(p.includes('biblioteca está vacía'));
  assert.ok(p.includes('studio-proposals/1'));
  assert.ok(p.includes('exactamente un ____'));
  assert.ok(p.includes('Nada se publica solo') || p.includes('no publica'));
  assert.ok(p.includes('Sin relleno'));
  assert.ok(p.includes('al menos 5 combos'));
  assert.ok(p.includes('Sin IDs'));
});

test('assist prompt: con mazo cita textos y respeta answerCount (5-10)', () => {
  const def = buildOpenCodeAssistPrompt({ mode: 'chaos' }, { questions: ['Q ____.'], answers: ['A.'] });
  assert.ok(def.includes('Q ____.'));
  assert.ok(def.includes('+ 6 respuestas compatibles'));
  const lo = buildOpenCodeAssistPrompt({ mode: 'chaos', answerCount: 2 }, { questions: [], answers: [] });
  assert.ok(lo.includes('+ 5 respuestas compatibles'));
  const hi = buildOpenCodeAssistPrompt({ mode: 'chaos', answerCount: 99 }, { questions: [], answers: [] });
  assert.ok(hi.includes('+ 10 respuestas compatibles'));
});

test('assist prompt: una respuesta conforme al contrato valida como propuesta', () => {
  const combos = Array.from({ length: 5 }, (_, i) => ({
    answerText: `Respuesta compatible ${i + 1}.`,
    rendered: `En la fiesta hay Respuesta compatible ${i + 1}.`,
    note: 'Encaja: sintagma nominal cotidiano.',
  }));
  const proposal = {
    version: 'studio-proposals/1',
    mode: 'familiar',
    title: 'Tanda cocina',
    items: [
      { kind: 'question', text: 'En la fiesta hay ____.', responseFormat: 'cards', category: 'fiesta', combos, note: 'Marco abierto; riesgo: abstractos flojos.' },
      { kind: 'answer', text: 'Respuesta compatible 1.', category: 'fiesta', combos: [], note: 'Funciona en varios marcos.' },
    ],
  };
  assert.equal(validateProposalImport(proposal).ok, true);
});

test('specials validate effect, reject markers/formats and familiar mode', () => {
  const base = { id: 'cs-x-1', kind: 'special', mode: 'chaos', category: 'especial', status: 'published', source: 'base' } as const;
  assert.equal(validateStudioCard({ ...base, text: 'Haz X.', effect: { id: 'double_points' }, tags: [] }).ok, true);
  assert.equal(validateStudioCard({ ...base, text: 'Haz X.', tags: [] }).ok, false);
  assert.equal(validateStudioCard({ ...base, text: 'Haz ____.', effect: { id: 'x' }, tags: [] }).ok, false);
  assert.equal(validateStudioCard({ ...base, text: 'Haz X.', effect: { id: 'x' }, tags: [], responseFormat: 'cards' }).ok, false);
  assert.equal(validateStudioCard({ ...base, mode: 'familiar', text: 'Haz X.', effect: { id: 'x' }, tags: [] }).ok, false);
});
