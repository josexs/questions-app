> **Historical snapshot — 11 December 2026.** This document records the read-only audit of the pre-rewrite Ionic/Angular application and is retained as migration history. The repository has since been rebuilt as the npm-workspaces application described in the current [README](../README.md). The legacy Angular source, Capacitor Android wrapper, old native resources and Protractor scaffold described below are retired by this cleanup. Sections below are evidence and proposals from the original audit, not a description of the current repository.

# Historical Technical Audit & Architecture Proposal — Party Card Game

**Repository:** `josexs/questions-app`  
**Branch audited:** `feat/party-card-game` (`6b4c0a4`, up to date with `origin/feat/party-card-game`)  
**Audit date:** 2026-12-11  
**Audit type:** Read-only (no application code, dependencies, CI, or config changed)  
**Functional source of truth:** `docs/PRODUCT_SPEC.md` (MVP 1.0, approved functional baseline)

---

## 1. Executive summary

The repository currently contains a **legacy local pass-the-phone Ionic/Angular 14 application** ("Questions App") whose gameplay is unrelated to the approved Party Card Game MVP. It is a single-device question game: participants are entered locally, a random question is fetched/read aloud, and the active player receives a positive/negative vote before passing the turn. There is **no room system, no real-time multiplayer, no server-authoritative game engine, no card-hand mechanic, no anonymous voting, no reconnection model, and no backend code in this repository**.

The existing codebase has reusable visual/content assets (fonts, icons, some SVGs, Spanish copy tone) and proof that the project once targeted web + Android (Capacitor) + PWA. However, its technical base is **outdated and misaligned** with the new product: Angular 14 / Ionic 6 / Capacitor 4 / RxJS 6 / Node 16 era, one real unit spec, Protractor-era e2e scaffolding mixed with Cypress dependency, Sonar-only CI, hardcoded external HTTP API (`http://carsites.es:6003/api`), Google Analytics/AdSense leftovers, and local-storage-only game state.

**Recommendation (proposal, not approved):** keep the repository, but **replace the application runtime with a clean TypeScript monorepo** containing (1) a small Node.js authoritative game server (WebSocket + HTTP) and (2) a mobile-first web client built with Vite + React (or an equivalent lightweight SPA). Reuse only selected assets/content conventions; do **not** evolve the current Angular app in place. Use **SQLite (WAL) as the MVP persistence** behind a repository interface, with no Redis and no paid AI. Deploy as a single container/process on a low-cost always-on host (or self-hosted). This gives the simplest path to server-authoritative real-time gameplay, deterministic tests, and near-zero recurring cost.

**Main cost/risk reality:** the product requires a long-lived real-time process. Truly "free forever" hosting is not reliable for WebSockets (e.g., Render free web services spin down after 15 minutes idle; free Postgres expires after 30 days). The architecture should therefore minimize cost but assume a small always-on host may be needed ($0 self-hosted / Oracle Always Free where available / ~€3–7/mo small VPS) unless the owner accepts cold-start limitations.

---

## 2. Current repository assessment

### 2.1 Evidence collected (commands/results)

| Check | Result |
|---|---|
| `pwd` | `/Users/josexs/apps/questions-app` |
| `git status` | `On branch feat/party-card-game`, up to date with `origin/feat/party-card-game`, nothing to commit, working tree clean |
| `git branch --show-current` | `feat/party-card-game` |
| `git remote -v` | origin `https://github.com/josexs/questions-app.git` (fetch/push) |
| `git log --oneline -5` | `6b4c0a4 docs: add documentation authoring guidance`; `e4bbd03 docs: add approved Party Card Game MVP specification`; `63ac6c5 docs: add repository agent guidance`; `dc9fc9f fix: Correcciones`; `51982e6 fix: Correccion codesmells` |
| `find src -name "*.spec.ts"` | 1 file: `src/app/modules/home/page/home.page.spec.ts` |
| `cat .nvmrc` | `v16` |
| CI workflows | `.github/workflows/build.yml` only (SonarCloud on push/PR to `main`) |
| Backend code in repo | None found (no `server/`, `api/`, `backend/` folders; app calls external API configured in `src/environments/*.ts`) |

### 2.2 What the existing app actually does

Observed from source (`src/app/app-routing.module.ts`, modules, providers, models):

- **Navigation:** home → dashboard → options → options-resume → question → question-resume → classification / end-game. Also `login`, `send/create`, `admin`, `credits` routes.
- **Game model (local):** `OptionsGame` holds `totalParticipants`, `durationQuestion`, `type` (`normal|hard`), `participants[]`, `state`, `rounds`. Participants are local objects with `name`, `gender`, `photo`, `positive`, `negative` (`src/app/shared/models/options-game.model.ts`, `src/app/shared/interfaces/*.ts`).
- **Question model:** `{_id, text, gender, type, author, state, counter, reports, created, updated}` (`src/app/shared/interfaces/question.interface.ts`). No answer cards, no hybrid format, no packs/modes aligned to the new spec.
- **Flow:** host configures local participants; app shuffles participants into "shifts"; fetches random question from remote API (fallback to empty `questionsMock`); reads question with Capacitor TTS; countdown runs client-side; active participant gets positive/negative vote; state is stored in Ionic Storage (`options`, `shifts`, `currentShift`, `firstQuestion`).
- **Backend dependency (external):** `QuestionsProvider` calls `${environment.path.api}/questions/*` for list/count/random increment/send/auth CRUD. `environment.prod.ts` points to `http://carsites.es:6003/api` (plain HTTP). No backend source in repo.
- **Auth/admin:** `AuthProvider` posts to `/auth/login`; admin/create/send modules exist; token stored in local storage and sent as `x-token` header.
- **Persistence:** browser/device local storage via `@ionic/storage-angular` only.
- **Realtime/multiplayer:** none. No WebSocket, no rooms, no sessions, no server authority.

### 2.3 Repository structure (actual)

