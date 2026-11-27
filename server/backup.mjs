/**
 * Automatic backups of the database (phase 3): one copy per day in Sauvegardes/auto/, the last 14 kept.
 * The copy is made by SQLite itself (VACUUM INTO: consistent even while the application is used), during the
 * night (1 h – 5 h) or as soon as the last copy is more than 36 hours old.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';
import { db } from './database.mjs';

export const BACKUP_DIR = path.resolve(ROOT, process.env.BACKUP_DIR || 'Sauvegardes/auto');
const KEEP = 14;
const name = (d) => `annotator-${d.toISOString().slice(0, 10)}.db`;

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => /^annotator-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return { file: f, size: st.size, at: st.mtimeMs };
    })
    .sort((a, b) => b.at - a.at);
}

/** Makes today's copy (if missing) and removes the oldest ones. Returns the file made, or null. */
export function backupNow(force = false) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, name(new Date()));
  if (fs.existsSync(file) && !force) return null;
  const tmp = file + '.tmp';
  if (fs.existsSync(tmp)) fs.rmSync(tmp);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.renameSync(tmp, file);
  for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(BACKUP_DIR, old.file), { force: true });
  return file;
}

/** Checks every hour whether a copy is due. */
export function scheduleBackups() {
  if (process.env.NO_AUTO_BACKUP) return;
  const check = () => {
    try {
      const last = listBackups()[0];
      const h = new Date().getHours();
      const due = !last || (h >= 1 && h < 5 && new Date(last.at).toDateString() !== new Date().toDateString()) || Date.now() - last.at > 36 * 3600 * 1000;
      if (due) {
        const f = backupNow();
        if (f) console.log(`${new Date().toISOString()} Sauvegarde automatique : ${path.relative(ROOT, f)}`);
      }
    } catch (e) {
      console.error('Sauvegarde automatique impossible :', e);
    }
  };
  setTimeout(check, 60 * 1000); // not during the start-up
  setInterval(check, 60 * 60 * 1000).unref();
}
