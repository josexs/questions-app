import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, clampPage, pageCount, pageOffset, visibleRange } from '../src/admin/paging.js';

test('pageCount y clampPage acotan páginas', () => {
  assert.equal(pageCount(312, 25), 13);
  assert.equal(pageCount(0, 25), 0);
  assert.equal(clampPage(99, 13), 13);
  assert.equal(clampPage(0, 13), 1);
  assert.equal(clampPage(-3, 13), 1);
  assert.equal(clampPage(2, 0), 1);
  assert.equal(clampPage(1, 0), 1);
});

test('pageOffset y visibleRange describen la ventana visible', () => {
  assert.equal(pageOffset(1, 25), 0);
  assert.equal(pageOffset(3, 25), 50);
  assert.deepEqual(visibleRange(1, 25, 312), { from: 1, to: 25 });
  assert.deepEqual(visibleRange(13, 25, 312), { from: 301, to: 312 });
  assert.deepEqual(visibleRange(1, 25, 0), { from: 0, to: 0 });
});

test('tamaños de página por defecto', () => {
  assert.deepEqual([...PAGE_SIZES], [25, 50, 100]);
  assert.equal(DEFAULT_PAGE_SIZE, 25);
});