```text
/
├── AGENTS.md
├── README.md                       # placeholder ("Proximamente...")
├── SUMMARY.md
├── package.json / package-lock.json
├── angular.json                    # Angular 14 browser builder, output www/
├── ionic.config.json               # Ionic + Capacitor integration
├── capacitor.config.ts             # appId questions.frontend, webDir www
├── ngsw-config.json                # Angular service worker (prod only)
├── tsconfig*.json
├── karma.conf.js
├── tslint.json / .eslintrc.json    # mixed lint setup
├── sonar-project.properties
├── .nvmrc                          # v16
├── .github/workflows/build.yml     # SonarCloud only
├── android/                        # Capacitor Android shell
├── resources/                      # icon/splash resources
├── e2e/                            # Protractor-style e2e scaffold
├── docs/
│   ├── AGENTS.md
│   └── PRODUCT_SPEC.md
└── src/
    ├── index.html                  # Spanish, GA tag hardcoded
    ├── main.ts / polyfills.ts / test.ts
    ├── manifest.webmanifest
    ├── global.scss / theme/variables.scss
    ├── assets/                     # fonts (Titillium), icons, SVG/images
    ├── environments/               # dev/prod API URLs
    └── app/
        ├── app.module.ts / app-routing.module.ts / app.component.*
        ├── core/animations|guards
        ├── modules/                # home, dashboard, options, question, question-resume,
        │                           # classification, end-game, login, send, admin, credits, ...
        └── shared/
            ├── interfaces/         # QuestionI, ParticipantI, OptionsGameI, MenuOptionsI
            ├── models/             # OptionsGameM
            ├── pipes/              # gender, image, time-ago, type
            └── providers/
                ├── api/            # auth, game (empty), questions (+ mock), questions.mock
                ├── ionic/          # alert, loading, storage
                └── misc/           # analytics, utils
```


---

## 3. Existing stack and dependencies

### 3.1 Frontend / app runtime

| Area | Current state | Evidence |
|---|---|---|
| Framework | Angular 14.1.0 (legacy) | `package.json` (`@angular/*` ^14.1.0) |
| UI kit | Ionic Angular 6.1.x, iOS mode forced | `package.json`, `app.module.ts` (`mode: 'ios'`) |
| Language | TypeScript ~4.7.4, target ES2015 | `package.json`, `tsconfig.json` |
| State | Local component/provider state + Ionic Storage | `storage.provider.ts`, page logic |
| Routing | Angular Router with lazy modules, `PreloadAllModules` | `app-routing.module.ts` |
| Forms | Angular Forms | `package.json` |
| HTTP | Angular `HttpClient` to external REST API | `questions.provider.ts`, `auth.provider.ts` |
| i18n | `@ngx-translate/core` present | `package.json` (usage not audited deeply) |
| Animations/UI | `animate.css`, custom CSS/SCSS, Swiper, ngx-countdown | `package.json`, `global.scss` |
| PWA | Angular Service Worker enabled in prod build | `angular.json` (`serviceWorker: true`), `ngsw-config.json`, `app.module.ts` |
| Mobile | Capacitor 4.0.1 (Android + iOS configured) | `package.json`, `capacitor.config.ts`, `android/` |
| Native plugins | TTS, app/browser/camera/device/haptics/keyboard/push/share/splash/status-bar/app-update | `package.json` |
| Analytics/ads | `angular-gtag` + hardcoded GA id `G-KW4L8CBSK4`; `ng2-adsense` dependency | `app.module.ts`, `index.html`, `package.json` |

### 3.2 Build, test, lint

| Area | Current state | Evidence |
|---|---|---|
| Package manager | npm (lockfile v2, `package-lock.json`) | `package-lock.json` |
| Node | `.nvmrc` = `v16` | `.nvmrc` |
| Build | `ng build` (Angular DevKit browser) | `package.json`, `angular.json` |
| Unit tests | Karma + Jasmine; 1 spec file total | `karma.conf.js`, `find src -name "*.spec.ts"` |
| E2E | Protractor config present (`e2e/`), Cypress dependency also present | `e2e/protractor.conf.js`, `package.json` |
| Lint | ESLint + legacy TSLint config both present | `.eslintrc.json`, `tslint.json`, `package.json` |
| CI | GitHub Actions SonarCloud scan on push/PR to `main` only | `.github/workflows/build.yml` |
| CI secrets | `SONAR_TOKEN` expected | workflow file |

### 3.3 Dependency health / notable risks

Evidence: `package.json` (versions), `.nvmrc`.

- **End-of-life / old major versions:** Angular 14 (2022), Ionic 6, Capacitor 4, RxJS 6, TypeScript 4.7, Node 16. Security and tooling support are weak.
- **Mixed/unused tooling:** Protractor + Cypress both present; TSLint + ESLint both present; `compodoc` is in runtime dependencies; `storage` package appears unused alongside `@ionic/storage-angular`.
- **Potentially unused product deps for MVP:** `ng2-adsense`, `angular-gtag`, push notifications, camera/share/browser/app-update plugins, TTS (only relevant to old game).
- **Hardcoded external endpoint:** prod API is `http://carsites.es:6003/api` (HTTP, not HTTPS) in `environment.prod.ts`.
- **Hardcoded analytics ID:** GA `G-KW4L8CBSK4` in code/index.
- **No lockfile maintenance signal / no CI build-test:** only Sonar scan workflow.

### 3.4 Backend / data / infrastructure

| Area | Current state |
|---|---|
| Backend source in repo | None. |
| API contract | Implicit from client calls: `/questions/getAll`, `/getAllNumber`, `/getSend`, `/getAuthors`, `/incrementCounterOfQuestion/:id`, `/create`, `/sendApp`, `/update`, `/one/:id`, `/auth/login`. |
| Database | Unknown/external. No schema/migrations in repo. |
| Realtime transport | None. |
| Auth | Simple token login against external API; token stored locally as `token`. |
| Deployment config | No Dockerfile, no IaC, no frontend deploy workflow. |
| Hosting assumptions | Unknown. External API domain suggests ad-hoc VPS (`carsites.es`). |

### 3.5 PWA / mobile / assets

- PWA manifest exists (`src/manifest.webmanifest`) and service worker is configured (`ngsw-config.json`, prod only).
- Icons and fonts are present under `src/assets/`.
- Android Capacitor project exists (`android/`), with many plugins configured.
- iOS Capacitor package is declared but no `ios/` directory is present in the repo root.
- UX is mobile-oriented but designed for a local single-device game, not multiplayer room UX.


---

## 4. Reusable assets and code

### 4.1 Reusable with low risk

| Asset | Why reusable | Notes |
|---|---|---|
| `docs/PRODUCT_SPEC.md`, `AGENTS.md`, `docs/AGENTS.md` | Approved functional baseline and workflow constraints | Keep as source of truth. |
| Fonts (`src/assets/fonts/titillium/*`) | Usable visual identity asset | Confirm license/ provenance before shipping. |
| App icons / manifest basics (`src/assets/icons/*`, `src/manifest.webmanifest`) | Reusable for PWA shell after rebrand | Needs new name/colors/icons for Party Card Game. |
| SVG/images (`src/assets/images/*.svg`, `trophy.png`) | Potential placeholders/visual references | Review relevance; many are old-game specific. |
| `ngsw-config.json` concept | Evidence of PWA intent | Recreate for chosen stack; do not reuse Angular-specific config blindly. |
| Spanish copy tone (informal) | Useful for player-facing UI | Product copy must be rewritten for new game. |

