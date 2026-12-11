import type { GameMode, ResponseFormat } from './index.js';

export type MatchStatus = 'pending' | 'in_progress' | 'finished';

export type RoundPhase =
  | 'collecting_responses'
  | 'responses_closed'
  | 'voting'
  | 'votes_closed'
  | 'results';

export interface MatchConfig {
  rounds: number;
  handSize: number;
  answerSeconds: number;
  voteSeconds: number;
  resultsSeconds: number;
  mode: GameMode;
}

export interface MatchPlayer {
  playerId: string;
  alias: string;
  seat: number;
  connected: boolean;
  // active in current match (not removed). Disconnected players may still have submitted/voted.
  active: boolean;
}

export interface QuestionCard {
  id: string;
  text: string;
  responseFormat: ResponseFormat;
  mode: GameMode;
}

export interface AnswerCard {
  id: string;
  text: string;
  mode: GameMode;
}

export interface Submission {
  playerId: string;
  kind: 'card' | 'free_text';
  cardId?: string;
  text: string;
  submittedAtMs: number;
}

export interface RevealedAnswer {
  anonymousId: string;
  text: string;
  kind: 'card' | 'free_text';
}

export interface VoteRecord {
  voterPlayerId: string;
  anonymousAnswerId: string;
}

export interface RoundResult {
  winningAnonymousIds: string[];
  winnerPlayerIds: string[];
  pointsByPlayerId: Record<string, number>;
  votesByAnonymousAnswerId: Record<string, number>;
  scoresAfterRound: Record<string, number>;
}

export interface RoundState {
  roundIndex: number; // 0-based
  question: QuestionCard;
  phase: RoundPhase;
  responseDeadlineAtMs: number;
  voteDeadlineAtMs: number | null;
  resultsDeadlineAtMs: number | null;
  eligiblePlayerIds: string[]; // snapshot at round start
  submissionsByPlayerId: Record<string, Submission>;
  // Internal mapping: anonymousId -> submission/player. Never exposed in public projection.
  revealOrder: RevealedAnswer[];
  anonymousToPlayerId: Record<string, string>;
  votesByVoterPlayerId: Record<string, VoteRecord>;
  result: RoundResult | null;
}

export interface MatchState {
  id: string;
  roomId: string;
  status: MatchStatus;
  config: MatchConfig;
  players: MatchPlayer[];
  playerOrder: string[]; // stable player ids
  handsByPlayerId: Record<string, string[]>; // card ids
  discardPileCardIds: string[];
  scoresByPlayerId: Record<string, number>;
  rounds: RoundState[];
  currentRoundIndex: number;
  usedQuestionIds: string[];
}

export type DomainErrorCode =
  | 'MATCH_ALREADY_STARTED'
  | 'MATCH_NOT_STARTED'
  | 'MATCH_ALREADY_FINISHED'
  | 'INVALID_PHASE'
  | 'INVALID_PLAYER'
  | 'PLAYER_NOT_ELIGIBLE'
  | 'DUPLICATE_SUBMISSION'
  | 'INVALID_SUBMISSION'
  | 'CARD_NOT_IN_HAND'
  | 'CARD_ALREADY_USED'
  | 'INVALID_TEXT'
  | 'NOT_VOTING_PHASE'
  | 'NOT_RESPONSE_PHASE'
  | 'SELF_VOTE'
  | 'DUPLICATE_VOTE'
  | 'INVALID_VOTE_TARGET'
  | 'DEADLINE_PASSED'
  | 'DEADLINE_NOT_REACHED'
  | 'NOT_ALL_SUBMITTED'
  | 'NOT_ALL_VOTED'
  | 'INVALID_CONFIG'
  | 'NO_QUESTIONS'
  | 'NO_ANSWER_CARDS'
  | 'INSUFFICIENT_PLAYERS';

export class DomainError extends Error {
  constructor(public code: DomainErrorCode, message: string) {
    super(message);
  }
}

export interface PublicVoteSummary {
  anonymousId: string;
  votes: number;
}

