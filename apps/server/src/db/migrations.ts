import type { DatabaseSync } from 'node:sqlite';

type Migration = { id: string; sql: string };

const migrations: Migration[] = [
  {
    id: '001_init_rooms_players_sessions',
    sql: `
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
    `,
  },
  {
    id: '002_session_lifecycle_and_alias_policy',
    sql: `
      -- REQUIRES_FOREIGN_KEYS_OFF

      -- Rebuild sessions: expires_at becomes NULLABLE.
      -- Semantics: NULL = active connected session (no reconnect deadline).
      --            non-NULL = disconnected session; reconnect allowed until expires_at.
      -- Existing rows keep their expires_at values (safe: they will expire/reconcile naturally).
      CREATE TABLE sessions_new (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT
      );
      INSERT INTO sessions_new (id, room_id, player_id, token_hash, created_at, expires_at, revoked_at)
        SELECT id, room_id, player_id, token_hash, created_at, expires_at, revoked_at FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_new RENAME TO sessions;
      CREATE INDEX IF NOT EXISTS idx_sessions_player_id ON sessions(player_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_room_id ON sessions(room_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at) WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

      -- Rebuild players: replace absolute UNIQUE(room_id, normalized_alias)
      -- with a partial unique index for active (non-left) players only.
      -- This preserves historical rows and allows alias reuse after leave/expiry.
      CREATE TABLE players_new (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        alias TEXT NOT NULL,
        normalized_alias TEXT NOT NULL,
        is_host INTEGER NOT NULL DEFAULT 0,
        connection_status TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        disconnected_at TEXT
      );
      INSERT INTO players_new (id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at)
        SELECT id, room_id, alias, normalized_alias, is_host, connection_status, joined_at, last_seen_at, disconnected_at FROM players;
      DROP TABLE players;
      ALTER TABLE players_new RENAME TO players;
      CREATE INDEX IF NOT EXISTS idx_players_room_id ON players(room_id);
      CREATE INDEX IF NOT EXISTS idx_players_room_joined_at ON players(room_id, joined_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_players_active_alias_unique
        ON players(room_id, normalized_alias) WHERE connection_status != 'left';

      -- Normalize existing data to new semantics:
      -- connected players should not have a reconnect deadline.
      UPDATE sessions SET expires_at = NULL
        WHERE revoked_at IS NULL
          AND expires_at IS NOT NULL
          AND player_id IN (SELECT id FROM players WHERE connection_status = 'connected');
      -- disconnected players keep expires_at as their reconnect deadline.
    `,
  },
  {
    id: '003_match_state_and_adult_acceptance',
    sql: `
      CREATE TABLE IF NOT EXISTS matches (
        room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      ALTER TABLE players ADD COLUMN adult_accepted INTEGER NOT NULL DEFAULT 0;
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const has = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?');
  const insert = db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)');

  for (const m of migrations) {
    const exists = has.get(m.id) as { '1'?: number } | undefined;
    if (exists) continue;

    const needsFkOff = m.sql.includes('-- REQUIRES_FOREIGN_KEYS_OFF');
    if (needsFkOff) {
      db.exec('PRAGMA foreign_keys = OFF;');
    }
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      insert.run(m.id, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      if (needsFkOff) {
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  }
}
