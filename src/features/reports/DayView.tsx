import { useMemo, useRef, useState } from 'react';
import type { ReportsStore } from './useReports';
import type { Activity, DailyReport, ReportSettings } from './types';
import type { AnnotationStyle } from '../photos/types';
import { useEquipmentOptions } from '../spaces/useUsers';
import type { ProjectGroup } from '../spaces/projectList';
import { Field, Icon, inputCls, toast, Toggle } from '../../shared/ui';
import { cellCls, Kpi, Progress, SectionTitle, StatusPill, Thumb } from './ui';
import {
  blockActivity,
  dayHours,
  frDate,
  frLong,
  fromGroups,
  isFilled,
  MAX_WORKERS,
  moGroups,
  moSlots,
  moText,
  newActivity,
  persons,
  projectSummary,
  startWaiting,
  statusOf,
  UNITS,
  withQty,
  type MoGroup,
} from './logic';
import { addReportPhoto, deleteReportPhotos } from './photos';
import { useAuth } from '../account/auth';
import { RepCell, useNomenclatures } from './RepPicker';
import { navigate } from '../../shared/nav';
import { JourneyDaySection } from '../journey/JourneyDay';

type Patch = (fn: (r: DailyReport) => DailyReport) => void;

function equipOptions(options: ProjectGroup[], projet: string) {
  const g = options.find((x) => x.group.toLowerCase() === projet.toLowerCase());
  return (g ? [g] : options).flatMap((x) => x.items);
}

