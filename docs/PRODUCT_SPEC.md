# Party Card Game — Product Requirements Document

**Version:** MVP 1.0  
**Status:** Approved functional baseline  
**Repository:** `josexs/questions-app`  
**Development branch:** `feat/party-card-game`  
**Initial language:** Spanish  
**Product format:** Mobile-first web application  
**Runtime AI:** Not required

## 1. Vision

A private online party card game for friends. Players answer funny or absurd prompts using predefined answer cards, free text, or either option. Everyone votes anonymously and competes for points. The game should be quick to join, easy to understand and playable without accounts or paid AI services.

## 2. Confirmed product decisions

| Area | Decision |
|---|---|
| Voting | All eligible players vote anonymously. Players cannot vote for their own answer, except with exactly 2 eligible voters, where self-voting is allowed. |
| Match control | Automatic round progression. The room creator configures and starts the match; they are not a permanent judge. |
| Timers | Configurable timers for response and voting phases. |
| Identity | Guest access using alias + room code. No account required. |
| Adult mode | The host confirms that all participants are 18+. Each participant must also see and accept the adult-content notice before playing. |

## 3. MVP scope and defaults

- Private rooms with a shareable room code.
- 2–10 players per room.
- Guest alias; no registration.
- Real-time lobby and synchronized match.
- 10 rounds by default.
- Each question carries its own answer set (5–10 answers); there is no
  per-player hand. Free text is optional per unit (`allow_free_text`).
- One answer per player per standard round.
- Anonymous voting and automatic scoring.
- Reconnection support.
- Responsive mobile and desktop web experience.
- Three initial modes: Familiar, Adult (+18) and Chaos.

Defaults are initial product defaults, not immutable technical constants. Room configuration may override the configurable values.

## 4. Game modes

### Familiar
Absurd, playful and everyday humor. No explicit adult content.

### Adult (+18)
Provocative humor, innuendo, dark humor and adult situations. The host must confirm that every participant is 18 or older. Every participant must explicitly accept the warning before entering the match. Adult content must never leak into Familiar mode.

### Chaos
Absurd combinations, unusual challenges and selected special rules. Keep the first implementation small and testable; do not let special mechanics compromise the core game loop.

## 5. Card and content model

### Card families
- **Question cards:** present a prompt or situation. Each question is an **editorial unit**: it carries its own set of 5–10 answers and is published only as a complete unit.
- **Answer cards:** predefined responses that belong exclusively to one question. They are never dealt into hands, never shared across questions and never mixed with other units.
- **Special cards:** optional rule modifiers used by Chaos or compatible packs (editorial data only; no executable mechanics).

### Response formats
Each published unit defines how players may answer, via its own answers plus an optional free-text flag (`allow_free_text`):
- `cards`: choose one of the unit's answers (unit without free text).
- `hybrid`: choose one of the unit's answers or write a free-text answer (unit with free text).
- `free_text` (legacy flat cards only): only a player-written answer. Flat legacy cards never enter matches; the engine only selects complete units.

### Content packages

The legacy editorial library was permanently discarded (December 2026): no legacy questions, answers or specials are kept, archived, restorable or consultable, and no fallback may recover them.

The new library is built from scratch in Content Studio (MongoDB is the single source of playable content). Packages and cards remain data-driven so new packs can be added without rewriting the game engine.

- Quality over quantity: natural, understandable, funny, mode-appropriate questions; answers that combine into coherent, funny pairings. No bulk generation of hundreds of cards.
- The product owner creates and approves all content, assisted by AI for drafting, variants, duplicate/ambiguity detection, naturalness review and combo evaluation.
- AI assistance never publishes: proposals enter as drafts and publication always requires human approval. No real LLM integration is claimed until a provider is implemented and configured.
- Only units with status `published` enter the decks (flat legacy cards, loose answers and specials are ignored by the engine even if published). The `base-*.json` files are a legacy portable format and the former seed baseline, not the runtime source, and must not reintroduce discarded content. Production boot never inserts cards from them (not even as drafts): an empty database stays empty and new content is created exclusively in Content Studio. An empty published set is valid and starting a match without enough published content is rejected with an explicit error.
- A unit is publishable only with at least 5 of its own answers; the question text never carries a blank marker.
- A match requires at least as many published units as configured rounds (validated before starting; questions never repeat within a match while alternatives exist). Content exhaustion mid-match is impossible: the unit set is fixed when the match starts.
- QA fixtures live only in isolated in-memory databases and never mix with the real library.

### Suggested card metadata
- Stable ID, text, type, category, pack, compatible modes, content rating and active status.
- Questions additionally define response format and optional tags/rules.
- Special cards define a validated effect identifier and parameters; do not execute arbitrary code stored in content.

## 6. Standard round lifecycle

1. **Question:** the server selects a compatible published unit (never repeated within the match while alternatives exist) and broadcasts the question together with its full answer set and the free-text flag. There is no per-player hand.
2. **Response:** each eligible player submits one valid answer: one of the unit's answers, or a free-text answer when the unit allows it. The server rejects answers from other units, unknown cards, disabled free text, empty/oversized text and duplicate submissions. The response timer is configurable.
3. **Close submissions:** phase ends when all eligible players submit or the deadline expires. Missing responses are recorded as missed.
4. **Anonymous reveal:** valid answers are shuffled once and shown without author identity, in a stable order that does not change between reads or reconnects. The internal player-to-answer mapping is never sent to clients during voting — not in payloads, state, events or API responses.
5. **Voting:** every eligible player may cast one anonymous vote for another player's answer. The server rejects self-votes (except when there are exactly 2 eligible voters, where self-voting is allowed), duplicate votes and late/invalid votes. Voting timer is configurable.
6. **Results:** reveal votes, winning answers and points, and update the leaderboard. Winning authors are revealed by alias (existing behavior); non-winning answers stay anonymous.
7. **Next round:** automatically advance after a short results interval with a new, unused unit. The last round finishes the match.

