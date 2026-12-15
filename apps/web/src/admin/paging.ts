/** Lógica pura de paginación del Content Studio (sin DOM; testeable con node:test). */

export const PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

export function pageCount(total: number, pageSize: number): number {
  if (total <= 0) return 0;
  return Math.ceil(total / Math.max(1, pageSize));
}

/** Sujeta la página al rango válido [1, totalPages]; con 0 resultados devuelve 1. */
export function clampPage(page: number, totalPages: number): number {
  if (totalPages <= 0) return 1;
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), totalPages);
}

export function pageOffset(page: number, pageSize: number): number {
  return (Math.max(1, page) - 1) * Math.max(1, pageSize);
}

/** Rango "Mostrando A–B de N" (1-based; vacío cuando no hay resultados). */
export function visibleRange(page: number, pageSize: number, total: number): { from: number; to: number } {
  if (total <= 0) return { from: 0, to: 0 };
  const from = pageOffset(page, pageSize) + 1;
  return { from, to: Math.min(from + pageSize - 1, total) };
}