### 4.2 Reusable as reference only

| Item | Reuse value | Why not directly reusable |
|---|---|---|
| `OptionsGameM` / participant/question interfaces | Domain vocabulary reference | Model does not match rooms/cards/votes/rounds; would bias wrong design. |
| `StorageProvider` pattern | Simple local persistence idea | New game needs server-authoritative state + local reconnect token only. |
| `UtilsProvider.shuffle` | Small utility idea | Trivial to reimplement with tests; do not import Angular service. |
| Countdown/timer UX | UX reference | Current timer is client-only; new timers must be server-authoritative. |
| Route/screen map | Flow reference | Screen semantics differ completely (lobby/room/voting/anonymous reveal). |

### 4.3 Not reusable / should not be carried forward

- Angular module/page structure, routing, and Ionic page components for the old game.
- `QuestionsProvider` REST game logic (remote CRUD + local randomization fallback).
- `GameProvider` (empty shell).
- Auth/admin/send flows tied to legacy external API.
- Local pass-the-phone "shift/positive-negative" scoring model.
- GA/AdSense integration, hardcoded analytics IDs.
- Protractor e2e scaffold and stale Karma/Jasmine setup as-is.
- Hardcoded `http://carsites.es:6003/api` endpoint.
- `android/` project as a product target for MVP (unless mobile packaging is explicitly requested later).

---

## 5. Technical debt and risks

### 5.1 Technical debt (observed)

1. **Stack obsolescence:** Angular 14 / Ionic 6 / Capacitor 4 / RxJS 6 / TS 4.7 / Node 16 (`package.json`, `.nvmrc`).
2. **Architectural mismatch:** local single-device app vs. required real-time server-authoritative multiplayer.
3. **No backend/domain layer:** no room engine, no validation boundary, no persistence model.
4. **Test gap:** 1 spec file; no integration, no WebSocket, no e2e coverage for real flows.
5. **CI gap:** Sonar scan only, no install/build/test workflow (`.github/workflows/build.yml`).
6. **Dependency hygiene:** mixed lint/test stacks, potentially unused packages, deprecated/legacy toolchain.
7. **Security/config hygiene:** plain HTTP API URL, hardcoded GA ID, token-in-storage pattern without full auth model.
8. **Documentation gap:** README is placeholder; no architecture/runbook/data model.
9. **Dead/unclear features:** admin/login/send routes depend on unavailable external backend.
10. **PWA incomplete for new product:** service worker exists but no offline/real-time strategy appropriate for multiplayer.

### 5.2 Product-delivery risks

| Risk | Impact | Notes |
|---|---|---|
| Evolving legacy Angular app in place | High | Slows MVP; forces new multiplayer domain into unsuitable local-state structure. |
| Building realtime on a sleep-prone free host | High | Breaks lobby/match presence and causes reconnect churn. |
| Using MongoDB M0 without limits awareness | Medium | 512 MB storage, 100 ops/sec, 500 connections, 1 free cluster/project, paused after 30 days inactivity (verified 2026-12 docs; see §13). |
| Client-authoritative shortcuts | Critical | Would violate product invariant and enable cheating/manipulation. |
| Overengineering (microservices, Redis, queues, K8s) | High | Unnecessary cost/ops for 3–10 player rooms. |
| Content/moderation ambiguity for free text | Medium | MVP needs limits/escaping/isolation, not AI moderation. |
| Hidden cost creep | Medium | Managed realtime, DB, auth, analytics, hosting can become paid. |


---

## 6. Architecture alternatives

### Option A (recommended): TypeScript monolith — Node.js authoritative server + Vite SPA client

**Components**
- `apps/web`: mobile-first SPA (Vite + React + TypeScript) for lobby/game UI.
- `apps/server`: Node.js TypeScript server (Fastify HTTP + `ws` WebSocket) hosting REST endpoints and WS gateway.
- `packages/domain`: pure TypeScript game domain (state machine, validation, scoring, timers, deck rules).
- `packages/protocol`: shared event/command schemas (Zod/TypeBox) and types.
- `packages/content`: JSON content packs + loader/validator.
- `packages/storage`: repository interface + SQLite adapter (default) + optional Mongo adapter later.

**Real-time communication**
- WebSocket (single endpoint) with typed client commands and server events.
- Server broadcasts authoritative room/match snapshots/deltas after every accepted command.
- HTTP used only for health, room creation/join bootstrap, static asset serving (or separate static hosting).

**Persistence**
- Default: SQLite (WAL mode) file for rooms, players/sessions, matches, rounds, submissions, votes, card draws, audit/event log.
- In-memory active room state for low latency; persisted checkpoints on state transitions and critical actions.
- Repository interface keeps DB replaceable.

**Hosting**
- Single process/container serving API + WS + static build (simplest), or static web on CDN + API/WS on one always-on host.
- Target: small always-on VPS / container host. Avoid serverless WebSocket fragmentation for MVP.

**Development complexity**
- Medium-low. One language, shared types, local dev with one server + one web app.

**Operational complexity**
- Low. One service, one DB file/volume, one deployment.

**Estimated recurring cost**
- €0 if self-hosted on existing hardware.
- ~€0–€5/mo on a small VPS/always-on container (provider-dependent; verify current pricing).
- €0 for Mongo/Redis/AI (none used).

**Advantages**
- Best fit for server-authoritative realtime and solo maintenance.
- Shared TypeScript types reduce protocol drift.
- Domain can be unit-tested without sockets/DB.
- No Redis; no paid AI; no multi-service coordination.
- SQLite has no network DB cost and fits 3–10 player rooms.

**Disadvantages**
- Single process means planned restarts need graceful drain/reconnect.
- SQLite requires persistent disk/volume; not ideal for ephemeral serverless filesystems.
- Horizontal scaling is limited (acceptable for MVP).

**Main risks**
- Free-tier hosts with sleep/ephemeral FS break SQLite + WS.
- In-memory room state lost on crash unless checkpointed (mitigated by SQLite checkpoints).

---

