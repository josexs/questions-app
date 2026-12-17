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

export type AdminRole = 'owner' | 'editor';

export interface AdminUser {
  id: string;
  username: string;
  role: AdminRole;
}

export interface ManagedAdminUser extends AdminUser {
  disabledAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export async function adminLogin(username: string, password: string): Promise<{ user: AdminUser }> {
  const res = await adminFetch<{ ok: true; user: { id: string; username: string; role: string } }>('/admin/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  const role: AdminRole = res.user.role === 'editor' ? 'editor' : 'owner';
  return { user: { ...res.user, role } };
}

export async function adminLogout(): Promise<void> {
  await adminFetch<{ ok: true }>('/admin/auth/logout', { method: 'POST' });
}

export async function adminMe(): Promise<{ user: AdminUser }> {
  const res = await adminFetch<{ user: { id: string; username: string; role: string } }>('/admin/auth/me');
  const role: AdminRole = res.user.role === 'editor' ? 'editor' : 'owner';
  return { user: { ...res.user, role } };
}

export async function adminChangePassword(currentPassword: string, newPassword: string): Promise<void> {
  await adminFetch<{ ok: true }>('/admin/auth/change-password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}

export async function adminListUsers(): Promise<{ users: ManagedAdminUser[] }> {
  return adminFetch<{ users: ManagedAdminUser[] }>('/admin/users');
}

export async function adminCreateUser(input: { username: string; password: string; role: AdminRole }): Promise<{ user: AdminUser }> {
  return adminFetch<{ user: AdminUser }>('/admin/users', { method: 'POST', body: input });
}

export async function adminUpdateUser(id: string, patch: { role?: AdminRole; disabled?: boolean }): Promise<{ user: AdminUser }> {
  return adminFetch<{ user: AdminUser }>(`/admin/users/${id}`, { method: 'PATCH', body: patch });
}

export async function adminRevokeUserSessions(id: string): Promise<{ ok: true; revoked: number }> {
  return adminFetch<{ ok: true; revoked: number }>(`/admin/users/${id}/revoke-sessions`, { method: 'POST' });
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

export type MetricsPeriod = '7d' | '30d' | '90d' | 'all';

/** Configuración del inicio de medición de actividad (singleton del backend). */
export interface ActivityBaselineSettings {
  baselineAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type MetricsBaselinePayload =
  | { action: 'now' }
  | { action: 'set'; baselineAt: string }
  | { action: 'clear' };

export interface TopQuestion {
  id: string;
  text: string;
  times: number;
  responseFormat: string | null;
}

export interface MetricsOverview {
  period: MetricsPeriod;
  range: { from: string | null; to: string };
  previousRange: { from: string | null; to: string } | null;
  /** Inicio de la medición aplicado por el backend; `null` = histórico completo. */
  baselineAt: string | null;
  rooms: {
    created: number;
    createdPrev: number | null;
    started: number;
    startedPrev: number | null;
    completed: number;
    completedPrev: number | null;
    expired: number;
    expiredNeverStarted: number;
    expiredCompleted: number;
    expiredAbandoned: number;
    expiredWithAttempt: number;
  };
  matches: {
    startedTotal: number;
    completedTotal: number;
    completedInPeriod: number;
    completedInPeriodPrev: number | null;
    completedUndated: number;
    archivedUndatedInPeriod: number;
    abandoned: number;
    inProgress: number;
  };
  rates: {
    roomToStarted: number | null;
    roomToCompleted: number | null;
    matchCompletion: number | null;
  };
  stats: { matches: number };
  avgRoundsPlayed: number | null;
  avgPlayers: number | null;
  roundsConfigDist: Array<{ rounds: number; count: number }>;
  votesCast: number;
  answersSubmitted: number;
  evolution: Array<{ day: string; rooms: number; completed: number }>;
  topQuestions: TopQuestion[];
  templateQuestions: TopQuestion[];
  incompleteQuestions: TopQuestion[];
  notes: string[];
}

export async function adminMetricsOverview(period: MetricsPeriod = '30d'): Promise<MetricsOverview> {
  return adminFetch<MetricsOverview>(`/admin/metrics/overview?period=${period}`);
}

/** Lectura del baseline de actividad. Disponible para owner y editor. */
export async function adminMetricsBaseline(): Promise<ActivityBaselineSettings> {
  return adminFetch<ActivityBaselineSettings>('/admin/metrics/baseline');
}

/** Mutación del baseline. El backend exige rol owner y CSRF/Origin válidos. */
export async function adminSetMetricsBaseline(
  payload: MetricsBaselinePayload,
): Promise<ActivityBaselineSettings> {
  return adminFetch<ActivityBaselineSettings>('/admin/metrics/baseline', {
    method: 'PUT',
    body: payload,
  });
}
