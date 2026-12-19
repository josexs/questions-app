# ADR 0001 — Base architecture for Party Card Game MVP

- **Status:** Accepted (approved by product owner in Task 02 instructions)
- **Date:** 2026-12-11
- **Branch:** `feat/party-card-game`
- **Related:** `docs/PRODUCT_SPEC.md`, `docs/TECHNICAL_AUDIT.md`

> **Note (2026-12-19):** ADR 0002 partially supersedes the persistence decision
> in this document. SQLite is no longer part of the runtime: MongoDB Atlas is
> the only database. The remaining architecture decisions (TypeScript monorepo,
> Vue 3 + Vite, Fastify + WebSocket, Zod validation, domain separation) still
> stand, and the legacy Ionic/Angular application has been retired from the
> repository. This ADR is kept as a historical record.

## Context

`josexs/questions-app` currently contains a legacy local pass-the-phone Ionic/Angular application. The approved product (`docs/PRODUCT_SPEC.md`) requires a different system: a private real-time multiplayer party card game (2–10 players), server-authoritative, with guest access by room code + alias, configurable timers, anonymous voting, reconnection support, and no runtime AI / no Redis / no paid-service dependency for gameplay.

The technical audit (`docs/TECHNICAL_AUDIT.md`) concluded the legacy runtime is not a suitable base for this product and recommended a clean TypeScript monorepo with a Node authoritative server and a mobile-first web client.

## Decision

Adopt a TypeScript monorepo with a clean runtime, isolated from the legacy app code.

### Approved stack

| Layer | Decision |
|---|---|
| Frontend | Vue 3 + Vite + TypeScript, mobile-first web app, PWA-ready |
| Backend | Node.js + Fastify + WebSocket (`@fastify/websocket`/`ws`) + TypeScript |
| Persistence | SQLite with WAL enabled, local durable volume, no Redis in MVP (superseded by [ADR 0002](0002-mongodb-atlas.md): MongoDB Atlas) |
| Language | TypeScript across frontend, backend, and shared packages |
| Validation | Shared TypeScript contracts + runtime schema validation (Zod) at boundaries |
| Testing | Node test runner (`node --test`) + Vitest for web/domain packages as needed; Playwright deferred to e2e phase |

### Monorepo structure

```text
apps/
  server/   # Fastify HTTP + WS server, persistence adapters, composition root
  web/      # Vue 3 + Vite mobile-first PWA-ready client
packages/
  domain/   # Pure domain models/rules/state machine (no I/O, no framework)
  protocol/ # Shared client-server contracts, WS message types, runtime schemas
  content/  # Content pack schemas/loaders and pack data structure
docs/
  adr/      # Architecture decision records (only after approval)
```

Existing legacy Angular/Ionic files remain in place at repository root/src during the transition; the new runtime is isolated under `apps/` and `packages/`. No legacy functionality is deleted in this foundation phase.

### Package responsibilities

- **`packages/domain`**: entities, value objects, game rules, state transitions, scoring/validation logic. Pure TypeScript; no Fastify, no SQLite, no Vue, no network. Deterministic and unit-testable.
- **`packages/protocol`**: versioned WebSocket/HTTP contracts, message envelopes, command/event type names, payload schemas, error codes. Shared by server and web. Runtime validation for untrusted input.
- **`packages/content`**: content-pack schema, loader/validator, and static pack data (questions/answers/special cards) organized by mode/rating. No runtime AI generation.
- **`apps/server`**: Fastify bootstrap, HTTP routes (`/health`, future room endpoints), WS endpoint, session/authz checks, persistence adapter wiring, room coordination. Owns authoritative game state.
- **`apps/web`**: Vue 3 UI, route/views, WS client, server health check, mobile-first layout/PWA shell. Renders server state; never decides authoritative outcomes.

### Communication

- **HTTP (Fastify):** health/status and bootstrap endpoints. `GET /health` returns basic service status.
- **WebSocket:** real-time bidirectional channel for lobby/game commands and server events. Messages use a versioned envelope (`v`, `type`, `requestId?`, `payload`).
- **Authority rule:** server validates every command and is the sole authority for room membership, timers, phase transitions, submission/vote validity, scoring, and reconnect state. Clients send intents; server emits authoritative snapshots/events.

### Persistence

> **Superseded (2026-12-19):** the bullets below describe the original SQLite
> decision. [ADR 0002](0002-mongodb-atlas.md) replaced it with MongoDB Atlas as
> the only runtime database; SQLite remains only in the read-only migration
> tooling.