export interface PublicRoundProjection {
  roundIndex: number;
  question: Pick<QuestionCard, 'id' | 'text' | 'responseFormat'>;
  phase: RoundPhase;
  responseDeadlineAtMs: number;
  voteDeadlineAtMs: number | null;
  resultsDeadlineAtMs: number | null;
  eligiblePlayerIds: string[];
  submittedPlayerIds: string[]; // who submitted, not their answers
  revealedAnswers: RevealedAnswer[]; // no author
  voteCountsByAnonymousId: Record<string, number>; // no voter identity
  votedPlayerIds: string[]; // who voted, not their choice
  result: RoundResult | null;
}

export interface PublicMatchProjection {
  id: string;
  roomId: string;
  status: MatchStatus;
  config: MatchConfig;
  players: MatchPlayer[];
  scoresByPlayerId: Record<string, number>;
  currentRoundIndex: number;
  round: PublicRoundProjection | null;
}

const MIN_ANSWER_SECONDS = 15;
const MAX_ANSWER_SECONDS = 180;
const MIN_VOTE_SECONDS = 10;
const MAX_VOTE_SECONDS = 120;
const MIN_RESULTS_SECONDS = 3;
const MAX_RESULTS_SECONDS = 30;
const MIN_ROUNDS = 1;
const MAX_ROUNDS = 30;
const MIN_HAND_SIZE = 3;
const MAX_HAND_SIZE = 12;
const MAX_FREE_TEXT_LENGTH = 280;

export function getTimerLimits() {
  return {
    minAnswerSeconds: MIN_ANSWER_SECONDS,
    maxAnswerSeconds: MAX_ANSWER_SECONDS,
    minVoteSeconds: MIN_VOTE_SECONDS,
    maxVoteSeconds: MAX_VOTE_SECONDS,
    minResultsSeconds: MIN_RESULTS_SECONDS,
    maxResultsSeconds: MAX_RESULTS_SECONDS,
    minRounds: MIN_ROUNDS,
    maxRounds: MAX_ROUNDS,
    minHandSize: MIN_HAND_SIZE,
    maxHandSize: MAX_HAND_SIZE,
    maxFreeTextLength: MAX_FREE_TEXT_LENGTH,
  } as const;
}

export function validateMatchConfig(config: MatchConfig): void {
  if (!Number.isInteger(config.rounds) || config.rounds < MIN_ROUNDS || config.rounds > MAX_ROUNDS) {
    throw new DomainError('INVALID_CONFIG', 'rounds fuera de rango.');
  }
  if (!Number.isInteger(config.handSize) || config.handSize < MIN_HAND_SIZE || config.handSize > MAX_HAND_SIZE) {
    throw new DomainError('INVALID_CONFIG', 'handSize fuera de rango.');
  }
  if (!Number.isInteger(config.answerSeconds) || config.answerSeconds < MIN_ANSWER_SECONDS || config.answerSeconds > MAX_ANSWER_SECONDS) {
    throw new DomainError('INVALID_CONFIG', 'answerSeconds fuera de rango.');
  }
  if (!Number.isInteger(config.voteSeconds) || config.voteSeconds < MIN_VOTE_SECONDS || config.voteSeconds > MAX_VOTE_SECONDS) {
    throw new DomainError('INVALID_CONFIG', 'voteSeconds fuera de rango.');
  }
  if (!Number.isInteger(config.resultsSeconds) || config.resultsSeconds < MIN_RESULTS_SECONDS || config.resultsSeconds > MAX_RESULTS_SECONDS) {
    throw new DomainError('INVALID_CONFIG', 'resultsSeconds fuera de rango.');
  }
  if (!['familiar', 'adult', 'chaos'].includes(config.mode)) {
    throw new DomainError('INVALID_CONFIG', 'Modo inválido.');
  }
}

function assertCanStart(players: MatchPlayer[]): void {
  const active = players.filter((p) => p.active);
  if (active.length < 3) throw new DomainError('INSUFFICIENT_PLAYERS', 'Se necesitan al menos 3 jugadores activos.');
  if (active.length > 10) throw new DomainError('INVALID_CONFIG', 'Máximo 10 jugadores.');
}

function cloneMatch(state: MatchState): MatchState {
  return structuredClone(state);
}

