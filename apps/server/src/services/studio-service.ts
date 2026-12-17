import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canTransitionStudioStatus,
  MIN_UNIT_ANSWERS,
  normalizeCardText,
  validateProposalImport,
  validateProposalImportV2,
  validateQuestionUnit,
  validateStudioCard,
  type CardKind,
  type ProposalImport,
  type ProposalImportV2,
  type StudioStatus,
} from '@party/content';
import type {
  StudioCardDoc,
  StudioProposalDoc,
  StudioProposalItemDoc,
  StudioStore,
} from '../db/store.js';

export class StudioServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface StudioCardRow {
  id: string;
  kind: CardKind;
  mode: 'familiar' | 'adult' | 'chaos';
  response_format: 'cards' | 'free_text' | 'hybrid' | null;
  text: string;
  category: string;
  status: StudioStatus;
  source: 'base' | 'manual' | 'ai' | 'import';
  /** Efecto de juego (solo especiales; objeto opaco preservado íntegro). */
  effect: unknown;
  /** Rating original de la carta (p. ej. 'familiar' dentro del mazo adult). */
  contentRating: 'familiar' | 'adult';
  /** Tags originales completos. */
  tags: string[];
  /** Unidad editorial (nuevo modelo): respuestas propias anidadas. Vacío = tarjeta plana legada. */
  answers: Array<{ id: string; text: string; category: string; created_at: string; updated_at: string }>;
  /** Solo preguntas unidad: admite respuesta libre además de elegir carta. */
  allow_free_text: boolean | null;
  /** true si la pregunta sigue el modelo unidad (respuestas propias). */
  is_unit: boolean;
  created_at: string;
  updated_at: string;
}

export interface StudioProposalRow {
  id: string;
  mode: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
  item_count: number;
  pending_count: number;
}

const nowIso = () => new Date().toISOString();
const uid = () => crypto.randomUUID();

const PACK_FILES: Record<string, string> = {
  familiar: 'base-familiar.json',
  adult: 'base-adult.json',
  chaos: 'base-chaos.json',
};

const QUESTION_PREFIX: Record<string, string> = { familiar: 'fq', adult: 'aq', chaos: 'cq' };
const ANSWER_PREFIX: Record<string, string> = { familiar: 'fa', adult: 'aa', chaos: 'ca' };

function docToRow(d: StudioCardDoc): StudioCardRow {
  const answers = Array.isArray(d.answers) ? d.answers : [];
  return {
    id: d._id,
    kind: d.kind,
    mode: d.mode,
    response_format: d.responseFormat,
    text: d.text,
    category: d.category,
    status: d.status,
    source: d.source,
    effect: d.effect,
    contentRating: d.contentRating ?? (d.mode === 'adult' ? 'adult' : 'familiar'),
    tags: Array.isArray(d.tags) ? d.tags : [],
    answers: answers.map((a) => ({ id: a.id, text: a.text, category: a.category, created_at: a.createdAt, updated_at: a.updatedAt })),
    allow_free_text: d.kind === 'question' && Array.isArray(d.answers) ? (d.allowFreeText ?? true) : null,
    is_unit: d.kind === 'question' && Array.isArray(d.answers),
    created_at: d.createdAt,
    updated_at: d.updatedAt,
  };
}

/** Una pregunta es unidad editorial si trae respuestas propias anidadas. */
function isUnitDoc(d: { kind: string; answers?: unknown }): boolean {
  return d.kind === 'question' && Array.isArray(d.answers);
}

/**
 * Content Studio: biblioteca editorial y propuestas.
 *
 * - MongoDB es la única fuente editorial y de runtime: solo las tarjetas con
 *   estado `published` entran en los mazos. Sin fallback a JSON.
 * - El arranque de producción NO siembra nada (`seedFromBasePacks` es solo
 *   apoyo de tests sobre BDs aisladas): una base vacía permanece vacía.
 * - Publicar es cambiar el estado a `published` (el motor recarga los mazos
 *   al instante); no hay snapshots ni rollback: la revisión humana previa
 *   es la única red de seguridad.
 */
export class StudioService {
  constructor(
    private store: StudioStore,
    private packsDir: string,
  ) {}

  // ---------------- seed ----------------