- **SQLite** as the only MVP database.
- **WAL mode** enabled at initialization (`PRAGMA journal_mode=WAL`) for safe concurrent reads/writes.
- Local DB file path configurable by env (`DATABASE_PATH`), stored on a durable local volume.
- Controlled initialization/migrations bootstrap; orderly close on shutdown.
- Data-access adapters isolated from domain logic (repository/adapter boundary).
- No full game schema in this foundation phase; only base DB initialization/health primitives.

### Validation strategy

- TypeScript types for compile-time safety.
- Zod schemas for runtime validation at system boundaries (WS messages, HTTP payloads, env/config, content packs).
- Domain invariants enforced in `domain` (pure) and re-checked by server before state mutation.
- Free-text/user input treated as untrusted (length/format validation, text rendering only).

### Testing strategy

- **Domain/protocol/content:** unit tests (fast, no I/O) for rules and schema validation.
- **Server:** integration tests for startup, `/health`, WS connection, SQLite init/WAL (SQLite-era; now MongoDB-backed).
- **Web:** typecheck/build and minimal smoke test; e2e (Playwright) in later phases.
- **CI target (future):** lint + typecheck + unit/integration + build.

### PWA / mobile-first

- Vite web app structured mobile-first (responsive layout, touch-friendly baseline).
- PWA-ready: manifest/icons/service-worker hook can be added with Vite PWA plugin in a later phase; foundation keeps static asset structure compatible.
- No offline gameplay claim for real-time matches.

## Explicitly discarded (for MVP / this phase)

- **Redis:** not used in MVP.
- **MongoDB:** not used for this first version (SQLite selected). **Superseded by [ADR 0002](0002-mongodb-atlas.md): MongoDB Atlas is now the only runtime database.**
- **AI APIs during gameplay:** none; no runtime AI dependency.
- **Paid services required for gameplay:** none required.
- **Capacitor / native mobile apps:** out of scope for this phase.
- **Serverless/WebSocket-fragmented architecture:** deferred; single authoritative Node process is the foundation.

## Consequences

### Positive
- Simple, low-cost, testable base aligned with product invariants.
- Clear boundaries prevent transport/DB details from leaking into game rules.
- Shared protocol reduces client/server drift.

### Limitations / pending decisions
- Node built-in `node:sqlite` is used for zero-dependency SQLite access; it is currently marked experimental by Node.js. Revisit if stability/tooling requires `better-sqlite3`. (Superseded: [ADR 0002](0002-mongodb-atlas.md) removed SQLite from the runtime; the read-only migrator is its only remaining use.)
- No full room/match schema, no game engine, no auth/session model yet.
- No production deployment config yet.
- Legacy Angular app still coexists at root; migration/removal requires explicit approval.
- PWA service worker/offline strategy is deferred (foundation only).
- Content pack data model is structural only; real curated content comes later.

## Compliance

This ADR documents the approved foundation decision. Any change to the approved stack, paid-service introduction, Redis/Mongo/AI adoption, or destructive legacy removal requires explicit product-owner approval. (MongoDB Atlas adoption was later approved in [ADR 0002](0002-mongodb-atlas.md).)

## Amendment (2026-12-11, Task 03.1 review fixes)

- **Session lifecycle:** connected sessions have no reconnect deadline (`sessions.expires_at = NULL`). The reconnect grace window (`RECONNECT_GRACE_MS`) starts only when the owning WebSocket disconnects. Reconnect before deadline restores the same identity; after deadline the session is expired/rejected. Revoked sessions cannot be recovered.
- **Disconnect source of truth:** only the current owning socket may mark a player disconnected. Replaced sockets have their context invalidated before close so stale close events cannot override a newer connection.
- **Expiry reconciliation:** SQLite is the source of truth for expiry (MongoDB since [ADR 0002](0002-mongodb-atlas.md)). On startup the server reconciles orphaned connected sessions (crash recovery) into disconnected sessions with a fresh grace window, then expires disconnected sessions past deadline. A periodic sweeper (`EXPIRY_SWEEP_MS`) applies the same idempotent expiry cleanup.
- **Alias policy:** active-player alias uniqueness is enforced by a partial unique index (`connection_status != 'left'`), allowing alias reuse after leave/expiry while preserving historical rows.
- **WS hardening:** inbound WS payload size is limited (`WS_MAX_PAYLOAD_BYTES`) and Origin is checked against `ALLOWED_ORIGINS` (`ALLOW_NO_ORIGIN` controls missing-Origin behavior). Origin is not an auth mechanism.
