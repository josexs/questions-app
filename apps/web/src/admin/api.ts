/** Cliente HTTP del Content Studio. Usa sesión admin por cookie HttpOnly. */
import { appConfig } from '../config';

export class AdminApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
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

export async function adminFetch<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const init: RequestInit = {
    method: opts.method ?? 'GET',
    headers,
    credentials: 'include',
  };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await fetch(`${appConfig.apiUrl}${path}`, init);
  return parseResponse<T>(res);
}

export interface AdminUser {
  id: string;
  username: string;
  role: 'admin';
}

export async function adminLogin(username: string, password: string): Promise<{ user: AdminUser }> {
  return adminFetch<{ ok: true; user: AdminUser }>('/admin/auth/login', {
    method: 'POST',
    body: { username, password },
  });
}

export async function adminLogout(): Promise<void> {
  await adminFetch<{ ok: true }>('/admin/auth/logout', { method: 'POST' });
}

export async function adminMe(): Promise<{ user: AdminUser }> {
  return adminFetch<{ user: AdminUser }>('/admin/auth/me');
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
