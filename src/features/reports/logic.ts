import type { Activity, DailyReport, ReportHeader, ReportSettings } from './types';
import type { EquipmentGroup } from '../spaces/projectList';
import { uid } from '../../shared/utils';
import { carryWaiting, computeAutoEffectif, emptyEffectif, statusOf } from '../../core';

// The business calculations live in the shared core (src/core), used by every page and by the server.
// They are re-exported here so that the existing imports keep working unchanged.
export * from '../../core';

// ------------------------------------------------------------------ Defaults
export const DEFAULT_METIERS = [
  "CHEF D'ATELIER",
  'CONTREMAÎTRE',
  'SOUDEUR',
  'AIDE-SOUDEUR',
  'CHAUDRONNIER',
  'AIDE-CHAUDRONNIER',
  'TOURNEUR',
  'AIDE-TOURNEUR',
  'TUYAUTEUR',
  'CONDUCTEUR DE MACHINE',
  'CONTRÔLEUR QUALITÉ',
  'MEULEUR',
  'MONTEUR / AJUSTEUR',
  'PEINTRE',
  'AIDE-PEINTRE',
  'FINISSEUR',
  'MANŒUVRE',
  'SABLEUR',
  'AIDE-SABLEUR',
];
export const UNITS = ['pcs', 'Ens.', 'ml', 'm²', 'kg', 'jours'];
export const DEFAULT_PHASES = [
  'Phase Débitage',
  'Phase Préparation des chanfreins',
  'Phase Assemblage',
  'Phase Soudage',
  'Phase Meulage',
  'Phase Cintrage',
  'Phase Perçage',
  'Phase Contrôle dimensionnel',
  'Phase Contrôle END',
  'Phase Sandblasting & Painting',
  'Phase Peinture',
  'Phase Montage',
  'Phase Livraison',
];
const SLOTS: [string, string] = ['08:00–12:00', '13:00–17:00'];

export function defaultSettings(userId: string, userName: string, groups: EquipmentGroup[]): ReportSettings {
  if (userId === 'khalid') {
    return {
      reportProjects: ['SMP', 'PAP', 'PAT'],
      effectifProjects: [
        { name: 'SMP', hours: [4, 4], slots: SLOTS, cumulStart: 0 },
        { name: 'PAT', hours: [4, 4], slots: SLOTS, cumulStart: 0 },
        { name: 'PAP', hours: [4, 4], slots: SLOTS, cumulStart: 0 },
        { name: 'MHS', hours: [5, 4], slots: ['08:00–13:00', '13:00–17:00'], cumulStart: 0 },
        { name: 'MS', hours: [4, 4], slots: SLOTS, cumulStart: 0 },
      ],
      metiers: [...DEFAULT_METIERS],
      header: { affaire: '5564 – 5555 – 5551', projets: 'SMP-PAP-PAT', atelier: '309', etabliPar: 'Janati Idrissi Khalid', verifiePar: '', revision: '00' },
      annotatePhotos: true,
      phases: [...DEFAULT_PHASES],
    };
  }
  const names = groups.map((g) => g.group);
  const projects = names.length ? names : ['PROJET 1'];
  return {
    reportProjects: projects,
    effectifProjects: projects.map((name) => ({ name, hours: [4, 4], slots: SLOTS, cumulStart: 0 })),
    metiers: [...DEFAULT_METIERS],
    header: { affaire: '', projets: projects.join('-'), atelier: '', etabliPar: userName, verifiePar: '', revision: '00' },
    annotatePhotos: true,
    phases: [...DEFAULT_PHASES],
  };
}

export function newActivity(projet: string, type: Activity['type'] = 'ACTIVITE'): Activity {
  const id = uid();
  return {
    id,
    lineId: id,
    projet,
    type,
    equipement: '',
    repere: '',
    activite: '',
    nbr: '',
    mo: '',
    unite: type === 'ATTENTE' ? '' : 'pcs',
    qte: '',
    avancement: null,
    etat: 'auto',
    obs: '',
    depuis: '',
  };
}

export function newReport(ownerId: string, date: string, s: ReportSettings, header?: ReportHeader): DailyReport {
  const now = Date.now();
  const blank = Object.fromEntries(s.reportProjects.map((p) => [p, '']));
  return {
    id: `${ownerId}:${date}`,
    ownerId,
    date,
    header: { ...(header ?? s.header) },
    effectif: emptyEffectif(s),
    autoEffectif: true,
    activities: [],
    photos: [],
    next: { ...blank },
    problems: { ...blank },
    hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
    createdAt: now,
    updatedAt: now,
  };
}

/** New report that continues a previous one: same header and effectif, unfinished activities and waiting items. */
export function continueReport(prev: DailyReport, date: string, s: ReportSettings): DailyReport {
  const r = newReport(prev.ownerId, date, s, prev.header);
  r.effectif = structuredClone(prev.effectif);
  const waiting = carryWaiting(prev, date);
  r.activities = [...prev.activities.filter((a) => a.type === 'ACTIVITE' && statusOf(a) !== 'TERMINÉ').map((a) => ({ ...a, id: uid(), lineId: a.lineId ?? a.id })), ...waiting.activities];
  r.photos = waiting.photos;
  r.next = { ...r.next };
  r.autoEffectif = prev.autoEffectif ?? true;
  if (r.autoEffectif) r.effectif = computeAutoEffectif(r, s);
  return r;
}
