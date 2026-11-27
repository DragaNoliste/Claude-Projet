/**
 * Reads one weekly follow-up workbook (Suivi d'avancement …W48.xlsm).
 *
 * 1. The SUPERVISOR sheet gives the list of tanks (name, code, planned start…).
 * 2. Its formulas are read and recalculated from the part lines they point to (SYNTHESE_DATA for PAP,
 *    one sheet per tank for PAT / SMP): weight, each workshop stage, delivered.
 *    → a part line in error (#REF!) is left out instead of spoiling the whole tank, and its cause is explained.
 * 3. Welding missing in the part lines (column deleted) is taken from the WELDING sheets (metres of weld),
 *    otherwise deduced from the next stages (a part checked by NDT is welded).
 * 4. Progress per part of the tank (Virole, Fond, Toit, Accessoires), part-line checks, status recalculated.
 */
import JSZip from 'jszip';
import { colName, evalSumifs, isErr, parseSumifs, readSheet, type Sheet, type SumResult } from './engine.ts';
import {
  computeStatus,
  isoWeekOf,
  norm,
  serialToISO,
  sharedStrings,
  STAGES,
  workbookSheets,
  type Diagnostic,
  type FileIssue,
  type ProgressSnapshot,
  type Section,
  type StageKey,
  type StageSource,
  type Tank,
} from './parse.ts';
import { sectionWelding } from '../../core/progress.ts';

/** Sheets bigger than this are not read (some hold a million empty formula rows). */
const MAX_SHEET = 40 * 1024 * 1024;
type Key = StageKey | 'delivered';
const KEYS: Key[] = [...STAGES.map((s) => s.key), 'delivered'];
const LABEL: Record<Key, string> = { ...Object.fromEntries(STAGES.map((s) => [s.key, s.label])), delivered: 'Livré' } as Record<Key, string>;
const nf = (n: number) => n.toLocaleString('fr-FR');

/** Part of the tank from "Position Description" — same rule as the "Partie" column of SYNTHESE_DATA. */
export function sectionOf(d: string) {
  const t = d.trim().toUpperCase();
  if (!t) return 'Accessoires';
  if (/^(VIROLE|FOND|TOIT|ACCESSOIRES)$/.test(t)) return t[0] + t.slice(1).toLowerCase();
  if (t === 'SHELL') return 'Virole';
  if (t === 'BOTTOM') return 'Fond';
  if (!/NOZZ/.test(t) && (t.startsWith('ROOF') || t === 'TOIT')) return 'Toit';
  return 'Accessoires';
}

