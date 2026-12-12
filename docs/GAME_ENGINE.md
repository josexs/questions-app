# Game Engine & Content Foundation (Task 04)

Status: **domain/content foundation implemented** (no WS/DB/UI integration in this task). Not a complete multiplayer game.

## Scope

- `packages/domain`: pure, deterministic match engine (no Fastify/WS/SQLite/Vue/timers/clock).
- `packages/content`: validated content-pack schemas/loaders + dev fixture packs.
- No server persistence, no WebSocket game commands, no Vue gameplay screens.

## Domain model (pure)

Core types (`packages/domain/src/game.ts`):
- `MatchState`: id, roomId, status (`pending|in_progress|finished`), config, players, stable `playerOrder`, `handsByPlayerId`, `discardPileCardIds`, `scoresByPlayerId`, rounds, `currentRoundIndex`, `usedQuestionIds`.
- `MatchConfig`: rounds, handSize, answerSeconds, voteSeconds, resultsSeconds, mode.
- `MatchPlayer`: playerId, alias, seat, connected, active.
- `RoundState`: roundIndex, question, phase, deadlines, `eligiblePlayerIds` snapshot, `submissionsByPlayerId`, `revealOrder` (anonymous), `anonymousToPlayerId` (internal mapping), `votesByVoterPlayerId` (internal), result.
- `Submission`: playerId, kind (`card|free_text`), cardId?, text, submittedAtMs.
- `RevealedAnswer` (public): anonymousId, text, kind (no author).
- `VoteRecord` (internal): voterPlayerId + anonymousAnswerId.
- `RoundResult`: winningAnonymousIds, winnerPlayerIds, pointsByPlayerId, votesByAnonymousAnswerId, scoresAfterRound.

## State machine / transitions

Match status: `pending -> in_progress -> finished`.

Round phases (`RoundPhase`):
1. `collecting_responses` — question selected, accepting submissions until all active eligible submit or deadline.
2. `responses_closed` — submissions closed (transition step).
3. `voting` — answers revealed anonymously; accepting votes until all eligible active voters vote (or cannot vote) or deadline.
4. `votes_closed` — voting closed (transition step).
5. `results` — round result computed and shown until results deadline.

Transitions (pure functions): `createMatch` -> `dealHands` -> `startMatch` -> (`submitAnswer`*) -> `closeResponses` -> `revealAnswers` -> (`castVote`*) -> `closeVotes` -> `resolveRound` -> `advanceRound` (next round) or `advanceRound/finishMatch` (complete).

Invalid phase/action transitions throw typed `DomainError` (no silent mutation). `resolveRound` is idempotent when already resolved.

## Response validation

- Formats: `cards` (cardId from player hand + card text), `free_text` (plain text), `hybrid` (either).
- One submission per eligible active player per round; duplicates rejected.
- Card must be in player hand; consumed on submit and recorded in discard pile (cannot be reused).
- Free text normalized (trim/collapse spaces), non-empty, max 280 chars, rejects obvious HTML/control chars; not silently truncated. Rendering must still escape output.
- Late submissions rejected (`nowMs > responseDeadlineAtMs`).

## Anonymous voting

- Only during `voting` phase and before/at deadline.
- One vote per eligible active voter; duplicate rejected.
- Self-vote rejected (internal mapping used for validation).
- Invalid anonymous answer target rejected.
- Public projection exposes revealed answers without author and vote counts by anonymousId; it does **not** expose voter->answer mapping or anonymousId->author mapping.

## Scoring

- Winning answer: 3 points. Others: 0.
- Tie (max votes > 0, multiple answers): every tied winning answer gets 3 points.
- No submissions / no votes (max votes == 0): no winners, 0 points.
- Players who did not submit do not score.
- Match winners: highest total score; ties share victory.

## Timers / deadlines

- Engine receives explicit `nowMs` and computes/stores deadlines from config (`*Seconds * 1000`).
- No real timers/clocks inside domain.
- Response close allowed when all active eligible submitted OR `nowMs >= responseDeadlineAtMs`.
- Vote close allowed when no revealed answers, or all active eligible voters voted/cannot vote, OR `nowMs >= voteDeadlineAtMs`.
- Results advance allowed only at/after `resultsDeadlineAtMs`.

## Proposed implementation limits (not product-spec decisions)

- `answerSeconds`: 15-180 (default 60)
- `voteSeconds`: 10-120 (default 30)
- `resultsSeconds`: 3-30 (default 8)
- `rounds`: 1-30 (default 10)
- `handSize`: 3-12 (default 7)
- free text max length: 280 chars

## Content schema

`packages/content` validates packs with Zod + semantic checks:
- Pack: id/name/mode(`familiar|adult|chaos`)/language(`es`)/version/cards.
- Card types: `question` (requires `responseFormat`), `answer`, `special` (chaos only, validated `effect.id` allowlist).
- Card fields: stable id, text, modes, contentRating (`familiar|adult`), tags, active.
- Isolation: familiar packs reject adult-rated content and adult mode markers; adult-rated content not allowed outside adult pack.
- Special effect IDs allowlist: `double_points`, `swap_hand`, `skip_vote` (data-only, no executable code).
- Invalid packs fail with path+message issues.
- Dev fixtures: `dev-fixture-familiar.json`, `dev-fixture-adult.json`, `dev-fixture-chaos.json` (small test fixtures; not production catalogue).

## Product ambiguities / proposed resolutions

- **Eligible voters when no submission:** spec states "every eligible player can vote"; engine allows eligible active players to vote even if they did not submit (cannot self-vote only when own answer exists). Proposed, deterministic.
- **No-vote rounds:** treated as no winner / 0 points (spec defines points for winning/tied winning answers only).
- **Exact deadline boundary:** submission/vote at exact `deadline` is accepted; after deadline rejected; closure allowed at/after deadline. Proposed deterministic rule.
- **Disconnect handling in domain:** represented by `connected/active` flags; disconnected-but-active players remain eligible until marked left/inactive; closure requires active eligible actors or deadline.
- **Special cards:** schema supports data-driven effect IDs only; no runtime effect execution implemented in engine (future task).
