import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationKey } from '../src/navigation.js';

test('la clave de navegación solo cambia con vista, fase o ronda', () => {
  const base = navigationKey('game', 'voting', 0);
  // Un room.state de la misma pantalla/fase/ronda produce la misma clave:
  // el watcher de scroll no se dispara.
  assert.equal(navigationKey('game', 'voting', 0), base);
  // Cambios reales de navegación sí cambian la clave.
  assert.notEqual(navigationKey('home', 'voting', 0), base);
  assert.notEqual(navigationKey('game', 'results', 0), base);
  assert.notEqual(navigationKey('game', 'voting', 1), base);
});

test('la clave trata nulos de forma estable', () => {
  assert.equal(
    navigationKey('home', null, undefined),
    navigationKey('home', null, null),
  );
  assert.notEqual(
    navigationKey('home', null, null),
    navigationKey('home', 'voting', null),
  );
});

test('en el panel distingue pestaña y ficha abierta', () => {
  assert.equal(
    navigationKey('admin', 'biblio', 'c1'),
    navigationKey('admin', 'biblio', 'c1'),
  );
  assert.notEqual(
    navigationKey('admin', 'biblio', 'c1'),
    navigationKey('admin', 'biblio', 'c2'),
  );
  assert.notEqual(
    navigationKey('admin', 'biblio', null),
    navigationKey('admin', 'ratings', null),
  );
});
