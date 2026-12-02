/**
 * SQLite database (Node's built-in node:sqlite, no dependency): tables and every prepared query.
 *   projects : photo projects (JSON)          kv     : reports, settings, spaces, follow-up files (JSON)
 *   blobs    : every image                     accounts / sessions : logins
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './config.mjs';

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
export const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    role TEXT NOT NULL,              -- admin | manager | user
    can_edit INTEGER NOT NULL,       -- 1 = may add / modify data, 0 = read only
    profile TEXT,                    -- data space opened at login (KHALID, NAJIB…)
    salt TEXT NOT NULL,
    hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL,
    last_login INTEGER
  );
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires INTEGER NOT NULL);

  -- v2.7 (phase 2), additive only.
  -- Links chosen by the administrator when the automatic matching cannot place an equipment text or a
  -- follow-up tank (kind = 'line' | 'excel'); tank_id NULL = "belongs to no tank". The tanks themselves are
  -- the equipment lists: they are not copied here.
  CREATE TABLE IF NOT EXISTS tank_links (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    tank_id TEXT,
    by_account TEXT,
    updated INTEGER NOT NULL,
    PRIMARY KEY (kind, key)
  );
  -- Previous versions of the imported reference data (parts lists, weekly follow-up files): saved before
  -- each overwrite, so that a re-import never loses what the reports were based on.
  CREATE TABLE IF NOT EXISTS kv_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    replaced INTEGER NOT NULL,
    by_account TEXT
  );
  CREATE INDEX IF NOT EXISTS kv_history_key ON kv_history (key, replaced);

  -- v2.8 (phase 3), additive only.
  -- Who changed what and when, with the value BEFORE the change (nothing is lost, even when two people save
  -- the same report). Successive saves of the same item by the same person within 10 minutes form one entry
  -- (first value kept), so the automatic save does not flood the history.
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    account_id TEXT,
    account_name TEXT,
    kind TEXT NOT NULL,          -- kv | project | link | restore
    key TEXT NOT NULL,
    action TEXT NOT NULL,        -- create | update | delete | restore
    before TEXT,                 -- value before the first change of the entry (NULL = did not exist)
    summary TEXT,                -- what changed, in words
    saves INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS audit_key ON audit_log (key, at);
  CREATE INDEX IF NOT EXISTS audit_at ON audit_log (at);
`);

// v2.12 (progress by part), additive only: may this account create, edit and delete parts (the administrator always may).
if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'can_parts')) db.exec('ALTER TABLE accounts ADD COLUMN can_parts INTEGER NOT NULL DEFAULT 0');

export const q = {
  projList: db.prepare('SELECT data FROM projects ORDER BY updated DESC'),
  projGet: db.prepare('SELECT data FROM projects WHERE id = ?'),
  projPut: db.prepare('INSERT INTO projects (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
  projDel: db.prepare('DELETE FROM projects WHERE id = ?'),
  kvGet: db.prepare('SELECT value FROM kv WHERE key = ?'),
  kvPrefix: db.prepare('SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key'),
  kvAll: db.prepare('SELECT key, value FROM kv ORDER BY key'),
  kvPut: db.prepare('INSERT INTO kv (key, value, updated) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated'),
  kvDel: db.prepare('DELETE FROM kv WHERE key = ?'),
  blobGet: db.prepare('SELECT type, data FROM blobs WHERE key = ?'),
  blobPut: db.prepare('INSERT INTO blobs (key, type, size, data) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET type = excluded.type, size = excluded.size, data = excluded.data'),
  blobDel: db.prepare('DELETE FROM blobs WHERE key = ?'),
  blobKeys: db.prepare('SELECT key, type, size FROM blobs ORDER BY key'),
  accCount: db.prepare('SELECT count(*) AS n FROM accounts'),
  accList: db.prepare("SELECT id, username, name, role, can_edit, can_parts, profile, active, created, last_login FROM accounts ORDER BY role = 'admin' DESC, name"),
  accById: db.prepare('SELECT * FROM accounts WHERE id = ?'),
  accByName: db.prepare('SELECT * FROM accounts WHERE username = ?'),
  accInsert: db.prepare('INSERT INTO accounts (id, username, name, role, can_edit, can_parts, profile, salt, hash, active, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)'),
  accUpdate: db.prepare('UPDATE accounts SET name = ?, role = ?, can_edit = ?, can_parts = ?, profile = ?, active = ? WHERE id = ?'),
  accPassword: db.prepare('UPDATE accounts SET salt = ?, hash = ? WHERE id = ?'),
  accLogin: db.prepare('UPDATE accounts SET last_login = ? WHERE id = ?'),
  accDelete: db.prepare('DELETE FROM accounts WHERE id = ?'),
  admins: db.prepare("SELECT count(*) AS n FROM accounts WHERE role = 'admin' AND active = 1"),
  sesGet: db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token = ? AND s.expires > ? AND a.active = 1'),
  sesPut: db.prepare('INSERT INTO sessions (token, account_id, expires) VALUES (?, ?, ?)'),
  sesDel: db.prepare('DELETE FROM sessions WHERE token = ?'),
  sesDelAccount: db.prepare('DELETE FROM sessions WHERE account_id = ?'),
  sesPurge: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
  kvRow: db.prepare('SELECT value, updated FROM kv WHERE key = ?'),
  kvPrefixVersions: db.prepare('SELECT key, value, updated FROM kv WHERE key >= ? AND key < ? ORDER BY key'),
  projRow: db.prepare('SELECT data, updated FROM projects WHERE id = ?'),
  auditLast: db.prepare('SELECT * FROM audit_log WHERE key = ? ORDER BY id DESC LIMIT 1'),
  auditInsert: db.prepare('INSERT INTO audit_log (at, last_at, account_id, account_name, kind, key, action, before, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  auditExtend: db.prepare('UPDATE audit_log SET last_at = ?, action = ?, summary = ?, saves = saves + 1 WHERE id = ?'),
  auditList: db.prepare(
    "SELECT id, at, last_at, account_id, account_name, kind, key, action, summary, saves, before IS NOT NULL AS has_before FROM audit_log WHERE (? = '' OR key LIKE ? || '%') AND (? = '' OR account_id = ?) AND at >= ? ORDER BY last_at DESC LIMIT ?",
  ),
  auditGet: db.prepare('SELECT * FROM audit_log WHERE id = ?'),
  linksAll: db.prepare('SELECT kind, key, tank_id FROM tank_links'),
  linkPut: db.prepare(
    'INSERT INTO tank_links (kind, key, tank_id, by_account, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, key) DO UPDATE SET tank_id = excluded.tank_id, by_account = excluded.by_account, updated = excluded.updated',
  ),
  linkDel: db.prepare('DELETE FROM tank_links WHERE kind = ? AND key = ?'),
  histPut: db.prepare('INSERT INTO kv_history (key, value, replaced, by_account) VALUES (?, ?, ?, ?)'),
  histList: db.prepare('SELECT id, key, replaced, by_account, length(value) AS size FROM kv_history WHERE key = ? ORDER BY replaced DESC'),
  histGet: db.prepare('SELECT key, value, replaced FROM kv_history WHERE id = ?'),
  counts: db.prepare(
    "SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM kv) AS kv, (SELECT count(*) FROM kv WHERE key LIKE 'report:%') AS reports, (SELECT count(*) FROM blobs) AS blobs, (SELECT coalesce(sum(size),0) FROM blobs) AS bytes",
  ),
};
/** Runs fn in one transaction (all or nothing). */
export const tx = (fn) => {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
};
