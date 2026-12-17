import test from 'node:test';
import assert from 'node:assert/strict';
import { barHeight, deltaLabel, deltaUp, formatAvg, formatPct, formatRange, sharePct, shortDayLabel } from '../src/admin/metrics.js';

test('formatPct: porcentaje o guion', () => {
  assert.equal(formatPct(0.5), '50%');
  assert.equal(formatPct(1 / 3), '33%');
  assert.equal(formatPct(null), '—');
});

test('formatAvg: media o guion', () => {
  assert.equal(formatAvg(2.345), '2.3');
  assert.equal(formatAvg(null), '—');
});

test('deltaLabel y deltaUp: comparativa con periodo anterior', () => {
  assert.equal(deltaLabel(5, 3), '+2');
  assert.equal(deltaLabel(3, 5), '-2');
  assert.equal(deltaLabel(3, 3), '=');
  assert.equal(deltaLabel(3, null), null);
  assert.equal(deltaUp(5, 3), true);
  assert.equal(deltaUp(2, 3), false);
  assert.equal(deltaUp(3, 3), false);
  assert.equal(deltaUp(3, null), null);
});

test('shortDayLabel: día legible', () => {
  assert.equal(shortDayLabel('2026-03-10'), '10 mar');
  assert.equal(shortDayLabel('no-fecha'), 'no-fecha');
});

test('barHeight: altura relativa con mínimo visible', () => {
  assert.equal(barHeight(0, 10), 0);
  assert.equal(barHeight(10, 10), 100);
  assert.equal(barHeight(1, 10), 10);
  assert.equal(barHeight(5, 0), 0);
});

test('sharePct: porcentaje de barra con mínimo visible y sin exceder 100', () => {
  assert.equal(sharePct(0, 10), 0);
  assert.equal(sharePct(10, 10), 100);
  assert.equal(sharePct(1, 100), 4);
  assert.equal(sharePct(5, 10), 50);
  assert.equal(sharePct(12, 10), 100);
  assert.equal(sharePct(5, 0), 0);
});

test('formatRange: rango legible o histórico completo', () => {
  assert.equal(formatRange(null, '2026-03-10T12:00:00.000Z'), 'Todo el histórico');
  assert.equal(formatRange('2026-03-03T12:00:00.000Z', '2026-03-10T12:00:00.000Z'), '3 mar – 10 mar');
});