export async function readProgressWorkbook(file: File, importedBy: string): Promise<ProgressSnapshot> {
  const zip = await JSZip.loadAsync(file);
  const list = await workbookSheets(zip);
  const shared = await sharedStrings(zip);
  const cache = new Map<string, Sheet | null>();
  const load = async (name: string): Promise<Sheet | null> => {
    const key = name.trim().toUpperCase();
    if (cache.has(key)) return cache.get(key)!;
    const s = list.find((x) => x.name.trim().toUpperCase() === key);
    const sheet = s && s.size <= MAX_SHEET ? readSheet(s.name, (await zip.file(s.path)?.async('string')) ?? '', shared) : null;
    cache.set(key, sheet);
    return sheet;
  };

  const supInfo = list.find((s) => /SUPERVISOR/i.test(s.name));
  const sup = supInfo ? await load(supInfo.name) : null;
  const fromName = /(PAP|PAT|SMP)/i.exec(file.name)?.[1];
  let code = (fromName ?? file.name.replace(/\.\w+$/, '')).trim().toUpperCase();
  let subtitle = '';
  let reportDate = '';
  const issues: FileIssue[] = [];
  let tanks: Tank[] = [];
  // diagnostics material
  const brokenLinks = new Map<string, { key: Key; sheets: Set<string>; lines: number; tanks: Set<string>; header: string }>();
  const statusErr: string[] = [];
  const mismatch: { tank: string; key: Key }[] = [];
  let totalLines = 0;

  if (!sup) {
    // Older files (before the SUPERVISOR sheet): the tank sheets are read directly, with the same rules.
    const r = await readTankSheets(list, load);
    if (!r.tanks.length) throw new Error('ni feuille SUPERVISOR ni feuille de réservoir lisible — ce n’est pas un fichier de suivi d’avancement');
    tanks = r.tanks;
    totalLines = r.lines;
    for (const [k, b] of r.broken) brokenLinks.set(k, b);
    reportDate = await savedDate(zip);
  } else {
    const txt = sup.text;
    const at = sup.get;

    // ---------------------------------------------------------------- title, date
    const title = txt(2, 1);
    const tm = /SUPERVISOR VIEW\s*[—–-]\s*([^·•]+?)\s*(?:[·•]\s*(.+))?$/i.exec(title);
    if (tm?.[1]) code = tm[1].trim().toUpperCase();
    subtitle = (tm?.[2] ?? '').trim();
    for (let r = 1; r <= 12 && !reportDate; r++)
      if (/^REPORT DATE/.test(norm(txt(2, r)))) {
        const v = at(2, r + 1);
        if (typeof v === 'number') reportDate = serialToISO(v);
      }

    // ---------------------------------------------------------------- "ALL TANKS" table
    let hRow = -1;
    const header = new Map<string, number>();
    for (let r = 1; r <= sup.maxRow && hRow < 0; r++) {
      const row = Array.from({ length: 30 }, (_, i) => norm(txt(i + 1, r)));
      if (row[1] === 'TANK' && row.some((t) => /^CUTTING/.test(t))) {
        hRow = r;
        row.forEach((t, i) => t && header.set(t, i + 1));
      }
    }
    if (hRow < 0) throw new Error('tableau « ALL TANKS » introuvable dans la feuille SUPERVISOR');
    const colOf = (re: RegExp) => [...header.entries()].find(([t]) => re.test(t))?.[1] ?? 0;
    const C = {
      name: 2,
      code: colOf(/^CODE/),
      weight: colOf(/^WEIGHT/),
      delivered: colOf(/^DELIVERED %/),
      deliveredT: colOf(/^DELIVERED \(T\)/),
      last: colOf(/^LAST WEEK DELIVERED/),
      status: colOf(/^STATUS/),
      planned: colOf(/^PLANNED START/),
      project: colOf(/^PROJECT/),
    };
    const keyCol: Record<Key, number> = { ...Object.fromEntries(STAGES.map((s) => [s.key, colOf(s.src)])), delivered: C.delivered } as Record<Key, number>;

    // ---------------------------------------------------------------- tanks
    const sheetFor = async (n: string | null) => (n === null ? sup : load(n));
    const resolve = async (f: string | undefined) => {
      const s = parseSumifs(f);
      if (!s) return null;
      const names = [s.sum.sheet, ...s.criteria.map((c) => c.range.sheet)];
      const loaded = new Map<string | null, Sheet | null>();
      for (const n of names) if (!loaded.has(n)) loaded.set(n, await sheetFor(n));
      return { s, src: loaded.get(s.sum.sheet) ?? null, get: (n: string | null) => loaded.get(n) ?? null };
    };

    for (let r = hRow + 1; r <= sup.maxRow; r++) {
      const name = txt(C.name, r);
      if (!name) break;
      const tankCode = (txt(C.code, r) || name.split(/\s+/).pop()!).trim();
      const cached = (col: number): number | string | null => {
        if (!col) return null;
        const v = at(col, r);
        return typeof v === 'number' ? v : typeof v === 'string' && v.startsWith('#') ? v : v === undefined ? null : Number.isFinite(+v) ? +v : null;
      };

      // weight and its part lines
      const wf = await resolve(sup.formula(C.weight, r));
      let weight: number;
      let lines: SumResult | null = null;
      let src: Sheet | null = null;
      if (wf?.src) {
        lines = evalSumifs(wf.s, sup, wf.get);
        src = wf.src;
        weight = lines ? lines.sum / 1000 : 0;
      } else {
        const v = cached(C.weight);
        weight = typeof v === 'number' ? v : 0;
      }
      const weightCol = wf?.s.sum.col ?? 0;

      const values = {} as Record<Key, number | null>;
      const source: Partial<Record<Key, StageSource>> = {};
      const stageCol: Partial<Record<Key, number>> = {};
      let errorLines = 0;
      for (const k of KEYS) {
        const col = keyCol[k];
        const v = cached(col);
        const f = col ? await resolve(sup.formula(col, r)) : null;
        const res = f?.src ? evalSumifs(f.s, sup, f.get) : null;
        if (!res || !f?.src) {
          if (typeof v === 'string') issues.push({ tank: tankCode, column: LABEL[k], problem: `erreur Excel ${v}` });
          values[k] = typeof v === 'number' ? v : null;
          continue;
        }
        stageCol[k] = f.s.sum.col;
        if (res.errors.length) {
          errorLines = Math.max(errorLines, res.errors.length);
          // why: the formula of the first line in error, e.g. ='WEAK CLARIFIER OVERFLOW'!#REF! = deleted column
          const ef = f.src.formula(f.s.sum.col, res.errors[0]) ?? '';
          const linked = [...ef.matchAll(/'((?:[^']|'')+)'!#REF!|([A-Za-z0-9_.]+)!#REF!/g)].map((m) => (m[1] ?? m[2]).replace(/''/g, "'").trim());
          const b = brokenLinks.get(k) ?? { key: k, sheets: new Set<string>(), lines: 0, tanks: new Set<string>(), header: f.src.text(f.s.sum.col, 1) || colName(f.s.sum.col) };
          linked.forEach((x) => b.sheets.add(x));
          b.lines += res.errors.length;
          b.tanks.add(tankCode);
          brokenLinks.set(k, b);
        }
        const okRows = res.rows.length - res.errors.length;
        if (!okRows) {
          values[k] = null;
          continue;
        }
        // weight of the lines not in error (all lines when none is)
        let base = weight * 1000;
        if (res.errors.length && wf?.src) {
          const err = new Set(res.errors);
          const wc = wf.src.column(weightCol);
          base = res.rows.reduce((t, x) => t + (err.has(x) ? 0 : Number(wc.get(x)) || 0), 0);
        }
        values[k] = base > 0 ? Math.min(1, res.sum / base) : 0;
        source[k] = 'recalc';
        if (typeof v === 'number' && Math.abs(v - values[k]!) > 0.005) mismatch.push({ tank: tankCode, key: k });
      }

      // part lines: sections and checks
      let sections: Section[] | undefined;
      let lineIssues: Tank['lineIssues'];
      if (lines && src && weightCol) {
        const partCol = findCol(src, /^PARTIE$/) || findCol(src, /^POSITION/);
        const repCol = findCol(src, /^POS\s*MARK|^REPERE$/);
        const wc = src.column(weightCol);
        const by = new Map<string, { w: number; done: Partial<Record<Key, number>>; tracked: Partial<Record<Key, boolean>> }>();
        let zero = 0;
        let over = 0;
        // real part lines: with a weight or a repère (the sheets hold pre-filled empty template lines)
        const real = lines.rows.filter((row) => (Number(wc.get(row)) || 0) > 0 || (repCol && src.text(repCol, row)));
        lines = { ...lines, rows: real };
        totalLines += real.length;
        for (const row of real) {
          const w = wc.get(row);
          const kg = typeof w === 'number' ? w : 0;
          if (kg <= 0) zero++;
          const name = partCol ? sectionOf(src.text(partCol, row)) : 'Ensemble';
          const g = by.get(name) ?? { w: 0, done: {}, tracked: {} };
          g.w += kg;
          let isOver = false;
          for (const k of KEYS) {
            const c = stageCol[k];
            if (!c) continue;
            const v = src.get(c, row);
            if (typeof v === 'number') {
              g.done[k] = (g.done[k] ?? 0) + v;
              g.tracked[k] = true;
              if (kg > 0 && v > kg * 1.001) isOver = true;
            }
          }
          if (isOver) over++;
          by.set(name, g);
        }
        lineIssues = { zero, over, errors: errorLines };
        const order = ['Virole', 'Fond', 'Toit', 'Accessoires', 'Ensemble'];
        sections = [...by.entries()]
          .filter(([, g]) => g.w > 0)
          .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
          .map(([n, g]) => {
            const val = (k: Key) => (g.tracked[k] && values[k] !== null ? Math.min(1, (g.done[k] ?? 0) / g.w) : null);
            return { name: n, weight: g.w / 1000, stages: Object.fromEntries(STAGES.map((s) => [s.key, val(s.key)])) as Record<StageKey, number | null>, delivered: val('delivered') };
          });
      }

      const stages = Object.fromEntries(STAGES.map((s) => [s.key, values[s.key]])) as Record<StageKey, number | null>;
      const delivered = values.delivered ?? 0;
      const rawStatus = txt(C.status, r);
      const t: Tank = {
        name,
        code: tankCode,
        group: txt(C.project, r) || name.replace(new RegExp(`\\s*${tankCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`), '').trim() || name,
        weight,
        stages,
        delivered,
        deliveredT: delivered * weight,
        lastWeekDelivered: C.last && typeof at(C.last, r) === 'number' ? (at(C.last, r) as number) : null,
        status: 'NON DÉMARRÉ',
        plannedStart: typeof at(C.planned, r) === 'number' ? serialToISO(at(C.planned, r) as number) : null,
        source,
        sections,
        lines: lines?.rows.length,
        lineIssues,
        sheet: src?.name,
      };
      if (isErr(rawStatus)) statusErr.push(tankCode);
      tanks.push(t);
    }
    if (!tanks.length) throw new Error('aucun réservoir dans le tableau SUPERVISOR');
  }

  // ---------------------------------------------------------------- week
  if (!reportDate) reportDate = new Date().toISOString().slice(0, 10);
  // "W48" in the file name wins (the report date may fall on the weekend before), unless it is a project week ("W2")
  const wName = /W(\d{1,2})(?!\d)/i.exec(file.name)?.[1];
  const iw = isoWeekOf(reportDate);
  const weekNo = wName && Math.abs(+wName - iw.week) <= 2 ? +wName : iw.week;
  const week = `${iw.year}-W${String(weekNo).padStart(2, '0')}`;

  // ---------------------------------------------------------------- welding: WELDING sheets, else deduced
  const { weld, notes: weldNotes } = await readWeld(
    list,
    load,
    tanks.map((t) => t.code),
  );
  const fromWeld: string[] = [];
  const deduced: string[] = [];
  for (const t of tanks) {
    const w = weld.get(t.code);
    if (w && w.total > 0) t.weld = { total: w.total / 1000, done: w.done / 1000 };
    const later = Math.max(t.stages.ndt ?? 0, t.stages.painting ?? 0, t.delivered);
    const cur = t.stages.welding;
    if ((cur === null || cur === 0) && t.weld && t.weld.done > 0) {
      // a seam cannot be welded before its parts are assembled
      t.stages.welding = Math.min(1, t.weld.done / t.weld.total, t.stages.assembly ?? 1);
      t.source = { ...t.source, welding: 'weld' };
      fromWeld.push(t.code);
    } else if ((cur === null || (cur === 0 && later > 0.001)) && later > 0) {
      t.stages.welding = Math.min(1, later);
      t.source = { ...t.source, welding: 'deduced' };
      deduced.push(t.code);
    }
    // the parts of the tank follow the same rule (the metres of the WELDING sheets are not split by part)
    if (t.source?.welding === 'weld' || t.source?.welding === 'deduced') t.sections = t.sections?.map((s) => ({ ...s, stages: { ...s.stages, welding: sectionWelding(s, t.source!.welding!) } }));
    // another stage at 0 while a later one is done = stage not followed for this tank (not a delay)
    STAGES.forEach((s, i) => {
      if (s.key === 'welding') return;
      if (t.stages[s.key] === 0 && STAGES.slice(i + 1).some((n) => (t.stages[n.key] ?? 0) > 0.05)) t.stages[s.key] = null;
    });
    t.status = computeStatus(t);
  }

  // ---------------------------------------------------------------- diagnostics
  const diagnostics: Diagnostic[] = [];
  for (const b of brokenLinks.values()) {
    const sheets = [...b.sheets];
    const fixed =
      b.key === 'welding'
        ? ` Soudage repris des feuilles WELDING (mètres de soudure) pour ${fromWeld.length} réservoir(s), déduit des étapes suivantes (CND, peinture, livraison) pour ${deduced.length}.`
        : ' Ces lignes sont ignorées ; le pourcentage est calculé sur les autres lignes.';
    diagnostics.push({
      level: 'fixed',
      title: `${LABEL[b.key]} : ${nf(b.lines)} ligne(s) en erreur #REF!`,
      detail: `La colonne « ${b.header} » ${sheets.length ? `pointe vers une colonne supprimée ${sheets.length > 1 ? 'des feuilles' : 'de la feuille'} ${sheets.map((x) => `« ${x} »`).join(', ')}` : 'contient des erreurs Excel'}.${fixed} À corriger dans le fichier : rétablir le lien de la colonne.`,
      tanks: [...b.tanks],
    });
  }
  if (!brokenLinks.has('welding') && (fromWeld.length || deduced.length))
    diagnostics.push({
      level: 'info',
      title: 'Soudage complété',
      detail: `Soudage absent ou à 0 dans les lignes de pièces alors que la suite avance : repris des feuilles WELDING pour ${fromWeld.length} réservoir(s), déduit du CND / de la peinture / de la livraison pour ${deduced.length}.`,
      tanks: [...fromWeld, ...deduced],
    });
  // logic check: metres welded far ahead of the assembled weight = block of the WELDING sheet probably on the wrong tank
  const weldAhead = tanks.filter((t) => t.weld && t.weld.total > 0 && t.stages.assembly !== null && t.weld.done / t.weld.total > (t.stages.assembly ?? 0) + 0.15);
  if (weldAhead.length)
    diagnostics.push({
      level: 'warning',
      title: `Soudure en avance sur l’assemblage (${weldAhead.length})`,
      detail: `Les mètres soudés de la feuille WELDING dépassent nettement le poids assemblé (ex. ${weldAhead[0].code} : ${Math.round((weldAhead[0].weld!.done / weldAhead[0].weld!.total) * 100)} % soudé pour ${Math.round((weldAhead[0].stages.assembly ?? 0) * 100)} % assemblé). Vérifier que chaque bloc de la feuille WELDING porte le bon réservoir.`,
      tanks: weldAhead.map((t) => t.code),
    });
  for (const [sheet, n] of weldNotes)
    diagnostics.push({
      level: 'fixed',
      title: `Feuille « ${sheet.trim()} » : total soudé incomplet`,
      detail: `Pour chaque réservoir, le sous-total soudé (colonne ${n.col}) s’arrête ${n.total - n.to} ligne(s) avant la fin du bloc, alors que la longueur totale compte toutes les lignes (ex. soudures de blindage) : ces soudures ne pouvaient jamais être comptées comme faites. Recalculé ligne par ligne d’après le statut de chaque soudure.`,
      tanks: [...n.tanks],
    });
  if (statusErr.length)
    diagnostics.push({
      level: 'fixed',
      title: `Statut en erreur dans SUPERVISOR (${statusErr.length})`,
      detail: 'Le statut est recalculé à partir de l’avancement et de la livraison.',
      tanks: statusErr,
    });
  if (mismatch.length)
    diagnostics.push({
      level: 'info',
      title: `${mismatch.length} valeur(s) de SUPERVISOR non à jour`,
      detail: 'La valeur enregistrée dans le fichier diffère du recalcul des lignes de pièces (fichier enregistré sans recalcul). La valeur recalculée est utilisée.',
      tanks: [...new Set(mismatch.map((m) => m.tank))],
    });
  const over = tanks.filter((t) => t.lineIssues?.over);
  if (over.length)
    diagnostics.push({
      level: 'warning',
      title: `Réalisé supérieur au poids sur ${over.reduce((s, t) => s + t.lineIssues!.over, 0)} ligne(s)`,
      detail: 'Une étape déclare plus de kg que le poids de la pièce : vérifier la saisie dans la feuille du réservoir (le total est plafonné à 100 %).',
      tanks: over.map((t) => t.code),
    });
  const zero = tanks.filter((t) => t.lineIssues?.zero);
  if (zero.length)
    diagnostics.push({
      level: 'warning',
      title: `Poids manquant sur ${zero.reduce((s, t) => s + t.lineIssues!.zero, 0)} ligne(s) de pièces`,
      detail: 'Ces pièces ne comptent pas dans l’avancement tant que leur poids n’est pas renseigné.',
      tanks: zero.map((t) => t.code),
    });
  const notRead = tanks.filter((t) => !t.sheet);
  if (notRead.length && totalLines)
    diagnostics.push({
      level: 'info',
      title: 'Valeurs reprises telles quelles',
      detail: 'Pour ces réservoirs, les lignes de pièces n’ont pas pu être relues (feuille absente ou trop volumineuse) : les valeurs de SUPERVISOR sont utilisées.',
      tanks: notRead.map((t) => t.code),
    });
  // remaining holes
  for (const t of tanks)
    for (const s of STAGES)
      if (t.stages[s.key] === null && t.source?.[s.key] === undefined && brokenLinks.get(s.key)?.tanks.has(t.code))
        issues.push({ tank: t.code, column: s.label, problem: 'erreur Excel #REF! (aucune ligne valide)' });

  return {
    code,
    subtitle,
    week,
    reportDate,
    file: file.name,
    importedAt: Date.now(),
    importedBy,
    weight: tanks.reduce((s, t) => s + t.weight, 0),
    deliveredT: tanks.reduce((s, t) => s + t.deliveredT, 0),
    tanks,
    issues,
    engine: 2,
    diagnostics,
    lines: totalLines,
  };
}

