/** Utilidades puras del dashboard de actividad (formato y deltas). */

export function formatPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  return `${Math.round(ratio * 100)}%`;
}

export function formatAvg(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

/** Etiqueta de comparativa con el periodo anterior ("+2" / "-1" / "=". null si no comparable. */
export function deltaLabel(current: number, previous: number | null): string | null {
  if (previous === null) return null;
  const d = current - previous;
  if (d === 0) return '=';
  return d > 0 ? `+${d}` : `${d}`;
}

export function deltaUp(current: number, previous: number | null): boolean | null {
  if (previous === null) return null;
  return current > previous;
}

/** "2026-03-10" -> "10 mar". Sin dependencias. */
export function shortDayLabel(isoDay: string): string {
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!m) return isoDay;
  return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? ''}`.trim();
}

/** Altura relativa 0..100 para barras de evolución. */
export function barHeight(value: number, max: number): number {
  if (max <= 0) return 0;
  return Math.max(value > 0 ? 6 : 0, Math.round((value / max) * 100));
}

/** Ancho relativo 0..100 para barras de embudo/distribución (mínimo visible). */
export function sharePct(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) return 0;
  return Math.min(100, Math.max(4, Math.round((part / total) * 100)));
}

/** Etiqueta legible del rango analizado ("3 mar – 10 mar" o "Todo el histórico"). */
export function formatRange(from: string | null, to: string): string {
  if (!from) return 'Todo el histórico';
  return `${shortDayLabel(from.slice(0, 10))} – ${shortDayLabel(to.slice(0, 10))}`;
}