function shuffleDeterministic<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  // Fisher-Yates with injected RNG for determinism.
  for (let i = arr.length - 1; i > 0; i--) {
    const r = rng();
    if (!Number.isFinite(r) || r < 0 || r >= 1) throw new DomainError('INVALID_CONFIG', 'RNG debe devolver [0,1).');
    const j = Math.floor(r * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

function normalizeFreeText(text: string): string {
  // Trim/collapse whitespace only. No HTML interpretation/sanitization here; rendering must escape.
  return text.replace(/\s+/g, ' ').trim();
}

export function createMatch(input: {
  id: string;
  roomId: string;
  config: MatchConfig;
  players: Array<{ playerId: string; alias: string; seat: number; connected?: boolean }>;
}): MatchState {
  validateMatchConfig(input.config);
  const players: MatchPlayer[] = input.players
    .slice()
    .sort((a, b) => a.seat - b.seat || a.playerId.localeCompare(b.playerId))
    .map((p) => ({ playerId: p.playerId, alias: p.alias, seat: p.seat, connected: p.connected ?? true, active: true }));
  assertCanStart(players);
  const ids = new Set<string>();
  for (const p of players) {
    if (ids.has(p.playerId)) throw new DomainError('INVALID_CONFIG', 'Jugador duplicado.');
    ids.add(p.playerId);
  }
  return {
    id: input.id,
    roomId: input.roomId,
    status: 'pending',
    config: input.config,
    players,
    playerOrder: players.map((p) => p.playerId),
    handsByPlayerId: Object.fromEntries(players.map((p) => [p.playerId, [] as string[]])),
    discardPileCardIds: [],
    scoresByPlayerId: Object.fromEntries(players.map((p) => [p.playerId, 0])),
    rounds: [],
    currentRoundIndex: -1,
    usedQuestionIds: [],
  };
}

export function dealHands(
  state: MatchState,
  answerDeck: AnswerCard[],
  rng: () => number,
): MatchState {
  if (state.status !== 'pending') throw new DomainError('MATCH_ALREADY_STARTED', 'La partida ya comenzó.');
  const next = cloneMatch(state);
  const available = answerDeck
    .filter((c) => c.mode === next.config.mode || next.config.mode === 'chaos')
    .map((c) => c.id);
  const unique = [...new Set(available)];
  const needed = next.playerOrder.length * next.config.handSize;
  if (unique.length < needed) throw new DomainError('NO_ANSWER_CARDS', 'No hay suficientes cartas de respuesta.');
  const shuffled = shuffleDeterministic(unique, rng);
  let cursor = 0;
  for (const playerId of next.playerOrder) {
    next.handsByPlayerId[playerId] = shuffled.slice(cursor, cursor + next.config.handSize);
    cursor += next.config.handSize;
  }
  return next;
}

function requireInProgress(state: MatchState): void {
  if (state.status === 'pending') throw new DomainError('MATCH_NOT_STARTED', 'La partida no ha empezado.');
  if (state.status === 'finished') throw new DomainError('MATCH_ALREADY_FINISHED', 'La partida ya terminó.');
}

function currentRound(state: MatchState): RoundState {
  const round = state.rounds[state.currentRoundIndex];
  if (!round) throw new DomainError('INVALID_PHASE', 'No hay ronda activa.');
  return round;
}

function getPlayer(state: MatchState, playerId: string): MatchPlayer {
  const p = state.players.find((x) => x.playerId === playerId);
  if (!p) throw new DomainError('INVALID_PLAYER', 'Jugador no pertenece a la partida.');
  return p;
}

function isEligible(round: RoundState, playerId: string): boolean {
  return round.eligiblePlayerIds.includes(playerId);
}

export function startMatch(state: MatchState, input: {
  nowMs: number;
  question: QuestionCard;
  rng: () => number; // reserved for future deterministic choices; not used directly here
}): MatchState {
  if (state.status !== 'pending') throw new DomainError('MATCH_ALREADY_STARTED', 'La partida ya comenzó.');
  assertCanStart(state.players);
  if (input.question.mode !== state.config.mode) {
    throw new DomainError('INVALID_CONFIG', 'La pregunta no corresponde al modo de la partida.');
  }
  // Ensure hands are dealt.
  for (const playerId of state.playerOrder) {
    const hand = state.handsByPlayerId[playerId] ?? [];
    if (hand.length !== state.config.handSize) throw new DomainError('INVALID_CONFIG', 'Las manos no están repartidas correctamente.');
  }
  const next = cloneMatch(state);
  next.status = 'in_progress';
  next.currentRoundIndex = 0;
  next.usedQuestionIds.push(input.question.id);
  next.rounds.push(createRound(0, next, input.question, input.nowMs));
  return next;
}

function createRound(roundIndex: number, state: MatchState, question: QuestionCard, nowMs: number): RoundState {
  return {
    roundIndex,
    question,
    phase: 'collecting_responses',
    responseDeadlineAtMs: nowMs + state.config.answerSeconds * 1000,
    voteDeadlineAtMs: null,
    resultsDeadlineAtMs: null,
    eligiblePlayerIds: state.playerOrder.filter((id) => {
      const p = state.players.find((x) => x.playerId === id);
      return !!p && p.active;
    }),
    submissionsByPlayerId: {},
    revealOrder: [],
    anonymousToPlayerId: {},
    votesByVoterPlayerId: {},
    result: null,
  };
}

export type SubmitAnswerInput =
  | { playerId: string; nowMs: number; kind: 'card'; cardId: string; cardText: string }
  | { playerId: string; nowMs: number; kind: 'free_text'; text: string };

export function submitAnswer(state: MatchState, input: SubmitAnswerInput): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'collecting_responses') throw new DomainError('NOT_RESPONSE_PHASE', 'No se aceptan respuestas en esta fase.');
  if (input.nowMs > round.responseDeadlineAtMs) throw new DomainError('DEADLINE_PASSED', 'El tiempo de respuesta terminó.');
  const player = getPlayer(next, input.playerId);
  if (!player.active) throw new DomainError('PLAYER_NOT_ELIGIBLE', 'El jugador no está activo.');
  if (!isEligible(round, input.playerId)) throw new DomainError('PLAYER_NOT_ELIGIBLE', 'El jugador no es elegible en esta ronda.');
  if (round.submissionsByPlayerId[input.playerId]) throw new DomainError('DUPLICATE_SUBMISSION', 'Ya enviaste una respuesta.');

  const fmt = round.question.responseFormat;
  if (input.kind === 'card' && fmt === 'free_text') throw new DomainError('INVALID_SUBMISSION', 'Esta pregunta requiere texto libre.');
  if (input.kind === 'free_text' && fmt === 'cards') throw new DomainError('INVALID_SUBMISSION', 'Esta pregunta requiere una carta.');

  let submission: Submission;
  if (input.kind === 'card') {
    const hand = next.handsByPlayerId[input.playerId] ?? [];
    if (!hand.includes(input.cardId)) throw new DomainError('CARD_NOT_IN_HAND', 'La carta no está en tu mano.');
    if (next.discardPileCardIds.includes(input.cardId)) throw new DomainError('CARD_ALREADY_USED', 'La carta ya fue usada.');
    const cardText = input.cardText.replace(/\s+/g, ' ').trim();
    if (!cardText) throw new DomainError('INVALID_SUBMISSION', 'Falta el texto de la carta enviada.');
    // Consume card from hand.
    next.handsByPlayerId[input.playerId] = hand.filter((c) => c !== input.cardId);
    next.discardPileCardIds.push(input.cardId);
    submission = { playerId: input.playerId, kind: 'card', cardId: input.cardId, text: cardText, submittedAtMs: input.nowMs };
  } else {
    const text = normalizeFreeText(input.text ?? '');
    if (!text) throw new DomainError('INVALID_TEXT', 'El texto no puede estar vacío.');
    if (text.length > MAX_FREE_TEXT_LENGTH) throw new DomainError('INVALID_TEXT', `El texto excede ${MAX_FREE_TEXT_LENGTH} caracteres.`);
    if (/<[^>]+>/.test(text) || /[\u0000-\u001F\u007F]/.test(text)) {
      // Reject obvious HTML/control chars; rendering must still escape output.
      throw new DomainError('INVALID_TEXT', 'El texto contiene caracteres no permitidos.');
    }
    submission = { playerId: input.playerId, kind: 'free_text', text, submittedAtMs: input.nowMs };
  }

  round.submissionsByPlayerId[input.playerId] = submission;
  return next;
}

