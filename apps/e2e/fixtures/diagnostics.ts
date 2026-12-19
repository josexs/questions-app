import { expect, type Page } from '@playwright/test';

/**
 * Errores que el navegador reporta mientras el test corre: excepciones no
 * capturadas (`pageerror`) y `console.error`. Los warnings de Vue no cuentan.
 */
export interface PageDiagnostics {
  errors: string[];
}

export function collectPageDiagnostics(page: Page): PageDiagnostics {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  return { errors };
}

export function expectNoPageDiagnostics(
  diagnostics: PageDiagnostics,
  alias: string,
): void {
  expect(diagnostics.errors, `errores inesperados en ${alias}`).toEqual([]);
}
