import test from 'node:test';
import assert from 'node:assert/strict';
import {
  championRows,
  championTitle,
  featuredRounds,
  roundHasTie,
  standingRows,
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
