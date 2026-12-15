# ADR 0002 — MongoDB Atlas as the only production database

- **Status:** Accepted (authorized in the allocation instructions)
- **Date:** 2026-12-12
- **Branch:** `feat/match-integration`
- **Related:** `docs/adr/0001-architecture.md`, `docs/PRODUCT_SPEC.md`, `apps/server/src/db/mongo.ts`, `apps/server/src/db/store.ts`, `apps/server/src/migrate.ts`
- **Supersedes (partially):** the "SQLite with WAL as the only MVP database" row of ADR 0001 § Persistence

## Context

ADR 0001 selected SQLite (WAL) as the only MVP database for its simplicity and zero cost. During match integration the persistence surface grew to two domains (game + Content Studio) with concurrent writers (HTTP admin, WebSocket match loop, expiry sweeper, timers), and the deployment target is a clean VPS / managed host where a local SQLite file is fragile (ephemeral filesystems, single-file contention, no managed backups).

The approved product invariants still apply: no Redis, no runtime AI, no paid service required *for gameplay*. A managed free-tier database preserves the zero-recurring-cost constraint while removing local-file operational risk.

## Decision

Adopt **MongoDB Atlas (Free tier, M0-class)** as the **only runtime database**. SQLite is removed from the server runtime; the only remaining SQLite capability is a one-way, read-only import path in the migration script.

### Driver and data-access shape

| Aspect | Decision |
|---|---|
| Driver | Official `mongodb` driver only (v7.10.0). No ODM (no Mongoose): the access patterns are simple CRUD + a few indexes, and an ODM would add a second schema authority |
| Tests | `mongodb-memory-server` (v12.0.0) per test file, isolated database per test (`test_<pid>_<n>_<ts>`). Production/shared Atlas is never used by automated tests |
| Connection | Single `MongoClient` per process, created in `buildApp`; `serverSelectionTimeoutMS: 10_000`; `ping` on startup |
| Fail-fast | `MONGODB_URI` is required. The server refuses to boot without it; there is **no silent SQLite fallback** |
| Shutdown | `SIGINT`/`SIGTERM` → `app.close()` → `mongo.close()`; game timers are `unref`'d so they never keep the process alive in tests |
| Document style | camelCase fields; stable **string `_id`s inherited from SQLite** (rooms/players/sessions/cards/proposals/runs/publications); auto-increment SQLite ids become deterministic `ObjectId`s at migration time |

### Repositories

- `db/mongo.ts` — connection lifecycle + **versioned index migrations** (`schema_migrations` collection, applied once, additive only).
- `db/store.ts` — `GameStore` / `StudioStore` interfaces with `MongoGameStore` / `MongoStudioStore` implementations. Services never touch the driver directly.
- `services/mutex.ts` — `KeyedMutex`: per-room serialization replacing SQLite `BEGIN IMMEDIATE`. Multi-document transactions are deliberately avoided; each mutation is a single-document write or an idempotent upsert.
- `services/studio-service.ts` — editorial operations over `StudioStore` with an in-process `opLock` so publish/rollback never interleave.

### Collections and indexes

Game: `rooms` (`code` unique, `status`), `players` (**partial unique** `(roomId, normalizedAlias)` where `active: true`, plus `(roomId, joinedAt)`), `sessions` (`tokenHash` unique, `roomId`, `playerId`, `expiresAt`), `matches` (`_id` = roomId, no extra index), `schema_migrations`.

Content Studio: `studio_cards` (`mode+kind`, `status`, `mode+kind+status`, `category`, `contentRating`, `updatedAt`), `studio_card_history` (`cardId`), `studio_proposals` (`updatedAt`), `studio_proposal_items` (`proposalId`), `studio_lab_runs` (`createdAt`), `studio_lab_ratings` (`runId`), `studio_publications` (`createdAt`).

Pagination over `studio_cards` sorts by `(mode, kind, updatedAt, _id)` — the trailing `_id` tiebreaker keeps pages disjoint when many rows share a timestamp.

