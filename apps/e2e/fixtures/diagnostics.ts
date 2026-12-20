import { expect, type Page } from '@playwright/test';

/**
 * Errores que el navegador reporta mientras el test corre: excepciones no
 * capturadas (`pageerror`) y `console.error`. Los warnings de Vue no cuentan.
 */
export interface PageDiagnostics {
  errors: string[];
}

/**
 * Engancha la página a un colector existente. Permite reutilizar el mismo
 * colector cuando una página se recarga o se abre una segunda pestaña.
 */
export function watchPage(
  page: Page,
  diagnostics: PageDiagnostics = { errors: [] },
): PageDiagnostics {
  page.on('pageerror', (err) => {
    diagnostics.errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      diagnostics.errors.push(`console.error: ${msg.text()}`);
    }
  });
  return diagnostics;
}

export function collectPageDiagnostics(page: Page): PageDiagnostics {
  return watchPage(page);
}

export function expectNoPageDiagnostics(
  diagnostics: PageDiagnostics,
  alias: string,
): void {
  expect(diagnostics.errors, `errores inesperados en ${alias}`).toEqual([]);
}