export function canCloseResponses(state: MatchState, nowMs: number): boolean {
  if (state.status !== 'in_progress') return false;
  const round = currentRound(state);
  if (round.phase !== 'collecting_responses') return false;
  const required = round.eligiblePlayerIds.filter((id) => {
    const p = state.players.find((x) => x.playerId === id);
    return !!p && p.active;
  });
  const allSubmitted = required.every((id) => !!round.submissionsByPlayerId[id]);
  return allSubmitted || nowMs >= round.responseDeadlineAtMs;
}

export function closeResponses(state: MatchState, input: { nowMs: number }): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'collecting_responses') throw new DomainError('INVALID_PHASE', 'La ronda no está en fase de respuestas.');
  if (!canCloseResponses(state, input.nowMs)) {
    throw new DomainError('DEADLINE_NOT_REACHED', 'Aún no se puede cerrar la fase de respuestas.');
  }
  round.phase = 'responses_closed';
  return next;
}

export function revealAnswers(state: MatchState, input: {
  nowMs: number;
  rng: () => number;
  anonymousIdFactory: (index: number) => string; // must produce unique opaque ids
}): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'responses_closed') throw new DomainError('INVALID_PHASE', 'Las respuestas no están cerradas.');
  const submissions = Object.values(round.submissionsByPlayerId);
  // Shuffle submissions for anonymity.
  const shuffled = shuffleDeterministic(submissions, input.rng);
  const seenIds = new Set<string>();
  round.revealOrder = shuffled.map((s, idx) => {
    const anonymousId = input.anonymousIdFactory(idx);
    if (!anonymousId || seenIds.has(anonymousId)) throw new DomainError('INVALID_CONFIG', 'anonymousId inválido o duplicado.');
    seenIds.add(anonymousId);
    round.anonymousToPlayerId[anonymousId] = s.playerId;
    return { anonymousId, text: s.text, kind: s.kind };
  });
  round.phase = 'voting';
  round.voteDeadlineAtMs = input.nowMs + next.config.voteSeconds * 1000;
  return next;
}

