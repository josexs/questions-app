import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  collectPageDiagnostics,
  expectNoPageDiagnostics,
  type PageDiagnostics,
} from './diagnostics';

export interface Player {
  alias: string;
  context: BrowserContext;
  page: Page;
  diagnostics: PageDiagnostics;
}

/**
 * Crea jugadores en BrowserContext independientes.
 *
 * Cada contexto tiene su propio localStorage y sus propias cookies, así que
 * cada jugador es una identidad distinta. Es la base para 2–3 jugadores sin
 * compartir sesión (a diferencia de varias pestañas del mismo perfil).
 */
export const test = base.extend<{
  newPlayer: (alias: string) => Promise<Player>;
}>({
  newPlayer: async ({ browser }, use) => {
    const players: Player[] = [];
    await use(async (alias) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      const diagnostics = collectPageDiagnostics(page);
      const player = { alias, context, page, diagnostics };
      players.push(player);
      await page.goto('/');
      await expect(
        page.getByRole('button', { name: 'Crear partida' }).first(),
      ).toBeVisible();
      return player;
    });
    for (const player of players) {
      expectNoPageDiagnostics(player.diagnostics, player.alias);
      await player.context.close();
    }
  },
});

export { expect };
