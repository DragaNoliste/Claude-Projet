/** One entry of the change history, in words (local server and cloud version). */
import { reportChanges } from './merge.ts';

type Report = Parameters<typeof reportChanges>[0];

/** `before` / `after`: the item before and after the change; undefined = it did not exist / does not exist. */
export function describeChange(key: string, before: unknown, after: unknown): string {
  if (/^report:/.test(key)) return reportChanges(before as Report, after as Report).join(' · ') || 'aucun changement visible';
  if (before === undefined && after !== undefined) return 'créé';
  if (before !== undefined && after === undefined) return 'supprimé';
  if (/^progress:/.test(key)) return 'fichier de suivi réimporté';
  if (/^nomenclature:/.test(key)) return 'nomenclature réimportée';
  if (/^reportSettings:/.test(key)) return 'paramètres des rapports modifiés';
  if (key === 'users') return 'espaces / listes d’équipements modifiés';
  return 'modifié';
}
