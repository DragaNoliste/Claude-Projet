import { useEffect, useState } from 'react';
import { SectionTitle } from '../reports/ui';
import { navigate } from '../../shared/nav';
import { journeyProjects, useJourney } from './useJourney';
import { DayEntries, DayQuestions, EntryForm } from './JourneyParts';

/**
 * "Parcours des pièces" block of the daily report: what happened today to the pieces that were waiting for an operation,
 * and a quick entry (project → equipment → part → operation → quantity, bounded by what is left).
 */
export function JourneyDaySection({ projects, date, readOnly }: { projects: string[]; date: string; readOnly: boolean }) {
  const [project, setProjectState] = useState(() => {
    const last = localStorage.getItem('ipa-journey-project') ?? '';
    return projects.find((p) => p.toUpperCase() === last.toUpperCase()) ?? projects[0] ?? '';
  });
  const setProject = (p: string) => (setProjectState(p), localStorage.setItem('ipa-journey-project', p.toUpperCase()));
  // no project chosen yet: open the first one of this report that already has parts to follow
  useEffect(() => {
    if (localStorage.getItem('ipa-journey-project')) return;
    void journeyProjects()
      .then((known) => {
        const withData = projects.find((p) => known.includes(p.toUpperCase()));
        if (withData) setProjectState(withData);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const store = useJourney(project);
  const started = store.parts.filter((p) => store.events.some((e) => e.partId === p.id && !e.voided)).length;
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80">
      <SectionTitle
        right={
          <div className="flex items-center gap-2">
            {projects.length > 1 && (
              <select aria-label="Projet du parcours" className="rounded border border-navy-600 bg-navy-950 px-2 py-1 text-xs text-slate-200" value={project} onChange={(e) => setProject(e.target.value)}>
                {projects.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            )}
            <a
              href="#"
              className="text-xs font-semibold text-accent hover:underline"
              onClick={(e) => {
                e.preventDefault();
                localStorage.setItem('ipa-journey-project', store.project);
                localStorage.setItem('ipa-mode', 'parcours');
                navigate({ mode: 'parcours' });
              }}
            >
              Ouvrir le parcours des pièces
            </a>
          </div>
        }
      >
        Parcours des pièces · {store.project}
      </SectionTitle>
      {store.loading ? (
        <p className="p-4 text-sm text-slate-500">Chargement…</p>
      ) : !store.parts.length ? (
        <p className="p-4 text-sm text-slate-400">Aucune pièce suivie pour {store.project}. Créez-les dans « Parcours » (équipement, repère, quantité, parcours) pour les enregistrer ici jour après jour.</p>
      ) : (
        <div>
          <p className="border-b border-navy-800 px-4 py-1.5 text-[11px] uppercase tracking-wider text-steel">
            Pièces en attente d’une opération · {started} pièce(s) commencée(s) sur {store.parts.length}
          </p>
          <DayQuestions store={{ ...store, canEdit: store.canEdit && !readOnly }} date={date} />
          {!readOnly && store.canEdit && (
            <div className="border-t border-navy-800 p-3">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-steel">Ajouter du travail du {date.split('-').reverse().join('/')}</p>
              <EntryForm store={store} date={date} />
            </div>
          )}
          <div className="border-t border-navy-800">
            <DayEntries store={{ ...store, canEdit: store.canEdit && !readOnly }} date={date} />
          </div>
        </div>
      )}
    </section>
  );
}
