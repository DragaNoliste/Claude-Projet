/**
 * Import of existing "Daily Report dd-mm-yyyy.xlsx" files (site template).
 * Blocks are located by their titles, not by fixed rows, so shifted sheets still work.
 * Photos placed in cells (Excel "image in cell" / rich data) are imported too.
 */
import JSZip from 'jszip';
import type { Activity, DailyReport, ReportSettings } from './types';
import { emptyEffectif, newActivity, newReport } from './logic';
import { storeRawPhoto } from './photos';
import { matchMetier } from './logic';
/** Trade names of older templates → names used by the app. */
const METIER_ALIASES: Record<string, string> = {
  CHEFATELIER: "CHEF D'ATELIER",
  CHEFDEQUIPE: 'CONTREMAÎTRE',
  OPERATEURMACHINE: 'CONDUCTEUR DE MACHINE',
  AGENTQUALITE: 'CONTRÔLEUR QUALITÉ',
  MONTEUR: 'MONTEUR / AJUSTEUR',
  OUVRIER: 'MANŒUVRE',
};
function canonicalMetier(m: string, metiers: string[]): string {
  const p = m.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
  return METIER_ALIASES[p] ?? matchMetier(m, metiers);
}


type Cells = Map<string, string | { vm: number }>;
interface SheetData {
  name: string;
  date: string;
  cells: Cells;
  merges: { c1: number; r1: number; c2: number; r2: number }[];
  maxRow: number;
}

