# Party Card Game (`questions-app`)

Mobile-first multiplayer party card game for friends (private rooms, anonymous voting, server-authoritative matches). Status: **playable MVP, preparing for private beta** (see `docs/PRODUCT_SPEC.md` for the approved baseline). Not a public launch.

## What is implemented

- Private rooms with shareable code (2–10 players), guest aliases, no accounts.
- Room creation + lobby with live updates, host configuration (mode, rounds, timers) and host transfer.
- Complete match loop: unit questions (each with its own 5–10 answers), card or free-text answers, anonymous reveal, one vote per player, scoring (+3 per winning answer, ties share), rounds without repeats, rematch with history.
- Reconnection with the same identity, expired-session cleanup, duplicate/concurrency protection.
- Content Studio (`#/admin`, `ADMIN_TOKEN`): editorial library of question units, proposals with `studio-proposals/2` import, review flow (`draft → pending → approved → published`), assist prompts.
- QA: isolated in-memory environments, multi-client WebSocket end-to-end (`npm run qa -w @party/server`).

## How a match works

1. The host creates a room and shares the code; guests join with an alias.
2. The host configures mode/rounds/timers and starts. Rounds = published units; starting without enough units is rejected with a clear error.
3. Each round offers the unit's own answers (plus free text when the unit allows it). Everyone answers, answers are revealed anonymously in stable order, everyone votes (no self-votes, except with exactly 2 voters).
4. Winners score, leaderboard updates, next round starts automatically; rematch available at the end.

## Stack (approved foundation)

- **Frontend:** Vue 3 + Vite + TypeScript (`apps/web`)
- **Backend:** Node.js + Fastify + WebSocket + TypeScript (`apps/server`)
- **Shared packages:** `packages/domain`, `packages/protocol`, `packages/content`
- **Persistence:** MongoDB Atlas (official `mongodb` driver, no ODM; isolated in-memory MongoDB for tests and QA)
- **No Redis / no runtime AI / no paid gameplay services** in MVP

## Requirements

- Node.js 22+
- npm 10+

## Local setup

```bash
npm install
cp .env.example .env
```

## Run (development)

Start backend and frontend in separate terminals:

```bash
npm run dev:server
npm run dev:web
```

- Server: http://localhost:3002
- Health check: http://localhost:3002/health
- WebSocket: ws://localhost:3002/ws
- Web (Vite): http://localhost:5173

## Editorial library (new, from scratch)

- The legacy question/answer/special library was permanently discarded (December 2026). Nothing is kept, archived or restorable.
- Content is rebuilt from zero in Content Studio by the product owner, with AI as drafting/review assistant only.
- AI never publishes: proposals enter as drafts; publication always requires human approval.
- MongoDB is the single source of playable content; only `published` cards deal. QA fixtures are in-memory only.
- Production boot performs no file-seed: an empty database stays empty; new cards are created exclusively in Content Studio.

## Session / reconnection policy (Task 03)

- A session token is created on room create/join and is stored client-side (localStorage) for reconnect.
- **Connected session:** no reconnect deadline while the owning WS connection is active (`expires_at = NULL` in DB).
- **Disconnected session:** when the owning WS disconnects, the server sets a reconnect deadline (`now + RECONNECT_GRACE_MS`, default 120000ms).
- **Reconnect before deadline:** restores the same player identity and clears the deadline.
- **Reconnect after deadline / revoked session:** rejected (`SESSION_EXPIRED` / `INVALID_SESSION`).
- **Cleanup:** server performs idempotent reconciliation on startup and a periodic sweep (`EXPIRY_SWEEP_MS`) so expired disconnected sessions are revoked, players marked `left`, host transferred, and empty rooms expired even after restart.

## WebSocket hardening

- `WS_MAX_PAYLOAD_BYTES` limits inbound WS message size (default 16384 bytes).
- `ALLOWED_ORIGINS` is a comma-separated allowlist for browser `Origin` headers.
- `ALLOW_NO_ORIGIN` controls whether connections without an `Origin` header are accepted (default `true` for local/dev; set `false` in public production).
- Origin checks are transport hardening only; session tokens remain the authorization mechanism.

## Checks

```bash
npm run typecheck
npm run test
npm run build
```

## Beta privada

- `docs/PRIVATE_BETA_CHECKLIST.md`: configuración y comprobaciones antes de una beta (sin secretos, sin accesos reales).

## Repo notes

- `docs/PRODUCT_SPEC.md` is the functional source of truth.
- `docs/TECHNICAL_AUDIT.md` contains the pre-implementation audit.
- `docs/adr/0001-architecture.md` records the approved foundation architecture.
- Legacy Angular/Ionic code remains in the repository root/src as pre-existing code; the new runtime is isolated under `apps/` and `packages/`.
