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
