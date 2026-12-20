import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/players';
import {
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 60,
  voteSeconds: 45,
  resultsSeconds: 8,
};

const ANSWERS = {
  normal: 'Una tortilla con cebolla',
  spaced:
    'Una respuesta bastante larga con espacios que debería partirse sin romper nada',
  unbroken:
    'Supercalifragilisticoespialidososupercalifragilisticoespialidososupercalifragilistico',
};

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
];

interface Box {
  right: number;
  bottom: number;
  width: number;
  height: number;
}
interface TextBox {
  text: string;
  box: Box;
  scrollWidth: number;
  clientWidth: number;
}
interface Card {
  box: Box;
  p: TextBox | null;
}
interface Layout {
  vw: number;
  vh: number;
  docClientWidth: number;
  docScrollWidth: number;
  gridColumns: string | null;
  cards: Card[];
  winners: Card[];
  outside: Array<{
    tag: string;
    cls: string;
    right: number;
    left: number;
    text: string;
  }>;
  confirm: { right: number; bottom: number } | null;
}

async function layout(page: Page): Promise<Layout> {
  return page.evaluate((): Layout => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return {
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };
    const textBox = (el: Element | null): TextBox | null => {
      if (!el) return null;
      const p = el as HTMLElement;
      return {
        text: (p.textContent ?? '').trim(),
        box: box(p),
        scrollWidth: p.scrollWidth,
        clientWidth: p.clientWidth,
      };
    };
    const card = (el: Element): Card => ({
      box: box(el),
      p: textBox(el.querySelector('p')),
    });
    const grid = document.querySelector('.vote-grid');
    const confirm = Array.from(document.querySelectorAll('button')).find((b) =>
      /Confirmar voto|Elige una respuesta/.test(b.textContent ?? ''),
    );
    return {
      vw,
      vh,
      docClientWidth: document.documentElement.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns : null,
      cards: Array.from(document.querySelectorAll('.vote-card')).map(card),
      winners: Array.from(document.querySelectorAll('.winner-card')).map(card),
      outside: Array.from(document.querySelectorAll('body *'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > vw + 1 || r.left < -1);
        })
        .slice(0, 20)
        .map((el) => ({
          tag: el.tagName,
          cls: String(el.className ?? '').slice(0, 50),
          right: Math.round(el.getBoundingClientRect().right),
          left: Math.round(el.getBoundingClientRect().left),
          text: (el.textContent ?? '').trim().slice(0, 30),
        })),
      confirm: confirm
        ? {
            right: Math.round(confirm.getBoundingClientRect().right),
            bottom: Math.round(confirm.getBoundingClientRect().bottom),
          }
        : null,
    };
  });
}

/** Reglas comunes a 390×844 y 320×568. */
async function expectMobileLayout(
  page: Page,
  label: string,
  opts: { expectWinners: boolean },
): Promise<Layout> {
  const data = await layout(page);
  expect(data.docScrollWidth, `${label}: scroll horizontal`).toBe(
    data.docClientWidth,
  );
  expect(data.outside, `${label}: elementos fuera del viewport`).toEqual([]);

  if (data.gridColumns) {
    const firstTrack = Number.parseFloat(
      data.gridColumns.split(/\s+/)[0] ?? '0',
    );
    expect(firstTrack, `${label}: ancho de la columna`).toBeLessThanOrEqual(
      data.vw - 32 + 1,
    );
  }
  for (const card of data.cards) {
    expect(card.box.right, `${label}: tarjeta fuera`).toBeLessThanOrEqual(
      data.vw + 1,
    );
    if (card.p) {
      expect(
        card.p.scrollWidth,
        `${label}: texto recortado`,
      ).toBeLessThanOrEqual(card.p.clientWidth + 1);
    }
  }
  if (opts.expectWinners) {
    expect(data.winners.length, `${label}: ganadoras`).toBe(3);
    for (const winner of data.winners) {
      expect(winner.box.right, `${label}: ganadora fuera`).toBeLessThanOrEqual(
        data.vw + 1,
      );
      if (winner.p) {
        expect(
          winner.p.scrollWidth,
          `${label}: ganadora recortada`,
        ).toBeLessThanOrEqual(winner.p.clientWidth + 1);
      }
    }
  }
  if (data.confirm) {
    expect(
      data.confirm.right,
      `${label}: botón fuera a la derecha`,
    ).toBeLessThanOrEqual(data.vw);
    expect(
      data.confirm.bottom,
      `${label}: botón fuera abajo`,
    ).toBeLessThanOrEqual(data.vh);
  }
  return data;
}

test('E2E-RWD · respuestas largas en votación y ganadora a 390 y 320', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(ana.page, ANSWERS.normal);
  await submitFreeText(beto.page, ANSWERS.spaced);
  await submitFreeText(carla.page, ANSWERS.unbroken);
  await waitForVoting(ana.page);

  // Escritorio: el breakpoint existente mantiene dos columnas.
  await ana.page.setViewportSize({ width: 1280, height: 800 });
  const desktop = await layout(ana.page);
  expect(desktop.gridColumns?.trim().split(/\s+/)).toHaveLength(2);
  for (const card of desktop.cards) {
    expect(card.box.right).toBeLessThanOrEqual(desktop.vw + 1);
  }

  // Móvil: ambos viewports sobre el mismo estado de votación.
  for (const viewport of VIEWPORTS) {
    await ana.page.setViewportSize(viewport);
    const data = await expectMobileLayout(
      ana.page,
      `votación ${viewport.width}x${viewport.height}`,
      {
        expectWinners: false,
      },
    );
    const normal = data.cards.find((card) =>
      card.p?.text.includes(ANSWERS.normal),
    );
    const unbroken = data.cards.find((card) =>
      card.p?.text.includes(ANSWERS.unbroken.slice(0, 20)),
    );
    expect(normal, 'tarjeta normal presente').toBeTruthy();
    expect(unbroken, 'tarjeta larga presente').toBeTruthy();
    expect(
      unbroken!.box.height,
      'la respuesta larga ocupa más líneas',
    ).toBeGreaterThan(normal!.box.height);
  }

  // Votos cruzados: las tres respuestas ganan.
  await voteFor(ana.page, ANSWERS.spaced);
  await voteFor(beto.page, ANSWERS.unbroken);
  await voteFor(carla.page, ANSWERS.normal);
  await waitForResults(ana.page);

  for (const viewport of VIEWPORTS) {
    await ana.page.setViewportSize(viewport);
    const data = await expectMobileLayout(
      ana.page,
      `resultados ${viewport.width}x${viewport.height}`,
      {
        expectWinners: true,
      },
    );
    const unbroken = data.winners.find((card) =>
      card.p?.text.includes(ANSWERS.unbroken.slice(0, 20)),
    );
    expect(unbroken, 'ganadora larga presente').toBeTruthy();
    expect(
      unbroken!.p!.box.height,
      'la ganadora larga ocupa varias líneas',
    ).toBeGreaterThan(50);
  }

  // Escritorio: la ganadora tampoco se recorta.
  await ana.page.setViewportSize({ width: 1280, height: 800 });
  const desktopResults = await layout(ana.page);
  for (const winner of desktopResults.winners) {
    if (winner.p)
      expect(winner.p.scrollWidth).toBeLessThanOrEqual(
        winner.p.clientWidth + 1,
      );
  }
});
