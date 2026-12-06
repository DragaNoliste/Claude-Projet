import { useEffect, useMemo, useState } from 'react';
import { navigate } from '../../shared/nav';
import { journeyRollup } from '../../core';
import { journeyProjects, projectKey, useJourney } from './useJourney';
import { today } from './JourneyParts';

/** One block per project that has part cards (independent of the project chosen in Pilotage). */
export function JourneyPilotage() {
  const [projects, setProjects] = useState<string[]>([]);
  useEffect(() => void journeyProjects().then(setProjects).catch(() => {}), []);
  return (
    <>
      {projects.map((p) => (
        <JourneyPanel key={p} project={p} />
      ))}
    </>
  );
}

/**
 * Pilotage block: where the pieces of a project stand along their own routes (from the daily entries).
 * Shows nothing for a project that has no part cards, so it never claims a progress it does not know.
 */
export function JourneyPanel({ project }: { project: string }) {
  const store = useJourney(projectKey(project));
  const t0 = today();
  const roll = useMemo(() => journeyRollup(store.parts, store.events, store.catalogue.ops, t0), [store.parts, store.events, store.catalogue, t0]);
  if (store.loading || !store.parts.length) return null;
  const total = roll[roll.length - 1];
  const rows = roll.slice(0, -1);
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4" aria-label="Parcours des pièces">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold uppercase tracking-wider text-steel">Parcours des pièces · {store.project}</h3>
        <span className="text-xs text-slate-400">
          {total.parts} pièce(s) suivie(s), {total.pieces} au total · {total.finished} au bout du parcours
          {total.waiting > 0 && (
            <>
              {' '}
              · <b className={total.longestWait >= 3 ? 'text-amber-300' : 'text-slate-200'}>{total.waiting} en attente</b> (jusqu’à {total.longestWait} j)
            </>
          )}
        </span>
        <b className="ml-auto text-lg tabular-nums text-white" title={total.kgCoverage === 1 ? 'pondéré par le poids' : 'pondéré par le nombre de pièces (poids manquant sur certaines pièces)'}>
          {Math.round(total.progress * 100)} %
        </b>
        <button type="button" className="text-xs font-semibold text-accent hover:underline" onClick={() => navigate({ mode: 'parcours' })}>
          Ouvrir
        </button>
      </div>
      <ul className="grid gap-x-6 gap-y-1 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <li key={r.equipment} className="flex items-center gap-2 text-xs">
            <span className="w-28 truncate font-semibold text-slate-200" title={r.equipment}>
              {r.equipment}
            </span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-navy-700">
              <span className="block h-full bg-accent" style={{ width: `${Math.round(r.progress * 100)}%` }} />
            </span>
            <b className="w-9 text-right tabular-nums text-white">{Math.round(r.progress * 100)} %</b>
          </li>
        ))}
      </ul>
    </section>
  );
}
