import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/players';
import { createRoom } from '../fixtures/room';

const MOBILE_390 = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

const MOBILE_360 = {
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

async function expectInViewport(page: Page, locator: ReturnType<Page['locator']>) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'element bounding box').not.toBeNull();
  expect(viewport, 'viewport').not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 2);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 2);
}

async function expectNoDocumentScroll(page: Page) {
  const scrollHeight = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(scrollHeight.scrollHeight).toBeLessThanOrEqual(scrollHeight.innerHeight + 2);
}

test('E2E-JOIN-MOB-01 · /join/CODIGO en 390x844 muestra código, alias y entrar sin scroll', async ({
  newPlayer,
}) => {
  const host = await newPlayer('Host');
  const code = await createRoom(host.page, 'Host');

  const guest = await newPlayer('Guest', { contextOptions: MOBILE_390 });
  await guest.page.goto(`/join/${code}`);

  const codeInput = guest.page.getByLabel('Código de sala');
  const alias = guest.page.getByLabel('Tu alias');
  const join = guest.page.getByRole('button', { name: 'Unirse a la partida', exact: true });

  await expect(codeInput).toHaveValue(code);
  await expectInViewport(guest.page, codeInput);
  await expectInViewport(guest.page, alias);
  await expectInViewport(guest.page, join);
  await expectNoDocumentScroll(guest.page);

  // La hero de marketing de la home no debe aparecer en join.
  await expect(guest.page.getByRole('heading', { name: /tus amigos tienen la respuesta/i })).toHaveCount(0);
});

test('E2E-JOIN-MOB-02 · /join/CODIGO en 360x740 muestra código, alias y entrar sin scroll', async ({
  newPlayer,
}) => {
  const host = await newPlayer('Host');
  const code = await createRoom(host.page, 'Host');

  const guest = await newPlayer('Guest', { contextOptions: MOBILE_360 });
  await guest.page.goto(`/join/${code}`);

  const codeInput = guest.page.getByLabel('Código de sala');
  const alias = guest.page.getByLabel('Tu alias');
  const join = guest.page.getByRole('button', { name: 'Unirse a la partida', exact: true });

  await expect(codeInput).toHaveValue(code);
  await expectInViewport(guest.page, codeInput);
  await expectInViewport(guest.page, alias);
  await expectInViewport(guest.page, join);
  await expectNoDocumentScroll(guest.page);
});

test('E2E-JOIN-MOB-03 · home en 390x844 muestra código, alias y entrar sin scroll', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana', { contextOptions: MOBILE_390 });

  const code = ana.page.locator('#join-room-code');
  const alias = ana.page.locator('#join-alias');
  const join = ana.page.getByRole('button', { name: 'Unirse a la partida', exact: true });

  await expectInViewport(ana.page, code);
  await expectInViewport(ana.page, alias);
  await expectInViewport(ana.page, join);

  // Hero decorativa compacta/oculta en móvil.
  await expect(ana.page.locator('.hero-cards')).not.toBeVisible();
});

test('E2E-JOIN-MOB-04 · home en 360x740 muestra código, alias y entrar sin scroll', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana', { contextOptions: MOBILE_360 });

  const code = ana.page.locator('#join-room-code');
  const alias = ana.page.locator('#join-alias');
  const join = ana.page.getByRole('button', { name: 'Unirse a la partida', exact: true });

  await expectInViewport(ana.page, code);
  await expectInViewport(ana.page, alias);
  await expectInViewport(ana.page, join);
});

test('E2E-JOIN-MOB-05 · /join/CODIGO real permite unirse desde móvil 390x844', async ({
  newPlayer,
}) => {
  const host = await newPlayer('Host');
  const code = await createRoom(host.page, 'Host');

  const guest = await newPlayer('Guest', { contextOptions: MOBILE_390 });
  await guest.page.goto(`/join/${code}`);

  const codeInput = guest.page.getByLabel('Código de sala');
  const alias = guest.page.getByLabel('Tu alias');
  const join = guest.page.getByRole('button', { name: 'Unirse a la partida', exact: true });

  await expect(codeInput).toHaveValue(code);
  await expectInViewport(guest.page, codeInput);
  await expectInViewport(guest.page, alias);
  await expectInViewport(guest.page, join);

  await alias.fill('Guest');
  await expect(join).toBeEnabled();
  await join.click();
  await expect(guest.page.getByRole('heading', { name: 'La mesa.' })).toBeVisible();
});