/** Column whose header (rows 1–12) matches. */
function findCol(s: Sheet, re: RegExp) {
  for (let r = 1; r <= 12; r++) for (let c = 1; c <= 40; c++) if (re.test(norm(s.text(c, r)))) return c;
  return 0;
}

/**
 * WELDING sheets ("WELDING CONSUMABLES TABULATION"): one line per weld seam with its length (Total/mm)
 * and a status (1 = welded). Blocks start with the drawing of the tank ("M74AAR06/5555-TM01").
 */
async function readWeld(list: { name: string; size: number }[], load: (n: string) => Promise<Sheet | null>, codes: string[]) {
  const out = new Map<string, { total: number; done: number }>();
  /** subtotals that stop before the end of the block (some seams counted in the total, never as welded) */
  const notes = new Map<string, { col: string; to: number; total: number; tanks: Set<string> }>();
  const known = [...new Set(codes.map((c) => c.toUpperCase()))].sort((a, b) => b.length - a.length);
  const codeIn = (s: string) => {
    const u = s.toUpperCase().replace(/\s+/g, '');
    return known.find((c) => u === c || u.endsWith('-' + c) || u.endsWith('/' + c) || u.endsWith(c));
  };
  for (const info of list.filter((s) => /WELDING/i.test(s.name) && s.size <= MAX_SHEET)) {
    const s = await load(info.name);
    if (!s) continue;
    let h = 0;
    let totalCol = 0;
    for (let r = 1; r <= 15 && !h; r++)
      for (let c = 1; c <= 30; c++)
        if (/^TOTAL\s*\/\s*MM/.test(norm(s.text(c, r)))) {
          h = r;
          totalCol = c;
        }
    if (!h) continue;
    let statusCol = 0;
    for (let r = Math.max(1, h - 2); r <= h && !statusCol; r++) for (let c = 1; c <= 30; c++) if (/^STATUT/.test(norm(s.text(c, r)))) statusCol = c;
    if (!statusCol) continue;
    let code = codeIn(info.name);
    const sumEnd = (f: string | undefined) => {
      const m = /^\+?SUM\(\$?[A-Z]+\$?(\d+):\$?[A-Z]+\$?(\d+)\)$/i.exec((f ?? '').trim());
      return m ? { from: +m[1], to: +m[2] } : null;
    };
    for (let r = h + 1; r <= s.maxRow; r++) {
      const a = s.text(1, r);
      const c = a && codeIn(a);
      if (c) {
        code = c;
        // block header: subtotals — check that they all cover the same lines
        const tot = sumEnd(s.formula(totalCol, r));
        if (tot)
          for (let k = 1; k <= 30; k++) {
            const o = k === totalCol ? null : sumEnd(s.formula(k, r));
            if (o && o.from === tot.from && o.to < tot.to) {
              const n = notes.get(info.name) ?? { col: colName(k), to: o.to - r, total: tot.to - r, tanks: new Set<string>() };
              n.tanks.add(c);
              n.col = colName(k); // the last one: the welded total
              notes.set(info.name, n);
            }
          }
        continue;
      }
      const len = s.get(totalCol, r);
      if (!code || typeof len !== 'number' || len <= 0) continue;
      const st = s.get(statusCol, r);
      const done = typeof st === 'number' ? st > 0 : /^(OK|FAIT|DONE|SOUD|OUI|YES|X|1)/i.test(String(st ?? '').trim());
      const g = out.get(code) ?? { total: 0, done: 0 };
      g.total += len;
      if (done) g.done += len;
      out.set(code, g);
    }
  }
  return { weld: out, notes };
}