### Option B: Keep Angular/Ionic frontend, add separate Node.js realtime backend

**Components**
- Existing Angular/Ionic app modernized incrementally.
- New Node.js backend (`ws`/Socket.IO) + DB.
- Shared contract package (if added).

**Real-time communication**
- WebSocket/Socket.IO from Angular services.

**Persistence**
- MongoDB Atlas M0 or SQLite on backend host.

**Hosting**
- Static frontend (Firebase Hosting/Netlify/Vercel static) + separate backend host.

**Development complexity**
- High. Must migrate old Angular patterns while designing a new realtime domain and cleaning legacy deps.

**Operational complexity**
- Medium. Two deployables (frontend + backend) and CORS/auth/session concerns.

**Estimated recurring cost**
- €0–€5/mo backend hosting (same realtime constraint) + €0 static hosting.

**Advantages**
- Reuses some existing Angular/Capacitor/PWA scaffolding.
- Familiar if team is Angular-first (not the case stated).

**Disadvantages**
- Legacy Angular 14 code is structurally mismatched to room/lobby/round state.
- Upgrade/migration cost (Angular 14→current) competes with product delivery.
- Harder to keep domain logic pure; Ionic UI patterns add friction for custom game UX.
- Carries dependency debt and old build/test stack.

**Main risks**
- Migration consumes MVP budget/time.
- Hidden bugs from mixing old local-storage assumptions with server-authoritative state.

---

### Option C: Serverless HTTP + managed realtime/DB (e.g., Supabase Realtime/Postgres or Firebase)

**Components**
- SPA frontend.
- Managed Postgres/Auth/Realtime (Supabase) or Firebase Firestore/RTDB.
- Small edge functions for privileged transitions.

**Real-time communication**
- Managed realtime channels/subscriptions.

**Persistence**
- Managed Postgres/Firestore.

**Hosting**
- Managed platform.

**Development complexity**
- Medium. Less server code, more platform-specific rules.

**Operational complexity**
- Low-medium initially; platform constraints appear later.

**Estimated recurring cost**
- Possibly €0 on free tiers now, but quota/pausing/feature limits apply and can change.

**Advantages**
- Fast initial scaffolding for auth/storage/realtime.
- Built-in admin/dashboard.

**Disadvantages**
- Harder to guarantee server-authoritative phase transitions/timers without a dedicated game engine process.
- Vendor-specific realtime semantics and quotas.
- Free-tier limits/pausing risk (Supabase projects may pause; Firebase quotas vary). Verification required before selection.
- Conflicts with "avoid unnecessary infrastructure" and "no hidden usage costs" unless carefully bounded.

**Main risks**
- Timer/authoritative logic becomes awkward in edge/serverless contexts.
- Future lock-in or quota surprises.

---

### Recommendation

**Recommend Option A** (TypeScript monolith, Node.js authoritative server + Vite SPA, SQLite default, no Redis).

Why:
- It satisfies the product invariants directly: server owns state, timers, validation, scoring, and transitions.
- It is the simplest architecture that is actually correct for realtime multiplayer.
- One language (TypeScript) reduces cognitive load for a solo developer.
- No paid AI, no Redis, no mandatory managed realtime vendor.
- The domain can be tested deterministically before UI polish.
- Existing repo can be reused as a container for docs/assets while the runtime is replaced cleanly.

**Do not choose Option B** because the current Angular/Ionic app is a different product with obsolete dependencies; modernizing it is more expensive than building the right small app.
**Do not choose Option C for MVP** because authoritative timers/phase transitions and cost/quota predictability are weaker for this specific game.

*This is a proposal; no architecture is approved until the product owner accepts it.*

---

## 7. Proposed domain architecture (proposal)

### 7.1 Separation of responsibilities

| Area | Responsibility | Must remain server-side? |
|---|---|---|
| Room management | Create room, generate code, enforce capacity (3–10), join rules, room status, expiry/cleanup | Yes (authoritative). Client only renders/requests. |
| Player/session management | Guest alias validation, room-scoped player identity, session token, reconnect binding, duplicate alias prevention | Yes for identity/authorization; client stores only its session token. |
| Match lifecycle | Start match (creator only), match config snapshot, round progression, match completion | Yes. |
| Round lifecycle | Phase state machine (`question` → `submissions` → `reveal` → `voting` → `results` → next/ended), deadlines, transitions | Yes. |
| Card/content management | Load/validate packs, filter by mode/rating, shuffle decks, deal/replenish hands, avoid repeats | Yes for deal/shuffle; content files are static data. |
| Answer submission | Validate format (`cards`/`free_text`/`hybrid`), ownership of card, length limits, one submission/round, idempotency | Yes. |
| Anonymous voting | Accept one vote per eligible voter, reject self-vote/duplicates/late votes, hide author mapping until reveal | Yes. |
| Scoring | Apply scoring rules, ties, leaderboard totals | Yes. |
| Timers | Own deadlines, grace handling, auto-close on expiry | Yes. Client shows countdown from server deadline only. |
| Reconnection | Resume by room code + session token, replay current snapshot/events, idempotent command replay | Yes (state source). |
| Persistence | Store durable room/match history, session bindings, submitted actions, snapshots | Yes. |
| Real-time event delivery | Broadcast ordered per-room events/snapshots, ack command results | Server emits; client consumes. |

### 7.2 Server-authoritative rules (non-negotiable)

The server must be the only authority for:
- room membership/capacity and join eligibility;
- mode/content-pack eligibility (including Adult gating);
- which cards a player owns/can play;
- submission validity and deadlines;
- vote validity (one vote, not self, eligible voter, open phase);
- score calculation and tie handling;
- phase transitions and round/match progression;
- timer deadlines and expiration handling;
- reconnection state and idempotency outcomes.

Clients may optimistically render pending UI states, but must reconcile to server events/snapshots.

### 7.3 High-level component diagram

