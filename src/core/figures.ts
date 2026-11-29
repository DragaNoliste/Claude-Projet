/**
 * The answers of the Réservoirs and Pilotage pages, built from the stored documents. Used by the local server
 * (server/tanks.mjs, server/performance.mjs) and by the cloud version in the browser (cloud/figures.ts), so that
 * both show the same figures.
 */
import { toISO } from './dates.ts';
import { emptyCostSettings, type CostSettings } from './costs.ts';
import { emptyPlanning, type Planning } from './planning.ts';
import { performance } from './performance.ts';
import { matchEquipment, normText, tankData, tankDetail, tankSummaries, unmatched } from './tanks.ts';

type Input = Parameters<typeof tankData>[0];

export interface StoredDocs {
  /** spaces with their equipment lists ("users") */
  spaces: Input['spaces'];
  /** [space id, report settings] */
  settings: [string, Input['reportSpaces'][number]['settings']][];
  reports: Input['reportSpaces'][number]['reports'];
  /** photo projects, most recently changed first */
  projects: { id: string; name?: string; designation?: string; photos?: unknown[]; ownerId?: string }[];
  snapshots: Input['snapshots'];
  nomenclatures: Input['nomenclatures'];
  links: { kind: string; key: string; tank_id: string | null }[];
}

/** `space`: only this data space (a person limited to it), null = every space. */
export function loadTanks(docs: StoredDocs, space: string | null) {
  const settings = Object.fromEntries(docs.settings);
  const reportSpaces = Object.keys(settings)
    .filter((id) => !space || id === space)
    .map((id) => ({ id, settings: settings[id], reports: docs.reports.filter((r) => r.ownerId === id).sort((a, b) => a.date.localeCompare(b.date)) }));
  const photoProjects = docs.projects
    .filter((p) => !space || (p.ownerId || 'khalid') === space)
    .map((p) => ({ id: p.id, name: p.name ?? '', designation: p.designation ?? '', photos: p.photos?.length ?? 0, ownerId: p.ownerId }));
  const links: Record<'line' | 'excel', Record<string, string | null>> = { line: {}, excel: {} };
  for (const l of docs.links) if (l.kind === 'line' || l.kind === 'excel') links[l.kind][l.key] = l.tank_id;
  const data = tankData({ spaces: docs.spaces, snapshots: docs.snapshots, reportSpaces, nomenclatures: docs.nomenclatures, photoProjects, links });
  return Object.assign(data, { reportSpaces });
}
export type LoadedTanks = ReturnType<typeof loadTanks>;

export const tankList = (d: LoadedTanks, admin: boolean) => ({
  tanks: tankSummaries(d),
  // what the matching could not place: shown to the administrator for review
  review: admin ? unmatched(d) : null,
  spaces: [...new Set(d.lines.map((l) => l.space))],
});

/** Tank of an equipment text (activity line, photo project) or of a follow-up tank: used by the links between pages. */
export const resolveTank = (d: LoadedTanks, q: { excel?: string | null; projet?: string | null; equipement?: string | null }) =>
  q.excel ? (d.reg.excel.get(q.excel)?.id ?? null) : matchEquipment(d.reg, q.projet ?? '', q.equipement ?? '', d.links);

/** `versions`: how many earlier versions of a document are kept. */
export function tankPage(d: LoadedTanks, id: string, versions: (key: string) => number) {
  const t = tankDetail(d, id);
  if (!t) return null;
  const nom = d.nomenclatures.find((n) => normText(n.project) === normText(t.project));
  return { ...t, nomenclature: nom ? { file: nom.file, importedAt: nom.importedAt, versions: versions(`nomenclature:${nom.project}`) } : null };
}

/** `costs`: the stored cost settings, or false when this account does not see the costs. */
export function performanceAnswer(d: LoadedTanks, planning: Planning | null | undefined, costs: CostSettings | null | undefined | false, today = toISO(new Date())) {
  const seesCosts = costs !== false;
  const result = performance({
    data: d,
    reportSpaces: d.reportSpaces,
    planning: { ...emptyPlanning(), ...(planning ?? {}) },
    costs: costs === false ? null : { ...emptyCostSettings(), ...(costs ?? {}) },
    today,
  });
  return { ...result, seesCosts };
}
