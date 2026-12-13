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
    CREATE TABLE IF NOT EXISTS members (
      steam_id     TEXT PRIMARY KEY,
      added_at     INTEGER NOT NULL,
      added_by     TEXT
    );
    CREATE TABLE IF NOT EXISTS invites (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash   TEXT NOT NULL UNIQUE,
      note         TEXT NOT NULL DEFAULT '',
      created_by   TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL,
      used_by      TEXT,
      used_at      INTEGER
    );
    CREATE TABLE IF NOT EXISTS app_reviews (
      appid        INTEGER PRIMARY KEY,
      review_desc  TEXT,
      checked_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wishlist_items (
      steam_id     TEXT NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
      appid        INTEGER NOT NULL,
      priority     INTEGER,
      date_added   INTEGER,
      PRIMARY KEY (steam_id, appid)
    );
    -- Store details shared by every member (prices are for STORE_COUNTRY).
    CREATE TABLE IF NOT EXISTS store_items (
      appid           INTEGER PRIMARY KEY,
      name            TEXT,
      is_free         INTEGER NOT NULL DEFAULT 0,
      coming_soon     INTEGER NOT NULL DEFAULT 0,
      release_date    INTEGER,
      release_display TEXT,
      price_cents     INTEGER,
      original_cents  INTEGER,
      discount_pct    INTEGER NOT NULL DEFAULT 0,
      price_text      TEXT,
      original_text   TEXT,
      review_label    TEXT,
      review_pct      INTEGER,
      review_count    INTEGER,
      checked_at      INTEGER NOT NULL
    );
    -- Where each game's art lives on Steam's asset host (paths from the store, see steam.js assetPaths).
    CREATE TABLE IF NOT EXISTS app_art (
      appid        INTEGER PRIMARY KEY,
      header_path  TEXT,
      capsule_path TEXT,
      checked_at   INTEGER NOT NULL
    );
    -- IGDB time-to-beat averages per Steam game, in seconds (see ttb.js). Shared by every member.
    CREATE TABLE IF NOT EXISTS time_to_beat (
      appid        INTEGER PRIMARY KEY,
      igdb_id      INTEGER,
      main_s       INTEGER,
      extra_s      INTEGER,
      complete_s   INTEGER,
      submissions  INTEGER NOT NULL DEFAULT 0,
      checked_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lists (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      steam_id     TEXT NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
      name         TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      share_token  TEXT UNIQUE,
      created_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS list_items (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id      INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      position     INTEGER NOT NULL,
      title        TEXT NOT NULL,
      appid        INTEGER,
      watch_id     INTEGER,
      private_note TEXT NOT NULL DEFAULT '',
      public_note  TEXT NOT NULL DEFAULT '',
      planned_date TEXT NOT NULL DEFAULT '',
      done         INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS list_items_by_list ON list_items(list_id, position);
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
  // Added in 0.6: review counts behind the rating, and the last-30-days counts.
  const reviewCols = new Set(db.prepare('PRAGMA table_info(app_reviews)').all().map((c) => c.name));
  for (const col of ['total_positive', 'total_negative', 'recent_positive', 'recent_negative', 'recent_checked_at']) {
    if (!reviewCols.has(col)) db.exec(`ALTER TABLE app_reviews ADD COLUMN ${col} INTEGER`);
  }
  // 0.10.2 one-time fix: 0.10.1 wrongly rejected art paths with the hash in the filename and cached them as
  // "no art", so forget those entries and look them up again.
  if (db.pragma('user_version', { simple: true }) < 1) {
    db.exec('DELETE FROM app_art WHERE header_path IS NULL AND capsule_path IS NULL');
    db.pragma('user_version = 1');
  }
  // Added in 0.11: a member's own time-to-beat for a game, in minutes, overriding IGDB's.
  const gameCols = new Set(db.prepare('PRAGMA table_info(games)').all().map((c) => c.name));
  for (const col of ['ttb_main_min', 'ttb_extra_min', 'ttb_complete_min']) {
    if (!gameCols.has(col)) db.exec(`ALTER TABLE games ADD COLUMN ${col} INTEGER`);
  }
  // Added in 0.10: when each member's Steam wishlist was last fetched.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'wishlist_checked_at')) {
    db.exec('ALTER TABLE users ADD COLUMN wishlist_checked_at INTEGER');
  }
  // Added in 0.12: the one play list shown on the member's Dashboard.
  if (!db.prepare('PRAGMA table_info(lists)').all().some((c) => c.name === 'on_dashboard')) {
    db.exec('ALTER TABLE lists ADD COLUMN on_dashboard INTEGER NOT NULL DEFAULT 0');
  }
  // Added in 0.2: a user's own Steam API key, encrypted (see secrets.js).
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'api_key_enc')) {
    db.exec('ALTER TABLE users ADD COLUMN api_key_enc TEXT');
  }
  return db;
}

// The owner and any ALLOWED_STEAM_IDS are always members.
export function seedMembers(db, ownerSteamId, extra = []) {
  const add = db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at, added_by) VALUES (?, ?, ?)');
  for (const id of [ownerSteamId, ...extra]) add.run(id, Date.now(), 'config');
}