```text
+---------------------------+            +----------------------------------------------+
|   Mobile-first Web SPA    |            |              Node.js Game Server              |
|  (Vite + React/TS)        |            |                                              |
|                           |  HTTPS     |  HTTP API (create/join/health/content meta)  |
|  - Home/Create/Join       +----------->+  WS Gateway (/ws)                            |
|  - Lobby                  |   WSS      |        |                                     |
|  - Round/Answer/Vote      <----------->+        v                                     |
|  - Results/Leaderboard    |  events    |  +-------------------+    +----------------+ |
|  - Reconnect/session      |            |  | Room Coordinator  |--->| Timer Service  | |
+-------------+-------------+            |  | (per-room actor)  |    | (deadlines)    | |
              |                          |  +---------+---------+    +----------------+ |
   localStorage: session token            |            |                                 |
   + room code (scoped)                   |            v                                 |
                                          |  +-------------------+    +----------------+ |
                                          |  |   Game Engine     |    | Content Store  | |
                                          |  | (pure domain FSM) |    | (JSON packs)   | |
                                          |  +---------+---------+    +----------------+ |
                                          |            |                                 |
                                          |            v                                 |
                                          |  +-------------------+                       |
                                          |  | Repository/Store  |                       |
                                          |  | (SQLite WAL)      |                       |
                                          |  +-------------------+                       |
                                          +----------------------------------------------+
```

### 7.4 Suggested project structure

```text
/
├── docs/
│   ├── PRODUCT_SPEC.md
│   ├── TECHNICAL_AUDIT.md
│   └── adr/                         # only after architecture approval
├── packages/
│   ├── domain/                      # pure rules/state machine (no I/O)
│   │   ├── src/
│   │   │   ├── entities/
│   │   │   ├── engine/              # room/match/round reducers
│   │   │   ├── scoring/
│   │   │   ├── timers/
│   │   │   └── validation/
│   │   └── tests/
│   ├── protocol/                    # command/event schemas + shared types
│   │   └── src/
│   └── content/                     # packs JSON + schema + loader
│       ├── packs/
│       └── src/
├── apps/
│   ├── server/
│   │   ├── src/
│   │   │   ├── http/
│   │   │   ├── ws/
│   │   │   ├── rooms/               # room coordinator/registry
│   │   │   ├── persistence/         # sqlite repo + migrations
│   │   │   └── config/
│   │   └── tests/                   # integration/ws
│   └── web/
│       ├── src/
│       │   ├── pages/
│       │   ├── components/
│       │   ├── state/
│       │   ├── ws/
│       │   └── styles/
│       └── tests/                   # e2e/ui
├── package.json                     # workspace root (npm/pnpm workspaces)
├── tsconfig.base.json
└── .github/workflows/               # lint/test/build (future, when approved)
```

*Structure is a proposal; exact tool choices (npm/pnpm, React/Vue/Svelte) require approval.*

### 7.5 Core domain model (conceptual)

- **RoomCoordinator (server, per active room):** serializes commands for one room to avoid race conditions; owns in-memory authoritative state; schedules timers; persists checkpoints.
- **GameEngine (pure):** `apply(state, command, now, rng) -> {state, events, effects}`. No network/DB/clock side effects.
- **Command examples:** `CreateRoom`, `JoinRoom`, `SetConfig`, `StartMatch`, `SubmitAnswer`, `CastVote`, `Reconnect`, `LeaveRoom`, `Ping`.
- **Event examples:** `RoomState`, `PlayerJoined`, `MatchStarted`, `RoundQuestion`, `SubmissionAccepted`, `AnswersRevealed`, `VoteAccepted`, `RoundResults`, `MatchEnded`, `Error`.
- **Timer effects:** engine returns `ScheduleTimer`/`CancelTimer` effects; server executes them.

This gives deterministic tests and prevents client-side authority.


---

## 8. Initial data model (proposal)

### 8.1 Entities / documents

Minimum entities (names are conceptual; physical schema depends on approved DB):

#### Room
- `id` (UUID)
- `code` (short human code, unique among active rooms)
- `hostPlayerId`
- `status` (`lobby|in_match|finished|closed|expired`)
- `mode` (`familiar|adult|chaos`)
- `config` (rounds, handSize, maxPlayers, answerSeconds, voteSeconds, resultsSeconds, allowedPacks, locale)
- `adultHostConfirmed` (bool)
- `createdAt`, `updatedAt`, `expiresAt`, `closedAt`

#### Player (room-scoped)
- `id` (UUID)
- `roomId`
- `alias` (normalized + display form)
- `isHost` (bool)
- `status` (`connected|disconnected|left|kicked_optional`)
- `adultAccepted` (bool, required when room mode adult)
- `sessionTokenHash` (or separate session table)
- `lastSeenAt`, `connectedAt`

#### Match
- `id`
- `roomId`
- `status` (`active|finished|aborted`)
- `configSnapshot` (immutable for match)
- `seed` (for deterministic deck/order replay, server-only)
- `currentRoundIndex`
- `startedAt`, `endedAt`

#### Round
- `id`
- `matchId`
- `index`
- `questionCardId`
- `responseFormat` (`cards|free_text|hybrid`)
- `phase` (`question|submissions|reveal|voting|results|done`)
- `phaseStartedAt`, `phaseDeadlineAt`
- `promptSnapshot` (text/rules at time of round)

#### Card / ContentPack
- `ContentPack`: `id`, `name`, `mode`, `language`, `version`, `active`
- `Card`: `stableId`, `packId`, `type` (`question|answer|special`), `text`, `category`, `modes[]`, `contentRating`, `active`, `responseFormat?`, `tags[]?`, `effectId?`, `params?`

Content packs are static, versioned data files (JSON) loaded at startup; not player-editable in MVP.

#### Hand / Deal (or derived from event log)
- `matchId`, `playerId`, `cardId`, `status` (`in_hand|played|discarded`), `dealtAtRound`

#### Submission
- `id`
- `roundId`
- `playerId`
- `kind` (`card|free_text`)
- `cardId?`
- `text?` (normalized/validated)
- `status` (`submitted|missing|rejected`)
- `submittedAt`
- unique key: `(roundId, playerId)`

#### Vote
- `id`
- `roundId`
- `voterPlayerId`
- `submissionId`
- `createdAt`
- unique key: `(roundId, voterPlayerId)`

#### Score / Leaderboard
Can be derived from submissions/votes/round results, but store materialized totals for fast reconnect/render:
- `matchId`, `playerId`, `pointsTotal`, `roundsWon`, `submissionsMissed`

#### Event log / command journal (recommended)
- `id`, `roomId`, `matchId?`, `type`, `payload`, `actorPlayerId?`, `idempotencyKey?`, `serverTs`
- Useful for debugging, replay tests, and reconnect idempotency.

### 8.2 Persisted vs derived

