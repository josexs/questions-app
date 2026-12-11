# AGENTS.md — Repository instructions

## Project context
This repository is being developed as **Party Card Game**, a mobile-first online multiplayer party card game. The approved product requirements live in `docs/PRODUCT_SPEC.md`; treat that document as the functional source of truth.

## Mandatory workflow
- Work only on branch `feat/party-card-game` unless the user explicitly authorizes another branch.
- Never modify, merge into, rebase, or push changes to `main` unless explicitly instructed.
- Before implementation, inspect the existing repository, current branch, working tree, scripts, dependencies, application structure and relevant tests.
- Do not assume the legacy Ionic/Angular stack must be retained or discarded. Make a recommendation based on evidence from the audit.
- For the current requested task, perform an audit and produce a proposal only. Do not implement application features, migrate frameworks, install dependencies, or make deployment changes.
- Keep changes scoped. Do not rewrite unrelated files or perform broad cleanup.
- Never commit, push, create a PR, deploy, or modify remote infrastructure unless explicitly requested.
- Do not expose secrets. Never commit credentials, tokens, private URLs, local environment files or production data.

## Product invariants
- Guest access: room code + alias; no mandatory account.
- Private rooms, 3–10 players.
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
- Avoid unnecessary infrastructure and recurring costs. Do not introduce paid services without explicit approval.
- Do not add dependencies without explaining why they are needed and checking existing alternatives.
- Add automated tests for behavior, especially state transitions, authorization, scoring, timers, reconnection and concurrent actions.
- Do not claim tests/builds passed unless they were actually executed and their results are available.

## Documentation
- Keep `docs/PRODUCT_SPEC.md` as the functional source of truth.
- Record architecture decisions separately (for example, in `docs/adr/`) only after the user approves the architecture.
- Update documentation when an approved behavior changes; do not silently change product decisions.
- If requirements conflict or are underspecified, report the ambiguity and propose a resolution instead of inventing a product decision.

## Current task boundary
The initial task is a **read-only technical audit and architecture recommendation**. Do not start implementation. Deliver findings, evidence (file paths and commands/results), risks, recommended stack, cost implications, migration/retention strategy, and a phased implementation plan.