  /**
   * Siembra/repara studio_cards desde los base-*.json (IDs y contenido
   * intactos, incluidos especiales con effect/rating/tags originales).
   * Idempotente: solo inserta lo ausente y rellena campos de instalaciones previas.
   *
   * SOLO APOYO DE TESTS sobre MongoDB en memoria: el arranque de producción
   * no lo invoca (MongoDB es la única fuente; una base vacía permanece vacía).
   * Las cartas sembradas entran como BORRADOR, nunca publicadas: la biblioteca
   * no se rellena sola; publicar es siempre una decisión editorial explícita
   * (el motor solo juega con `published`). No toca el `status` existente.
   */
  async seedFromBasePacks(): Promise<{ seeded: boolean; count: number }> {
    const ts = nowIso();
    let touched = 0;
    const seenInPacks = new Set<string>();
    for (const [mode, file] of Object.entries(PACK_FILES)) {
      const raw = JSON.parse(fs.readFileSync(path.join(this.packsDir, file), 'utf8')) as {
        cards: Array<{ id: string; type: string; text: string; tags?: string[]; responseFormat?: string; contentRating?: string; effect?: unknown }>;
      };
      for (const c of raw.cards) {
        if (c.type !== 'question' && c.type !== 'answer' && c.type !== 'special') continue;
        seenInPacks.add(`${mode}:${c.id}`);
        const existing = await this.store.findCard(c.id);
        const rating = (c.contentRating ?? (mode === 'adult' ? 'adult' : 'familiar')) as 'familiar' | 'adult';
        const tags = c.tags ?? [];
        if (!existing) {
          await this.store.insertCard({
            _id: c.id,
            kind: c.type as CardKind,
            mode: mode as StudioCardDoc['mode'],
            responseFormat: (c.type === 'question' ? (c.responseFormat ?? null) : null) as StudioCardDoc['responseFormat'],
            text: c.text,
            category: c.tags?.[0] ?? 'general',
            status: 'draft',
            source: 'base',
            effect: c.type === 'special' ? (c.effect ?? null) : undefined,
            contentRating: rating,
            tags,
            createdAt: ts,
            updatedAt: ts,
          });
          touched++;
        } else {
          // Rellena campos de instalaciones previas sin tocar el resto.
          const patch: Partial<StudioCardDoc> = {};
          if (existing.effect === undefined && c.type === 'special') patch.effect = c.effect ?? null;
          if (existing.contentRating == null) patch.contentRating = rating;
          if (!Array.isArray(existing.tags)) patch.tags = tags;
          if (Object.keys(patch).length > 0) {
            await this.store.updateCard(c.id, { ...patch, updatedAt: ts });
            touched++;
          }
        }
      }
    }
    const total = await this.store.countCards();
    return { seeded: touched > 0 && total > 0, count: total };
  }

  // ---------------- biblioteca ----------------

  async listCards(filters: { mode?: string; kind?: string; status?: string; category?: string; rating?: string; search?: string; limit?: number; offset?: number } = {}): Promise<{ cards: StudioCardRow[]; total: number }> {
    const { cards, total } = await this.store.listCards(filters);
    return { cards: cards.map(docToRow), total };
  }

  async getCard(id: string): Promise<StudioCardRow> {
    const doc = await this.store.findCard(id);
    if (!doc) throw new StudioServiceError('NOT_FOUND', 'Carta no encontrada.');
    return docToRow(doc);
  }

  async listCategories(mode?: string): Promise<string[]> {
    return this.store.listCategories(mode);
  }

  async countsByStatus(): Promise<Array<{ status: string; count: number }>> {
    return this.store.countsByStatus();
  }

  async getHistory(id: string): Promise<Array<{ changed_at: string; change: string; note: string }>> {
    await this.getCard(id);
    const rows = await this.store.listHistory(id);
    return rows.map((r) => ({ changed_at: r.changedAt, change: r.change, note: r.note }));
  }

  /**
   * Vista previa editorial: renderiza la pregunta con sus respuestas.
   * Las unidades usan sus respuestas propias; las planas usan respuestas
   * publicadas reales del mismo modo. Solo lectura.
   */
  async previewCombos(id: string, count = 5): Promise<{
    card: StudioCardRow;
    combos: Array<{ answerId: string; answerText: string; rendered: string }>;
  }> {
    const card = await this.getCard(id);
    if (card.kind !== 'question') {
      throw new StudioServiceError('INVALID_CARD', 'Solo las preguntas tienen combinaciones.');
    }
    const n = Math.min(Math.max(Math.floor(count) || 5, 1), 20);
    const own = card.is_unit ? card.answers : [];
    const pool = own.length > 0
      ? own.slice(0, n)
      : (await this.listCards({ mode: card.mode, kind: 'answer', status: 'published', limit: n, offset: 0 })).cards;
    const combos = pool.map((a) => ({
      answerId: a.id,
      answerText: a.text,
      rendered: card.is_unit || card.response_format === 'free_text' ? a.text : card.text.replace('____', a.text),
    }));
    return { card, combos };
  }

  private async history(cardId: string, change: string, note = ''): Promise<void> {
    await this.store.addHistory(cardId, nowIso(), change, note);
  }

  private async existingTexts(mode: string, kind: CardKind, excludeId?: string): Promise<string[]> {
    const rows = await this.store.existingTexts(mode, kind, excludeId);
    return rows.map((t) => normalizeCardText(t));
  }