| Data | Persist | Derive/cache |
|---|---|---|
| Room config/status/membership | Persist | — |
| Session token hash / player identity | Persist | — |
| Match config snapshot | Persist | — |
| Round phase/deadlines/question | Persist | Remaining ms derived from server time |
| Hands/deck state | Persist checkpoints (or deterministic replay from seed + events) | Current hand view derived |
| Submissions/votes | Persist (source of truth) | Anonymous reveal order derived per round |
| Scores/leaderboard | Persist materialized snapshot | Can be recomputed from events |
| Timer handles | Not persisted as handles | Recreated from deadlines on restart/recovery |

### 8.3 Concurrency, idempotency, expiration

- **Per-room serialization:** process commands sequentially per room (actor/queue) to avoid race conditions.
- **Optimistic concurrency (DB):** version column on room/match/round rows for checkpoint updates.
- **Idempotency keys:** clients send `commandId` (UUID) for `join`, `start`, `submit`, `vote`, `leave`; server stores/replays result for duplicates.
- **Unique constraints:** room active code, `(roomId, aliasNormalized)`, `(roundId, playerId)` submission, `(roundId, voterPlayerId)` vote.
- **Reconnect:** session token proves player identity; server returns full snapshot + current deadline.
- **Expiration:** rooms expire after inactivity TTL (e.g., lobby 2h, finished match 24h, abandoned disconnected 30–60 min; exact values configurable). Cleanup job deletes/archives expired rooms and expired session bindings.


---

## 9. Security and reliability

### 9.1 Main risks and mitigations

| Risk | MVP mitigation |
|---|---|
| Room-code guessing | Use high-entropy room code (e.g., 6 chars from unambiguous alphabet = ~1B combos) + rate limiting on join attempts per IP/device; short expiry for inactive rooms. |
| Unauthorized room access | Require room code + valid room-scoped session token for actions after join; never expose session tokens of others. |
| Player impersonation | Issue random session token at join; store hash server-side; bind to playerId+roomId; constant-time compare; rotate only on explicit rejoin flow if needed. |
| Duplicate submissions | Unique `(roundId, playerId)` + idempotency key; first accepted submission wins; later duplicates return same result. |
| Self-voting | Server checks `voterPlayerId !== submission.ownerPlayerId` (owner known server-side only). |
| Duplicate votes | Unique `(roundId, voterPlayerId)` + idempotency key; reject second different vote. |
| Client manipulation of scores/phase/timers | Server-authoritative engine; client commands are intents, never state mutations. Ignore client timestamps for deadlines. |
| Timer manipulation | Server computes `deadlineAt = now + configuredSeconds`; broadcasts deadline; client countdown is cosmetic. Expiry handled by server scheduler. |
| Adult content leakage | Pack/mode isolation at content load and query; room mode fixed at creation (or explicitly constrained); server filters cards by room mode/rating; adult room requires host 18+ confirmation + per-player acceptance before join completes. |
| XSS via free-text answers | Treat as plain text: length limit, Unicode normalization, control-char stripping, reject empty/oversized; render as text nodes (never `innerHTML`); CSP headers. |
| Reconnection races | Per-room command queue; reconnect returns authoritative snapshot; commands include `commandId` and expected `roomVersion/roundIndex` where useful. |
| Simultaneous phase transitions | Single timer owner per round; transition guarded by round phase + version; idempotent "close phase" effect. |
| Room abandonment | Expiry TTL + cleanup job; disconnected players marked but phase can auto-close on deadline; match can end/abort by policy. |
| DoS / flooding | Rate limits per socket/IP/room; payload size caps; max rooms/player connections; backpressure. |
| Sensitive data exposure | No secrets in repo; env vars for config; logs redact session tokens and free-text content where unnecessary. |

### 9.2 Validation rules (minimum)

- Alias: trimmed, 2–20 chars, allowed charset, no control chars, unique in room (casefolded).
- Room code: fixed format, server-generated.
- Free-text answer: non-empty after trim, max length (e.g., 120 chars; confirm in design), no HTML interpretation.
- Config values: server-side min/max bounds (players 3–10, rounds/timers within approved ranges).
- Every command: authenticated by session token + room membership + phase/state preconditions.

### 9.3 Operational reliability

- Graceful shutdown: stop accepting new joins, persist snapshots, notify connected clients.
- Health endpoint (`/healthz`) and basic structured logs.
- Crash recovery: reload active rooms from DB checkpoints; reschedule timers from persisted deadlines (if missed, advance deterministically).
- Backup: copy SQLite file/volume snapshot regularly when deployed.


---

## 10. Testing strategy

### 10.1 Test pyramid (proposed)

| Layer | Scope | Tools (proposal) | Purpose |
|---|---|---:|---|
| Unit / domain | Pure engine, scoring, validation, timers, deck logic | Vitest/Jest (TS) | Fast deterministic rules coverage |
| Contract/schema | Command/event/content-pack schemas | Vitest + Zod/JSON Schema | Reject invalid payloads/content early |
| Backend integration | HTTP + DB repository + room lifecycle | Vitest + supertest + temp SQLite | Real persistence/queries/constraints |
| WebSocket integration | Multi-client room flows over WS | Vitest/ws test clients | Real-time protocol, auth, ordering |
| End-to-end | Browser multi-player flows | Playwright (multi-context) | Acceptance criteria / regressions |
| Simulation/soak | Full match with scripted players | Domain/WS harness | Race conditions, idempotency, reconnects |

### 10.2 Highest-priority scenarios (before/with implementation)

**Domain/unit (must be first):**
- Room accepts 3–10 players; rejects 11th; rejects duplicate alias.
- Only host can start; start requires minimum players and valid config.
- Question format enforcement: `cards` rejects free text, `free_text` rejects card, `hybrid` accepts either but not invalid payload.
- Submission deadline closes phase; missing player marked missed; late submission rejected.
- One submission per player per round; duplicate commandId is idempotent.
- Anonymous reveal contains no author identity; ordering is deterministic given seed.
- Vote rules: eligible voter only, one vote, cannot self-vote, cannot vote before reveal / after close.
- Scoring: winner gets 3; non-winners 0; tie gives 3 to each tied winner; missed player scores 0.
- Match completion after configured rounds; tie at top produces shared victory.
- Adult gating: cannot join/play adult room without host confirmation flag + player acceptance.

**Integration/WebSocket:**
- Create room -> join with code+alias -> lobby broadcast.
- Two/three clients receive synchronized state snapshots.
- Reconnect with valid session token restores current phase, deadline, hand, and prior submission/vote.
- Repeated submit/vote command after disconnect replay does not duplicate.
- Concurrent votes/submissions at deadline handled deterministically.

