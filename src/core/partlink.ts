/**
 * Link between the daily reports and the part-by-part progress (shared core: browser + server).
 *
 * A report line that names parts (the "pieces" chosen on the line), a workshop stage (its phase or its text) and a
 * progress can move the matching stage of those parts. Each project chooses how:
 *
 *   manual   the reports never touch the progress (default): progress is entered by hand
 *   suggest  the reports propose changes, a person confirms or ignores each one
 *   auto     the changes are applied as soon as someone opens the progress screen (or a report changes meanwhile)
 *
 * Rules (the same in every mode):
 *  - a change only RAISES a stage, never lowers it: a report can never undo what was entered by hand
 *  - only reports dated on or after the "since" date count (the loaded workbook already holds the earlier work)
 *  - a done / not done stage needs the line at 100 % and the whole quantity of the part; welding takes the line's
 *    percentage, scaled by the share of the quantity worked
 *  - delivery is not moved by reports (it is entered in kg)
 *  - a line is used only when its tank and each of its parts are recognised without doubt; the others are listed as
 *    "not recognised" with the reason, never guessed
 *  - a suggestion that was applied or ignored is remembered and never comes back, even if the value is changed later
 *
 *   partlink:<project>   → LinkDoc
 */
import { STAGES, stageOfLine, type StageKey } from './progress.ts';
import { clamp01, isBinaryStage, setStage, type PartLine } from './partprogress.ts';
import { keyPart, updateTank, type TankPartsDoc, type VersionedKv } from './partstore.ts';

export type LinkMode = 'manual' | 'suggest' | 'auto';
export const LINK_MODES: { mode: LinkMode; label: string; help: string }[] = [
  { mode: 'manual', label: 'Manuel', help: 'Les rapports ne touchent jamais l’avancement : tout est saisi à la main.' },
  { mode: 'suggest', label: 'Suggestion puis confirmation', help: 'Les rapports proposent des mises à jour ; une personne les confirme ou les ignore une à une.' },
  { mode: 'auto', label: 'Automatique', help: 'Les mises à jour des rapports sont appliquées dès qu’une personne ouvre l’avancement, sans confirmation.' },
];

export interface LinkDoc {
  v: 1;
  project: string;
  mode: LinkMode;
  /** only reports dated on or after this day (YYYY-MM-DD) are used */
  since: string;
  /** suggestions already applied or ignored (newest last, capped) */
  done: string[];
  /** last automatic or confirmed application */
  last?: { at: string; by: string; count: number };
}

export const linkKey = (project: string) => `partlink:${keyPart(project)}`;
export const DONE_CAP = 4000;

export const defaultLink = (project: string, today: string): LinkDoc => ({ v: 1, project, mode: 'manual', since: today, done: [] });

/** What the link needs of a report activity line (the reports feature is not imported here). */
export interface ReportLine {
  reportId: string;
  /** YYYY-MM-DD */
  date: string;
  /** stable id of the line from day to day */
  id: string;
  projet: string;
  equipement: string;
  /** tank chosen by hand on the line: "code|name" */
  tank?: string;
  phase?: string;
  activite: string;
  avancement: number | null;
  pieces?: { rep: string; des?: string; qty?: number; qtyMax?: number; free?: boolean }[];
}

export interface Suggestion {
  /** deterministic: the same report line, part, stage and value always give the same id */
  id: string;
  reportId: string;
  date: string;
  /** text of the report line, for the screen */
  text: string;
  tankCode: string;
  partId: string;
  rep: string;
  section: string;
  stage: StageKey;
  from: number;
  to: number;
}