export function castVote(state: MatchState, input: {
  voterPlayerId: string;
  anonymousAnswerId: string;
  nowMs: number;
}): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'voting') throw new DomainError('NOT_VOTING_PHASE', 'No se aceptan votos en esta fase.');
  if (round.voteDeadlineAtMs === null || input.nowMs > round.voteDeadlineAtMs) throw new DomainError('DEADLINE_PASSED', 'El tiempo de votación terminó.');
  const voter = getPlayer(next, input.voterPlayerId);
  if (!voter.active) throw new DomainError('PLAYER_NOT_ELIGIBLE', 'El jugador no está activo.');
  if (!isEligible(round, input.voterPlayerId)) throw new DomainError('PLAYER_NOT_ELIGIBLE', 'El jugador no es elegible en esta ronda.');
  // Must have submitted? Spec says "Every eligible player can vote" / "all eligible voters voting may close...".
  // Also cannot vote for own answer. A player who didn't submit can still vote? 
  // Spec: "Players who did not submit do not score that round" (scoring). "Every eligible player can vote" - says eligible player.
  // We'll allow eligible active players to vote (including non-submitters) except self-vote is impossible if they didn't submit.
  if (round.votesByVoterPlayerId[input.voterPlayerId]) throw new DomainError('DUPLICATE_VOTE', 'Ya votaste.');
  const ownerPlayerId = round.anonymousToPlayerId[input.anonymousAnswerId];
  if (!ownerPlayerId) throw new DomainError('INVALID_VOTE_TARGET', 'Respuesta no encontrada.');
  if (ownerPlayerId === input.voterPlayerId) throw new DomainError('SELF_VOTE', 'No puedes votar por tu propia respuesta.');
  round.votesByVoterPlayerId[input.voterPlayerId] = {
    voterPlayerId: input.voterPlayerId,
    anonymousAnswerId: input.anonymousAnswerId,
  };
  return next;
}

export function canCloseVotes(state: MatchState, nowMs: number): boolean {
  if (state.status !== 'in_progress') return false;
  const round = currentRound(state);
  if (round.phase !== 'voting') return false;
  if (round.revealOrder.length === 0) return true; // nothing to vote on
  const eligibleVoters = round.eligiblePlayerIds.filter((id) => {
    const p = state.players.find((x) => x.playerId === id);
    return !!p && p.active;
  });
  const allVoted = eligibleVoters.every((id) => !!round.votesByVoterPlayerId[id] || !canPlayerCastAnyVote(round, id));
  return allVoted || (round.voteDeadlineAtMs !== null && nowMs >= round.voteDeadlineAtMs);
}

