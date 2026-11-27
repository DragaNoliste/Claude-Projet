// FROZEN COPY of src/features/progress/parse.ts at v2.6.0 — reference for the non-regression tests. Do not edit.
/**
 * Reads the weekly "Suivi d'avancement" workbooks (PAP, PAT, SMP …, .xlsm).
 * Only the SUPERVISOR sheet is read: one line per tank with the share of its weight done at each
 * workshop stage, the delivered share and the status. Excel errors (#REF!) are reported, never shown as numbers.
 */
import type JSZip from 'jszip';

export const STAGES = [
  { key: 'cutting', src: /^CUTTING/, label: 'Débitage' },
  { key: 'bevelling', src: /^BEVEL/, label: 'Chanfreinage' },
  { key: 'bending', src: /^BENDING|^ROLLING/, label: 'Roulage' },
  { key: 'assembly', src: /^ASSEMBL/, label: 'Assemblage' },
  { key: 'welding', src: /^WELD/, label: 'Soudage' },
  { key: 'ndt', src: /^NDT|^CND/, label: 'CND' },
  { key: 'painting', src: /^PAINT/, label: 'Peinture' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];

export type TankStatus = 'TERMINÉ' | 'EN LIVRAISON' | 'EN FABRICATION' | 'NON DÉMARRÉ';
export const STATUS_ORDER: TankStatus[] = ['TERMINÉ', 'EN LIVRAISON', 'EN FABRICATION', 'NON DÉMARRÉ'];

export interface Tank {
  name: string;
  code: string;
  /** equipment family, e.g. "Weak Acid Clarifier" */
  group: string;
  weight: number;
  /** share 0..1, null = error in the file or stage not followed for this tank */
  stages: Record<StageKey, number | null>;
  delivered: number;
  deliveredT: number;
  lastWeekDelivered: number | null;
  status: TankStatus;
  plannedStart: string | null;
  /** how a value was obtained when it is not the plain cell of the file */
  source?: Partial<Record<StageKey | 'delivered', StageSource>>;
  /** progress per part of the tank (Virole, Fond, Toit, Accessoires) */
  sections?: Section[];
  /** welding in linear metres (WELDING sheets) */
  weld?: { total: number; done: number };
  /** part lines read for this tank */
  lines?: number;
  /** part lines with a problem: weight missing, done > weight, Excel error */
  lineIssues?: { zero: number; over: number; errors: number };
  /** sheet of the part lines */
  sheet?: string;
}
/** recalc = recalculated from the part lines; weld = WELDING sheet (metres of weld); deduced = at least the next stage (a part checked by NDT is welded) */
export type StageSource = 'recalc' | 'weld' | 'deduced';
export interface Section {
  name: string;
  weight: number;
  stages: Record<StageKey, number | null>;
  delivered: number | null;
}
export interface FileIssue {
  tank: string;
  column: string;
  problem: string;
}
/** What the reader found in the file and what it did about it. */
export interface Diagnostic {
  level: 'fixed' | 'warning' | 'info';
  title: string;
  detail: string;
  tanks: string[];
}
export interface ProgressSnapshot {
  /** PAP, PAT, SMP … */
  code: string;
  subtitle: string;
  week: string; // 2026-W48
  reportDate: string; // yyyy-mm-dd
  file: string;
  importedAt: number;
  importedBy: string;
  weight: number;
  deliveredT: number;
  tanks: Tank[];
  issues: FileIssue[];
  /** version of the reader (2 = formulas recalculated from the part lines) */
  engine?: number;
  diagnostics?: Diagnostic[];
  /** part lines read in the whole file */
  lines?: number;
}

// ------------------------------------------------------------------ helpers
export const dec = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
export const serialToISO = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000).toISOString().slice(0, 10);
export function isoWeekOf(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear();
  const first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d.getTime() - first.getTime()) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return { year: y, week: w };
}
export const weekLabel = (w: string) => `Semaine ${+w.split('-W')[1]} · ${w.split('-')[0]}`;
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

export function computeStatus(t: Pick<Tank, 'stages' | 'delivered'>): TankStatus {
  if (t.delivered >= 0.995) return 'TERMINÉ';
  if (t.delivered > 0) return 'EN LIVRAISON';
  if (Object.values(t.stages).some((v) => (v ?? 0) > 0)) return 'EN FABRICATION';
  return 'NON DÉMARRÉ';
}

/** Cells of a worksheet XML: "B27" → value (string | number); Excel errors are kept as text ("#REF!"). */
export function sheetCells(xml: string, shared: string[]) {
  const cells = new Map<string, string | number>();
  let maxRow = 0;
  for (const c of xml.matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const body = c[4] ?? '';
    const t = /\bt="(\w+)"/.exec(c[3])?.[1];
    const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
    let val: string | number | undefined;
    if (t === 'inlineStr') val = dec(/<t[^>]*>([^<]*)<\/t>/.exec(body)?.[1] ?? '');
    else if (v === undefined) continue;
    else if (t === 's') val = shared[+v] ?? '';
    else if (t === 'str' || t === 'e') val = dec(v);
    else if (t === 'b') val = +v;
    else val = Number.isFinite(+v) ? +v : dec(v);
    if (val === '') continue;
    cells.set(c[1] + c[2], val);
    maxRow = Math.max(maxRow, +c[2]);
  }
  const at = (col: number, r: number) => {
    let s = '';
    for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return cells.get(s + r);
  };
  const txt = (col: number, r: number) => {
    const v = at(col, r);
    return v === undefined ? '' : String(v).trim();
  };
  return { at, txt, maxRow };
}

/** Shared strings of a workbook. */
export async function sharedStrings(zip: JSZip) {
  const ssXml = (await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '';
  return [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => dec([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join('')));
}

/** Worksheets of a workbook: name, file inside the zip, uncompressed size. */
export async function workbookSheets(zip: JSZip) {
  const wb = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  return [...wb.matchAll(/<sheet\b[^>]*?name="([^"]+)"[^>]*?r:id="([^"]+)"/g)].flatMap((m) => {
    const target = new RegExp(`Id="${m[2]}"[^>]*?Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*?Id="${m[2]}"`).exec(rels)?.[1];
    if (!target) return [];
    const path = 'xl/' + target.replace(/^\/?xl\//, '');
    const f = zip.file(path) as (JSZip.JSZipObject & { _data?: { uncompressedSize?: number } }) | null;
    return f ? [{ name: dec(m[1]), path, size: f._data?.uncompressedSize ?? 0 }] : [];
  });
}

/** Share of the weight done at a stage (weighted by tank weight; tanks where the stage is not followed are left out). */
export function weightedStage(tanks: Tank[], key: StageKey | 'delivered') {
  let w = 0;
  let done = 0;
  const total = tanks.reduce((s, t) => s + t.weight, 0);
  for (const t of tanks) {
    const v = key === 'delivered' ? t.delivered : t.stages[key];
    if (v === null) continue;
    w += t.weight;
    done += t.weight * v;
  }
  // Not meaningful when the stage is unknown for most of the weight (e.g. a column in error in the file).
  return w && w >= total * 0.5 ? done / w : null;
}
