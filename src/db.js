import Database from 'better-sqlite3';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export const STATUSES = ['Backlog', 'Playing', 'Finished', 'Dropped'];

export function openDb(path) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  const db = new Database(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      steam_id     TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      avatar       TEXT,
      last_sync    INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash   TEXT PRIMARY KEY,
      steam_id     TEXT NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
      expires_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS games (
      steam_id         TEXT NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
      appid            INTEGER NOT NULL,
      name             TEXT NOT NULL,
      playtime_forever INTEGER NOT NULL DEFAULT 0,
      playtime_2weeks  INTEGER NOT NULL DEFAULT 0,
      last_played      INTEGER,
      ach_total        INTEGER,
      ach_done         INTEGER,
      status           TEXT NOT NULL DEFAULT 'Backlog' CHECK (status IN ('Backlog','Playing','Finished','Dropped')),
      notes            TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (steam_id, appid)
    );
    CREATE TABLE IF NOT EXISTS watchlist (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      steam_id     TEXT NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
      title        TEXT NOT NULL,
      release_date TEXT NOT NULL DEFAULT '',
      platforms    TEXT NOT NULL DEFAULT '',
      notes        TEXT NOT NULL DEFAULT '',
      source       TEXT NOT NULL DEFAULT 'manual',
      created_at   INTEGER NOT NULL
    );
  `);
  return db;
}