function canPlayerCastAnyVote(round: RoundState, playerId: string): boolean {
  // Can vote if there is any revealed answer not owned by this player.
  return round.revealOrder.some((a) => round.anonymousToPlayerId[a.anonymousId] !== playerId);
}

export function closeVotes(state: MatchState, input: { nowMs: number }): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'voting') throw new DomainError('INVALID_PHASE', 'La ronda no está en fase de votación.');
  if (!canCloseVotes(state, input.nowMs)) {
    throw new DomainError('DEADLINE_NOT_REACHED', 'Aún no se puede cerrar la votación.');
  }
  round.phase = 'votes_closed';
  return next;
}

export function resolveRound(state: MatchState, input: { nowMs: number }): MatchState {
  requireInProgress(state);
  const roundCurrent = currentRound(state);
  // Idempotent: if already resolved, do not mutate or double-score.
  if (roundCurrent.phase === 'results' && roundCurrent.result) return cloneMatch(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'votes_closed') throw new DomainError('INVALID_PHASE', 'La votación no está cerrada.');
  if (round.result) return next;

  const votesByAnonymousAnswerId: Record<string, number> = {};
  for (const ans of round.revealOrder) votesByAnonymousAnswerId[ans.anonymousId] = 0;
  for (const vote of Object.values(round.votesByVoterPlayerId)) {
    const current = votesByAnonymousAnswerId[vote.anonymousAnswerId];
    if (current !== undefined) {
      votesByAnonymousAnswerId[vote.anonymousAnswerId] = current + 1;
    }
  }

  let maxVotes = 0;
  for (const count of Object.values(votesByAnonymousAnswerId)) maxVotes = Math.max(maxVotes, count);

  const winningAnonymousIds = round.revealOrder
    .filter((a) => maxVotes > 0 && votesByAnonymousAnswerId[a.anonymousId] === maxVotes)
    .map((a) => a.anonymousId);

  // Map to player ids. Ties: every tied winning answer receives 3 points.
  const winnerPlayerIds = [...new Set(winningAnonymousIds.map((aid) => round.anonymousToPlayerId[aid]).filter(Boolean))] as string[];

  const pointsByPlayerId: Record<string, number> = {};
  for (const pid of next.playerOrder) pointsByPlayerId[pid] = 0;
  for (const pid of winnerPlayerIds) {
    if (pointsByPlayerId[pid] !== undefined) pointsByPlayerId[pid] = 3;
  }

  // Apply points to total scores.
  for (const [pid, pts] of Object.entries(pointsByPlayerId)) {
    next.scoresByPlayerId[pid] = (next.scoresByPlayerId[pid] ?? 0) + pts;
  }

  round.result = {
    winningAnonymousIds,
    winnerPlayerIds,
    pointsByPlayerId,
    votesByAnonymousAnswerId,
    scoresAfterRound: { ...next.scoresByPlayerId },
  };
  round.phase = 'results';
  round.resultsDeadlineAtMs = input.nowMs + next.config.resultsSeconds * 1000;
  return next;
}

export function markPlayerConnection(state: MatchState, playerId: string, connected: boolean): MatchState {
  const next = cloneMatch(state);
  const p = getPlayer(next, playerId);
  p.connected = connected;
  // active remains true (disconnected can reconnect). Removal is a separate action.
  return next;
}

export function markPlayerLeft(state: MatchState, playerId: string): MatchState {
  const next = cloneMatch(state);
  const p = getPlayer(next, playerId);
  p.connected = false;
  p.active = false;
  return next;
}

export function canAdvanceFromResults(state: MatchState, nowMs: number): boolean {
  if (state.status !== 'in_progress') return false;
  const round = currentRound(state);
  if (round.phase !== 'results') return false;
  return round.resultsDeadlineAtMs !== null && nowMs >= round.resultsDeadlineAtMs;
}