**End-to-end (acceptance):**
- 3 players complete a full 10-round match (happy path).
- Card-only, free-text, and hybrid rounds.
- Timer expiry auto-advances response and voting phases.
- Player disconnects mid-round and reconnects without losing submitted answer.
- Adult mode blocked until acceptance; familiar mode has no adult pack leakage.

### 10.3 Test data and determinism

- Use seeded RNG for shuffle/deal/reveal order in tests.
- Use fake clock for timer/deadline tests.
- Store content packs as fixtures with schema validation.
- Run CI on every PR: lint, typecheck, unit, integration, e2e smoke.

---

## 11. Infrastructure and cost assessment

### 11.1 Runtime needs (MVP)

- One always-on Node.js process (WebSocket + HTTP).
- Persistent disk for SQLite (or managed DB).
- Static asset hosting (can be same process).
- HTTPS/WSS termination (reverse proxy/platform).
- Basic logs and backup.

### 11.2 Options and cost reality

| Option | Fit for MVP | Recurring cost | Limits / risks |
|---|---|---:|---|
| Existing self-hosted machine/VPS (owner-managed) | Good | €0 marginal (electricity/domain) / existing cost | Requires ops ownership; needs HTTPS/domain setup. |
| Small VPS (Hetzner/OVH/DO class) | Very good | ~€3–7/mo (provider-dependent, verify) | Small recurring cost; simplest reliable WS host. |
| Render free web service | Poor for realtime | €0 | Spins down after 15 min without inbound traffic; 750 free instance hours/month; cold start ~1 min; ephemeral filesystem. WS messages count as activity (Render changelog 2026-02-24), but instance-hour cap and cold starts remain. Free Postgres expires after 30 days. (Verified: Render docs/changelog.) |
| Render paid starter/standard | Good | paid (verify current) | Recurring cost; easy deploy. |
| Cloudflare Workers/Pages only | Poor fit alone | €0–paid | Durable WS/game-loop coordination needs careful architecture (DOs); adds platform complexity. |
| Supabase/Firebase free tiers | Mixed | €0 initially | Quotas/pausing/feature ceilings; less control for authoritative timers; verify current limits. |

### 11.3 Database cost/limits (verified)

**MongoDB Atlas M0 (free)** — verified from MongoDB docs/pricing pages accessed 2026-12-07/2026-12-01 snapshots:
- 512 MB storage (data + indexes).
- 100 ops/sec (throttled after).
- 500 max connections.
- 10 GB in / 10 GB out per rolling 7 days.
- 100 databases / 500 collections limit.
- 1 free cluster per project.
- No `mongodump`/`mongorestore` on `admin`; limited features; M0 may be paused after 30 days inactivity (per MongoDB free-tier docs/offers summary).
- Backups: off by default; paid/limited options.

**Implication:** M0 is technically possible for a tiny MVP but adds operational constraints and a network DB dependency. SQLite is simpler and cheaper for 3–10 player rooms.

### 11.4 Recommendation for infrastructure (proposal)

- MVP default: **single Node process + SQLite + persistent volume** on one always-on host.
- Expose HTTPS/WSS via Caddy/Nginx/platform TLS.
- Add daily SQLite backup copy.
- No Redis, no managed queue, no AI services, no analytics required for gameplay.
- If zero-cost hosting is mandatory, document that self-hosting is the only reliable zero-recurring-cost option for always-on WS.


---

## 12. Migration and reuse strategy

### 12.1 What to keep

- Keep the **Git repository and docs** (`docs/PRODUCT_SPEC.md`, AGENTS files, audit).
- Keep **selected static assets** (fonts/icons/SVGs) after review/licensing confirmation.
- Keep the **product name/history context** only as reference; rename app identity to Party Card Game.

### 12.2 What to remove (after approval, in implementation phases)

- Legacy Angular/Ionic app source under `src/app/` (pages, modules, providers, routes).
- Legacy Android Capacitor shell (`android/`) unless a later approved phase targets native packaging.
- Old e2e/protractor/karma setup and stale configs tied to Angular 14.
- Unused dependencies (GA/adsense/old TTS/push/etc.).
- External legacy API assumptions (`carsites.es:6003`).

### 12.3 What to modernize

- Toolchain: Node LTS (current), TypeScript current, modern test runner, lint/format.
- CI: install + lint + typecheck + unit + integration + build (+ e2e smoke).
- PWA: new manifest/service worker strategy appropriate for realtime app shell (no stale-gameplay caching).
- Security: HTTPS/WSS only, env-based config, no hardcoded secrets/IDs.

### 12.4 Should the frontend be rewritten cleanly?

**Yes (proposal).** A clean frontend rewrite is justified because:
- the existing UI is for a different product model (local pass-the-phone, not rooms/lobby/anonymous voting);
- Angular 14 + Ionic 6 stack is old and would need migration effort anyway;
- the new UI requires real-time state synchronization, reconnect handling, and phase-driven screens;
- keeping legacy code would mix incompatible state models and increase regression risk.

A clean rewrite can still reuse visual assets and Spanish microcopy tone.

### 12.5 Should Capacitor remain relevant?

**Not for MVP.** The approved MVP is a mobile-first web application. Capacitor adds native-project maintenance without delivering a required MVP capability. Revisit only after web MVP is stable and if native store packaging is approved.

### 12.6 How to avoid carrying legacy dependencies

- Create new `apps/` + `packages/` structure; do not import old Angular code.
- Move only vetted assets into `apps/web/public/` or equivalent.
- Add dependency allowlist discipline (small, justified deps).
- Delete old root build configs once new stack is working (in a dedicated migration phase).
- Keep domain package dependency-free (or minimal) to protect game rules from framework churn.

---

## 13. Phased implementation roadmap (proposal)

### Phase 0 — Foundation (approved architecture first)
- **Objective:** establish runnable skeleton after architecture approval.
- **Deliverables:** workspace/tooling, TS config, lint/format, CI, basic web+server "hello health" app, env config, content-pack schema skeleton.
- **Dependencies:** this audit approved; stack decision approved.
- **Tests:** CI smoke (lint/typecheck/unit/build).
- **Definition of done:** one command starts dev; CI passes on clean checkout.

### Phase 1 — Domain engine (server-authoritative core)
- **Objective:** implement pure game rules.
- **Deliverables:** room/match/round state machine, validation, scoring, deck handling, timer effect model, seeded RNG.
- **Dependencies:** Phase 0.
- **Tests:** unit tests for all rule invariants (scoring, ties, self-vote rejection, format validation, deadlines).
- **Definition of done:** deterministic domain tests cover happy path + edge cases; no UI/WS required.

