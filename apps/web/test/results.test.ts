import test from 'node:test';
import assert from 'node:assert/strict';
import {
  championRows,
  championTitle,
  featuredRounds,
  rankByScore,
  roundHasTie,
  standingRows,
  tallyRows,
  type MatchSummaryLike,
} from '../src/results.js';

const summary: MatchSummaryLike = {
  rounds: [
    { roundIndex: 0, questionText: '¿Qué hay en la nevera?', winningAnswers: [{ anonymousId: 'a1', text: 'Un tupper', votes: 3 }] },
    { roundIndex: 1, questionText: '¿Qué llevó el vecino?', winningAnswers: [
      { anonymousId: 'b1', text: 'Una tortilla', votes: 2 },
      { anonymousId: 'b2', text: 'El pan de ayer', votes: 2 },
    ] },
    { roundIndex: 2, questionText: 'Ronda sin respuestas', winningAnswers: [] },
  ],
  standings: [
    { playerId: 'p1', alias: 'Ana', score: 6, position: 1 },
    { playerId: 'p2', alias: 'Bruno', score: 6, position: 1 },
    { playerId: 'p3', alias: 'Carla', score: 3, position: 3 },
  ],
};

test('rankByScore: posición por competición y empate marcado', () => {
  const rank = (scores: number[]) => rankByScore(scores.map((score, i) => ({ id: `p${i}`, score })));
  assert.deepEqual(rank([5, 5, 3]).map((r) => r.position), [1, 1, 3]);
  assert.deepEqual(rank([5, 5, 3]).map((r) => r.tied), [true, true, false]);
  assert.deepEqual(rank([5, 3, 3]).map((r) => r.position), [1, 2, 2]);
  assert.deepEqual(rank([5, 3, 3]).map((r) => r.tied), [false, true, true]);
  assert.deepEqual(rank([5, 4, 3]).map((r) => r.position), [1, 2, 3]);
  assert.deepEqual(rank([5, 4, 3]).map((r) => r.tied), [false, false, false]);
  assert.deepEqual(rank([0, 0]).map((r) => r.position), [1, 1]);
  assert.deepEqual(rankByScore([]), []);
});

test('rankByScore: conserva el orden de entrada', () => {
  const rows = rankByScore([
    { id: 'a', score: 3 },
    { id: 'b', score: 5 },
    { id: 'c', score: 5 },
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.position, r.tied]), [
    ['a', 3, false],
    ['b', 1, true],
    ['c', 1, true],
  ]);
});

test('clasificación: posiciones compartidas y empate marcado', () => {
  const rows = standingRows(summary, 'p2');
  assert.deepEqual(rows.map((r) => r.position), [1, 1, 3]);
  assert.deepEqual(rows.map((r) => r.tied), [true, true, false]);
  assert.deepEqual(rows.map((r) => r.you), [false, true, false]);
});

test('ganadores: el empate en primera posición se conserva', () => {
  const rows = standingRows(summary, null);
  assert.deepEqual(championRows(rows).map((r) => r.playerId), ['p1', 'p2']);
  assert.equal(championTitle(rows), 'Ana y Bruno · empate');
  assert.equal(championTitle(standingRows({ ...summary, standings: [{ playerId: 'p9', alias: 'Dani', score: 9, position: 1 }] }, null)), 'Dani');
});

test('rondas destacadas: se omiten las vacías y se marca el empate', () => {
  const rounds = featuredRounds(summary);
  assert.deepEqual(rounds.map((r) => r.roundIndex), [0, 1]);
  assert.equal(roundHasTie(rounds[0]!), false);
  assert.equal(roundHasTie(rounds[1]!), true);
});

test('resumen sin datos: no rompe la pantalla', () => {
  const empty: MatchSummaryLike = { rounds: [], standings: [] };
  assert.deepEqual(standingRows(empty, 'p1'), []);
  assert.deepEqual(championRows([]), []);
  assert.equal(championTitle([]), 'Partida terminada');
  assert.deepEqual(featuredRounds(empty), []);
});

test('tallyRows: recuento agregado, orden por votos y letra original', () => {
  const rows = tallyRows(
    [
      { anonymousId: 'a1', text: 'Primera' },
      { anonymousId: 'a2', text: 'Segunda' },
      { anonymousId: 'a3', text: 'Tercera' },
    ],
    { a1: 1, a2: 2, a3: 0 },
    ['a2'],
  );
  assert.deepEqual(
    rows.map((r) => [r.letter, r.votes, r.share, r.winner]),
    [
      ['B', 2, 67, true],
      ['A', 1, 33, false],
      ['C', 0, 0, false],
    ],
  );
});

test('tallyRows: empate conserva el orden de revelado y marca a ambos', () => {
  const rows = tallyRows(
    [
      { anonymousId: 'a1', text: 'Una' },
      { anonymousId: 'a2', text: 'Otra' },
    ],
    { a1: 1, a2: 1 },
    ['a1', 'a2'],
  );
  assert.deepEqual(
    rows.map((r) => [r.anonymousId, r.share, r.winner]),
    [
      ['a1', 50, true],
      ['a2', 50, true],
    ],
  );
});

test('tallyRows: sin votos no divide por cero y muestra todas las respuestas', () => {
  const rows = tallyRows(
    [
      { anonymousId: 'a1', text: 'Una' },
      { anonymousId: 'a2', text: 'Otra' },
    ],
    {},
    [],
  );
  assert.deepEqual(
    rows.map((r) => [r.votes, r.share]),
    [
      [0, 0],
      [0, 0],
    ],
  );
});

test('tallyRows: listas vacías o ganadores desconocidos no rompen', () => {
  assert.deepEqual(tallyRows([], { a1: 3 }, ['a1']), []);
  const rows = tallyRows([{ anonymousId: 'a1', text: 'Una' }], { a1: 1 }, [
    'zz',
  ]);
  assert.equal(rows[0]?.winner, false);
});
