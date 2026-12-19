<p align="center">
  <img src="docs/assets/readme/logo.png" alt="Caos en la Mesa" width="260">
</p>

<h1 align="center">Caos en la Mesa</h1>

<p align="center">
  <em>A party game for friends. Answer ridiculous questions, vote anonymously, and let the worst idea win.</em>
</p>

<p align="center">
  <a href="https://github.com/josexs/questions-app/actions/workflows/ci.yml"><img src="https://github.com/josexs/questions-app/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
</p>

<p align="center">
  <a href="https://questions-web-zeta.vercel.app/"><strong>Play</strong></a> ·
  <a href="docs/PRODUCT_SPEC.md">Documentation</a> ·
  <a href="https://github.com/josexs/questions-app">GitHub</a>
</p>

> **Project status:** playable MVP under active development. This repository is not a public launch announcement; features and product decisions may still evolve.

![Round screen: a question with its answer cards and the response timer](docs/assets/readme/round-desktop.png)

<p align="center">
  <img src="docs/assets/readme/results-mobile.png" alt="Mobile results screen: winning answer, votes and points" width="320">
  <img src="docs/assets/readme/final-desktop.png" alt="Final leaderboard after the match" width="430">
</p>

## The game

Caos en la Mesa is a mobile-first, real-time multiplayer web game: quick to join, easy to play together and fun without player accounts.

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

## What is included

- Private rooms with shareable room codes (2–10 players).
- Guest players and room-scoped identities.
- Real-time lobby and match updates, with configurable settings and timers.
- Question-specific answer sets and optional free-text answers.
- Anonymous answer reveal, one vote per player, automatic scoring and leaderboard.
- Reconnection after temporary network loss, rematches and match history.
- Content Studio for managing the editorial library.

## Content Studio

Content Studio (`#/admin`) is the admin area for creating, reviewing and publishing question units. A unit contains a question and its own answers; those answers belong to that question and are not mixed into a shared deck.

Editorial workflow: `draft → pending → approved → published`

Only published, valid content is eligible for gameplay. Publishing is a human decision: AI-assisted drafting or review does not publish content automatically. See the [editorial guidelines](docs/EDITORIAL_GUIDELINES.md).

## Architecture & stack

```mermaid
flowchart LR
  W["apps/web<br/>Vue 3 + Vite"] <-->|"HTTP + WebSocket"| S["apps/server<br/>Fastify + WebSocket"]
  B["apps/playtest-bots<br/>WebSocket client"] -->|WebSocket| S
  S --> P["packages/domain · protocol · content"]
  S --> DB[("MongoDB")]
```

The repository is an npm workspaces monorepo:

- `apps/web` — player experience and Content Studio (Vue 3, Vite, TypeScript).
- `apps/server` — HTTP API, WebSocket gateway, game services and persistence (Node.js, Fastify).
- `packages/domain` — domain rules and game model.
- `packages/protocol` — client/server message contracts.
- `packages/content` — editorial content types and validation.
- `apps/playtest-bots` — automated playtesting clients.

There is no Redis dependency in the current MVP and gameplay does not require a runtime LLM or paid AI API.

## Run locally

Requirements: Node.js 22+, npm 10+ and a MongoDB instance accessible from the server.

```bash
git clone https://github.com/josexs/questions-app.git
cd questions-app
npm ci
cp .env.example .env   # then set MONGODB_URI and MONGODB_DB
```

Start each process in its own terminal:

```bash
npm run dev:server
npm run dev:web
```

Default local addresses: web at http://localhost:5173, API and health check at http://localhost:3002 (`/health`), WebSocket at `ws://localhost:3002/ws`.

Useful root commands: `npm test`, `npm run typecheck`, `npm run build`, `npm run lint`. Tests and QA use isolated databases and fixtures; never point them at production. The root [`.env.example`](.env.example) documents every setting, and the [private beta checklist](docs/PRIVATE_BETA_CHECKLIST.md) covers deployment security.

Protocol QA with three clients and an in-memory MongoDB (does not touch Atlas):

```bash
QA_PORT=3200 npm run qa -w @party/server
```

Frontend environment example: [`apps/web/.env.example`](apps/web/.env.example).

## Documentation

- [Product specification](docs/PRODUCT_SPEC.md) — game vision, rules and approved product behaviour.
- [Editorial guidelines](docs/EDITORIAL_GUIDELINES.md) — standards for questions and answers.
- [Private beta checklist](docs/PRIVATE_BETA_CHECKLIST.md) — environment and operational checks.
- [Local QA guide](docs/qa-local.md) — isolated multiplayer QA without production data.
- Architecture decision records: [ADR 0001](docs/adr/0001-architecture.md) (base architecture) and [ADR 0002](docs/adr/0002-mongodb-atlas.md) (MongoDB Atlas persistence).
- [Technical audit](docs/TECHNICAL_AUDIT.md) — technical background and audit notes.

The product specification and architecture records are the source of truth when implementation details or older notes disagree.

## Contributing

This is an actively developed personal project. Before changing gameplay, editorial behaviour or infrastructure, read the relevant product and architecture documents first.

A good change includes focused tests for the behaviour it introduces, preserves server-side validation and avoids coupling the game rules to the UI or transport layer.
