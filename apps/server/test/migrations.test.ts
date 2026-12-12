import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../src/db/migrations.ts';

const MIGRATION_001_SQL = `
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    host_player_id TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_activity_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    normalized_alias TEXT NOT NULL,
    is_host INTEGER NOT NULL DEFAULT 0,
    connection_status TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    disconnected_at TEXT,
    UNIQUE(room_id, normalized_alias)
  );
  CREATE INDEX IF NOT EXISTS idx_players_room_id ON players(room_id);
  CREATE INDEX IF NOT EXISTS idx_players_room_joined_at ON players(room_id, joined_at);

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_player_id ON sessions(player_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_room_id ON sessions(room_id);
`;

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-mig-'));
  const dbPath = path.join(dir, 'test.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  return { dir, dbPath, db };
}

test('migration 001 -> 002 upgrades existing data safely and is idempotent', () => {
  const { dir, db, dbPath } = setupDb();
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
    db.exec('BEGIN');
    db.exec(MIGRATION_001_SQL);
    db.prepare(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)`).run('001_init_rooms_players_sessions', '2026-01-01T00:00:00.000Z');
    db.exec('COMMIT');

    // Representative existing data from 001 era.
    db.prepare(`INSERT INTO rooms (id, code, status, host_player_id, config_json, created_at, updated_at, last_activity_at)
      VALUES (?, ?, 'waiting', ?, ?, ?, ?, ?)`).run('room1', 'ABC123', 'p1', '{"maxPlayers":10}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    db.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('p1', 'room1', 'Ana', 'ana', 1, 'connected', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', null);
    db.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('p2', 'room1', 'Bruno', 'bruno', 0, 'disconnected', '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z', '2026-01-01T00:02:00.000Z');
    // Historical left player (same alias as someone who may rejoin later).
    db.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('p_old', 'room1', 'Jose', 'jose', 0, 'left', '2025-12-31T00:00:00.000Z', '2025-12-31T00:00:00.000Z', '2025-12-31T00:10:00.000Z');

    // Connected active session (old model stored future expires_at).
    db.prepare(`INSERT INTO sessions (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run('s1', 'room1', 'p1', 'hash_p1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:02:00.000Z', null);
    // Disconnected session with existing reconnect deadline.
    db.prepare(`INSERT INTO sessions (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run('s2', 'room1', 'p2', 'hash_p2', '2026-01-01T00:01:00.000Z', '2026-01-01T00:03:00.000Z', null);
    // Revoked historical session.
    db.prepare(`INSERT INTO sessions (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run('s_old', 'room1', 'p_old', 'hash_old', '2025-12-31T00:00:00.000Z', '2025-12-31T00:02:00.000Z', '2025-12-31T00:10:00.000Z');

    db.close();

    // Apply migrations (should apply only 002).
    const db2 = new DatabaseSync(dbPath);
    db2.exec('PRAGMA foreign_keys = ON;');
    db2.exec('PRAGMA busy_timeout = 5000;');
    runMigrations(db2);

    // IDs/relationships preserved.
    const room = db2.prepare(`SELECT * FROM rooms WHERE id='room1'`).get() as any;
    assert.equal(room.code, 'ABC123');
    assert.equal(room.host_player_id, 'p1');

    const players = db2.prepare(`SELECT * FROM players WHERE room_id='room1' ORDER BY joined_at`).all() as any[];
    assert.deepEqual(players.map((p) => p.id), ['p_old', 'p1', 'p2']);
    assert.deepEqual(players.map((p) => p.connection_status), ['left', 'connected', 'disconnected']);

    const sessions = db2.prepare(`SELECT * FROM sessions ORDER BY created_at`).all() as any[];
    assert.deepEqual(sessions.map((s) => s.id), ['s_old', 's1', 's2']);
    assert.deepEqual(sessions.map((s) => s.token_hash), ['hash_old', 'hash_p1', 'hash_p2']);
    assert.deepEqual(sessions.map((s) => s.revoked_at), ['2025-12-31T00:10:00.000Z', null, null]);

    // Connected active session gets expires_at NULL; disconnected keeps deadline.
    const s1 = sessions.find((s) => s.id === 's1');
    const s2 = sessions.find((s) => s.id === 's2');
    const sold = sessions.find((s) => s.id === 's_old');
    assert.equal(s1.expires_at, null);
    assert.equal(s2.expires_at, '2026-01-01T00:03:00.000Z');
    assert.equal(sold.expires_at, '2025-12-31T00:02:00.000Z');

    // Historical left player remains; alias can be reused.
    db2.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
      VALUES (?, ?, ?, ?, 0, 'connected', ?, ?, NULL)`).run('p_new_jose', 'room1', 'Jose', 'jose', '2026-01-01T01:00:00.000Z', '2026-01-01T01:00:00.000Z');
    const joses = db2.prepare(`SELECT id, connection_status FROM players WHERE room_id='room1' AND normalized_alias='jose' ORDER BY joined_at`).all() as any[];
    assert.deepEqual(joses.map((j) => [j.id, j.connection_status]), [['p_old', 'left'], ['p_new_jose', 'connected']]);

    // Duplicate active alias still rejected.
    assert.throws(() => {
      db2.prepare(`INSERT INTO players (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
        VALUES (?, ?, ?, ?, 0, 'connected', ?, ?, NULL)`).run('p_dup', 'room1', 'ANA', 'ana', '2026-01-01T01:01:00.000Z', '2026-01-01T01:01:00.000Z');
    });

    // FK integrity.
    const fkProblems = db2.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkProblems, []);

    // Migration runner idempotent: running again does not reapply.
    runMigrations(db2);
    const versions = db2.prepare(`SELECT id FROM schema_migrations ORDER BY id`).all() as any[];
    assert.deepEqual(versions.map((v) => v.id), ['001_init_rooms_players_sessions', '002_session_lifecycle_and_alias_policy', '003_match_state_and_adult_acceptance']);

    // 003 adds the matches table and the adult_accepted column (default 0 preserves old rows).
    const matchTables = db2.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='matches'`).all() as any[];
    assert.equal(matchTables.length, 1);
    const cols = db2.prepare(`PRAGMA table_info(players)`).all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'adult_accepted'));

    // Data still intact after second run.
    const sessionsAfter = db2.prepare(`SELECT id, expires_at FROM sessions WHERE id IN ('s1','s2') ORDER BY id`).all() as any[];
    assert.deepEqual(JSON.parse(JSON.stringify(sessionsAfter)), [{ id: 's1', expires_at: null }, { id: 's2', expires_at: '2026-01-01T00:03:00.000Z' }]);

    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