export function advanceRound(state: MatchState, input: {
  nowMs: number;
  question?: QuestionCard;
}): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'results') throw new DomainError('INVALID_PHASE', 'La ronda no está en resultados.');
  if (round.resultsDeadlineAtMs === null || input.nowMs < round.resultsDeadlineAtMs) {
    // Allow explicit advance only at/after deadline. (Idempotent guard below)
    // But spec says "automatically advance after a short results interval" - server decides when.
    // We require deadline passed for automatic progression; caller can pass nowMs >= deadline.
  }
  if (round.resultsDeadlineAtMs !== null && input.nowMs < round.resultsDeadlineAtMs) {
    throw new DomainError('DEADLINE_NOT_REACHED', 'Aún no termina el intervalo de resultados.');
  }

  const nextIndex = next.currentRoundIndex + 1;
  if (nextIndex >= next.config.rounds) {
    next.status = 'finished';
    return next;
  }

  if (!input.question) throw new DomainError('NO_QUESTIONS', 'Se requiere pregunta para la siguiente ronda.');
  if (input.question.mode !== next.config.mode) throw new DomainError('INVALID_CONFIG', 'La pregunta no corresponde al modo de la partida.');
  if (next.usedQuestionIds.includes(input.question.id)) {
    // Allow but warn? Better reject to keep deterministic/no repeats.
    throw new DomainError('INVALID_CONFIG', 'La pregunta ya fue usada.');
  }

  next.currentRoundIndex = nextIndex;
  next.usedQuestionIds.push(input.question.id);
  next.rounds.push(createRound(nextIndex, next, input.question, input.nowMs));
  return next;
}

export function finishMatch(state: MatchState): MatchState {
  requireInProgress(state);
  const next = cloneMatch(state);
  const round = currentRound(next);
  if (round.phase !== 'results') throw new DomainError('INVALID_PHASE', 'Solo se puede finalizar desde resultados.');
  next.status = 'finished';
  return next;
}

export function getRoundWinnerPlayerIds(state: MatchState, roundIndex = state.currentRoundIndex): string[] {
  const round = state.rounds[roundIndex];
  return round?.result?.winnerPlayerIds ?? [];
}

export function getMatchWinners(state: MatchState): string[] {
  const entries = Object.entries(state.scoresByPlayerId);
  if (entries.length === 0) return [];
  const max = Math.max(...entries.map(([, s]) => s));
  return entries.filter(([, s]) => s === max).map(([id]) => id).sort();
}

export function projectRoundPublic(round: RoundState): PublicRoundProjection {
  const voteCountsByAnonymousId: Record<string, number> = {};
  for (const a of round.revealOrder) voteCountsByAnonymousId[a.anonymousId] = 0;
  for (const v of Object.values(round.votesByVoterPlayerId)) {
    const current = voteCountsByAnonymousId[v.anonymousAnswerId];
    if (current !== undefined) {
      voteCountsByAnonymousId[v.anonymousAnswerId] = current + 1;
    }
  }
  return {
    roundIndex: round.roundIndex,
    question: { id: round.question.id, text: round.question.text, responseFormat: round.question.responseFormat },
    phase: round.phase,
    responseDeadlineAtMs: round.responseDeadlineAtMs,
    voteDeadlineAtMs: round.voteDeadlineAtMs,
    resultsDeadlineAtMs: round.resultsDeadlineAtMs,
    eligiblePlayerIds: [...round.eligiblePlayerIds],
    submittedPlayerIds: Object.keys(round.submissionsByPlayerId).sort(),
    revealedAnswers: round.revealOrder.map((a) => ({ anonymousId: a.anonymousId, text: a.text, kind: a.kind })),
    voteCountsByAnonymousId,
    votedPlayerIds: Object.keys(round.votesByVoterPlayerId).sort(),
    result: round.result ? structuredClone(round.result) : null,
  };
}

export function projectMatchPublic(state: MatchState): PublicMatchProjection {
  const round = state.rounds[state.currentRoundIndex] ?? null;
  return {
    id: state.id,
    roomId: state.roomId,
    status: state.status,
    config: structuredClone(state.config),
    players: state.players.map((p) => ({ ...p })),
    scoresByPlayerId: { ...state.scoresByPlayerId },
    currentRoundIndex: state.currentRoundIndex,
    round: round ? projectRoundPublic(round) : null,
  };
}
