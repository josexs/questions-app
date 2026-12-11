# Party Card Game (`questions-app`)

Mobile-first multiplayer party card game (MVP foundation).

> Status: **foundation/scaffold only**. The game engine, rooms, voting, and match flows are not implemented yet.

## Stack (approved foundation)

- **Frontend:** Vue 3 + Vite + TypeScript (`apps/web`)
- **Backend:** Node.js + Fastify + WebSocket + TypeScript (`apps/server`)
- **Shared packages:** `packages/domain`, `packages/protocol`, `packages/content`
- **Persistence:** SQLite (WAL) via Node built-in `node:sqlite`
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

- Server: http://localhost:3000
- Health check: http://localhost:3000/health
- WebSocket: ws://localhost:3000/ws
- Web (Vite): http://localhost:5173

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

## Repo notes

- `docs/PRODUCT_SPEC.md` is the functional source of truth.
- `docs/TECHNICAL_AUDIT.md` contains the pre-implementation audit.
- `docs/adr/0001-architecture.md` records the approved foundation architecture.
- Legacy Angular/Ionic code remains in the repository root/src as pre-existing code; the new runtime is isolated under `apps/` and `packages/`.