### Phase 2 — Persistence and room lifecycle
- **Objective:** durable room/player/session model.
- **Deliverables:** SQLite schema/migrations, repositories, room creation/join, session tokens, room expiry metadata.
- **Dependencies:** Phase 1.
- **Tests:** integration tests for create/join/capacity/duplicate alias/expiry.
- **Definition of done:** rooms can be created/joined/reloaded from DB; constraints enforced.

### Phase 3 — Real-time lobby
- **Objective:** synchronized lobby over WebSocket.
- **Deliverables:** WS gateway, auth by session token, lobby snapshot/events, host config changes, join/leave/reconnect presence.
- **Dependencies:** Phase 2.
- **Tests:** WS integration tests with multiple clients.
- **Definition of done:** 3 clients see same lobby state; reconnect restores lobby.

### Phase 4 — Core match/round loop
- **Objective:** playable card-only round loop.
- **Deliverables:** start match, question draw, hand deal, submission, reveal, voting, results, next round, match end.
- **Dependencies:** Phase 3.
- **Tests:** domain + WS integration for full round/match; deterministic multi-round simulation.
- **Definition of done:** 3 players complete a full card-only match end-to-end on local env.

### Phase 5 — Submission formats and content packs
- **Objective:** support `cards`, `free_text`, `hybrid` and real content packs.
- **Deliverables:** content pack loader/validator, Familiar/Adult/Chaos base packs (data), hand replenishment, text normalization/limits.
- **Dependencies:** Phase 4.
- **Tests:** schema tests, format-specific engine tests, content isolation tests.
- **Definition of done:** each response format works; adult content never appears in familiar mode.

### Phase 6 — Scoring, voting hardening, timers
- **Objective:** production-grade rule enforcement.
- **Deliverables:** configurable timers (bounded), server deadline enforcement, reconnect-safe vote/submission idempotency, leaderboard.
- **Dependencies:** Phase 4/5.
- **Tests:** timer fake-clock tests, duplicate/replay/concurrency tests.
- **Definition of done:** no duplicate scoring/votes; timer expiry advances phases reliably.

### Phase 7 — Reconnection and resilience
- **Objective:** survive transient disconnects.
- **Deliverables:** snapshot resync, missed-event recovery, disconnect handling, cleanup job, graceful shutdown.
- **Dependencies:** Phases 3–6.
- **Tests:** disconnect/reconnect e2e, server restart recovery test (checkpoint restore).
- **Definition of done:** disconnected player can rejoin and continue without duplicated actions.

### Phase 8 — UX polish and accessibility
- **Objective:** mobile-first playable UX.
- **Deliverables:** all MVP screens, loading/error/empty states, connection indicator, countdown UI, accessible touch targets/contrast, Spanish player copy.
- **Dependencies:** functional phases.
- **Tests:** Playwright mobile/desktop viewport smoke, accessibility checks.
- **Definition of done:** MVP acceptance screens usable on phone and desktop.

### Phase 9 — Hardening, e2e acceptance, release prep
- **Objective:** confidence for MVP release.
- **Deliverables:** full e2e suite, bug fixes, security review checklist, deployment runbook, backup/restore notes.
- **Dependencies:** all prior phases.
- **Tests:** complete multi-player e2e match, reconnection, adult gating, isolation.
- **Definition of done:** acceptance criteria in `docs/PRODUCT_SPEC.md` §15 demonstrably pass; no paid AI/Redis.

---

## 14. Open questions requiring product-owner approval

1. **Architecture approval:** approve Option A (Node TS monolith + Vite SPA + SQLite, no Redis) or choose alternative.
2. **Frontend framework:** React vs Svelte vs Vue for the clean rewrite (recommendation: React or Svelte; both fine for small SPA).
3. **Hosting target:** self-hosted existing machine vs small VPS vs acceptable managed platform; confirm budget tolerance for ~€0–7/mo.
4. **Persistence for MVP:** SQLite (recommended) vs MongoDB Atlas M0 (possible, constrained).
5. **Room config bounds:** min/max for response timer, vote timer, rounds, hand size (spec says configurable but bounds undefined).
6. **Free-text limits:** max chars, allowed characters/emoji policy, moderation stance (MVP has no AI moderation).
7. **Adult gate UX/legal copy:** exact Spanish notice text and whether host confirmation is checkbox-only.
8. **Reconnect policy:** how long a disconnected seat is reserved; whether host can continue while someone is disconnected.
9. **Room expiry:** TTL for lobby/active/finished/abandoned rooms.
10. **Tie-break/display:** when all answers tie, is there a "round winner" label or just points.
11. **Chaos mode scope:** which "small, testable" special rules are in MVP (none beyond content tone, or 1–2 specific effects).
12. **Capacitor/native:** explicitly out of MVP? (recommended yes).
13. **Branding/name:** keep "Questions" naming internally or rename package/app to Party Card Game.
14. **Analytics:** keep/remove GA; any privacy requirement.

---

## 15. Evidence notes and external references

### Commands executed (read-only)
- `pwd`
- `git status`
- `git branch --show-current`
- `git branch -a`
- `git remote -v`
- `git log --oneline -5`
- `ls -la`, `find ...` , `cat ...`, `sed -n ...` on repository files
- GitHub clone to `~/apps/questions-app` (user-requested) and `git checkout feat/party-card-game` (user explicitly confirmed)
- Web lookups for MongoDB/Render limits (see below)

### External references used (verified on 2026-12-11)
- MongoDB Atlas pricing/free-tier limits:
  - https://www.mongodb.com/pricing
  - https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
  - https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/
- Render free-tier behavior:
  - https://render.com/docs/free
  - https://render.com/changelog/free-web-services-now-remain-active-while-receiving-websocket-messages
  - https://render.com/docs/websocket

### Estimates / assumptions (not verified as contracts)
- Small VPS pricing (~€3–7/mo) varies by provider/region/time; verify before committing.
- Supabase/Firebase free-tier quotas change; not selected/recommended here, so not verified in depth.
- Player concurrency/cost for 3–10 player rooms is low, but no load test was run.

### Compliance statement
- No application source code modified.
- No dependencies installed or upgraded.
- No files deleted.
- No frontend framework changed.
- No backend created.
- No CI/CD modified.
- No deploy performed.
- No commit or push performed.
- No changes to `main`.
- No architecture decision recorded as approved.
- Only repository change created by this audit: `docs/TECHNICAL_AUDIT.md`.