const dec = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colNum = (c: string) => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colStr = (n: number) => {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

export interface ImportPreview {
  /** Company logo found in the sheet header (data URL). */
  logo?: string;
  sheets: { name: string; date: string; activities: number; waiting: number; photos: number; people: number }[];
  run: (dates: string[], ownerId: string, s: ReportSettings, existing: DailyReport[]) => Promise<DailyReport[]>;
}

export async function readDailyWorkbook(file: File): Promise<ImportPreview> {
  const zip = await JSZip.loadAsync(file);
  const rd = (p: string) => zip.file(p)?.async('string') ?? Promise.resolve(undefined);
  const ss: string[] = [];
  const sx = await rd('xl/sharedStrings.xml');
  if (sx) for (const m of sx.matchAll(/<si>([\s\S]*?)<\/si>/g)) ss.push(dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('')));

  // ---- images in cells: vm (1-based) -> media path
  const meta = (await rd('xl/metadata.xml')) ?? '';
  const fut = [...(meta.match(/<futureMetadata name="XLRICHVALUE"[\s\S]*?<\/futureMetadata>/)?.[0] ?? '').matchAll(/rvb i="(\d+)"/g)].map((m) => +m[1]);
  const vmBk = [...(meta.match(/<valueMetadata[\s\S]*?<\/valueMetadata>/)?.[0] ?? '').matchAll(/<bk>\s*<rc t="\d+" v="(\d+)"/g)].map((m) => +m[1]);
  const rv = [...((await rd('xl/richData/rdrichvalue.xml')) ?? '').matchAll(/<rv [^>]*>([\s\S]*?)<\/rv>/g)].map((m) => [...m[1].matchAll(/<v[^>]*>([\s\S]*?)<\/v>/g)].map((x) => x[1]));
  const relIds = [...((await rd('xl/richData/richValueRel.xml')) ?? '').matchAll(/r:id="([^"]+)"/g)].map((m) => m[1]);
  const relT: Record<string, string> = {};
  for (const m of ((await rd('xl/richData/_rels/richValueRel.xml.rels')) ?? '').matchAll(/<Relationship [^>]*>/g)) {
    const id = m[0].match(/Id="([^"]+)"/)?.[1];
    const t = m[0].match(/Target="([^"]+)"/)?.[1];
    if (id && t) relT[id] = 'xl/' + t.replace(/^\.\.\//, '').replace(/^\/xl\//, '');
  }
  const vmToMedia = (vm: number) => {
    const rvi = fut[vmBk[vm - 1]];
    const rel = relIds[+(rv[rvi]?.[0] ?? -1)];
    return rel ? relT[rel] : undefined;
  };

  // ---- sheets named like dates
  const wb = (await rd('xl/workbook.xml')) ?? '';
  const rels = (await rd('xl/_rels/workbook.xml.rels')) ?? '';
  const sheets: SheetData[] = [];
  for (const m of wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const name = dec(m[1]);
    const dm = /^(\d{1,2})[-./](\d{1,2})[-./](\d{2}|\d{4})$/.exec(name.trim());
    if (!dm) continue;
    const target = rels.match(new RegExp(`Id="${m[2]}"[^>]*Target="([^"]+)"`))?.[1] ?? rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${m[2]}"`))?.[1];
    if (!target) continue;
    const x = await rd(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!x) continue;
    const cells: Cells = new Map();
    let maxRow = 0;
    for (const c of x.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const t = c[2].match(/ t="(\w+)"/)?.[1];
      const vm = c[2].match(/ vm="(\d+)"/)?.[1];
      const body = c[3] ?? '';
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val: string | { vm: number } = v === undefined ? '' : t === 's' ? ss[+v] ?? '' : dec(v);
      if (t === 'inlineStr') val = dec([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((y) => y[1]).join(''));
      if (vm) val = { vm: +vm };
      if (val === '' || (typeof val === 'string' && val.startsWith('#'))) continue;
      cells.set(c[1], val);
      maxRow = Math.max(maxRow, +c[1].match(/\d+/)![0]);
    }
    const merges = [...x.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map((g) => ({ c1: colNum(g[1]), r1: +g[2], c2: colNum(g[3]), r2: +g[4] }));
    sheets.push({ name, date: `${dm[3].length === 2 ? '20' + dm[3] : dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`, cells, merges, maxRow });
  }
  if (!sheets.length) throw new Error('Aucune feuille datée (ex. 24-11-2026) trouvée dans ce fichier.');

  // ---- company logo: picture anchored at the top of a dated sheet (rows 1–3)
  let logo: string | undefined;
  for (const m of wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    if (logo || !/^\d{1,2}[-./]\d{1,2}[-./](\d{2}|\d{4})$/.test(dec(m[1]).trim())) continue;
    const target = rels.match(new RegExp(`Id="${m[2]}"[^>]*Target="([^"]+)"`))?.[1];
    if (!target) continue;
    const sheetFile = (target.startsWith('/') ? target.slice(1) : `xl/${target}`).split('/').pop()!;
    const sRels = await rd(`xl/worksheets/_rels/${sheetFile}.rels`);
    const drawing = sRels?.match(/Target="\.\.\/drawings\/(drawing\d+\.xml)"/)?.[1];
    if (!drawing) continue;
    const dx = await rd(`xl/drawings/${drawing}`);
    const dRels = await rd(`xl/drawings/_rels/${drawing}.rels`);
    if (!dx || !dRels) continue;
    for (const a of dx.matchAll(/<xdr:(?:oneCellAnchor|twoCellAnchor)[\s\S]*?<\/xdr:(?:oneCellAnchor|twoCellAnchor)>/g)) {
      const row0 = +(a[0].match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/)?.[1] ?? 99);
      const embed = a[0].match(/r:embed="([^"]+)"/)?.[1];
      if (row0 > 2 || !embed) continue;
      const media = dRels.match(new RegExp(`Id="${embed}"[^>]*Target="([^"]+)"`))?.[1];
      const file = media && zip.file(`xl/${media.replace(/^\.\.\//, '')}`);
      if (!file) continue;
      const ext = (media.split('.').pop() ?? 'png').toLowerCase();
      logo = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${await file.async('base64')}`;
      break;
    }
  }

  const parsed = sheets.map((sh) => parseSheet(sh));
  // A file holding a single day, named "… 12-11-2026.xlsx": its name is the most reliable date
  // (old reports were often made by copying the previous day, keeping its sheet name and date cell).
  const fileDate = /(\d{1,2})[-._](\d{1,2})[-._](\d{4})/.exec(file.name);
  if (parsed.length === 1 && fileDate) parsed[0].sheet.date = `${fileDate[3]}-${fileDate[2].padStart(2, '0')}-${fileDate[1].padStart(2, '0')}`;
  return {
    logo,
    sheets: parsed.map((p) => ({
      name: p.sheet.name,
      date: p.sheet.date,
      activities: p.acts.filter((a) => a.type === 'ACTIVITE').length,
      waiting: p.acts.filter((a) => a.type === 'ATTENTE').length,
      photos: p.photos.length,
      people: Object.values(p.eff).reduce((t, row) => t + Object.values(row).reduce((u, v) => u + Math.max(v[0], v[1]), 0), 0),
    })),
    run: async (dates, ownerId, s, existing) => {
      const out: DailyReport[] = [];
      for (const p of parsed.filter((x) => dates.includes(x.sheet.date))) {
        const prev = existing.find((r) => r.date === p.sheet.date);
        const r = newReport(ownerId, p.sheet.date, s, { ...s.header, ...p.header });
        if (prev) r.createdAt = prev.createdAt;
        // effectif: keep the app's trades + any found in the file
        r.effectif = emptyEffectif(s);
        for (const [m0, row] of Object.entries(p.eff)) {
          const m = canonicalMetier(m0, s.metiers);
          const cur = r.effectif[m] ?? {};
          for (const [proj, v] of Object.entries(row)) {
            const pv = cur[proj] ?? [0, 0];
            cur[proj] = [pv[0] + v[0], pv[1] + v[1]];
          }
          r.effectif[m] = cur;
        }
        // The hours of an imported day are those of the file. A new report is "automatic" by default, which would silently
        // recompute the effectif from the activity lines at the next edit (hours change after the import): keep the file's
        // people as entered. The user can still switch the automatic calculation on in the report.
        if (Object.values(r.effectif).some((row) => Object.values(row).some((v) => (v[0] || 0) + (v[1] || 0) > 0))) r.autoEffectif = false;
        // map file project names to the report blocks (case-insensitive)
        const proj = (x: string) => s.reportProjects.find((y) => norm(y) === norm(x)) ?? x;
        r.activities = p.acts.map((a) => ({ ...a, projet: proj(a.projet) }));
        for (const k of Object.keys(p.next)) r.next[proj(k)] = p.next[k];
        for (const k of Object.keys(p.problems)) r.problems[proj(k)] = p.problems[k];
        r.hse = { ...r.hse, ...p.hse };
        for (const ph of p.photos) {
          const media = vmToMedia(ph.vm);
          if (!media) continue;
          // One stored copy per occurrence: removing a photo never breaks another one.
          const blob = await zip.file(media)?.async('blob');
          if (!blob) continue;
          const stored = await storeRawPhoto(blob);
          const act = r.activities.find((a) => a.activite.trim() === ph.caption.trim()) ?? null;
          // Photos of the site reports usually already carry their text: not re-annotated by default.
          r.photos.push({ ...stored, caption: ph.caption, activityId: act?.id ?? null, annotate: false });
        }
        out.push(r);
      }
      return out;
    },
  };
}

/** Excel date serial (e.g. 46338) or "12/11/2026" → ISO yyyy-mm-dd. */
function toISODate(v: string): string | null {
  const n = Number(v);
  if (Number.isFinite(n) && n > 40000 && n < 60000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const m = /^(\d{1,2})[-./](\d{1,2})[-./](\d{2}|\d{4})$/.exec(v.trim());
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

/**
 * Reads one daily report sheet. Works with the successive versions of the site template:
 *  - "Rapport journalier d'avancement des travaux" (Métier / ACTIVITÉS DU JOUR / ÉLÉMENTS EN ATTENTE / REPORTAGE PHOTOGRAPHIQUE)
 *  - "Fiche d'avancement des projets journalier" (Poste / ACTIVITES TODAY / Pieces En Attente / PHOTOS DE RÉALISATION, Photos progress)
 * Columns are located by their headers, not by fixed positions.
 */
function parseSheet(sh: SheetData) {
  const { cells, merges } = sh;
  const S = (ref: string) => {
    const v = cells.get(ref);
    return typeof v === 'string' ? v.trim() : '';
  };
  const at = (c: number, r: number) => (c > 0 ? S(`${colStr(c)}${r}`) : '');
  const findRow = (col: number, re: RegExp, from = 1, to = sh.maxRow) => {
    for (let r = from; r <= to; r++) if (re.test(norm(at(col, r)))) return r;
    return -1;
  };
  const findAny = (re: RegExp, cols: number[], from = 1, to = sh.maxRow) => {
    for (let r = from; r <= to; r++) for (const c of cols) if (re.test(norm(at(c, r)))) return r;
    return -1;
  };
  /** First non-empty value to the right of a label (header block). */
  const rightOf = (re: RegExp) => {
    for (let r = 1; r <= 12; r++)
      for (let c = 1; c <= 12; c++)
        if (re.test(norm(at(c, r)))) {
          for (let k = c + 1; k <= c + 6; k++) if (at(k, r)) return at(k, r);
        }
    return '';
  };

  const header = {
    affaire: rightOf(/^N.?\s*D?.?\s*AFF(AIRE)?\b/),
    projets: rightOf(/^PROJETS?$/),
    atelier: rightOf(/^ATELIER$/),
    etabliPar: rightOf(/^(ETABLI PAR|PREPARED BY\s*:?)$/),
    revision: (rightOf(/^REVISION$/).match(/\d+/)?.[0] ?? '00').padStart(2, '0'),
    verifiePar: '',
  };
  // The date written in the report wins over the sheet name (old files often keep a copied sheet name).
  const date = toISODate(rightOf(/^DATE( DU RAPPORT)?$/)) ?? sh.date;
  const blockOrder = header.projets.split(/[-–,/ ]+/).filter(Boolean);

  // ---------------- Effectif (Métier / Poste × Projet : X, morning / afternoon)
  const eff: Record<string, Record<string, [number, number]>> = {};
  const r0 = findRow(2, /^(METIER|POSTE)S?$/);
  if (r0 > 0) {
    const projCols: { name: string; col: number }[] = [];
    for (let c = 3; c <= 20; c++) {
      const m = /^PROJET\s*:\s*(.+)$/i.exec(at(c, r0));
      if (m) projCols.push({ name: m[1].trim().toUpperCase(), col: c });
    }
    const slotCols: number[] = [];
    for (let c = 3; c <= 20; c++) if (/\d{1,2}\s*[h:]\s*\d{0,2}\s*[–-]\s*\d{1,2}\s*[h:]?\s*\d{0,2}/i.test(at(c, r0 + 1))) slotCols.push(c);
    const pairs = projCols.map((p, i) => {
      const end = projCols[i + 1]?.col ?? 99;
      const own = slotCols.filter((c) => c >= p.col && c < end);
      return { name: p.name, cols: [own[0], own[1]] as [number | undefined, number | undefined] };
    });
    for (let r = r0 + 2; r <= r0 + 40; r++) {
      const m = at(2, r);
      if (!m) continue;
      if (/^TOTAL/.test(norm(m))) break;
      eff[m] = {};
      for (const p of pairs) {
        const num = (c?: number) => (c ? +(cells.get(`${colStr(c)}${r}`) as string) || 0 : 0);
        eff[m][p.name] = [num(p.cols[0]), num(p.cols[1])];
      }
    }
  }

  // ---------------- Activities and waiting items
  const acts: Activity[] = [];
  const hRow = (() => {
    for (let r = 1; r <= sh.maxRow; r++) {
      const row = Array.from({ length: 14 }, (_, i) => norm(at(i + 1, r)));
      if (row.some((t) => /ACTIVIT/.test(t)) && row.some((t) => /PROGRESS|AVANCEMENT/.test(t))) return r;
    }
    return -1;
  })();
  if (hRow > 0) {
    const col = (re: RegExp) => {
      for (let c = 1; c <= 16; c++) if (re.test(norm(at(c, hRow)))) return c;
      return 0;
    };
    const C = {
      equip: col(/EQUIP/),
      act: col(/ACTIVIT/),
      nbr: col(/^NBR$/),
      eff: col(/^EFFECTIFS?$/),
      mo: col(/^MAIN/),
      unit: col(/^UNIT/),
      qty: col(/^(QTE|QTÉ|QUANTIT)/),
      prog: col(/PROGRESS|AVANCEMENT/),
    };
    const photoRow = findAny(/REPORTAGE PHOTO|PHOTOS? (DE REALISATION|PROGRESS)/, [1, 2, 3], hRow);
    const stopRow = findAny(/SUITE DES TRAVAUX|BLOCKING POINTS|POINTS BLOQUANTS/, [1, 2, 3], hRow);
    const last = Math.min(...[stopRow, photoRow].filter((x) => x > 0).map((x) => x - 1), hRow + 150);
    const waitBlocks = merges.filter((g) => g.c1 === 1 && g.r1 > hRow && g.r1 <= last && /ATTENTE/.test(norm(at(1, g.r1))));
    let project = blockOrder[0] ?? 'PROJET';
    for (let r = hRow + 1; r <= last; r++) {
      const b = at(2, r);
      if (b && !/ATTENTE/.test(norm(b)) && b.length <= 20) project = b.toUpperCase();
      const d = at(C.act, r);
      if (!d) continue;
      const moText = at(C.mo, r) || (C.eff && !/^\d+([.,]\d+)?$/.test(at(C.eff, r)) ? at(C.eff, r) : '');
      const unitText = at(C.unit, r);
      const progText = at(C.prog, r);
      const waiting = waitBlocks.some((g) => r >= g.r1 && r <= g.r2) || /AUCUNE\s+OP/.test(norm(moText)) || (/\bJOURS?\b/.test(norm(unitText)) && !progText);
      const a = newActivity(project, waiting ? 'ATTENTE' : 'ACTIVITE');
      a.equipement = at(C.equip, r);
      a.activite = d;
      // Texts after the progress column: phase ("Phase …") and observations / situation.
      const after: string[] = [];
      for (let c = (C.prog || 10) + 1; c <= (C.prog || 10) + 6; c++) if (at(c, r)) after.push(at(c, r));
      const phase = after.find((t) => /^phase\b/i.test(t));
      if (!waiting && phase) a.phase = phase.replace(/\s+/g, ' ').replace(/^phase\s+de\s+/i, 'Phase ').trim();
      a.obs = after.filter((t) => t !== phase || waiting).join(' — ');
      if (waiting) {
        a.mo = /AUCUNE/.test(norm(moText)) ? '' : moText;
        a.depuis = unitText;
        a.qte = at(C.qty, r);
      } else {
        const effVal = at(C.eff, r);
        a.nbr = at(C.nbr, r) || (/^\d+$/.test(effVal) ? effVal : '');
        if (!a.nbr && moText) {
          // "1 Chaudronnier + 1 Aide + 1 Meuleur" → 3
          const n = [...moText.matchAll(/(\d+)\s*[A-Za-zÀ-ÿ]/g)].reduce((t, m) => t + +m[1], 0);
          if (n) a.nbr = String(n);
        }
        a.mo = moText;
        a.unite = unitText;
        a.qte = at(C.qty, r);
        const n = parseFloat(progText.replace(',', '.'));
        if (Number.isFinite(n)) a.avancement = Math.round((n <= 1 ? n * 100 : n) * 10) / 10;
        else if (/TERMIN/i.test(progText)) a.avancement = 100;
        else if (/COURS|PROGRESS/i.test(progText)) a.etat = 'EN COURS';
        else if (/BLOQ/i.test(progText)) a.etat = 'BLOQUÉ';
        else if (/NON/i.test(progText)) a.etat = 'NON DÉMARRÉ';
      }
      acts.push(a);
    }
  }

  // ---------------- Next day / problems / HSE (recent template only)
  const next: Record<string, string> = {};
  const problems: Record<string, string> = {};
  const nRow = findRow(4, /ACTIVITES PREVUES/);
  if (nRow > 0)
    for (let r = nRow + 1; r <= nRow + 8; r++) {
      const p = at(2, r);
      if (!p || /HSE/.test(norm(p))) break;
      next[p] = at(4, r);
      problems[p] = at(10, r);
    }
  const hseRow = findRow(2, /^AUJOURD.?HUI$/);
  const num = (c: number) => (hseRow > 0 ? +at(c, hseRow) || 0 : 0);
  const hse = { accidents: num(4), presqu: num(7), cq: num(9), nc: num(10), remarques: hseRow > 0 ? at(11, hseRow) : '' };

  // ---------------- Photos (image cells after the photo report title)
  const pRow = findAny(/REPORTAGE PHOTO|PHOTOS? (DE REALISATION|PROGRESS)/, [1, 2, 3]);
  const photos: { vm: number; caption: string; r: number; c: number }[] = [];
  if (pRow > 0)
    for (const [ref, v] of cells) {
      if (typeof v !== 'object') continue;
      const r = +ref.match(/\d+/)![0];
      if (r < pRow) continue;
      const c = colNum(ref.match(/[A-Z]+/)![0]);
      let caption = '';
      for (let k = r + 1; k <= r + 4 && !caption; k++) {
        const t = at(c, k);
        if (blockOrder.some((p) => norm(p) === norm(t)) || /^(SMP|PAP|PAT)$/.test(norm(t))) break; // next section title, not a caption
        caption = t;
      }
      photos.push({ vm: v.vm, caption, r, c });
    }
  photos.sort((a, b) => a.r - b.r || a.c - b.c); // report order: row by row

  return { sheet: { ...sh, date }, header, eff, acts, next, problems, hse, photos };
}
