# Repository instructions — Caos en la Mesa

## Project context

This repository is the **Caos en la Mesa** real-time multiplayer party game. The approved functional requirements live in `docs/PRODUCT_SPEC.md`; treat that document as the source of truth.

Current architecture:
- `apps/web`: Vue 3 + Vite + TypeScript player experience and Content Studio.
- `apps/server`: Node.js + Fastify + WebSocket backend, with MongoDB persistence.
- `apps/playtest-bots`: automated WebSocket playtesting clients.
- `packages/domain`: pure game rules and domain model.
- `packages/protocol`: shared client/server message contracts.
- `packages/content`: question content types, packs and validation.
- Node.js 22+ and npm workspaces.

The old Ionic/Angular application, Capacitor Android wrapper and Protractor scaffold have been retired. They are not part of the current product or build.

## Mandatory workflow

- Start from the latest `origin/main` and use a task-specific branch unless the user explicitly names another branch.
- Never commit, push, merge into `main`, or deploy unless the user explicitly authorizes that action.
- Before implementation, inspect the repository state, relevant code, scripts, dependencies, architecture documents and tests.
- For substantial changes, keep audit/planning, implementation, review and QA as separate phases.
- Keep changes scoped to the requested task; do not combine unrelated bugs, UX work, content changes or infrastructure changes.
- Do not modify Vercel, Render, MongoDB production data or other remote infrastructure unless explicitly requested.
- Do not introduce paid services, recurring costs or dependencies without explaining the need and obtaining approval.
- Never expose secrets or commit credentials, local environment files, private URLs or production data.

## Product invariants

- Guest access: room code + alias; no mandatory player account.
- Private rooms, 2–10 players.
- The room creator configures and starts the match; round progression is automatic.
- All eligible players vote; voting is anonymous; self-voting and duplicate votes are forbidden.
- Response and voting timers are configurable.
- Adult mode requires the host's 18+ confirmation and explicit acceptance by each participant before joining/playing.
- Question response formats: `cards`, `free_text`, `hybrid`.
- Initial modes: Familiar, Adult (+18), Chaos.
- No runtime AI dependency and no paid AI API requirement.
- No Redis dependency in the MVP.
- Server-authoritative game state: clients must never decide scores, phase transitions, timer deadlines or vote validity.
- Preserve reconnection and idempotency requirements from the product specification.

## Engineering principles

- Prefer the simplest maintainable architecture that satisfies the product specification.
- Keep game rules/domain logic independent from transport, persistence and UI.
- Validate all client-originated actions on the server.
- Treat free-text answers and all user input as untrusted; escape output and validate lengths.
- Add automated tests for behavior, especially state transitions, authorization, scoring, timers, reconnection and concurrent actions.
- Do not claim tests/builds passed unless they were actually executed and their results are available.
- Do not restore the retired Ionic/Angular or Capacitor application without an explicit product decision. The current PWA branding and install assets live under `apps/web/public`.

## Documentation

- Keep `docs/PRODUCT_SPEC.md` as the functional source of truth.
- Record approved architecture decisions separately (for example, in `docs/adr/`).
- Distinguish approved decisions from proposals, assumptions and open questions.
- Update documentation when an approved behavior changes; do not silently change product decisions.
- If requirements conflict or are underspecified, report the ambiguity and propose a resolution instead of inventing a product decision.
