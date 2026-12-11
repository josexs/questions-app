import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations.js';

export interface SqliteDatabase {
  db: DatabaseSync;
  close: () => void;
}

export function openDatabase(databasePath: string): SqliteDatabase {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');

  // Foundation-only bootstrap table for connectivity/health checks.
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  runMigrations(db);

  const upsert = db.prepare(
    `INSERT INTO app_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  upsert.run('schema_version', '001');
  upsert.run('initialized_at', new Date().toISOString());

  return {
    db,
    close: () => {
      db.close();
    },
  };
}

export function getJournalMode(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA journal_mode;').get() as { journal_mode?: string } | undefined;
  return row?.journal_mode ?? 'unknown';
}

export function isDatabaseHealthy(db: DatabaseSync): boolean {
  const row = db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
  return row?.ok === 1;
}
