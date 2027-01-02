import type { QuestionHistoryByMode } from '@party/protocol';

export type QuestionMode = 'familiar' | 'adult' | 'chaos';

export interface QuestionHistory {
  familiar: string[];
  adult: string[];
  chaos: string[];
}

export interface QuestionHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const QUESTION_HISTORY_STORAGE_KEY = 'caos.questionHistory.v1';

const MAX_PER_MODE = 100;
const MODES: readonly QuestionMode[] = ['familiar', 'adult', 'chaos'];

function defaultStorage(): QuestionHistoryStorage {
  if (typeof localStorage === 'undefined') {
    throw new Error('localStorage no disponible para el historial de preguntas.');
  }
  return localStorage;
}

function emptyHistory(): QuestionHistory {
  return { familiar: [], adult: [], chaos: [] };
}

function sanitize(value: unknown): QuestionHistory {
  const out = emptyHistory();
  if (!value || typeof value !== 'object') return out;
  const source = value as Partial<Record<QuestionMode, unknown>>;
  for (const mode of MODES) {
    const raw = source[mode];
    if (!Array.isArray(raw)) continue;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= MAX_PER_MODE) break;
    }
    out[mode] = ids;
  }
  return out;
}

function parse(raw: string | null): QuestionHistory {
  if (!raw) return emptyHistory();
  try {
    return sanitize(JSON.parse(raw));
  } catch {
    return emptyHistory();
  }
}

function save(history: QuestionHistory, storage: QuestionHistoryStorage): void {
  try {
    storage.setItem(QUESTION_HISTORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // Almacenamiento bloqueado o lleno: la partida sigue sin historial local.
  }
}

export function loadQuestionHistory(storage: QuestionHistoryStorage = defaultStorage()): QuestionHistory {
  return parse(storage.getItem(QUESTION_HISTORY_STORAGE_KEY));
}

export function recordQuestion(
  mode: QuestionMode,
  questionId: string,
  storage: QuestionHistoryStorage = defaultStorage(),
): void {
  if (!questionId) return;
  const history = loadQuestionHistory(storage);
  const current = history[mode];
  if (current.includes(questionId)) return;
  history[mode] = [questionId, ...current.filter((id) => id !== questionId)].slice(0, MAX_PER_MODE);
  save(history, storage);
}

export function questionHistoryPayload(
  storage: QuestionHistoryStorage = defaultStorage(),
): QuestionHistoryByMode {
  const history = loadQuestionHistory(storage);
  return {
    familiar: history.familiar,
    adult: history.adult,
    chaos: history.chaos,
  };
}