The server is authoritative for deadlines and phase transitions. Client clocks are display-only.

Free-text answers are never merged with each other or with editorial answers, even when the text is identical: each submission is its own anonymous entry, keeping vote attribution and scoring unambiguous. Free-text answers are never saved into Content Studio.

## 7. Scoring

Initial rule:
- Winning answer: 3 points.
- Other answers: 0 points.
- Ties: every tied winning answer receives 3 points.
- Players who did not submit do not score that round.
- Highest total score wins; tied totals share the victory.

Voting eligibility and tie behavior must be deterministic and covered by tests. A player cannot vote for their own answer, except when there are exactly two eligible voters (see §2); that exception is not a general authorization to self-vote.

## 8. Automatic control and timers

The room creator can configure the room and start the match. Once started, the server controls:
- Phase transitions and deadlines.
- Question selection.
- Submission closure.
- Anonymous reveal.
- Vote closure.
- Score calculation and leaderboard.
- Match completion.

Response and voting timers are configurable in room settings. Define sensible minimum and maximum values during technical design; do not accept arbitrary client-supplied deadlines.

## 9. Multiplayer, identity and reconnection

- Real-time synchronization across connected players.
- Room code plus alias for guest entry.
- Temporary room-scoped player identity/session.
- Prevent duplicate active identities/aliases within a room.
- Reconnection must restore the authoritative room and match state.
- Submitted answers and votes must survive transient disconnection.
- Repeated requests must be idempotent; reconnecting must not duplicate actions.
- A disconnected player must not leave the match stuck indefinitely.
- Define room expiry and abandoned-room cleanup.

## 10. Adult content and user-generated text

- Host confirmation alone is not reliable age verification; it is an explicit room-level declaration for the MVP.
- Every participant must accept an adult-content notice before playing Adult mode.
- Keep adult and familiar content packages strictly isolated.
- Treat player-written answers as untrusted text. Escape rendered output, enforce size limits and never interpret HTML/scripts.
- No public matchmaking or global publication of user-generated answers in the MVP.

## 11. UX and screens

Mobile-first, responsive interface. Main screens:
1. Home.
2. Create room.
3. Join room.
4. Lobby.
5. Question and response.
6. Card selection / free-text entry.
7. Anonymous voting.
8. Round results.
9. Final leaderboard.

Priorities: readable cards, large touch targets, visible countdown, clear submission state, connection status, accessible contrast, loading/error/empty states and fast transitions.

Visual identity should feel playful and distinctive, not like a generic admin dashboard.

## 12. Cost and infrastructure constraints

- Gameplay must not call an LLM or depend on an AI provider.
- Content can be authored/reviewed at development time and stored as ordinary data.
- No Redis dependency in the MVP.
- Avoid paid APIs and recurring services unless the user explicitly approves them.
- Verify current free-tier quotas and limitations before recommending a hosting or database provider.
- Architecture must remain functional if optional external services are unavailable.

## 13. Technical architecture requirements

The stack is approved: a TypeScript monorepo with a Vue 3 + Vite web client and
a Node.js + Fastify + WebSocket server, persisted in MongoDB Atlas (see
`docs/adr/0001-architecture.md` and `docs/adr/0002-mongodb-atlas.md`). The
legacy Ionic/Angular application has been retired.

The implementation must satisfy:

- Web client, real-time communication and persistent storage.
- WebSocket or equivalent real-time transport.
- Server-authoritative game engine.
- Domain rules separated from transport, persistence and UI.
- Data-driven content packs.
- Server-side validation and authorization for every state-changing action.
- Environment-based configuration and safe secret handling.
- Automated unit, integration and end-to-end tests.
- No Redis requirement.

Do not select a paid service or perform a migration without user approval.

## 14. Out of scope for MVP

- Mandatory accounts or social login.
- Public matchmaking.
- Friends and social graph.
- Chat or voice.
- Persistent player profiles and global rankings.
- Paid packs, subscriptions or in-app purchases.
- Runtime AI generation or AI judges.
- Paid AI moderation.
- Native mobile applications.
- Tournament systems.
- Full content administration panel.

## 15. Acceptance criteria

The MVP is acceptable when:
1. A player can create a private room and receive a room code.
2. At least one other player can join; room capacity is enforced.
3. Players can enter using aliases without registration.
4. The lobby is synchronized.
5. The creator can configure and start the match.
6. A complete match progresses automatically through the configured rounds.
7. Unit questions work: every round offers the unit's own answers, with optional free text per `allow_free_text`.
8. Units never repeat within a match while alternatives exist; insufficient units reject the start with a clear error.
9. Answers are revealed anonymously (stable order, no authorship in any payload).
10. All eligible players can vote, without self-voting (except with exactly 2 eligible voters, where self-voting is allowed) or duplicate votes.
11. Scoring, ties and leaderboard are correct.
12. Response and voting timers are configurable and enforced server-side.
13. Reconnection restores match state without losing or duplicating actions.
14. Familiar, Adult and Chaos content are separated correctly.
15. Adult mode requires host confirmation and per-player acceptance.
16. A complete multi-player match passes automated end-to-end tests.
17. The application is usable on mobile and desktop.
18. No paid AI API or Redis service is required.

## 16. Delivery principle

Build incrementally, keeping the application runnable at every stage. Prioritize a complete, stable core game loop over speculative features. Do not implement features outside this document without explicit product approval.