// ------------------------------------------------------------------ Trades: one line per trade with its number of workers
function MoPicker({ a, metiers, onChange }: { a: Activity; metiers: string[]; onChange: (list: string[]) => void }) {
  const groups = moGroups(moSlots(a, metiers));
  const set = (next: MoGroup[]) => onChange(fromGroups(next.filter((g) => g.n > 0)));
  const free = metiers.find((m) => !groups.some((g) => g.m === m)) ?? '';
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map((g, i) => (
        <div key={`${g.m}-${i}`} className="flex items-center gap-0.5">
          <select
            aria-label={`Métier ${i + 1}`}
            className={`${cellCls} !w-auto min-w-0 flex-1 py-0.5 text-[11.5px] ${g.m ? '' : 'text-amber-300/80'}`}
            value={g.m}
            onChange={(e) => set(groups.map((x, j) => (j === i ? { ...x, m: e.target.value } : x)))}
          >
            <option value="">— métier —</option>
            {g.m && !metiers.includes(g.m) && <option value={g.m}>{g.m}</option>}
            {metiers.map((m) => (
              <option key={m} value={m} disabled={m !== g.m && groups.some((x) => x.m === m)}>
                {m}
              </option>
            ))}
          </select>
          <input
            type="number"
            min={1}
            max={MAX_WORKERS}
            aria-label={`Nombre de ${g.m || 'personnes'}`}
            title="Nombre de personnes de ce métier"
            className={`${cellCls} !w-12 shrink-0 border-navy-700 py-0.5 text-center text-[12px] font-bold`}
            value={g.n}
            onChange={(e) => set(groups.map((x, j) => (j === i ? { ...x, n: Math.max(0, Math.min(MAX_WORKERS, Math.round(+e.target.value) || 0)) } : x)))}
          />
          <button
            type="button"
            aria-label={`Retirer ${g.m || 'ce métier'}`}
            onClick={() => set(groups.filter((_, j) => j !== i))}
            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-red-500/20 hover:text-red-300"
          >
            <Icon name="x" className="h-3 w-3" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => set([...groups, { m: free, n: 1 }])}
        className="flex items-center gap-1 self-start rounded px-1 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10"
      >
        <Icon name="plus" className="h-3 w-3" /> métier
      </button>
      {!groups.length && a.mo && (
        <p className="text-[10.5px] text-slate-500" title="Texte importé">
          {a.mo}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Activity row
function ActivityRow({
  a,
  report,
  settings,
  patch,
  onPhoto,
  onAddPhase,
}: {
  a: Activity;
  report: DailyReport;
  settings: ReportSettings;
  style?: AnnotationStyle;
  patch: Patch;
  onPhoto: (id: string) => void;
  onAddPhase: (phase: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const nomenclatures = useNomenclatures();
  const up = (p: Partial<Activity>) => patch((r) => ({ ...r, activities: r.activities.map((x) => (x.id === a.id ? { ...x, ...p } : x)) }));
  const photos = report.photos.filter((p) => p.activityId === a.id);
  const status = statusOf(a);
  const waiting = a.type === 'ATTENTE';

  const addPhotos = async (files: FileList) => {
    setBusy(true);
    const added: Awaited<ReturnType<typeof addReportPhoto>>[] = [];
    for (const f of Array.from(files)) {
      try {
        added.push(await addReportPhoto(f));
      } catch {
        toast(`Image illisible : ${f.name}`, 'error');
      }
    }
    // The original is kept: Projet / Désignation / Repère / Tâche are drawn from this line (HD in Excel).
    patch((r) => ({ ...r, photos: [...r.photos, ...added.map((p) => ({ ...p, activityId: a.id, caption: a.activite, annotate: settings.annotatePhotos }))] }));
    setBusy(false);
    if (added.length) toast(`${added.length} photo(s) ajoutée(s)${settings.annotatePhotos ? ' — annotation automatique' : ''}.`, 'success');
  };

  const del = async () => {
    if (isFilled(a) && !confirm('Supprimer cette ligne ?')) return;
    const ids = photos.map((p) => p.id);
    patch((r) => ({ ...r, activities: r.activities.filter((x) => x.id !== a.id), photos: r.photos.filter((p) => p.activityId !== a.id) }));
    await deleteReportPhotos(ids, report.id);
  };

  return (
    <tr className={`group border-b align-top ${waiting ? 'border-orange-500/20 bg-orange-500/10 hover:bg-orange-500/15' : 'border-navy-800 hover:bg-navy-850/60'}`}>
      <td className="w-[250px] min-w-[200px] px-1 py-1">
        <div className="flex items-center gap-0.5">
          <input list={`eq-${a.projet}`} className={`${cellCls} text-xs text-slate-400`} placeholder="Équipement (liste)…" value={a.equipement} onChange={(e) => up({ equipement: e.target.value })} />
          {a.equipement.trim() && (
            // a link, not a button: it stays usable for read-only accounts (the form is disabled for them)
            <a
              href="#"
              role="button"
              title="Fiche du réservoir (suivi Excel, historique, heures, photos)"
              aria-label="Ouvrir la fiche du réservoir"
              className="shrink-0 rounded p-1 text-slate-500 hover:bg-accent/15 hover:text-accent"
              onClick={(e) => {
                e.preventDefault();
                navigate({ mode: 'reservoirs', projet: a.projet, equipement: a.equipement });
              }}
            >
              <Icon name="layers" className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
        <RepCell a={a} nomenclature={nomenclatures[a.projet.toUpperCase()]} onChange={up} onText={(repere) => up({ repere })} />
      </td>
      <td className="min-w-[220px] px-1 py-1">
        <textarea
          rows={2}
          className={`${cellCls} resize-y`}
          placeholder={waiting ? 'Élément en attente…' : 'Activité du jour…'}
          value={a.activite}
          onChange={(e) => up({ activite: e.target.value })}
        />
      </td>
      {waiting ? (
        <>
          <td className="w-24 px-1 py-1">
            <input className={cellCls} placeholder="ex. 12 jours" value={a.depuis} onChange={(e) => up({ depuis: e.target.value })} />
          </td>
          <td className="w-20 px-1 py-1">
            <input className={cellCls} placeholder="Ens." value={a.qte} onChange={(e) => up({ qte: e.target.value })} />
          </td>
        </>
      ) : (
        <>
          <td className="w-14 min-w-[56px] px-1 py-1.5 text-center" title="Total des personnes (somme des métiers)">
            <span className={`text-base font-bold tabular-nums ${a.nbr && a.nbr !== '0' ? 'text-white' : 'text-slate-600'}`}>{a.nbr || '0'}</span>
          </td>
          <td className="w-56 min-w-[220px] px-1 py-1">
            <MoPicker a={a} metiers={settings.metiers} onChange={(list) => up({ moList: list, nbr: list.length ? String(list.length) : '', mo: moText(list) })} />
          </td>
          <td className="w-28 min-w-[120px] px-1 py-1">
            <div className="flex gap-1">
              <input
                className={`${cellCls} w-12 text-right`}
                inputMode="decimal"
                placeholder="Qté"
                title={a.pieces?.length === 1 ? 'Quantité du repère : le poids est recalculé (poids unitaire × quantité)' : undefined}
                value={a.qte}
                onChange={(e) => {
                  const qte = e.target.value;
                  const n = parseInt(qte, 10);
                  // one repère on the line: its weight follows the quantity
                  if (a.pieces?.length === 1 && n > 0) {
                    const p = withQty(a.pieces[0], n);
                    return up({ qte: String(p.qty), pieces: [p] });
                  }
                  up({ qte });
                }}
              />
              <input list="units-list" className={`${cellCls} w-14 text-xs`} value={a.unite} onChange={(e) => up({ unite: e.target.value })} />
            </div>
          </td>
          <td className="w-24 min-w-[100px] px-1 py-1">
            <div className="flex items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                className={`${cellCls} w-14 text-right`}
                value={a.avancement ?? ''}
                onChange={(e) => up({ avancement: e.target.value === '' ? null : Math.max(0, Math.min(100, +e.target.value)) })}
              />
              <span className="text-xs text-slate-500">%</span>
            </div>
            <Progress v={a.avancement} />
          </td>
          <td className="w-28 min-w-[120px] px-1 py-1">
            <select
              className={`${cellCls} text-xs`}
              aria-label="État de l’activité"
              value={a.etat}
              onChange={(e) => {
                const etat = e.target.value as Activity['etat'];
                if (etat !== 'BLOQUÉ') return up({ etat });
                // Blocked: the line moves to the waiting items (photos follow), counted from today.
                patch((r) => ({ ...r, activities: r.activities.map((x) => (x.id === a.id ? blockActivity(x) : x)) }));
                toast('Activité bloquée : déplacée dans les éléments en attente.', 'info');
              }}
            >
              <option value="auto">Auto (selon %)</option>
              <option value="EN COURS">En cours</option>
              <option value="NON DÉMARRÉ">Non démarré</option>
              <option value="BLOQUÉ">Bloqué → en attente</option>
            </select>
          </td>
        </>
      )}
      <td className="w-36 px-1 py-1.5">
        {waiting ? (
          <select
            aria-label="Statut de l’élément en attente"
            className="w-full rounded border border-orange-500/50 bg-orange-500/20 px-1.5 py-1 text-[11px] font-bold uppercase tracking-wide text-orange-100"
            value="ATTENTE"
            onChange={(e) => {
              if (e.target.value !== 'START') return;
              patch((r) => ({ ...r, activities: r.activities.map((x) => (x.id === a.id ? startWaiting(x) : x)) }));
              toast('Démarré : l’élément est maintenant dans les activités du jour.', 'success');
            }}
          >
            <option value="ATTENTE">{status === 'ATTENTE PHASE SUIVANTE' ? 'Att. phase suivante' : 'En attente'}</option>
            <option value="START">▶ Démarrer (→ activités)</option>
          </select>
        ) : (
          <StatusPill s={status} />
        )}
      </td>
      <td className="min-w-[150px] px-1 py-1">
        {!waiting && (
          <select
            className={`${cellCls} mb-0.5 text-xs font-semibold ${a.phase ? '' : 'text-amber-300/80'}`}
            aria-label="Phase"
            value={a.phase ?? ''}
            onChange={(e) => {
              if (e.target.value !== '__add__') return up({ phase: e.target.value });
              const name = prompt('Nouvelle phase (ex. Phase Contrôle visuel) :')?.trim();
              if (!name) return;
              const label = /^phase\b/i.test(name) ? name : `Phase ${name}`;
              onAddPhase(label);
              up({ phase: label });
            }}
          >
            <option value="">— phase —</option>
            {a.phase && !(settings.phases ?? []).includes(a.phase) && <option value={a.phase}>{a.phase}</option>}
            {(settings.phases ?? []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            <option value="__add__">+ Ajouter une phase…</option>
          </select>
        )}
        <input className={`${cellCls} text-xs`} placeholder={waiting ? 'Situation…' : 'Observations'} value={a.obs} onChange={(e) => up({ obs: e.target.value })} />
      </td>
      <td className="w-44 px-1 py-1">
        <div className="flex flex-wrap items-center gap-1">
          {photos.map((p) => (
            <span key={p.id} className="relative" title={p.annotate ? 'Annotée automatiquement — cliquer pour modifier' : 'Non annotée — cliquer pour annoter'}>
              <Thumb id={p.id} onClick={() => onPhoto(p.id)} />
              {p.annotate && <span className="pointer-events-none absolute -right-1 -top-1 rounded bg-accent px-1 text-[9px] font-bold leading-tight text-white">A</span>}
            </span>
          ))}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => e.target.files?.length && void addPhotos(e.target.files).finally(() => (e.target.value = ''))} />
          <button
            type="button"
            title={settings.annotatePhotos ? 'Ajouter des photos (annotées automatiquement)' : 'Ajouter des photos'}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="flex h-9 w-9 items-center justify-center rounded border border-dashed border-navy-600 text-slate-500 hover:border-accent hover:text-accent disabled:animate-pulse"
          >
            <Icon name="plus" className="h-4 w-4" />
          </button>
        </div>
      </td>
      <td className="w-8 px-1 py-1.5">
        <button
          type="button"
          onClick={() => void del()}
          className="rounded p-1 text-slate-600 opacity-60 hover:bg-red-500/20 hover:text-red-300 group-hover:opacity-100"
          aria-label="Supprimer la ligne"
        >
          <Icon name="trash" className="h-3.5 w-3.5" />
        </button>
      </td>
    </tr>
  );
}

function ActivityTable({
  type,
  projet,
  ...p
}: {
  type: Activity['type'];
  projet: string;
  report: DailyReport;
  settings: ReportSettings;
  style: AnnotationStyle;
  patch: Patch;
  onPhoto: (id: string) => void;
  onAddPhase: (phase: string) => void;
}) {
  const rows = p.report.activities.filter((a) => a.projet === projet && a.type === type);
  const waiting = type === 'ATTENTE';
  const add = () => p.patch((r) => ({ ...r, activities: [...r.activities, newActivity(projet, type)] }));
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1350px] text-left">
        <thead>
          <tr className={`border-b text-[10.5px] uppercase tracking-wider ${waiting ? 'border-orange-500/40 bg-orange-600/25 text-orange-100' : 'border-navy-600 text-steel'}`}>
            <th className="px-2 py-1.5 font-semibold">Équipement · repère</th>
            <th className="px-2 py-1.5 font-semibold">{waiting ? 'Élément en attente' : 'Activité du jour'}</th>
            {waiting ? (
              <>
                <th className="px-2 py-1.5 font-semibold">En attente depuis</th>
                <th className="px-2 py-1.5 font-semibold">Quantité</th>
              </>
            ) : (
              <>
                <th className="px-2 py-1.5 text-center font-semibold">NBR</th>
                <th className="px-2 py-1.5 font-semibold">Main-d’œuvre</th>
                <th className="px-2 py-1.5 font-semibold">Qté · unité</th>
                <th className="px-2 py-1.5 font-semibold">Avanc.</th>
                <th className="px-2 py-1.5 font-semibold">État</th>
              </>
            )}
            <th className="px-2 py-1.5 font-semibold">Statut</th>
            <th className="px-2 py-1.5 font-semibold">{waiting ? 'Situation / observations' : 'Phase · observations'}</th>
            <th className="px-2 py-1.5 font-semibold">Photos</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <ActivityRow key={a.id} a={a} {...p} />
          ))}
        </tbody>
      </table>
      <button type="button" onClick={add} className="mt-1 flex items-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-accent hover:bg-accent/10">
        <Icon name="plus" className="h-3.5 w-3.5" /> {waiting ? 'Ajouter un élément en attente' : 'Ajouter une activité'}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ Day view
export function DayView({ rs, style, onPhoto }: { rs: ReportsStore; style: AnnotationStyle; onPhoto: (id: string) => void }) {
  const r = rs.current!;
  const s = rs.settings!;
  const options = useEquipmentOptions();
  const patch: Patch = rs.update;
  const acts = r.activities.filter((a) => a.type === 'ACTIVITE' && isFilled(a));
  const done = acts.filter((a) => statusOf(a) === 'TERMINÉ').length;
  const matin = s.effectifProjects.reduce((t, p) => t + persons(r, p.name, 0), 0);
  const am = s.effectifProjects.reduce((t, p) => t + persons(r, p.name, 1), 0);
  const hours = dayHours(r, s);
  const setHeader = (k: keyof DailyReport['header'], v: string) => patch((x) => ({ ...x, header: { ...x.header, [k]: v } }));
  const setEff = (m: string, p: string, half: 0 | 1, v: number) =>
    patch((x) => {
      const row = { ...(x.effectif[m] ?? {}) };
      const cur = row[p] ?? [0, 0];
      row[p] = half === 0 ? [v, cur[1]] : [cur[0], v];
      return { ...x, effectif: { ...x.effectif, [m]: row } };
    });
  const metiers = useMemo(() => [...new Set([...s.metiers, ...Object.keys(r.effectif)])], [s.metiers, r.effectif]);
  const onAddPhase = (ph: string) => {
    if (!(s.phases ?? []).includes(ph)) rs.saveSettings({ ...s, phases: [...(s.phases ?? []), ph] });
  };
  const tableProps = { report: r, settings: s, style, patch, onPhoto, onAddPhase };
  const isAuto = (p: string) => !!r.autoEffectif && s.reportProjects.includes(p);
  const ro = !useAuth().canEdit;
  const isWaitingPhoto = (activityId: string | null) => r.activities.find((a) => a.id === activityId)?.type === 'ATTENTE';

  return (
    <div className="space-y-4">
      {/* datalists */}
      {s.reportProjects.map((p) => (
        <datalist key={p} id={`eq-${p}`}>
          {equipOptions(options, p).map((o) => (
            <option key={o.label} value={o.label} />
          ))}
        </datalist>
      ))}
      <datalist id="metiers-list">
        {s.metiers.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <datalist id="units-list">
        {UNITS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>

      <fieldset disabled={ro} className={`m-0 min-w-0 space-y-4 border-0 p-0 ${ro ? 'read-only' : ''}`}>
        {/* ---------------- Header */}
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle right={<span className="text-xs capitalize text-slate-400">{frLong(r.date)}</span>}>Rapport journalier d’avancement des travaux</SectionTitle>
          <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 xl:grid-cols-6">
            {(
              [
                ['affaire', 'N° d’affaire'],
                ['projets', 'Projets'],
                ['atelier', 'Atelier'],
                ['etabliPar', 'Établi par'],
                ['verifiePar', 'Vérifié par'],
                ['revision', 'Révision'],
              ] as const
            ).map(([k, label]) => (
              <Field key={k} label={label}>
                <input className={inputCls} value={r.header[k]} onChange={(e) => setHeader(k, e.target.value)} />
              </Field>
            ))}
          </div>
        </section>

        {/* ---------------- KPIs */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Effectif" value={`${matin} / ${am}`} sub="matin / après-midi" />
          <Kpi label="Heures du jour" value={`${hours} h`} sub="calcul automatique" hl />
          <Kpi label="Activités" value={acts.length} sub={`${done} terminées`} />
          <Kpi label="Taux de réalisation" value={acts.length ? `${Math.round((done / acts.length) * 100)} %` : '–'} sub="terminées / activités" />
          <Kpi label="Éléments en attente" value={r.activities.filter((a) => a.type === 'ATTENTE' && isFilled(a)).length} />
          <Kpi label="Photos" value={r.photos.length} sub="reportage du jour" />
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          {/* ---------------- Synthesis */}
          <section className="rounded-lg border border-navy-700 bg-navy-900/80">
            <SectionTitle>Synthèse de l’état des projets</SectionTitle>
            <div className="overflow-x-auto p-3">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-[10.5px] uppercase tracking-wider text-steel">
                    <th className="px-2 py-1.5 text-left">Projet</th>
                    <th className="px-2 py-1.5 text-right">Effectif M / AM</th>
                    <th className="px-2 py-1.5 text-right">Activités</th>
                    <th className="px-2 py-1.5 text-right">Terminées</th>
                    <th className="px-2 py-1.5 text-right">En cours</th>
                    <th className="px-2 py-1.5 text-right">En attente</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {s.reportProjects.map((p) => {
                    const x = projectSummary(r, p);
                    return (
                      <tr key={p} className="border-t border-navy-800">
                        <td className="px-2 py-1.5 font-bold">{p}</td>
                        <td className="px-2 py-1.5 text-right">
                          {persons(r, p, 0)} / {persons(r, p, 1)}
                        </td>
                        <td className="px-2 py-1.5 text-right">{x.activites}</td>
                        <td className="px-2 py-1.5 text-right text-emerald-300">{x.terminees}</td>
                        <td className="px-2 py-1.5 text-right text-sky-300">{x.enCours}</td>
                        <td className="px-2 py-1.5 text-right text-amber-300">{x.attente}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* ---------------- Effectif */}
          <section className="rounded-lg border border-navy-700 bg-navy-900/80">
            <SectionTitle
              right={
                <div className="flex items-center gap-3">
                  <div className="w-64">
                    <Toggle label="Calcul auto depuis la main-d’œuvre" checked={!!r.autoEffectif} onChange={(v) => patch((x) => ({ ...x, autoEffectif: v }))} />
                  </div>
                  <span className="text-sm font-bold text-accent">{hours} h</span>
                </div>
              }
            >
              Effectif / main-d’œuvre
            </SectionTitle>
            {r.autoEffectif && (
              <p className="border-b border-navy-800 px-4 py-1.5 text-[11px] text-slate-400">
                <b className="text-sky-300">{s.reportProjects.join(', ')}</b> : calculé depuis la colonne Main-d’œuvre des activités (chef d’atelier et contremaître = 1 si le projet a au moins une
                activité, sinon 0).{' '}
                <b className="text-accent">
                  {s.effectifProjects
                    .filter((p) => !s.reportProjects.includes(p.name))
                    .map((p) => p.name)
                    .join(', ') || '—'}
                </b>{' '}
                : à saisir.
              </p>
            )}
            <div className="max-h-[430px] overflow-auto p-2">
              <table className="w-full text-center text-xs">
                <thead className="sticky top-0 bg-navy-900">
                  <tr className="text-[10.5px] uppercase tracking-wider text-steel">
                    <th className="px-1 py-1 text-left">Métier</th>
                    {s.effectifProjects.map((p) => (
                      <th key={p.name} colSpan={2} className="border-l border-navy-700 px-1 py-1">
                        {p.name}
                        <div className="font-normal normal-case text-slate-500">
                          {p.hours[0]} h · {p.hours[1]} h
                        </div>
                        <div className={`mt-0.5 rounded px-1 text-[9px] font-bold normal-case tracking-normal ${isAuto(p.name) ? 'bg-sky-500/15 text-sky-300' : 'bg-accent/15 text-accent'}`}>
                          {isAuto(p.name) ? 'auto' : 'à saisir'}
                        </div>
                      </th>
                    ))}
                    <th className="border-l border-navy-700 px-1 py-1">Heures</th>
                  </tr>
                  <tr className="text-[10px] text-slate-500">
                    <th />
                    {s.effectifProjects.map((p) => (
                      <th key={p.name} colSpan={2} className="border-l border-navy-700">
                        <span className="inline-block w-1/2">M</span>
                        <span className="inline-block w-1/2">AM</span>
                      </th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {metiers.map((m) => {
                    const h = s.effectifProjects.reduce((t, p) => t + (r.effectif[m]?.[p.name]?.[0] || 0) * p.hours[0] + (r.effectif[m]?.[p.name]?.[1] || 0) * p.hours[1], 0);
                    return (
                      <tr key={m} className="border-t border-navy-800">
                        <td className="whitespace-nowrap px-1 py-0.5 text-left text-[11.5px] text-slate-300">{m}</td>
                        {s.effectifProjects.map((p) =>
                          ([0, 1] as const).map((half) => (
                            <td key={p.name + half} className={`px-0.5 py-0.5 ${half === 0 ? 'border-l border-navy-700' : ''}`}>
                              {isAuto(p.name) ? (
                                <span className={`inline-block w-10 py-0.5 text-center text-xs ${r.effectif[m]?.[p.name]?.[half] ? 'font-semibold text-sky-200' : 'text-slate-700'}`}>
                                  {r.effectif[m]?.[p.name]?.[half] || '·'}
                                </span>
                              ) : (
                                <input
                                  type="number"
                                  min={0}
                                  className="w-10 rounded border border-navy-700 bg-navy-950 py-0.5 text-center text-xs focus:border-accent focus:outline-none"
                                  value={r.effectif[m]?.[p.name]?.[half] || ''}
                                  onChange={(e) => setEff(m, p.name, half, Math.max(0, +e.target.value || 0))}
                                />
                              )}
                            </td>
                          )),
                        )}
                        <td className="border-l border-navy-700 px-1 font-semibold text-accent">{h || ''}</td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-navy-600 bg-navy-850 font-bold">
                    <td className="px-1 py-1 text-left">TOTAL</td>
                    {s.effectifProjects.map((p) =>
                      ([0, 1] as const).map((half) => (
                        <td key={p.name + half} className={half === 0 ? 'border-l border-navy-700' : ''}>
                          {persons(r, p.name, half)}
                        </td>
                      )),
                    )}
                    <td className="border-l border-navy-700 text-accent">{hours} h</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* ---------------- Part journey (operations done today, pieces waiting) */}
        <JourneyDaySection projects={s.reportProjects} date={r.date} readOnly={ro} />

        {/* ---------------- Activities per project */}
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle right={<span className="text-xs text-slate-500">Le statut est calculé automatiquement à partir de l’avancement (100 % = terminé)</span>}>
            Travaux journaliers — activités du jour
          </SectionTitle>
          <div className="space-y-5 p-3">
            {s.reportProjects.map((p) => (
              <div key={p}>
                <h3 className="mb-1 rounded bg-accent/10 px-2 py-1 text-xs font-bold tracking-[0.12em] text-accent">{p}</h3>
                <ActivityTable type="ACTIVITE" projet={p} {...tableProps} />
                <h4 className="mb-1 mt-3 px-2 text-[11px] font-bold uppercase tracking-wider text-amber-300/80">Éléments en attente — {p}</h4>
                <ActivityTable type="ATTENTE" projet={p} {...tableProps} />
              </div>
            ))}
          </div>
        </section>

        {/* ---------------- Next / problems / HSE */}
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Suite des travaux, problèmes & HSE</SectionTitle>
          <div className="space-y-3 p-4">
            {s.reportProjects.map((p) => (
              <div key={p} className="grid gap-3 md:grid-cols-[60px_1fr_1fr]">
                <span className="pt-2 text-sm font-bold">{p}</span>
                <textarea
                  rows={2}
                  className={inputCls}
                  placeholder="Activités prévues — prochain jour ouvré"
                  value={r.next[p] ?? ''}
                  onChange={(e) => patch((x) => ({ ...x, next: { ...x.next, [p]: e.target.value } }))}
                />
                <textarea
                  rows={2}
                  className={inputCls}
                  placeholder="Problèmes / action client requise"
                  value={r.problems[p] ?? ''}
                  onChange={(e) => patch((x) => ({ ...x, problems: { ...x.problems, [p]: e.target.value } }))}
                />
              </div>
            ))}
            <div className="grid grid-cols-2 gap-3 border-t border-navy-700 pt-3 md:grid-cols-5">
              {(
                [
                  ['accidents', 'Accidents avec arrêt'],
                  ['presqu', 'Presqu’accidents'],
                  ['cq', 'Contrôles CQ'],
                  ['nc', 'NC émises'],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label}>
                  <input type="number" min={0} className={inputCls} value={r.hse[k]} onChange={(e) => patch((x) => ({ ...x, hse: { ...x.hse, [k]: Math.max(0, +e.target.value || 0) } }))} />
                </Field>
              ))}
              <Field label="Remarques HSE / qualité">
                <input className={inputCls} value={r.hse.remarques} onChange={(e) => patch((x) => ({ ...x, hse: { ...x.hse, remarques: e.target.value } }))} />
              </Field>
            </div>
          </div>
        </section>
      </fieldset>

      {/* ---------------- Photo report */}
      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <SectionTitle
          right={
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">{ro ? 'Cliquez une photo pour l’agrandir' : 'Bouton + sur chaque ligne · cliquez une photo pour l’annoter'}</span>
              {r.photos.length > 0 && !ro && (
                <button
                  type="button"
                  className="rounded border border-accent/50 px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10"
                  onClick={() => {
                    const all = r.photos.every((p) => p.annotate);
                    patch((x) => ({ ...x, photos: x.photos.map((p) => ({ ...p, annotate: !all })) }));
                    toast(all ? 'Annotations retirées de toutes les photos.' : 'Toutes les photos seront annotées (Projet / Repère / Tâche de leur ligne).', 'success');
                  }}
                >
                  {r.photos.every((p) => p.annotate) ? 'Retirer les annotations' : 'Annoter toutes les photos'}
                </button>
              )}
            </div>
          }
        >
          Reportage photographique · {r.photos.length}
        </SectionTitle>
        <div className="space-y-4 p-4">
          {[...s.reportProjects, ''].map((p) => {
            const list = r.photos.filter((ph) => (r.activities.find((a) => a.id === ph.activityId)?.projet ?? '') === p);
            if (!list.length) return null;
            return (
              <div key={p}>
                <h3 className="mb-2 text-xs font-bold tracking-[0.12em] text-accent">{p || 'Photos non rattachées à une activité'}</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {list.map((ph) => (
                    <figure key={ph.id} className={`overflow-hidden rounded-md border-2 ${isWaitingPhoto(ph.activityId) ? 'border-orange-500 bg-orange-500/15' : 'border-navy-700 bg-navy-950'}`}>
                      <div className="relative">
                        <Thumb id={ph.id} onClick={() => onPhoto(ph.id)} className="block aspect-[4/3] h-auto w-full border-0" />
                        {ph.annotate && <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-accent px-1.5 text-[10px] font-bold text-white">ANNOTÉE</span>}
                        {isWaitingPhoto(ph.activityId) && (
                          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-amber-400 px-1.5 text-[10px] font-bold text-black">EN ATTENTE</span>
                        )}
                      </div>
                      <input
                        className={`${cellCls} text-center text-xs ${isWaitingPhoto(ph.activityId) ? 'bg-amber-400/90 font-bold text-black' : ''}`}
                        value={ph.caption}
                        readOnly={ro}
                        onChange={(e) => patch((x) => ({ ...x, photos: x.photos.map((q) => (q.id === ph.id ? { ...q, caption: e.target.value } : q)) }))}
                        title="Légende dans le rapport Excel"
                      />
                    </figure>
                  ))}
                </div>
              </div>
            );
          })}
          {!r.photos.length && <p className="text-sm text-slate-500">Aucune photo. Utilisez le bouton + sur une ligne d’activité, ou « Photos d’un projet » en haut de la page.</p>}
        </div>
      </section>

      <p className="text-center text-xs text-slate-500">
        Rapport du {frDate(r.date)} · {ro ? 'consultation (lecture seule)' : `enregistré automatiquement${rs.saving ? ' …' : ''}`}
      </p>
    </div>
  );
}