  async createCard(input: { kind: CardKind; mode: StudioCardRow['mode']; responseFormat?: 'cards' | 'free_text' | 'hybrid' | undefined; text: string; category: string; id?: string | undefined; answers?: Array<{ text: string; category?: string | undefined }> | undefined; allowFreeText?: boolean | undefined }): Promise<{ card: StudioCardRow; warnings: unknown[] }> {
    if (input.kind === 'special') {
      throw new StudioServiceError('INVALID_CARD', 'Las cartas especiales solo proceden del mazo base y no se crean desde el Studio.');
    }
    const id = input.id?.trim() || (await this.generateId(input.mode, input.kind));
    if (await this.store.findCard(id)) {
      throw new StudioServiceError('DUPLICATE_ID', `Ya existe una carta con ID ${id}.`);
    }
    // Modelo unidad: pregunta con respuestas propias (sin marcador ____).
    if (input.kind === 'question' && (input.answers !== undefined || input.allowFreeText !== undefined)) {
      return this.createUnitQuestion(id, input);
    }
    const candidate = {
      id,
      kind: input.kind,
      mode: input.mode,
      responseFormat: input.kind === 'question' ? input.responseFormat : undefined,
      text: input.text.trim(),
      category: (input.category || 'general').trim().slice(0, 40) || 'general',
      status: 'draft' as const,
      source: 'manual' as const,
      tags: [(input.category || 'general').trim().slice(0, 40) || 'general', 'studio'],
    };
    const result = validateStudioCard(candidate, await this.existingTexts(input.mode, input.kind));
    if (!result.ok) {
      throw new StudioServiceError('INVALID_CARD', result.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const ts = nowIso();
    await this.store.insertCard({
      _id: id,
      kind: input.kind,
      mode: input.mode,
      responseFormat: candidate.responseFormat ?? null,
      text: candidate.text,
      category: candidate.category,
      status: 'draft',
      source: 'manual',
      effect: undefined,
      contentRating: input.mode === 'adult' ? 'adult' : 'familiar',
      tags: [candidate.category, 'studio'],
      createdAt: ts,
      updatedAt: ts,
    });
    await this.history(id, 'created', 'Creada manualmente en Content Studio.');
    return { card: await this.getCard(id), warnings: result.warnings };
  }

  /**
   * Crea una pregunta unidad (nuevo modelo editorial): texto sin marcador
   * y respuestas propias anidadas. Entra como borrador; publicar exige el
   * mínimo de respuestas (ver setStatus).
   */
  private async createUnitQuestion(id: string, input: { mode: StudioCardRow['mode']; text: string; category: string; answers?: Array<{ text: string; category?: string | undefined }> | undefined; allowFreeText?: boolean | undefined }): Promise<{ card: StudioCardRow; warnings: unknown[] }> {
    const ts = nowIso();
    const rawAnswers = (input.answers ?? []).map((a, i) => ({
      id: `${id}-a${i + 1}`,
      text: (a.text ?? '').trim(),
      category: (a.category || input.category || 'general').trim().slice(0, 40) || 'general',
      createdAt: ts,
      updatedAt: ts,
    }));
    const check = validateQuestionUnit(
      { text: input.text.trim(), answers: rawAnswers, allowFreeText: input.allowFreeText ?? true },
      await this.existingTexts(input.mode, 'question'),
      {},
    );
    if (!check.ok) {
      throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    await this.store.insertCard({
      _id: id,
      kind: 'question',
      mode: input.mode,
      responseFormat: null,
      text: input.text.trim(),
      category: (input.category || 'general').trim().slice(0, 40) || 'general',
      status: 'draft',
      source: 'manual',
      effect: undefined,
      contentRating: input.mode === 'adult' ? 'adult' : 'familiar',
      tags: [(input.category || 'general').trim().slice(0, 40) || 'general', 'studio'],
      answers: rawAnswers,
      allowFreeText: input.allowFreeText ?? true,
      createdAt: ts,
      updatedAt: ts,
    });
    await this.history(id, 'created', 'Pregunta unidad creada en Content Studio.');
    return { card: await this.getCard(id), warnings: check.warnings };
  }

  private async requireEditableUnit(id: string) {
    const doc = await this.store.findCard(id);
    if (!doc) throw new StudioServiceError('NOT_FOUND', 'Carta no encontrada.');
    if (!isUnitDoc(doc)) throw new StudioServiceError('INVALID_STATE', 'Solo las preguntas unidad tienen respuestas propias.');
    // Las publicadas SÍ se editan: las partidas en curso usan snapshots
    // propios y no se ven afectadas; los mazos se recargan tras cada cambio.
    return doc;
  }

  /** Añade una respuesta propia a una pregunta unidad (borrador o publicada). */
  async addAnswer(questionId: string, input: { text: string; category?: string | undefined }): Promise<{ card: StudioCardRow; answer: { id: string; text: string; category: string } }> {
    const doc = await this.requireEditableUnit(questionId);
    const current = (doc.answers ?? []).map((a) => ({ id: a.id, text: a.text, category: a.category }));
    const ts = nowIso();
    const next = [...current, { id: `${questionId}-a${current.length + 1}`, text: (input.text ?? '').trim(), category: (input.category || doc.category).slice(0, 40) }];
    // Evita colisiones de ID si hubo borrados intermedios.
    const taken = new Set(current.map((a) => a.id));
    let n = current.length + 1;
    while (taken.has(`${questionId}-a${n}`)) n++;
    next[next.length - 1]!.id = `${questionId}-a${n}`;
    const check = validateQuestionUnit({ text: doc.text, answers: next, allowFreeText: doc.allowFreeText ?? true }, [], {});
    if (!check.ok) {
      throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const saved = { ...next[next.length - 1]!, createdAt: ts, updatedAt: ts };
    await this.store.updateCard(questionId, {
      answers: [...(doc.answers ?? []), saved],
      updatedAt: ts,
    });
    await this.history(questionId, 'answer-added', saved.text.slice(0, 120));
    return { card: await this.getCard(questionId), answer: { id: saved.id, text: saved.text, category: saved.category } };
  }

  /** Edita texto/categoría de una respuesta propia (borrador o publicada). */
  async updateAnswer(questionId: string, answerId: string, patch: { text?: string | undefined; category?: string | undefined }): Promise<{ card: StudioCardRow }> {
    const doc = await this.requireEditableUnit(questionId);
    const found = (doc.answers ?? []).find((a) => a.id === answerId);
    if (!found) throw new StudioServiceError('NOT_FOUND', 'Respuesta no encontrada en esta pregunta.');
    const next = (doc.answers ?? []).map((a) => ({
      id: a.id,
      text: a.id === answerId ? ((patch.text ?? a.text).trim()) : a.text,
      category: a.id === answerId ? ((patch.category ?? a.category).slice(0, 40)) : a.category,
    }));
    const check = validateQuestionUnit({ text: doc.text, answers: next, allowFreeText: doc.allowFreeText ?? true }, [], {});
    if (!check.ok) {
      throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const ts = nowIso();
    await this.store.updateCard(questionId, {
      answers: (doc.answers ?? []).map((a) => (a.id === answerId
        ? { ...a, text: (patch.text ?? a.text).trim(), category: (patch.category ?? a.category).slice(0, 40), updatedAt: ts }
        : a)),
      updatedAt: ts,
    });
    await this.history(questionId, 'answer-edited', answerId);
    return { card: await this.getCard(questionId) };
  }

  /** Elimina una respuesta propia. En publicadas se exige mantener el mínimo. */
  async deleteAnswer(questionId: string, answerId: string): Promise<{ card: StudioCardRow; deleted: boolean }> {
    const doc = await this.requireEditableUnit(questionId);
    if (!(doc.answers ?? []).some((a) => a.id === answerId)) {
      throw new StudioServiceError('NOT_FOUND', 'Respuesta no encontrada en esta pregunta.');
    }
    if (doc.status === 'published' && (doc.answers ?? []).length <= MIN_UNIT_ANSWERS) {
      throw new StudioServiceError('INVALID_STATE', `La unidad publicada necesita al menos ${MIN_UNIT_ANSWERS} respuestas: añade antes de eliminar.`);
    }
    const ts = nowIso();
    await this.store.updateCard(questionId, {
      answers: (doc.answers ?? []).filter((a) => a.id !== answerId),
      updatedAt: ts,
    });
    await this.history(questionId, 'answer-deleted', answerId);
    return { card: await this.getCard(questionId), deleted: true };
  }

  async updateCard(id: string, patch: { text?: string | undefined; category?: string | undefined; responseFormat?: 'cards' | 'free_text' | 'hybrid' | undefined; allowFreeText?: boolean | undefined }): Promise<{ card: StudioCardRow; warnings: unknown[] }> {
    const current = await this.getCard(id);
    if (current.kind === 'special') {
      throw new StudioServiceError('INVALID_STATE', 'Las cartas especiales son de solo lectura: conservan el efecto de juego original.');
    }
    // Las publicadas SÍ se editan: las partidas en curso usan snapshots
    // propios y no se ven afectadas; las rutas recargan mazos tras el cambio.
    // Unidades editoriales: el texto nunca lleva marcador; las respuestas se gestionan aparte.
    // allowFreeText sí es editable (no publicadas): cambia cómo se juega la unidad.
    if (current.is_unit) {
      const nextText = (patch.text ?? current.text).trim();
      const nextCategory = (patch.category ?? current.category).trim() || 'general';
      const nextFree = patch.allowFreeText ?? current.allow_free_text ?? true;
      const check = validateQuestionUnit(
        { text: nextText, answers: current.answers.map((a) => ({ id: a.id, text: a.text, category: a.category })), allowFreeText: nextFree },
        await this.existingTexts(current.mode, current.kind, id),
        {},
      );
      if (!check.ok) {
        throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
      }
      const ts = nowIso();
      await this.store.updateCard(id, { text: nextText, category: nextCategory, allowFreeText: nextFree, updatedAt: ts });
      await this.history(id, 'edited', 'Texto/categoría/respuesta-libre actualizados (unidad).');
      return { card: await this.getCard(id), warnings: check.warnings };
    }
    const next = {
      ...current,
      text: (patch.text ?? current.text).trim(),
      category: (patch.category ?? current.category).trim() || 'general',
      responseFormat: current.kind === 'question' ? (patch.responseFormat ?? current.response_format ?? undefined) : undefined,
    };
    const result = validateStudioCard(
      { id, kind: current.kind, mode: current.mode, responseFormat: next.responseFormat ?? undefined, text: next.text, category: next.category, status: current.status, source: current.source, tags: current.tags },
      await this.existingTexts(current.mode, current.kind, id),
    );
    if (!result.ok) {
      throw new StudioServiceError('INVALID_CARD', result.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const ts = nowIso();
    // Tags gestionados por el Studio ([categoria, 'studio']) siguen a la categoría;
    // los tags originales del mazo base se conservan intactos.
    const update: Partial<StudioCardDoc> = {
      text: next.text,
      category: next.category,
      responseFormat: next.responseFormat ?? null,
      updatedAt: ts,
    };
    if (current.tags.length === 2 && current.tags[0] === current.category && current.tags[1] === 'studio') {
      update.tags = [next.category, 'studio'];
    }
    await this.store.updateCard(id, update);
    await this.history(id, 'edited', `Texto/categoría actualizados.`);
    return { card: await this.getCard(id), warnings: result.warnings };
  }

  async duplicateCard(id: string): Promise<StudioCardRow> {
    const current = await this.getCard(id);
    if (current.kind === 'special') {
      throw new StudioServiceError('INVALID_STATE', 'Las cartas especiales no se duplican desde el Studio.');
    }
    const newId = await this.generateId(current.mode, current.kind);
    const ts = nowIso();
    await this.store.insertCard({
      _id: newId,
      kind: current.kind,
      mode: current.mode,
      responseFormat: current.response_format,
      text: current.text,
      category: current.category,
      status: 'draft',
      source: 'manual',
      effect: undefined,
      contentRating: current.contentRating,
      tags: current.tags,
      ...(current.is_unit
        ? {
          answers: current.answers.map((a, i) => ({ id: `${newId}-a${i + 1}`, text: a.text, category: a.category, createdAt: ts, updatedAt: ts })),
          allowFreeText: current.allow_free_text ?? true,
        }
        : {}),
      createdAt: ts,
      updatedAt: ts,
    });
    await this.history(newId, 'duplicated', `Duplicada de ${id}.`);
    return this.getCard(newId);
  }

  async setStatus(id: string, to: StudioStatus): Promise<StudioCardRow> {
    const current = await this.getCard(id);
    if (!canTransitionStudioStatus(current.status, to)) {
      throw new StudioServiceError('INVALID_STATE', `Transición no permitida: ${current.status} → ${to}.`);
    }
    // Publicar una unidad exige el conjunto mínimo de respuestas propias.
    if (to === 'published' && current.is_unit && current.answers.length < MIN_UNIT_ANSWERS) {
      throw new StudioServiceError('INVALID_STATE', `La unidad necesita al menos ${MIN_UNIT_ANSWERS} respuestas para publicarse (tiene ${current.answers.length}).`);
    }
    const ts = nowIso();
    await this.store.updateCard(id, { status: to, updatedAt: ts });
    await this.history(id, `status:${current.status}->${to}`, '');
    return this.getCard(id);
  }

  /**
   * Elimina una tarjeta y su historial asociado.
   *
   * Reglas: nunca una publicada (despublicar primero: draft o archivar),
   * nunca una especial (solo lectura) y nunca una vinculada como resultado
   * de una propuesta aprobada (archivar en su lugar para no romper el linaje).
   */
  async deleteCard(id: string): Promise<{ deletedHistory: number }> {
    const current = await this.getCard(id);
    if (current.kind === 'special') {
      throw new StudioServiceError('INVALID_STATE', 'Las cartas especiales no se eliminan: son de solo lectura.');
    }
    if (current.status === 'published') {
      throw new StudioServiceError('INVALID_STATE', 'Despublica la carta antes de eliminarla (draft o archivada).');
    }
    const linked = await this.store.countProposalItemsByCardId(id);
    if (linked > 0) {
      throw new StudioServiceError('INVALID_STATE', `La tarjeta está vinculada a ${linked} ítem(s) de propuesta aprobado(s): archívala en su lugar.`);
    }
    await this.store.deleteCard(id);
    const deletedHistory = await this.store.deleteHistoryByCard(id);
    return { deletedHistory };
  }

  private async generateId(mode: string, kind: CardKind): Promise<string> {
    const prefix = kind === 'question' ? QUESTION_PREFIX[mode] : ANSWER_PREFIX[mode];
    for (let i = 0; i < 20; i++) {
      const id = `${prefix}-ai-${crypto.randomBytes(3).toString('hex')}`;
      if (!(await this.store.findCard(id))) return id;
    }
    throw new StudioServiceError('ID_COLLISION', 'No se pudo generar un ID único, reintenta.');
  }

  // ---------------- propuestas ----------------

  async importProposal(raw: unknown): Promise<{ proposalId: string; accepted: number }> {
    const version = (raw as { version?: unknown } | null)?.version;
    if (version === 'studio-proposals/2') {
      return this.importProposalV2(raw);
    }
    const result = validateProposalImport(raw);
    if (!result.ok) {
      throw new StudioServiceError('INVALID_PROPOSAL', result.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const data: ProposalImport = result.data;
    const ts = nowIso();
    const proposalId = uid();
    await this.store.insertProposal({
      _id: proposalId,
      mode: data.mode,
      title: data.title,
      status: 'pending',
      raw,
      createdAt: ts,
      updatedAt: ts,
    });
    for (const item of data.items) {
      await this.store.insertProposalItem({
        _id: uid(),
        proposalId,
        kind: item.kind,
        text: item.text.trim(),
        responseFormat: item.responseFormat ?? null,
        category: (item.category || 'general').slice(0, 40),
        status: 'pending',
        combos: item.combos,
        note: item.note,
        cardId: null,
        createdAt: ts,
        updatedAt: ts,
      });
    }
    return { proposalId, accepted: data.items.length };
  }

  /**
   * Importa una propuesta v2 (unidades editoriales: pregunta + respuestas).
   * Cada ítem entra pendiente; la aprobación crea la unidad en approved.
   */
  async importProposalV2(raw: unknown): Promise<{ proposalId: string; accepted: number }> {
    const result = validateProposalImportV2(raw);
    if (!result.ok) {
      throw new StudioServiceError('INVALID_PROPOSAL', result.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const data: ProposalImportV2 = result.data;
    const ts = nowIso();
    const proposalId = uid();
    await this.store.insertProposal({
      _id: proposalId,
      mode: data.mode,
      title: data.title,
      status: 'pending',
      raw,
      createdAt: ts,
      updatedAt: ts,
    });
    for (const item of data.items) {
      await this.store.insertProposalItem({
        _id: uid(),
        proposalId,
        kind: 'question',
        text: item.text.trim(),
        responseFormat: null,
        category: (item.category || 'general').slice(0, 40),
        status: 'pending',
        combos: [],
        note: item.note,
        cardId: null,
        answers: item.answers.map((a) => ({ text: a.text.trim(), category: (a.category || item.category || 'general').slice(0, 40), note: a.note })),
        allowFreeText: item.allowFreeText,
        createdAt: ts,
        updatedAt: ts,
      });
    }
    return { proposalId, accepted: data.items.length };
  }

  async listProposals(): Promise<StudioProposalRow[]> {
    const rows = await this.store.listProposals();
    return rows.map((p) => ({
      id: p._id, mode: p.mode, title: p.title, status: p.status,
      created_at: p.createdAt, updated_at: p.updatedAt,
      item_count: p.itemCount, pending_count: p.pendingCount,
    }));
  }

  async getProposal(id: string): Promise<{ proposal: Record<string, string>; items: Array<Record<string, string | boolean | null>> }> {
    const proposal = await this.store.findProposal(id);
    if (!proposal) throw new StudioServiceError('NOT_FOUND', 'Propuesta no encontrada.');
    const items = await this.store.listProposalItems(id);
    return {
      proposal: {
        id: proposal._id, mode: proposal.mode, title: proposal.title, status: proposal.status,
        raw_json: JSON.stringify(proposal.raw), created_at: proposal.createdAt, updated_at: proposal.updatedAt,
      },
      items: items.map((it) => ({
        id: it._id,
        proposal_id: it.proposalId,
        kind: it.kind,
        text: it.text,
        response_format: it.responseFormat,
        category: it.category,
        status: it.status,
        combos_json: JSON.stringify(it.combos ?? []),
        answers_json: it.answers ? JSON.stringify(it.answers) : null,
        allow_free_text: it.allowFreeText ?? null,
        note: it.note,
        card_id: it.cardId,
        created_at: it.createdAt,
        updated_at: it.updatedAt,
      })),
    };
  }

  async updateProposalItem(itemId: string, patch: { text?: string | undefined; category?: string | undefined; answers?: Array<{ text: string; category: string; note: string }> | undefined; allowFreeText?: boolean | undefined }): Promise<Record<string, unknown>> {
    const item = await this.store.findProposalItem(itemId);
    if (!item) throw new StudioServiceError('NOT_FOUND', 'Ítem no encontrado.');
    if (item.status !== 'pending' && item.status !== 'edited') {
      throw new StudioServiceError('INVALID_STATE', 'Solo se editan ítems pendientes.');
    }
    if (patch.answers !== undefined && (!item.answers || item.kind !== 'question')) {
      throw new StudioServiceError('INVALID_STATE', 'Solo las unidades editoriales (pregunta con respuestas) admiten edición de respuestas.');
    }
    if (patch.allowFreeText !== undefined && (!item.answers || item.kind !== 'question')) {
      throw new StudioServiceError('INVALID_STATE', 'Solo las unidades editoriales admiten allowFreeText.');
    }

    const text = (patch.text ?? item.text).trim();
    const category = (patch.category ?? item.category).slice(0, 40);
    const allowFreeText = patch.allowFreeText ?? item.allowFreeText ?? true;

    let answers = item.answers;
    if (item.kind === 'question' && item.answers) {
      if (patch.answers) {
        // Reemplazo completo explícito: no se heredan metadatos por índice.
        const nextAnswers = patch.answers.map((a) => ({
          text: a.text.trim(),
          category: a.category.trim().slice(0, 40),
          note: a.note.slice(0, 280),
        }));
        const check = validateQuestionUnit(
          { text, answers: nextAnswers, allowFreeText },
          [],
          {},
        );
        if (!check.ok) {
          throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
        }
        answers = nextAnswers;
      } else {
        // Sin `answers`: conservar respuestas existentes exactamente.
        const check = validateQuestionUnit(
          { text, answers: item.answers.map((a) => ({ text: a.text, category: a.category, note: a.note ?? '' })), allowFreeText },
          [],
          {},
        );
        if (!check.ok) {
          throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
        }
        answers = item.answers;
      }
    } else {
      // Ítems v1 (legado): mantener validación previa solo para texto/categoría.
      if (text.length < 2 || text.length > 280) throw new StudioServiceError('INVALID_CARD', 'Texto fuera de rango 2-280.');
      if (item.kind === 'question') {
        const blanks = (text.match(/____/g) ?? []).length;
        const fmt = item.responseFormat;
        if (fmt === 'free_text' ? blanks !== 0 : blanks !== 1) {
          throw new StudioServiceError('INVALID_CARD', 'Marcador ____ inválido para el tipo indicado.');
        }
      }
    }

    const ts = nowIso();
    const dbPatch: Partial<StudioProposalItemDoc> = {
      text,
      category,
      status: 'edited',
      updatedAt: ts,
    };
    if (item.kind === 'question' && item.answers) {
      if (patch.answers) dbPatch.answers = answers;
      if (patch.allowFreeText !== undefined) dbPatch.allowFreeText = allowFreeText;
    }
    await this.store.updateProposalItem(itemId, dbPatch);
    const updated = await this.store.findProposalItem(itemId);
    if (!updated) throw new StudioServiceError('NOT_FOUND', 'Ítem no encontrado.');
    return {
      id: updated._id, proposal_id: updated.proposalId, kind: updated.kind, text: updated.text,
      response_format: updated.responseFormat, category: updated.category, status: updated.status,
      combos_json: JSON.stringify(updated.combos ?? []), answers_json: updated.answers ? JSON.stringify(updated.answers) : null,
      allow_free_text: updated.allowFreeText ?? null, note: updated.note, card_id: updated.cardId,
      created_at: updated.createdAt, updated_at: updated.updatedAt,
    };
  }

  /**
   * Aprueba un ítem: crea la tarjeta editorial en estado approved (NO publica).
   * Devuelve los avisos (p. ej. duplicado) sin bloquear: la revisión manual decide.
   */
  async approveProposalItem(itemId: string): Promise<{ card: StudioCardRow; warnings: unknown[] }> {
    const item = await this.store.findProposalItem(itemId);
    if (!item) throw new StudioServiceError('NOT_FOUND', 'Ítem no encontrado.');
    if (item.status === 'approved') throw new StudioServiceError('INVALID_STATE', 'El ítem ya está aprobado.');
    if (item.status === 'rejected') throw new StudioServiceError('INVALID_STATE', 'El ítem está rechazado.');
    const proposal = await this.store.findProposal(item.proposalId);
    if (!proposal) throw new StudioServiceError('NOT_FOUND', 'Propuesta no encontrada.');
    // Unidad v2: crea la pregunta con sus respuestas en approved (NO publica).
    if (item.kind === 'question' && item.answers) {
      return this.approveUnitItem(item, proposal.mode as StudioCardRow['mode']);
    }
    const kind = item.kind;
    const mode = proposal.mode as StudioCardRow['mode'];
    // Revalida el texto final contra el mazo real (duplicados incluidos).
    const candidate = {
      id: await this.generateId(mode, kind),
      kind,
      mode,
      responseFormat: item.responseFormat ?? undefined,
      text: item.text,
      category: item.category || 'general',
      status: 'approved' as const,
      source: 'ai' as const,
      tags: [item.category || 'general', 'studio'],
    };
    const check = validateStudioCard(
      { ...candidate, responseFormat: kind === 'question' ? candidate.responseFormat : undefined },
      await this.existingTexts(mode, kind),
    );
    if (!check.ok) {
      throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    const ts = nowIso();
    await this.store.insertCard({
      _id: candidate.id,
      kind,
      mode,
      responseFormat: candidate.responseFormat ?? null,
      text: candidate.text,
      category: candidate.category,
      status: 'approved',
      source: 'ai',
      effect: undefined,
      contentRating: mode === 'adult' ? 'adult' : 'familiar',
      tags: [candidate.category, 'studio'],
      createdAt: ts,
      updatedAt: ts,
    });
    await this.history(candidate.id, 'approved-from-proposal', `Desde propuesta ${item.proposalId}.`);
    await this.store.updateProposalItem(itemId, { status: 'approved', cardId: candidate.id, updatedAt: ts });
    await this.store.refreshProposalStatus(item.proposalId);
    return { card: await this.getCard(candidate.id), warnings: check.warnings };
  }

  /**
   * Aprueba un ítem unidad v2: crea la pregunta con sus respuestas propias
   * en estado approved (NO publica; publicar exige el mínimo de respuestas).
   */
  private async approveUnitItem(item: { _id: string; proposalId: string; text: string; category: string; answers?: Array<{ text: string; category?: string | undefined; note?: string | undefined }> | undefined; allowFreeText?: boolean | undefined }, mode: StudioCardRow['mode']): Promise<{ card: StudioCardRow; warnings: unknown[] }> {
    const id = await this.generateId(mode, 'question');
    const ts = nowIso();
    const answers = (item.answers ?? []).map((a, i) => ({
      id: `${id}-a${i + 1}`,
      text: a.text.trim(),
      category: (a.category || item.category || 'general').slice(0, 40),
      createdAt: ts,
      updatedAt: ts,
    }));
    const check = validateQuestionUnit(
      { text: item.text.trim(), answers, allowFreeText: item.allowFreeText ?? true },
      await this.existingTexts(mode, 'question'),
      {},
    );
    if (!check.ok) {
      throw new StudioServiceError('INVALID_CARD', check.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    }
    await this.store.insertCard({
      _id: id,
      kind: 'question',
      mode,
      responseFormat: null,
      text: item.text.trim(),
      category: (item.category || 'general').slice(0, 40),
      status: 'approved',
      source: 'ai',
      effect: undefined,
      contentRating: mode === 'adult' ? 'adult' : 'familiar',
      tags: [(item.category || 'general').slice(0, 40), 'studio'],
      answers,
      allowFreeText: item.allowFreeText ?? true,
      createdAt: ts,
      updatedAt: ts,
    });
    await this.history(id, 'approved-from-proposal', `Unidad aprobada desde propuesta ${item.proposalId}.`);
    await this.store.updateProposalItem(item._id, { status: 'approved', cardId: id, updatedAt: ts });
    await this.store.refreshProposalStatus(item.proposalId);
    return { card: await this.getCard(id), warnings: check.warnings };
  }

  async rejectProposalItem(itemId: string): Promise<void> {
    const item = await this.store.findProposalItem(itemId);
    if (!item) throw new StudioServiceError('NOT_FOUND', 'Ítem no encontrado.');
    if (item.status === 'approved') throw new StudioServiceError('INVALID_STATE', 'El ítem ya está aprobado.');
    await this.store.updateProposalItem(itemId, { status: 'rejected', updatedAt: nowIso() });
    await this.store.refreshProposalStatus(item.proposalId);
  }

  /**
   * Elimina una propuesta y todos sus ítems.
   * Reglas: nunca si algún ítem está aprobado (vinculado a una tarjeta:
   * elimina o archiva primero la tarjeta derivada). No toca tarjetas.
   */
  async deleteProposal(proposalId: string): Promise<{ deletedItems: number }> {
    const proposal = await this.store.findProposal(proposalId);
    if (!proposal) throw new StudioServiceError('NOT_FOUND', 'Propuesta no encontrada.');
    const items = await this.store.listProposalItems(proposalId);
    const approved = items.filter((i) => i.status === 'approved');
    if (approved.length > 0) {
      throw new StudioServiceError('INVALID_STATE', `La propuesta tiene ${approved.length} ítem(s) aprobado(s) vinculado(s) a tarjetas: elimínalos antes desde la biblioteca.`);
    }
    const deletedItems = await this.store.deleteProposal(proposalId);
    return { deletedItems };
  }

}
