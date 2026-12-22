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

export interface UnitAnswerOption {
  id: string;
  text: string;
}

export interface QuestionCard {
  id: string;
  text: string;
  responseFormat: ResponseFormat;
  mode: GameMode;
  /**
   * Respuestas propias de la unidad editorial (Fase G): el único conjunto
   * elegible en la ronda. Vacío = pregunta plana legada (el motor la rechaza
   * al cargar mazos; solo las unidades publicadas entran en partida).
   */
  answers: UnitAnswerOption[];
  /** Si admite respuesta libre además de elegir carta. */
  allowFreeText: boolean;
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
  /**
   * Preguntas ya elegidas para las rondas restantes al iniciar la partida.
   * Es el snapshot del mazo de esta partida: cambios posteriores del
   * contenido no la alteran. Opcional por compatibilidad con partidas
   * guardadas antes de existir.
   */
  questionQueue?: QuestionCard[];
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
  | 'ANSWER_NOT_IN_QUESTION'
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
  | 'INSUFFICIENT_PLAYERS';

export class DomainError extends Error {
  code: DomainErrorCode;
  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PublicVoteSummary {
  anonymousId: string;
  votes: number;
}

export interface PublicRoundProjection {
  roundIndex: number;
  question: Pick<QuestionCard, 'id' | 'text' | 'responseFormat'>;
  /**
   * Conjunto elegible de la unidad activa (Fase G): toda la ronda ve las
   * mismas opciones, sin autores. Estable durante la votación.
   */
  offeredAnswers: UnitAnswerOption[];
  /** Si la unidad admite respuesta libre además de elegir carta. */
  allowFreeText: boolean;
  phase: RoundPhase;
  responseDeadlineAtMs: number;
  voteDeadlineAtMs: number | null;
  resultsDeadlineAtMs: number | null;
  eligiblePlayerIds: string[];
  submittedPlayerIds: string[]; // who submitted, not their answers
  revealedAnswers: RevealedAnswer[]; // no author
  /** Recuento por respuesta anónima; vacío mientras la votación sigue abierta. */
  voteCountsByAnonymousId: Record<string, number>; // no voter identity
  votedPlayerIds: string[]; // who voted, not their choice
  result: RoundResult | null;
}

export interface MatchSummaryRound {
  roundIndex: number;
  questionText: string;
  /** Ganadoras de la ronda (todas las empatadas), con texto y votos. */
  winningAnswers: Array<{ anonymousId: string; text: string; votes: number }>;
}

export interface MatchSummaryStanding {
  playerId: string;
  alias: string;
  score: number;
  /** Posición con empates compartidos: 1, 1, 3... */
  position: number;
}

/**
 * Resumen final de la partida. Solo datos públicos: sin autores de respuestas
 * anónimas, sin mapa votante→respuesta y sin tokens de sesión.
 */
export interface MatchSummary {
  rounds: MatchSummaryRound[];
  standings: MatchSummaryStanding[];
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
  /** Solo con la partida terminada; null en cualquier otro estado. */
  summary: MatchSummary | null;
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
  if (active.length < 2) throw new DomainError('INSUFFICIENT_PLAYERS', 'Se necesitan al menos 2 jugadores activos.');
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
  /** Preguntas de las rondas restantes, ya elegidas del mazo al iniciar. */
  questionQueue?: QuestionCard[];
  rng: () => number; // reserved for future deterministic choices; not used directly here
}): MatchState {
  if (state.status !== 'pending') throw new DomainError('MATCH_ALREADY_STARTED', 'La partida ya comenzó.');
  assertCanStart(state.players);
  if (input.question.mode !== state.config.mode) {
    throw new DomainError('INVALID_CONFIG', 'La pregunta no corresponde al modo de la partida.');
  }
  // Solo unidades editoriales: la pregunta trae su propio conjunto elegible.
  if (!Array.isArray(input.question.answers) || input.question.answers.length === 0) {
    throw new DomainError('INVALID_CONFIG', 'La pregunta no trae respuestas propias.');
  }
  const next = cloneMatch(state);
  next.status = 'in_progress';
  next.currentRoundIndex = 0;
  next.usedQuestionIds.push(input.question.id);
  next.rounds.push(createRound(0, next, input.question, input.nowMs));
  if (input.questionQueue?.length) {
    next.questionQueue = structuredClone(input.questionQueue);
  }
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
  | { playerId: string; nowMs: number; kind: 'card'; cardId: string }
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
  // La unidad puede cerrar el texto libre aunque el formato sea híbrido.
  if (input.kind === 'free_text' && !round.question.allowFreeText) {
    throw new DomainError('INVALID_SUBMISSION', 'Esta pregunta no admite texto libre.');
  }

  let submission: Submission;
  if (input.kind === 'card') {
    // La carta debe pertenecer al conjunto propio de la pregunta activa:
    // nunca a otra pregunta ni a un mazo compartido. Sin manos ni descartes.
    const option = round.question.answers.find((a) => a.id === input.cardId);
    if (!option) throw new DomainError('ANSWER_NOT_IN_QUESTION', 'La carta no pertenece a esta pregunta.');
    const cardText = option.text.replace(/\s+/g, ' ').trim();
    if (!cardText) throw new DomainError('INVALID_SUBMISSION', 'Falta el texto de la carta enviada.');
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
  // Spec: "Players who did not submit do not score that round" (scoring). "Every eligible player can vote" - says eligible player.
  // We'll allow eligible active players to vote (including non-submitters). Self-vote is allowed
  // only with exactly 2 eligible voters (see below); with 3+ it stays forbidden.
  if (round.votesByVoterPlayerId[input.voterPlayerId]) throw new DomainError('DUPLICATE_VOTE', 'Ya votaste.');
  const ownerPlayerId = round.anonymousToPlayerId[input.anonymousAnswerId];
  if (!ownerPlayerId) throw new DomainError('INVALID_VOTE_TARGET', 'Respuesta no encontrada.');
  // Autovoto: prohibido con 3+ votantes elegibles; permitido solo cuando la
  // votación es exactamente entre 2 (con 2 jugadores es absurdo impedirlo).
  // Se usa el número de votantes elegibles activos de la ronda, no el total
  // histórico de la sala: los desconectados no cuentan si están inactivos.
  const eligibleVoterCount = activeEligibleVoterIds(next, round).length;
  if (ownerPlayerId === input.voterPlayerId && eligibleVoterCount !== 2) {
    throw new DomainError('SELF_VOTE', 'No puedes votar por tu propia respuesta.');
  }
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
  const eligibleVoters = activeEligibleVoterIds(state, round);
  const selfVoteAllowed = eligibleVoters.length === 2;
  const allVoted = eligibleVoters.every((id) => !!round.votesByVoterPlayerId[id] || !canPlayerCastAnyVote(round, id, selfVoteAllowed));
  return allVoted || (round.voteDeadlineAtMs !== null && nowMs >= round.voteDeadlineAtMs);
}

/** Votantes elegibles activos de la ronda (participantes válidos ahora mismo). */
function activeEligibleVoterIds(state: MatchState, round: RoundState): string[] {
  return round.eligiblePlayerIds.filter((id) => {
    const p = state.players.find((x) => x.playerId === id);
    return !!p && p.active;
  });
}

function canPlayerCastAnyVote(round: RoundState, playerId: string, selfVoteAllowed = false): boolean {
  // Can vote if there is any revealed answer not owned by this player.
  // With exactly 2 voters self-vote is allowed, so having any revealed
  // answer (including only their own) is enough to be able to vote.
  if (selfVoteAllowed) return round.revealOrder.length > 0;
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

  // La cola manda: es el contenido congelado al iniciar la partida. Las
  // partidas antiguas sin cola siguen usando la pregunta que pasa el servidor.
  const queued = next.questionQueue?.[0];
  const question = queued ?? input.question;
  if (!question) throw new DomainError('NO_QUESTIONS', 'Se requiere pregunta para la siguiente ronda.');
  if (question.mode !== next.config.mode) throw new DomainError('INVALID_CONFIG', 'La pregunta no corresponde al modo de la partida.');
  if (next.usedQuestionIds.includes(question.id)) {
    // Allow but warn? Better reject to keep deterministic/no repeats.
    throw new DomainError('INVALID_CONFIG', 'La pregunta ya fue usada.');
  }
  if (queued) next.questionQueue = next.questionQueue!.slice(1);

  next.currentRoundIndex = nextIndex;
  next.usedQuestionIds.push(question.id);
  next.rounds.push(createRound(nextIndex, next, question, input.nowMs));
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
  // Política de revelación: con la votación abierta no se publican recuentos
  // (ni claves a cero, que permitirían seguirlos por diferencia). `votedPlayerIds`
  // se conserva: indica participación, no el destino del voto. Al cerrar la
  // fase (votes_closed/results) se revelan como hasta ahora.
  const voteCountsByAnonymousId: Record<string, number> = {};
  if (round.phase !== 'voting') {
    for (const a of round.revealOrder) voteCountsByAnonymousId[a.anonymousId] = 0;
    for (const v of Object.values(round.votesByVoterPlayerId)) {
      const current = voteCountsByAnonymousId[v.anonymousAnswerId];
      if (current !== undefined) {
        voteCountsByAnonymousId[v.anonymousAnswerId] = current + 1;
      }
    }
  }
  return {
    roundIndex: round.roundIndex,
    question: { id: round.question.id, text: round.question.text, responseFormat: round.question.responseFormat },
    offeredAnswers: round.question.answers.map((a) => ({ id: a.id, text: a.text })),
    allowFreeText: round.question.allowFreeText,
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
    summary: state.status === 'finished' ? projectMatchSummary(state) : null,
  };
}

/**
 * Resumen determinista de una partida terminada a partir del estado persistido
 * de TODAS las rondas (el cliente nunca reconstruye el histórico).
 *
 * Clasificación: competición estándar (empate = misma posición, la siguiente
 * salta): #1, #1, #3. El orden de presentación de empates es estable por
 * alias y luego playerId; no declara un ganador único.
 */
export function projectMatchSummary(state: MatchState): MatchSummary {
  const rounds: MatchSummaryRound[] = state.rounds
    .filter((r) => r.result !== null)
    .map((r) => ({
      roundIndex: r.roundIndex,
      questionText: r.question.text,
      winningAnswers: r.result!.winningAnonymousIds.map((anonymousId) => ({
        anonymousId,
        text: r.revealOrder.find((a) => a.anonymousId === anonymousId)?.text ?? '—',
        votes: r.result!.votesByAnonymousAnswerId[anonymousId] ?? 0,
      })),
    }));
  const rows = state.players
    .map((p) => ({ playerId: p.playerId, alias: p.alias, score: state.scoresByPlayerId[p.playerId] ?? 0 }))
    .sort((x, y) => y.score - x.score || x.alias.localeCompare(y.alias) || x.playerId.localeCompare(y.playerId));
  const standings: MatchSummaryStanding[] = rows.map((row) => ({
    ...row,
    position: 1 + rows.filter((other) => other.score > row.score).length,
  }));
  return { rounds, standings };
}
