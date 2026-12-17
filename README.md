# Caos en la Mesa

**A party game for friends.** Create a private room, invite everyone with a code, answer ridiculous questions and vote anonymously for the funniest response.

Caos en la Mesa is a mobile-first, real-time multiplayer web game. It is designed to be quick to join, easy to play together and fun without requiring player accounts.

> **Project status:** playable MVP under active development. This repository is not a public launch announcement; features and product decisions may still evolve.

## The game

1. One player creates a private room and shares its code.
2. Everyone joins with a nickname — no registration required.
3. The host chooses the game settings and starts the match.
4. Each round presents a question and its own set of possible answers. Depending on the question, players can also write their own answer.
5. Answers are revealed anonymously. Players vote for the funniest response.
6. The server calculates the score and moves the match to the next round.

The game handles round progression, timers, scoring and match state on the server so every player sees the same game.

### Game modes

- **Familiar:** playful, absurd humour for a broad audience.
- **Adult (+18):** grown-up humour, behind an explicit age notice and consent step.
- **Chaos:** a space for stranger combinations and special rules as the mode evolves.

The product is designed for private groups, not public matchmaking.

## What is in the MVP

- Private rooms with shareable room codes.
- Guest players and room-scoped identities.
- Real-time lobby and match updates.
- Configurable match settings and timers.
- Question-specific answer sets and optional free-text answers.
- Anonymous answer reveal and voting.
- Automatic scoring, leaderboard and round progression.
- Reconnection support after temporary network loss.
- Rematches and match history.
- Content Studio for managing the editorial library.

## Content Studio

The game uses an editorial library managed separately from the match engine.

Content Studio is the admin area for creating, reviewing and publishing question units. A unit contains a question and its own answers; those answers belong to that question and are not mixed into a shared deck.

Editorial workflow:

`draft → pending → approved → published`

Only published, valid content is eligible for gameplay. Publishing is a human decision: AI-assisted drafting or review does not publish content automatically.

The legacy editorial library was retired. The current library is built from scratch, and production startup does not seed old or sample questions into the database.

## Technology

| Area | Technology |
|---|---|
| Web app | Vue 3, Vite, TypeScript |
| Server | Node.js, Fastify, TypeScript |
| Real-time transport | WebSocket |
| Persistence | MongoDB Atlas |
| Shared game logic | TypeScript workspace packages |
| Tests | Node test runner, TypeScript tooling, isolated in-memory MongoDB |

The repository is an npm workspaces monorepo:

- `apps/web` — player experience and Content Studio.
- `apps/server` — HTTP API, WebSocket gateway, game services and persistence.
- `packages/domain` — domain rules and game model.
- `packages/protocol` — client/server message contracts.
- `packages/content` — editorial content types and validation.
- `apps/playtest-bots` — tools for automated playtesting.

There is no Redis dependency in the current MVP and gameplay does not require a runtime LLM or paid AI API.

## Run locally

### Requirements

- Node.js 22 or newer.
- npm 10 or newer.
- A MongoDB instance accessible from the server.

### Install

```bash
git clone https://github.com/josexs/questions-app.git
cd questions-app
npm install
cp .env.example .env
```

Edit `.env` and set a valid `MONGODB_URI` and `MONGODB_DB`. The example file contains placeholders; do not commit real credentials.

### Start the server and web app

Run each command in its own terminal:

```bash
npm run dev:server
npm run dev:web
```

Default local addresses:

- Web app: http://localhost:5173
- API and health check: http://localhost:3002
- Health endpoint: http://localhost:3002/health
- WebSocket: ws://localhost:3002/ws

The web app reads `VITE_API_URL` and `VITE_WS_URL` from the environment. These values are embedded at build time, so configure them before building the frontend.

## Development commands

Run from the repository root:

```bash
# All workspace tests
npm test

# All workspace type checks
npm run typecheck

# Build all workspaces
npm run build

# Lint/type validation where configured
npm run lint

# Formatting check
npm run format
```

Useful focused commands:

```bash
npm run test -w @party/server
npm run test -w @party/web

npm run typecheck -w @party/server
npm run typecheck -w @party/web

npm run build -w @party/server
npm run build -w @party/web

# Isolated backend QA
npm run qa -w @party/server
```

Tests and QA should use isolated test databases/fixtures. Do not point test commands at the production database.

## Configuration and security

The root `.env.example` documents the local configuration. Important settings include:

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | MongoDB connection string |
| `MONGODB_DB` | Database name |
| `PORT` | HTTP server port (default `3002`) |
| `ALLOWED_ORIGINS` | Comma-separated browser origins allowed by the server |
| `ALLOW_NO_ORIGIN` | Whether requests without an Origin header are accepted |
| `WS_MAX_PAYLOAD_BYTES` | Maximum inbound WebSocket payload size |
| `RECONNECT_GRACE_MS` | Reconnection grace period |
| `EXPIRY_SWEEP_MS` | Periodic expired-session cleanup interval |
| `VITE_API_URL` | API URL embedded in the web build |
| `VITE_WS_URL` | WebSocket URL embedded in the web build |

For a public environment:

- Use HTTPS and WSS.
- Set `ALLOW_NO_ORIGIN=false`.
- Configure `ALLOWED_ORIGINS` with the exact frontend origin(s); do not use a wildcard.
- Use a strong, unique admin credential and the admin session flow.
- Set secure cookie options when the frontend and API are deployed on separate HTTPS origins.
- Never commit `.env`, tokens, database credentials or production data.

See [the private beta checklist](docs/PRIVATE_BETA_CHECKLIST.md) before preparing a test deployment.

## Project documentation

- [Product specification](docs/PRODUCT_SPEC.md) — game vision, rules and approved product behaviour.
- [Editorial guidelines](docs/EDITORIAL_GUIDELINES.md) — standards for questions and answers.
- [Private beta checklist](docs/PRIVATE_BETA_CHECKLIST.md) — environment and operational checks.
- [Architecture decision record](docs/adr/0001-architecture.md) — current architecture decisions.
- [Technical audit](docs/TECHNICAL_AUDIT.md) — technical background and audit notes.

The product specification and architecture records are the source of truth when implementation details or older notes disagree.

## Contributing / working on the project

This is an actively developed personal project. Before changing gameplay, editorial behaviour or infrastructure, read the relevant product and architecture documents first.

A good change should include focused tests for the behaviour it introduces, preserve server-side validation and avoid coupling the game rules to the UI or transport layer.
