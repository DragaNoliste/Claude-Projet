/**
 * Formula engine of the follow-up workbooks.
 *
 * The SUPERVISOR sheet does not hold data: each of its cells is a formula such as
 *   =IF($D27=0,0,MIN(1,SUMIFS(SYNTHESE_DATA!$J:$J,SYNTHESE_DATA!$A:$A,$U27,SYNTHESE_DATA!$B:$B,$C27,SYNTHESE_DATA!$Y:$Y,1)/1000/$D27))
 *   =SUMIFS('440T1R16'!$M:$M,'440T1R16'!$B:$B,"?*")/1000
 * i.e. "weight of the part lines that passed this stage ÷ weight of the tank".
 * This module reads those formulas, finds the sheet and columns they use, and recalculates them from the
 * part lines. A part line in error (#REF! after a deleted column) no longer spoils the whole tank, and the
 * cause of the error is explained (which sheet, which column).
 */

/** Excel column letters ↔ numbers */
export const colNum = (l: string) => [...l.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
export const colName = (n: number) => {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

const dec = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
export type Val = string | number;
const isErr = (v: Val | undefined): v is string => typeof v === 'string' && /^#(REF!|VALUE!|DIV\/0!|N\/A|NAME\?|NUM!|NULL!)/.test(v);

/** Moves the relative references of a formula (shared formulas are stored once, for the first cell). */
export function shiftFormula(f: string, dr: number, dc: number) {
  if (!dr && !dc) return f;
  return f
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) =>
      i % 2
        ? part
        : // a reference may follow a sheet name ('Sheet'!C10); an unquoted sheet name (T1!…) is not a reference
          part.replace(/(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_!])/g, (_, ca: string, c: string, ra: string, r: string) => {
            const col = ca ? c : colName(colNum(c) + dc);
            const row = ra ? r : String(+r + dr);
            return `${ca}${col}${ra}${row}`;
          }),
    )
    .join('');
}

/** A worksheet: values by column (fast column sums) and formulas (shared ones expanded on demand). */
export interface Sheet {
  name: string;
  maxRow: number;
  get(col: number, row: number): Val | undefined;
  text(col: number, row: number): string;
  column(col: number): Map<number, Val>;
  formula(col: number, row: number): string | undefined;
}

export function readSheet(name: string, xml: string, shared: string[]): Sheet {
  const cols = new Map<number, Map<number, Val>>();
  const formulas = new Map<string, string>();
  const masters = new Map<string, { f: string; col: number; row: number }>();
  const followers = new Map<string, string>(); // ref → shared index
  let maxRow = 0;
  for (const c of xml.matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const body = c[4] ?? '';
    const col = colNum(c[1]);
    const row = +c[2];
    const t = /\bt="(\w+)"/.exec(c[3])?.[1];
    const fm = /<f([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
    if (fm) {
      const si = /\bsi="(\d+)"/.exec(fm[1])?.[1];
      const text = fm[2] !== undefined ? dec(fm[2]) : '';
      if (si !== undefined && /t="shared"/.test(fm[1])) {
        if (text) masters.set(si, { f: text, col, row });
        else followers.set(c[1] + c[2], si);
      }
      if (text) formulas.set(c[1] + c[2], text);
    }
    const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
    let val: Val | undefined;
    if (t === 'inlineStr') val = dec([...body.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join(''));
    else if (v === undefined) continue;
    else if (t === 's') val = shared[+v] ?? '';
    else if (t === 'str' || t === 'e') val = dec(v);
    else if (t === 'b') val = +v;
    else val = Number.isFinite(+v) ? +v : dec(v);
    if (val === '') continue;
    let m = cols.get(col);
    if (!m) cols.set(col, (m = new Map()));
    m.set(row, val);
    maxRow = Math.max(maxRow, row);
  }
  const empty = new Map<number, Val>();
  return {
    name,
    maxRow,
    get: (col, row) => cols.get(col)?.get(row),
    text: (col, row) => {
      const v = cols.get(col)?.get(row);
      return v === undefined ? '' : String(v).trim();
    },
    column: (col) => cols.get(col) ?? empty,
    formula: (col, row) => {
      const ref = colName(col) + row;
      const own = formulas.get(ref);
      if (own) return own;
      const si = followers.get(ref);
      const m = si !== undefined ? masters.get(si) : undefined;
      return m ? shiftFormula(m.f, row - m.row, col - m.col) : undefined;
    },
  };
}

// ------------------------------------------------------------------ SUMIFS
interface RangeRef {
  sheet: string | null;
  col: number;
}
type Criterion = { kind: 'cell'; col: number; row: number } | { kind: 'lit'; value: string | number };
export interface Sumifs {
  sum: RangeRef;
  criteria: { range: RangeRef; crit: Criterion }[];
}

/** Arguments of the first SUMIFS(...) of a formula, split at the top-level commas. */
function sumifsArgs(f: string): string[] | null {
  const i = f.toUpperCase().indexOf('SUMIFS(');
  if (i < 0) return null;
  const args: string[] = [];
  let depth = 0;
  let cur = '';
  let q: string | null = null;
  for (let k = i + 7; k < f.length; k++) {
    const ch = f[k];
    if (q) {
      cur += ch;
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      if (!depth) {
        args.push(cur.trim());
        return args;
      }
      depth--;
      cur += ch;
    } else if (ch === ',' && !depth) {
      args.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  return null;
}

const RANGE = /^(?:'((?:[^']|'')+)'|([^'!:]+))!\$?([A-Z]{1,3})(?:\$?\d+)?:\$?([A-Z]{1,3})(?:\$?\d+)?$/;
function parseRange(a: string): RangeRef | null {
  const m = RANGE.exec(a);
  if (m) return { sheet: (m[1] ?? m[2]).replace(/''/g, "'"), col: colNum(m[3]) };
  const local = /^\$?([A-Z]{1,3})(?:\$?\d+)?:\$?([A-Z]{1,3})(?:\$?\d+)?$/.exec(a);
  return local ? { sheet: null, col: colNum(local[1]) } : null;
}