/** Date the workbook was last saved (docProps/core.xml), for files without a report date. */
async function savedDate(zip: JSZip) {
  const core = (await zip.file('docProps/core.xml')?.async('string')) ?? '';
  return /<dcterms:modified[^>]*>(\d{4}-\d{2}-\d{2})/.exec(core)?.[1] ?? '';
}

type Broken = { key: Key; sheets: Set<string>; lines: number; tanks: Set<string>; header: string };
const SKIP_SHEET = /SUPERVISOR|TANK CARD|DASHBOARD|DATA_|WELDING|SYNTHESE|FABRICATION|^FEUIL/i;
const COLUMN_LABELS: [Key | 'weight', RegExp][] = [
  ['weight', /^TOTAL WEIGHT$/],
  ['delivered', /^TOTAL WEIGHT DELIVERED|^LIVR/],
  ['cutting', /^CUTTING|^DEBIT/],
  ['bevelling', /^CHANFR|^BEVEL/],
  ['bending', /^BENDING|^ROLLING|^CINTR|^ROULAGE/],
  ['assembly', /^ASSEMBL/],
  ['welding', /^WELDING|^SOUDAGE/],
  ['ndt', /^NDT|^CND/],
  ['painting', /^SANDBLAST|^PAINT|^PEINT/],
];
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());