The partial alias index cannot use `$ne` (MongoDB forbids `$ne`/`$not` in partial filters), so documents carry an explicit boolean `active` (false only when `connectionStatus` becomes `'left'`); `markPlayerLeft` flips both atomically. Alias reuse after leave/expiry is therefore preserved exactly as with the old SQLite partial index.

### Concurrency and atomicity notes (implemented, not hypothetical)

- Every match mutation runs inside the room lock; phase cascading (`tickInner`) runs **inside the same lock acquisition** — public `tick()` never nests, which previously deadlocked `submitAnswer`/`castVote`.
- `startMatch` compensates: if persisting state or flipping room status fails, the match row is deleted so no half-started game survives.
- Publish writes temp files → verifies hash → renames; rollback restores from byte snapshots; orphan `.studio-*.tmp` files are cleaned on `StudioService` construction (crash recovery).

### Backups and recovery

- **Content:** every publish stores a snapshot (`packs_json` + raw base64 bytes per mode); rollback restores byte-for-byte and is covered by regression tests.
- **Database:** no backup feature is assumed from the Free tier. Operational backups are `mongodump` (or Atlas UI export) taken before any migration/publish, plus retention of the original SQLite files (they are never deleted by the migration tooling).
- **Crash recovery:** on startup the server reconciles expired/disconnected sessions and resumes in-progress matches from stored state (covered by `restart-reconciliation.test.ts`).

### Operational dependency on Atlas (accepted)

- The server cannot serve traffic if Atlas is unreachable (fail-fast at boot; runtime `ping` for health). This is an explicit trade-off versus a local file.
- Free-tier constraints to verify in the Atlas UI before production use: storage cap, connection-count cap, and backup/export availability (all restricted relative to paid tiers; exact numbers change, so they are **not** frozen here).
- Least-privilege connection: a database user with `readWrite` scoped to the single game database only (proposed name: `caos_mesa`, isolated from any other project).

## Migration from SQLite

`apps/server/src/migrate.ts` (invoked via `npm run migrate`):

- Source opened with `node:sqlite` in **`readOnly: true`** mode; the tool never writes to SQLite (byte-identical source verified by test).
- Default mode is **dry-run**: prints origin, logical destination, per-collection counts, pre-flight analysis, and exits without connecting to Mongo.
- `--apply` requires `MONGODB_URI`, runs index migrations, then `replaceOne`-upserts per `_id` (idempotent: re-runnable, no duplicates). A pre-flight check (`analyzeDump`: duplicate room codes, duplicate active aliases, duplicate token hashes, orphan references) aborts **before any write**.
- Scope: all game tables (rooms/players/sessions/matches) and all studio tables (cards/history/proposals/items/lab runs/ratings/publications). Internal tables (`app_meta`, `schema_migrations`, `sqlite_sequence`) are intentionally excluded.

## Alternatives considered

| Alternative | Verdict |
|---|---|
| Stay on SQLite (WAL) | Discarded: local-file fragility on VPS/ephemeral hosts, single-writer contention under concurrent WS+HTTP+sweeper load, no managed off-host copy |
| `better-sqlite3` instead of `node:sqlite` | Moot after the Atlas decision; `node:sqlite` remains only inside the read-only migrator (zero new dependencies) |
| Mongoose / ODM | Discarded: no cross-document relations to model; plain driver + typed interfaces is less code and one fewer schema authority |
| Redis for timers/presence | Discarded (unchanged): in-process `setTimeout` + persisted deadlines are sufficient for the MVP |
| Multi-document transactions | Discarded: per-room mutex + single-document atomicity covers all flows; transactions would couple availability to replica-set config |

## Consequences

- Positive: managed persistence, no local DB file to deploy/back up by hand, clean test isolation via memory server, typed repository boundary unchanged for services.
- Costs/risks: hard runtime dependency on Atlas availability and Free-tier caps; connection string is a secret that must be managed per environment (never committed; `.env` is gitignored, `.env.example` carries only placeholders).
- Follow-ups (require separate approval): real `--apply` against Atlas after dry-run review; VPS/Docker deployment config (no Dockerfile exists yet); periodic `mongodump` procedure.

## Compliance

This ADR records an approved architecture change. Introducing further paid services, re-adding a runtime database, or deleting the retained SQLite originals requires explicit product-owner approval.