/** Reads SUMIFS(sum_range, criteria_range1, criteria1, …) from a formula. */
export function parseSumifs(f: string | undefined): Sumifs | null {
  if (!f) return null;
  const args = sumifsArgs(f);
  if (!args || args.length < 3 || args.length % 2 === 0) return null;
  const sum = parseRange(args[0]);
  if (!sum) return null;
  const criteria: Sumifs['criteria'] = [];
  for (let k = 1; k < args.length; k += 2) {
    const range = parseRange(args[k]);
    if (!range) return null;
    const a = args[k + 1];
    const cell = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(a);
    const crit: Criterion = cell
      ? { kind: 'cell', col: colNum(cell[1]), row: +cell[2] }
      : /^".*"$/.test(a)
        ? { kind: 'lit', value: a.slice(1, -1).replace(/""/g, '"') }
        : Number.isFinite(+a)
          ? { kind: 'lit', value: +a }
          : { kind: 'lit', value: a };
    criteria.push({ range, crit });
  }
  return { sum, criteria };
}

/** Excel criterion → test of one cell value. */
function matcher(c: string | number): (v: Val | undefined) => boolean {
  if (typeof c === 'number') return (v) => v === c || (typeof v === 'string' && v.trim() !== '' && +v === c);
  const op = /^(<>|>=|<=|=|>|<)(.*)$/.exec(c);
  if (op) {
    const [, o, rest] = op;
    if (o === '<>' && rest === '') return (v) => v !== undefined && v !== '';
    if (o === '=' && rest === '') return (v) => v === undefined || v === '';
    const n = +rest;
    if (rest !== '' && Number.isFinite(n))
      return (v) => {
        if (typeof v !== 'number') return o === '<>';
        return o === '>' ? v > n : o === '<' ? v < n : o === '>=' ? v >= n : o === '<=' ? v <= n : o === '=' ? v === n : v !== n;
      };
    const eq = matcher(rest);
    return o === '<>' ? (v) => !eq(v) : eq;
  }
  if (/[?*]/.test(c)) {
    const re = new RegExp(
      '^' +
        c
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/~\*/g, '\u0001')
          .replace(/\?/g, '.')
          .replace(/\*/g, '.*')
          .replace(/\u0001/g, '\\*') +
        '$',
      'is',
    );
    // wildcards only match text (Excel)
    return (v) => typeof v === 'string' && re.test(v);
  }
  const low = c.trim().toLowerCase();
  return (v) => v !== undefined && String(v).trim().toLowerCase() === low;
}

export interface SumResult {
  /** sum of the numbers of the matching lines (lines in error left out) */
  sum: number;
  /** matching lines */
  rows: number[];
  /** matching lines whose value is an Excel error */
  errors: number[];
}

/** Recalculates a SUMIFS on the given sheets. `host` = sheet holding the formula (for criteria like $C27). */
export function evalSumifs(s: Sumifs, host: Sheet, sheets: (name: string | null) => Sheet | null): SumResult | null {
  const src = sheets(s.sum.sheet);
  if (!src) return null;
  const tests = s.criteria.map(({ range, crit }) => {
    const sh = sheets(range.sheet);
    const value = crit.kind === 'cell' ? (host.get(crit.col, crit.row) ?? '') : crit.value;
    return { col: sh ? sh.column(range.col) : new Map<number, Val>(), ok: matcher(typeof value === 'number' ? value : String(value)) };
  });
  const sumCol = src.column(s.sum.col);
  const rows: number[] = [];
  const errors: number[] = [];
  let sum = 0;
  // candidate lines: those of the first criterion column (all criteria must match)
  const first = tests[0]?.col ?? sumCol;
  for (const r of first.keys()) {
    if (!tests.every((t) => t.ok(t.col.get(r)))) continue;
    const v = sumCol.get(r);
    rows.push(r);
    if (isErr(v)) errors.push(r);
    else if (typeof v === 'number') sum += v;
  }
  return { sum, rows, errors };
}

export { isErr };
