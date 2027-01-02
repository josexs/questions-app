import type { QuestionHistoryByMode } from '@party/protocol';

export const MAX_QUESTION_IDS_PER_MODE = 200;

const MODES = ['familiar', 'adult', 'chaos'] as const;
type QuestionMode = (typeof MODES)[number];

function isQuestionMode(value: string): value is QuestionMode {
  return value === 'familiar' || value === 'adult' || value === 'chaos';
}

function uniqueIds(value: unknown, limit = MAX_QUESTION_IDS_PER_MODE): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}

/**
 * Normaliza el historial enviado por el cliente. Descarta claves desconocidas
 * (incluidos posibles alias/IP), valores no string y duplicados; nunca falla
 * la creación de la sala por un historial sucio.
 */
export function normalizeQuestionHistory(
  input?: QuestionHistoryByMode | null,
): QuestionHistoryByMode | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const source = input as Record<string, unknown>;
  const out: QuestionHistoryByMode = {};
  let changed = false;
  for (const mode of MODES) {
    const ids = uniqueIds(source[mode]);
    if (ids.length === 0) continue;
    out[mode] = ids;
    changed = true;
  }
  return changed ? out : undefined;
}

/** Fusiona historiales (creación, inicio y revancha) sin duplicar ids. */
export function mergeQuestionHistory(
  ...parts: Array<QuestionHistoryByMode | null | undefined>
): QuestionHistoryByMode {
  const out: QuestionHistoryByMode = {};
  for (const part of parts) {
    if (!part) continue;
    const source = part as Record<string, unknown>;
    for (const mode of MODES) {
      const incoming = uniqueIds(source[mode]);
      if (incoming.length === 0) continue;
      const current = uniqueIds(out[mode]);
      const seen = new Set(current);
      const merged = [...current];
      for (const id of incoming) {
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(id);
        if (merged.length >= MAX_QUESTION_IDS_PER_MODE) break;
      }
      out[mode] = merged;
    }
  }
  return out;
}

/** Añade las preguntas de una partida al historial de la sala, más recientes primero. */
export function appendQuestionsToHistory(
  current: QuestionHistoryByMode | null | undefined,
  questions: ReadonlyArray<{ id: string; mode: string }>,
): QuestionHistoryByMode {
  const byMode = new Map<QuestionMode, string[]>(
    MODES.map((mode) => [mode, uniqueIds(current?.[mode])]),
  );
  for (const question of questions) {
    if (!isQuestionMode(question.mode) || !question.id) continue;
    const ids = byMode.get(question.mode)!;
    if (ids.includes(question.id)) continue;
    ids.unshift(question.id);
    byMode.set(question.mode, ids.slice(0, MAX_QUESTION_IDS_PER_MODE));
  }
  const out: QuestionHistoryByMode = {};
  for (const mode of MODES) {
    const ids = byMode.get(mode)!;
    if (ids.length > 0) out[mode] = ids;
  }
  return out;
}