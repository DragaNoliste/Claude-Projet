/**
 * Test helpers: real data read from the database (READ-ONLY), and the weekly Excel files.
 *  CP_DB        database to read (default: data/annotator.db)
 *  CP_XLSM_DIR  folder of the weekly follow-up files (default: the Prominox "Weekly Report" folder)
 * Missing data → the tests that need it are skipped, never failed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { DailyReport, ReportSettings } from '../src/features/reports/types.ts';
import type { ProgressSnapshot } from '../src/features/progress/parse.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DB_FILE = path.resolve(ROOT, process.env.CP_DB || 'data/annotator.db');
export const XLSM_DIR = process.env.CP_XLSM_DIR || path.join(process.env.USERPROFILE ?? '', 'Desktop/Prominox/Reporting Files/Weekly Report Prominox');

export interface Space {
  id: string;
  settings: ReportSettings;
  reports: DailyReport[];
}

/** Every space with its settings and reports (sorted by date), plus the progress snapshots. */
export function loadRealData(): { spaces: Space[]; snapshots: ProgressSnapshot[] } | null {
  if (!existsSync(DB_FILE)) return null;
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    const rows = db.prepare("SELECT key, value FROM kv WHERE key LIKE 'report:%' OR key LIKE 'reportSettings:%' OR key LIKE 'progress:%'").all() as { key: string; value: string }[];
    const spaces = new Map<string, Space>();
    const snapshots: ProgressSnapshot[] = [];
    for (const r of rows) {
      const v = JSON.parse(r.value);
      if (r.key.startsWith('progress:')) snapshots.push(v);
      else if (r.key.startsWith('reportSettings:')) {
        const id = r.key.split(':')[1];
        spaces.set(id, { id, settings: v, reports: spaces.get(id)?.reports ?? [] });
      } else {
        const id = r.key.split(':')[1];
        const s = spaces.get(id) ?? { id, settings: undefined as unknown as ReportSettings, reports: [] };
        s.reports.push(v);
        spaces.set(id, s);
      }
    }
    const list = [...spaces.values()].filter((s) => s.settings && s.reports.length);
    list.forEach((s) => s.reports.sort((a, b) => a.date.localeCompare(b.date)));
    return { spaces: list, snapshots };
  } finally {
    db.close();
  }
}

/** A weekly .xlsm as a File (the reader takes what the browser gives it). */
export function xlsm(rel: string): File | null {
  const p = path.join(XLSM_DIR, rel);
  return existsSync(p) ? new File([readFileSync(p)], path.basename(p)) : null;
}

/** JSON copy without functions / undefined, for deep comparisons. */
export const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
