/**
 * Lógica pura del baseline de actividad (Reset de Actividad PRO).
 *
 * Aquí vive lo que se puede probar sin DOM: permisos, formato local,
 * validación de fechas, payloads, textos de confirmación y orquestación de
 * lecturas/mutaciones. La UI solo presenta estos resultados.
 */
import type {
  ActivityBaselineSettings,
  AdminRole,
  MetricsBaselinePayload,
  MetricsOverview,
  MetricsPeriod,
} from './api';
import { formatRange } from './metrics';

export type BaselineAction = 'now' | 'set' | 'clear';

const ALL_ACTIONS: readonly BaselineAction[] = ['now', 'set', 'clear'];

/** El rol efectivo viene de /admin/auth/me; el backend vuelve a exigir owner en PUT. */
export function canManageBaseline(role: AdminRole): boolean {
  return role === 'owner';
}

export function baselineActionsForRole(role: AdminRole): BaselineAction[] {
  return canManageBaseline(role) ? [...ALL_ACTIONS] : [];
}

const DATE_LOCALE = 'es-ES';

function parseIso(iso: string): Date | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Fecha y hora local con referencia explícita a la zona horaria. */
export function formatBaselineMoment(iso: string, timeZone?: string): string {
  const date = parseIso(iso);
  if (!date) return 'Fecha no válida';
  return new Intl.DateTimeFormat(DATE_LOCALE, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

/** Fecha corta para chips y etiquetas de periodo. */
export function formatBaselineShort(iso: string, timeZone?: string): string {
  const date = parseIso(iso);
  if (!date) return 'Fecha no válida';
  return new Intl.DateTimeFormat(DATE_LOCALE, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

/** Valor para `<input type="datetime-local">` en la zona local del navegador. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Interpreta `datetime-local` como hora local; rechaza fechas de calendario inválidas. */
export function parseDateTimeLocal(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, y, m, d, h, min] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hours = Number(h);
  const minutes = Number(min);
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (Number.isNaN(date.getTime())) return null;
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hours ||
    date.getMinutes() !== minutes
  ) {
    return null;
  }
  return date;
}

export type BaselineDateCheck =
  | { ok: true; iso: string }
  | { ok: false; error: string };

/** Valida la fecha elegida y la convierte a ISO UTC. Nunca permite futuro. */
export function validateBaselineDate(value: string, nowMs: number = Date.now()): BaselineDateCheck {
  const date = parseDateTimeLocal(value);
  if (!date) return { ok: false, error: 'Introduce una fecha y hora válidas.' };
  if (date.getTime() > nowMs) {
    return { ok: false, error: 'La fecha de inicio no puede ser futura.' };
  }
  return { ok: true, iso: date.toISOString() };
}

export type BaselinePayloadResult =
  | { ok: true; payload: MetricsBaselinePayload }
  | { ok: false; error: string };

/** Construye el body exacto que acepta `PUT /admin/metrics/baseline`. */
export function buildBaselinePayload(
  action: BaselineAction,
  dateValue: string = '',
  nowMs: number = Date.now(),
): BaselinePayloadResult {
  if (action === 'now') return { ok: true, payload: { action: 'now' } };
  if (action === 'clear') return { ok: true, payload: { action: 'clear' } };
  const checked = validateBaselineDate(dateValue, nowMs);
  if (!checked.ok) return checked;
  return { ok: true, payload: { action: 'set', baselineAt: checked.iso } };
}

export interface BaselineConfirmation {
  title: string;
  description: string;
  confirmLabel: string;
}

/** Confirmaciones explícitas: explican el efecto sin sugerir borrado de datos. */
export function baselineConfirmation(action: 'now' | 'clear'): BaselineConfirmation {
  if (action === 'now') {
    return {
      title: 'Activar la medición desde ahora',
      description:
        'Las salas y partidas anteriores dejarán de aparecer en Actividad. No se borra ningún dato del juego, valoración ni contenido editorial.',
      confirmLabel: 'Sí, activar ahora',
    };
  }
  return {
    title: 'Volver a mostrar el histórico completo',
    description:
      'Se quitará el inicio de medición y volverás a ver el histórico completo, incluidas las salas y partidas anteriores. No se borra ningún registro.',
    confirmLabel: 'Sí, limpiar baseline',
  };
}

export interface BaselineView {
  active: boolean;
  chipLabel: string;
  summary: string;
  moment: string | null;
  canManage: boolean;
}

export type BaselinePanelStatus = 'unknown' | 'ready' | 'error';

/** Diferencia estado inicial/desconocido, error y dato confirmado (incluido baselineAt=null). */
export function baselinePanelStatus(input: {
  loaded: boolean;
  hasError: boolean;
}): BaselinePanelStatus {
  if (input.hasError) return 'error';
  if (!input.loaded) return 'unknown';
  return 'ready';
}

/** Estado visible. La fuente del baseline aplicado es siempre el overview. */
export function baselineView(
  role: AdminRole,
  appliedBaselineAt: string | null,
  timeZone?: string,
): BaselineView {
  const canManage = canManageBaseline(role);
  if (!appliedBaselineAt) {
    return {
      active: false,
      chipLabel: 'Histórico completo',
      summary:
        'No hay un inicio de medición configurado: se está mostrando el histórico completo. Al activarlo, las salas se contarán desde su creación y las partidas desde su inicio; una revancha posterior cuenta aunque la sala sea antigua. No se borran salas, partidas, valoraciones ni contenido editorial.',
      moment: null,
      canManage,
    };
  }
  return {
    active: true,
    chipLabel: 'Medición activa',
    summary:
      'Las salas se cuentan desde su creación y las partidas desde su inicio. Una revancha posterior puede contabilizarse aunque la sala sea antigua. No se borran salas, partidas, valoraciones ni contenido editorial.',
    moment: formatBaselineMoment(appliedBaselineAt, timeZone),
    canManage,
  };
}

/** Etiqueta del rango analizado. En «Todo» con baseline se dice «Desde …». */
export function metricsRangeLabel(
  period: MetricsPeriod,
  range: { from: string | null; to: string },
  baselineAt: string | null,
  timeZone?: string,
): string {
  if (period === 'all' && baselineAt) {
    return `Desde ${formatBaselineShort(baselineAt, timeZone)}`;
  }
  return formatRange(range.from, range.to);
}

/** Comparativa con el periodo anterior; `null` cuando no hay ventana previa completa. */
export function comparisonLabel(
  previousRange: { from: string | null; to: string } | null,
): string | null {
  if (!previousRange) return null;
  return `Comparativa: ${formatRange(previousRange.from, previousRange.to)}`;
}

export interface ActivityLoadDeps {
  getBaseline: () => Promise<ActivityBaselineSettings>;
  getOverview: (period: MetricsPeriod) => Promise<MetricsOverview>;
}

export interface ActivityData {
  settings: ActivityBaselineSettings;
  overview: MetricsOverview;
}

/**
 * Carga baseline y overview en paralelo. Si falla cualquiera de los dos, el
 * error se propaga: nunca se degrada a `baselineAt: null` ni se muestran
 * métricas que parezcan históricas completas.
 */
export async function loadActivityData(
  deps: ActivityLoadDeps,
  period: MetricsPeriod,
): Promise<ActivityData> {
  const [settings, overview] = await Promise.all([
    deps.getBaseline(),
    deps.getOverview(period),
  ]);
  return { settings, overview };
}

export class BaselineInputError extends Error {
  code = 'INVALID_INPUT';
  constructor(message: string) {
    super(message);
    this.name = 'BaselineInputError';
  }
}

export interface BaselineMutationDeps {
  putBaseline: (payload: MetricsBaselinePayload) => Promise<ActivityBaselineSettings>;
  reload: () => Promise<ActivityData>;
  nowMs?: () => number;
}

/**
 * Valida, escribe y recarga. No toca estado de UI: si `putBaseline` falla, el
 * error se propaga y el llamador conserva el estado anterior.
 */
export async function executeBaselineMutation(
  deps: BaselineMutationDeps,
  action: BaselineAction,
  dateValue: string = '',
): Promise<ActivityData> {
  const built = buildBaselinePayload(action, dateValue, deps.nowMs?.() ?? Date.now());
  if (!built.ok) throw new BaselineInputError(built.error);
  await deps.putBaseline(built.payload);
  return deps.reload();
}