export interface NotRecognised {
  reportId: string;
  date: string;
  text: string;
  reason: string;
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');

/** The tank of a report line: by hand ("code|name"), else the equipment text holding the tank's tag or code. */
export function matchTank(tanks: readonly TankPartsDoc[], line: Pick<ReportLine, 'equipement' | 'tank'>): { doc: TankPartsDoc } | { error: string } {
  if (line.tank) {
    const [c, n] = line.tank.split('|').map((x) => norm(x ?? ''));
    const hit = tanks.filter((t) => norm(t.code) === c || (!!n && norm(t.name) === n));
    if (hit.length === 1) return { doc: hit[0] };
  }
  const eq = norm(line.equipement);
  if (!eq) return { error: 'aucun équipement sur la ligne' };
  // a short code ("1A") would match half of the plant: only tags and codes of 4 characters or more are searched in the text
  const found = tanks
    .map((t) => ({ t, len: Math.max(...[t.clientTag, t.code].map((x) => (norm(x).length >= 4 && eq.includes(norm(x)) ? norm(x).length : 0))) }))
    .filter((x) => x.len > 0);
  if (!found.length) return { error: 'réservoir non reconnu' };
  const best = Math.max(...found.map((f) => f.len));
  const top = found.filter((f) => f.len === best);
  return top.length === 1 ? { doc: top[0].t } : { error: 'plusieurs réservoirs possibles' };
}

/** The line of the tank for a piece: by repère, and by designation when the repère exists in several sections. */
function matchPart(doc: TankPartsDoc, piece: { rep: string; des?: string }): { part: PartLine } | { error: string } {
  const hit = doc.parts.filter((p) => norm(p.rep) === norm(piece.rep));
  if (hit.length === 1) return { part: hit[0] };
  if (!hit.length) return { error: `repère « ${piece.rep} » introuvable` };
  const byDes = piece.des ? hit.filter((p) => norm(p.des) === norm(piece.des!)) : [];
  return byDes.length === 1 ? { part: byDes[0] } : { error: `repère « ${piece.rep} » présent dans plusieurs parties` };
}

/** Value a line gives to a stage of a part: null = nothing to apply. */
function valueFor(stage: StageKey, avancement: number, qty: number | undefined, qtyMax: number | undefined): number | null {
  const share = qty && qtyMax && qty < qtyMax ? clamp01(qty / qtyMax) : 1;
  const v = clamp01(avancement / 100) * share;
  if (isBinaryStage(stage)) return v >= 0.999 ? 1 : null;
  return v > 0 ? v : null;
}

/**
 * What the reports propose, given the tanks as they are now. Only raises; lines before `since` and suggestions
 * already `done` are left out.
 */
export function suggestFromReports(tanks: readonly TankPartsDoc[], lines: readonly ReportLine[], link: Pick<LinkDoc, 'since' | 'done' | 'project'>): { suggestions: Suggestion[]; notRecognised: NotRecognised[] } {
  const done = new Set(link.done);
  const mine = keyPart(link.project);
  const suggestions = new Map<string, Suggestion>();
  const notRecognised: NotRecognised[] = [];
  for (const l of [...lines].sort((a, b) => a.date.localeCompare(b.date))) {
    if (l.date < link.since || keyPart(l.projet) !== mine) continue;
    const stage = stageOfLine(l);
    if (!stage || stage === 'delivered') continue;
    if (!l.pieces?.some((p) => !p.free) || l.avancement === null) continue; // nothing says which parts, or how far
    const text = `${l.activite}${l.phase ? ` (${l.phase})` : ''}`.trim();
    const tank = matchTank(tanks, l);
    if ('error' in tank) {
      notRecognised.push({ reportId: l.reportId, date: l.date, text, reason: tank.error });
      continue;
    }
    for (const piece of l.pieces) {
      if (piece.free) continue;
      const m = matchPart(tank.doc, piece);
      if ('error' in m) {
        notRecognised.push({ reportId: l.reportId, date: l.date, text: `${text} — ${tank.doc.code}`, reason: m.error });
        continue;
      }
      const to = valueFor(stage, l.avancement, piece.qty, piece.qtyMax);
      const from = clamp01(m.part.stages[stage]);
      if (to === null || to <= from + 1e-9) continue;
      const id = `${l.reportId}|${l.id}|${m.part.id}|${stage}|${Math.round(to * 1000)}`;
      if (done.has(id)) continue;
      // several lines may talk about the same part and stage: the highest value of the latest report wins
      const key = `${tank.doc.code}|${m.part.id}|${stage}`;
      const prev = suggestions.get(key);
      if (!prev || to >= prev.to) suggestions.set(key, { id, reportId: l.reportId, date: l.date, text, tankCode: tank.doc.code, partId: m.part.id, rep: m.part.rep, section: m.part.section, stage, from, to });
    }
  }
  return { suggestions: [...suggestions.values()], notRecognised };
}

export const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<StageKey, string>;

// ------------------------------------------------------------------ storage

export async function loadLink(kv: VersionedKv, project: string, today: string): Promise<{ doc: LinkDoc; version: number }> {
  const { value, updated } = await kv.getVersioned<LinkDoc>(linkKey(project));
  const ok = value && value.v === 1 && ['manual', 'suggest', 'auto'].includes(value.mode) && Array.isArray(value.done);
  return { doc: ok ? value : defaultLink(project, today), version: updated };
}

/** Changes the link document, retrying on top of a simultaneous change. */
export async function updateLink(kv: VersionedKv, project: string, today: string, fn: (d: LinkDoc) => LinkDoc): Promise<LinkDoc> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await loadLink(kv, project, today);
    const next = fn(cur.doc);
    const r = await kv.saveVersioned(linkKey(project), next, cur.version || 'new');
    if (r.ok) return next;
  }
  throw new Error('Modifications simultanées répétées, réessayez.');
}

/** Marks suggestions as ignored (no progress change) or as applied; keeps the list within its cap. */
const remember = (d: LinkDoc, ids: readonly string[]): LinkDoc => ({ ...d, done: [...new Set([...d.done, ...ids])].slice(-DONE_CAP) });

/** Ignore suggestions for good. */
export const ignoreSuggestions = (kv: VersionedKv, project: string, today: string, ids: readonly string[]) => updateLink(kv, project, today, (d) => remember(d, ids));

/**
 * Applies suggestions to the tanks. Each tank is re-read and the change is made on its CURRENT parts (never lower than
 * what is there now), then the suggestions are remembered. Returns how many stage values were really raised.
 */
export async function applySuggestions(kv: VersionedKv, project: string, today: string, list: readonly Suggestion[], by: string, at: string): Promise<{ applied: number; failed: string[] }> {
  let applied = 0;
  const failed: string[] = [];
  const doneIds: string[] = [];
  const byTank = new Map<string, Suggestion[]>();
  for (const s of list) byTank.set(s.tankCode, [...(byTank.get(s.tankCode) ?? []), s]);
  for (const [code, group] of byTank) {
    let count = 0;
    const r = await updateTank(kv, project, code, (parts) => {
      count = 0;
      let next = [...parts];
      for (const s of group) {
        const cur = next.find((p) => p.id === s.partId);
        if (cur && clamp01(cur.stages[s.stage]) < s.to - 1e-9) {
          next = setStage(next, [s.partId], s.stage, s.to);
          count++;
        }
      }
      return { ok: true, parts: next };
    });
    if (r.ok) {
      applied += count;
      doneIds.push(...group.map((s) => s.id));
    } else failed.push(`${code} : ${r.error}`);
  }
  if (doneIds.length) await updateLink(kv, project, today, (d) => ({ ...remember(d, doneIds), last: { at, by, count: applied } }));
  return { applied, failed };
}
