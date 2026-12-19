# Game Engine & Content Foundation (Task 04)

Status: **domain/content foundation implemented** (no WS/DB/UI integration in this task). Not a complete multiplayer game.

## Scope

- `packages/domain`: pure, deterministic match engine (no Fastify/WS/SQLite/Vue/timers/clock).
- `packages/content`: validated content-pack schemas/loaders + dev fixture packs.
- No server persistence, no WebSocket game commands, no Vue gameplay screens.

## Domain model (pure)

Core types (`packages/domain/src/game.ts`):
- `MatchState`: id, roomId, status (`pending|in_progress|finished`), config, players, stable `playerOrder`, `handsByPlayerId` (legacy, always empty since Fase G), `discardPileCardIds` (legacy, unused), `scoresByPlayerId`, rounds, `currentRoundIndex`, `usedQuestionIds`.
- `MatchConfig`: rounds, handSize (legacy: validated but ignored by the engine), answerSeconds, voteSeconds, resultsSeconds, mode.
- `MatchPlayer`: playerId, alias, seat, connected, active.
- `QuestionCard`: id, text, responseFormat (derived: `hybrid` iff the unit allows free text, else `cards`), mode, `answers` (the unit's own options), `allowFreeText`.
- `RoundState`: roundIndex, question, phase, deadlines, `eligiblePlayerIds` snapshot, `submissionsByPlayerId`, `revealOrder` (anonymous), `anonymousToPlayerId` (internal mapping), `votesByVoterPlayerId` (internal), result.
- `Submission`: playerId, kind (`card|free_text`), cardId?, text, submittedAtMs.
- `RevealedAnswer` (public): anonymousId, text, kind (no author).
- `PublicRoundProjection` (public): round, `offeredAnswers` (unit options, identical for all players), `allowFreeText`, plus phase/deadlines/eligibility/vote counts (no author or voter mappings).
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

Transitions (pure functions): `createMatch` -> `startMatch` (requires a unit question with its own answers) -> (`submitAnswer`*) -> `closeResponses` -> `revealAnswers` -> (`castVote`*) -> `closeVotes` -> `resolveRound` -> `advanceRound` (next unused unit) or `finishMatch` (complete).

Invalid phase/action transitions throw typed `DomainError` (no silent mutation). `resolveRound` is idempotent when already resolved.

## Response validation

- Formats derive from the unit: `cards` (unit without free text), `hybrid` (unit with free text). There are no hand-only or text-only units.
- `card`: cardId must belong to the active unit's answer set (never another unit, never a shared deck). The answer text is taken from the unit, never from the client. The same option may be chosen by several players (options are not consumed; no discards).
- `free_text`: allowed only when the unit's `allowFreeText` is true. Normalized (trim/collapse spaces), non-empty, max 280 chars, rejects obvious HTML/control chars; not silently truncated. Rendering must still escape output.
- Identical texts are never merged: each submission is its own anonymous entry (1:1 submission → anonymousId → player), keeping vote attribution unambiguous.
- One submission per eligible active player per round; duplicates rejected.
- Late submissions rejected (`nowMs > responseDeadlineAtMs`).

## Anonymous voting

- Only during `voting` phase and before/at deadline.
- One vote per eligible active voter; duplicate rejected.
- Self-vote allowed only with exactly 2 eligible voters; rejected otherwise
  (internal mapping used for validation). This is not a general self-vote
  authorization.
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
- `handSize`: 3-12 (default 7) — legacy: still validated for protocol compatibility, ignored by the engine (no hands since Fase G)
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

- **Eligible voters when no submission:** spec states "every eligible player can vote"; engine allows eligible active players to vote even if they did not submit (self-vote is only allowed when there are exactly 2 eligible voters). Proposed, deterministic.
- **No-vote rounds:** treated as no winner / 0 points (spec defines points for winning/tied winning answers only).
- **Exact deadline boundary:** submission/vote at exact `deadline` is accepted; after deadline rejected; closure allowed at/after deadline. Proposed deterministic rule.
- **Disconnect handling in domain:** represented by `connected/active` flags; disconnected-but-active players remain eligible until marked left/inactive; closure requires active eligible actors or deadline.
- **Special cards:** schema supports data-driven effect IDs only; no runtime effect execution implemented in engine (future task).