/**
 * Tank sheets read directly (files without SUPERVISOR): header row "Total Weight | Cutting | … | Total Weight delivered",
 * one line per part with its Tag; the tank code comes from the sheet name (M18AAR01, 440T1R16) or the drawing (…/5555-TD01).
 */
async function readTankSheets(list: { name: string; size: number }[], load: (n: string) => Promise<Sheet | null>) {
  const tanks: Tank[] = [];
  const broken = new Map<Key, Broken>();
  let lines = 0;
  for (const info of list) {
    if (SKIP_SHEET.test(info.name) || info.size > MAX_SHEET) continue;
    const s = await load(info.name);
    if (!s) continue;
    let h = 0;
    const cols: Partial<Record<Key | 'weight', number>> = {};
    for (let r = 1; r <= 10 && !h; r++) {
      const row = Array.from({ length: 45 }, (_, i) => norm(s.text(i + 1, r)).replace(/\s+/g, ' '));
      if (!row.some((t) => /^TOTAL WEIGHT$/.test(t))) continue;
      h = r;
      row.forEach((t, i) => {
        const hit = COLUMN_LABELS.find(([, re]) => re.test(t));
        if (hit && !cols[hit[0]]) cols[hit[0]] = i + 1;
      });
    }
    const tagCol = findCol(s, /^TAG/);
    if (!h || !cols.weight || !tagCol) continue;
    const planCol = findCol(s, /^SHOP DRAWING/);
    const nameCol = findCol(s, /^TANK NO/) || 1;
    const repCol = findCol(s, /^POS\s*MARK/);
    const sheetCode = /^[A-Z0-9]{6,}$/.test(info.name.trim().toUpperCase()) ? info.name.trim().toUpperCase() : '';
    const groups = new Map<string, { code: string; names: Map<string, number>; rows: number[] }>();
    for (let r = h + 1; r <= s.maxRow; r++) {
      if (!s.text(tagCol, r)) continue;
      const kg = Number(s.get(cols.weight, r)) || 0;
      if (kg <= 0 && !(repCol && s.text(repCol, r))) continue;
      const code = sheetCode || /-([A-Z]{2}\d{2})\s*$/.exec(s.text(planCol, r).toUpperCase())?.[1] || /([A-Z]{2}\d{2})$/.exec(s.text(tagCol, r).toUpperCase())?.[1];
      if (!code) continue; // total or title line, not a part
      const g = groups.get(code) ?? { code, names: new Map<string, number>(), rows: [] as number[] };
      g.rows.push(r);
      const name = s.text(nameCol, r);
      if (name) g.names.set(name, (g.names.get(name) ?? 0) + 1);
      groups.set(code, g);
    }
    const stageCols = Object.fromEntries(KEYS.filter((k) => cols[k]).map((k) => [k, cols[k]!])) as Partial<Record<Key, number>>;
    for (const g of groups.values()) {
      // the most frequent name (a few copied lines may keep another tank's name)
      const group = titleCase([...g.names].sort((a, b) => b[1] - a[1])[0]?.[0] ?? info.name.trim());
      const sum = summarize(s, g.rows, cols.weight, stageCols);
      lines += g.rows.length;
      for (const [k, rows] of sum.errors) {
        const ef = s.formula(stageCols[k]!, rows[0]) ?? '';
        const b = broken.get(k) ?? { key: k, sheets: new Set<string>(), lines: 0, tanks: new Set<string>(), header: s.text(stageCols[k]!, h) };
        if (/#REF!/.test(ef)) b.sheets.add(info.name.trim());
        b.lines += rows.length;
        b.tanks.add(g.code);
        broken.set(k, b);
      }
      const weight = sum.weightKg / 1000;
      const delivered = sum.values.delivered ?? 0;
      tanks.push({
        name: `${group} ${g.code}`,
        code: g.code,
        group,
        weight,
        stages: Object.fromEntries(STAGES.map((x) => [x.key, sum.values[x.key]])) as Record<StageKey, number | null>,
        delivered,
        deliveredT: delivered * weight,
        lastWeekDelivered: null,
        status: 'NON DÉMARRÉ',
        plannedStart: null,
        source: Object.fromEntries(KEYS.filter((k) => sum.values[k] !== null).map((k) => [k, 'recalc'])) as Partial<Record<Key, StageSource>>,
        sections: sum.sections,
        lines: g.rows.length,
        lineIssues: sum.lineIssues,
        sheet: info.name.trim(),
      });
    }
  }
  return { tanks: tanks.filter((t) => t.weight > 0), lines, broken };
}

/** Weight, share done at each stage and per part of the tank, from part lines (lines in error left out). */
function summarize(s: Sheet, rows: number[], weightCol: number, stageCol: Partial<Record<Key, number>>) {
  type Acc = { w: number; done: Partial<Record<Key, number>>; base: Partial<Record<Key, number>> };
  const by = new Map<string, Acc>();
  const tot: Acc = { w: 0, done: {}, base: {} };
  const errors = new Map<Key, number[]>();
  const partCol = findCol(s, /^PARTIE$/) || findCol(s, /^POSITION/);
  let zero = 0;
  let over = 0;
  for (const r of rows) {
    const kg = Number(s.get(weightCol, r)) || 0;
    if (kg <= 0) zero++;
    const name = partCol ? sectionOf(s.text(partCol, r)) : 'Ensemble';
    const g = by.get(name) ?? { w: 0, done: {}, base: {} };
    g.w += kg;
    tot.w += kg;
    let isOver = false;
    for (const k of KEYS) {
      const c = stageCol[k];
      if (!c) continue;
      const v = s.get(c, r);
      if (isErr(v)) {
        errors.set(k, [...(errors.get(k) ?? []), r]);
        continue;
      }
      const n = typeof v === 'number' ? v : 0;
      for (const x of [g, tot]) {
        x.done[k] = (x.done[k] ?? 0) + n;
        x.base[k] = (x.base[k] ?? 0) + kg;
      }
      if (kg > 0 && n > kg * 1.001) isOver = true;
    }
    if (isOver) over++;
    by.set(name, g);
  }
  const ratio = (x: Acc, k: Key) => (stageCol[k] && (x.base[k] ?? 0) > 0 ? Math.min(1, (x.done[k] ?? 0) / x.base[k]!) : null);
  const values = Object.fromEntries(KEYS.map((k) => [k, ratio(tot, k)])) as Record<Key, number | null>;
  const order = ['Virole', 'Fond', 'Toit', 'Accessoires', 'Ensemble'];
  const sections: Section[] = [...by.entries()]
    .filter(([, g]) => g.w > 0)
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([n, g]) => ({
      name: n,
      weight: g.w / 1000,
      stages: Object.fromEntries(STAGES.map((x) => [x.key, ratio(g, x.key)])) as Record<StageKey, number | null>,
      delivered: ratio(g, 'delivered'),
    }));
  return { weightKg: tot.w, values, sections, errors, lineIssues: { zero, over, errors: Math.max(0, ...[...errors.values()].map((l) => l.length)) } };
}
