/** Cliente HTTP del Content Studio. Solo habla con /admin del backend. */
import { appConfig } from '../config';

const TOKEN_KEY = 'studio-admin-token';

export function getAdminToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setAdminToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* almacenamiento no disponible: la sesión sigue en memoria del llamador */
  }
}

export class AdminApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function adminFetch<T>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const token = opts.token ?? getAdminToken();
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['x-admin-token'] = token;
  const init: RequestInit = { method: opts.method ?? 'GET', headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await fetch(`${appConfig.apiUrl}${path}`, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error ?? `Error ${res.status}`;
    const code = (data as { code?: string } | null)?.code ?? 'UNKNOWN';
    throw new AdminApiError(msg, code, res.status);
  }
  return data as T;
}

export interface StudioUnitAnswer {
  id: string;
  text: string;
  category: string;
  created_at: string;
  updated_at: string;
}

export interface StudioCard {
  id: string;
  kind: 'question' | 'answer' | 'special';
  mode: 'familiar' | 'adult' | 'chaos';
  response_format: 'cards' | 'free_text' | 'hybrid' | null;
  text: string;
  category: string;
  status: 'draft' | 'pending' | 'approved' | 'published' | 'rejected' | 'inactive' | 'archived';
  source: string;
  created_at: string;
  updated_at: string;
  effect?: unknown;
  contentRating?: 'familiar' | 'adult';
  tags?: string[];
  /** Respuestas propias (solo preguntas unidad). Vacío = tarjeta plana legada. */
  answers?: StudioUnitAnswer[];
  allow_free_text?: boolean | null;
  is_unit?: boolean;
}

export const NEXT_STATUS: Record<StudioCard['status'], StudioCard['status'][]> = {
  draft: ['pending', 'inactive', 'archived'],
  pending: ['approved', 'rejected', 'draft', 'archived'],
  approved: ['published', 'pending', 'rejected', 'archived'],
  published: ['inactive', 'draft', 'archived'],
  rejected: ['draft', 'archived'],
  inactive: ['draft', 'archived'],
  archived: ['draft'],
};
