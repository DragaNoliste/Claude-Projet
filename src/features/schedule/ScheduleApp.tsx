/**
 * Planning page (Primavera style): Gantt, crew histogram, activity detail, confirmations, calendar and settings.
 * Local mode only (the planning is stored by the local server). Calculations: src/core/schedule.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../account/auth';
import { versionedKv } from '../../shared/db';
import { Button, Field, inputCls, Modal, Segmented, toast } from '../../shared/ui';
import { downloadBlob } from '../photos/exporter';
import { useLive, type LiveEvent } from '../../shared/live';
import {
  computeSchedule,
  defaultSchedule,
  frDate,
  isoWeekOf,
  moveActivity,
  nextWorkday,
  overallProgress,
  pendingConfirmations,
  plannedCrew,
  saveBaseline,
  toISO,
  withHoliday,
  LINK_TYPES,
  type Activity,
  type ScheduleDoc,
  type TankPartsDoc,
} from '../../core';
import { autoFor, declareOnServer, decideOnServer, getSchedule, loadActualCrew, loadTankFigures, saveSchedule, type Stored, type TankFigs } from './api';
import { COLUMNS, DEFAULT_COLS, Gantt, type ColKey, type Zoom } from './Gantt';
import { CrewHistogram } from './CrewHistogram';

const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const STAGE_NAMES: Record<string, string> = { cutting: 'Débitage', bevelling: 'Chanfreinage', bending: 'Roulage', assembly: 'Assemblage', welding: 'Soudage', ndt: 'CND', painting: 'Peinture', delivery: 'Livraison' };
type Tab = 'gantt' | 'confirm' | 'settings';

/** Project names that have parts loaded (the schedule follows those projects). */
export function useProjects() {
  const [projects, setProjects] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    versionedKv
      .listVersioned<TankPartsDoc>('partprogress:')
      .then((rows) => live && setProjects([...new Set(rows.map(([, d]) => d?.project).filter((p): p is string => !!p))].sort()))
      .catch(() => live && setProjects([]));
    return () => {
      live = false;
    };
  }, []);
  return projects;
}

/** The schedule of a project with everything the screens need; saves are queued and carry the version they started from. */
export function useSchedule(project: string | null) {
  const [stored, setStored] = useState<Stored | null>(null);
  const [figs, setFigs] = useState<TankFigs>(new Map());
  const [crew, setCrew] = useState<Map<string, number>>(new Map());
  const [error, setError] = useState('');
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const version = useRef<number | null>(null);

  const reload = useCallback(async () => {
    if (!project) return;
    try {
      const [s, f, c] = await Promise.all([getSchedule(project), loadTankFigures(project), loadActualCrew(project)]);
      version.current = s.updated;
      setStored(s);
      setFigs(f);
      setCrew(c);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [project]);
  useEffect(() => {
    setStored(null);
    void reload();
  }, [reload]);
  useLive(
    useCallback(
      (e: LiveEvent) => {
        if (e.key === '*' || (typeof e.key === 'string' && (e.key.startsWith('schedule:') || e.key.startsWith('partprogress:') || e.key.startsWith('report:')))) void reload();
      },
      [reload],
    ),
  );

  /** Saves a whole new plan (manager / administrator). Shown at once, then confirmed by the server. */
  const commit = useCallback(
    (next: ScheduleDoc) => {
      if (!project) return;
      setStored((s) => ({ doc: next, updated: s?.updated ?? null }));
      queue.current = queue.current.then(async () => {
        try {
          const r = await saveSchedule(project, next, version.current ?? 'new');
          if ('conflict' in r) {
            toast('Quelqu’un a modifié le planning en même temps : sa version est affichée, recommencez votre changement.', 'error');
            version.current = r.updated;
            setStored({ doc: r.doc, updated: r.updated });
          } else {
            version.current = r.updated;
          }
        } catch (e) {
          toast((e as Error).message, 'error');
          await reload();
        }
      });
    },
    [project, reload],
  );
  /** Server-side actions that return the new plan. */
  const act = useCallback(
    async (fn: () => Promise<{ doc: ScheduleDoc; updated: number }>) => {
      try {
        const r = await fn();
        version.current = r.updated;
        setStored({ doc: r.doc, updated: r.updated });
        return true;
      } catch (e) {
        toast((e as Error).message, 'error');
        await reload();
        return false;
      }
    },
    [reload],
  );
  return { stored, figs, crew, error, reload, commit, act };
}

export function ScheduleApp() {
  const auth = useAuth();
  const projects = useProjects();
  const [project, setProject] = useState<string | null>(() => localStorage.getItem('ipa-schedule-project'));
  useEffect(() => {
    if (projects?.length && (!project || !projects.includes(project))) setProject(projects[0]);
  }, [projects, project]);
  useEffect(() => {
    if (project) localStorage.setItem('ipa-schedule-project', project);
  }, [project]);

  if (auth.cloud) {
    return (
      <div className="mx-auto max-w-3xl p-6 text-center text-slate-300">
        <h2 className="text-lg font-bold text-white">Planning</h2>
        <p className="mt-2">Disponible en mode local : le planning est enregistré par le serveur de l’entreprise.</p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1700px] space-y-3 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h2 className="text-lg font-bold text-white">Planning</h2>
          <p className="text-xs text-slate-400">Chemin critique, références, avancement réel des ateliers et confirmation des dates réelles.</p>
        </div>
        {projects && projects.length > 0 && (
          <select aria-label="Projet" className={`${inputCls} w-auto`} value={project ?? ''} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
      </div>
      {projects && !projects.length && <p className="rounded-lg border border-navy-700 bg-navy-900/60 p-4 text-sm text-slate-300">Aucun projet avec des pièces. Chargez d’abord les pièces dans Avancement → Saisie par pièce.</p>}
      {project && <ProjectSchedule key={project} project={project} />}
    </div>
  );
}

function ProjectSchedule({ project }: { project: string }) {
  const auth = useAuth();
  const manager = auth.isManager;
  const s = useSchedule(project);
  const [tab, setTab] = useState<Tab>('gantt');
  const [zoom, setZoom] = useState<Zoom>('week');
  const [cols, setCols] = useState<ColKey[]>(DEFAULT_COLS);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const who = auth.user?.name ?? 'Utilisateur';
  const today = toISO(new Date());
  const doc = s.stored?.doc ?? null;

  const auto = useMemo(() => (doc ? autoFor(doc, s.figs) : {}), [doc, s.figs]);
  const result = useMemo(() => (doc ? computeSchedule(doc, { auto, dataDate: doc.dataDate ?? today }) : null), [doc, auto, today]);
  const tankName = useCallback((code: string) => s.figs.get(code)?.name ?? code, [s.figs]);

  if (s.error) return <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{s.error}</p>;
  if (!s.stored) return <p className="p-4 text-sm text-slate-400">Chargement…</p>;

  if (!doc) {
    return (
      <div className="rounded-lg border border-navy-700 bg-navy-900/70 p-6 text-center">
        <p className="text-sm text-slate-200">Aucun planning pour le projet {project}.</p>
        <p className="mt-1 text-xs text-slate-400">Le modèle crée, pour chaque réservoir ({s.figs.size}), les activités d’atelier : débitage, chanfreinage, roulage, assemblage, soudage, CND, peinture, livraison. Vous pourrez tout modifier.</p>
        {manager ? (
          <Button className="mt-3" variant="primary" icon="plus" onClick={() => setCreating(true)} disabled={!s.figs.size}>
            Créer le planning
          </Button>
        ) : (
          <p className="mt-3 text-xs text-slate-500">Seuls l’administrateur et les managers créent le planning.</p>
        )}
        <CreateModal
          open={creating}
          onClose={() => setCreating(false)}
          onCreate={(start, end) => {
            const d = defaultSchedule(
              project,
              [...s.figs.entries()].map(([code, t]) => ({ code, name: t.name, kg: t.kg })),
              start,
              end || undefined,
            );
            s.commit({ ...d, log: [{ at: new Date().toISOString(), by: who, id: '', what: 'Planning créé' }] });
            setCreating(false);
          }}
          today={today}
        />
      </div>
    );
  }

  const pending = pendingConfirmations(doc);
  const rows = result && result.ok ? result.rows : [];
  const sel = selected ? doc.activities.find((a) => a.id === selected) : undefined;
  const from = result && result.ok ? result.start : doc.projectStart;
  const to = result && result.ok ? result.finish : doc.projectStart;
  const planned = result && result.ok ? plannedCrew(doc, rows, from, to) : [];
  const overall = result && result.ok ? overallProgress(doc, rows) : 0;
  const lateCount = rows.filter((r) => r.status === 'late').length;
  const critCount = rows.filter((r) => r.critical).length;

  const edit = (fn: (d: ScheduleDoc) => ScheduleDoc) => manager && s.commit(fn(doc));
  const logged = (d: ScheduleDoc, id: string, what: string): ScheduleDoc => ({ ...d, log: [...d.log, { at: new Date().toISOString(), by: who, id, what }].slice(-500) });

  return (
    <>
      {/* key figures */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Card label="Avancement global" value={`${fr(overall * 100)} %`} sub="pondéré durée × effectif" />
        <Card label="Fin prévue" value={result && result.ok ? frDate(result.finish) : '—'} sub={doc.contractEnd ? `contrat : ${frDate(doc.contractEnd)}` : 'pas de date contractuelle'} />
        <Card
          label="Retard sur le contrat"
          value={result && result.ok && result.delayToContract !== null ? `${result.delayToContract > 0 ? '+' : ''}${result.delayToContract} j` : '—'}
          tone={result && result.ok && (result.delayToContract ?? 0) > 0 ? 'text-red-300' : 'text-emerald-300'}
          sub="jours calendaires"
        />
        <Card label="Écart / référence" value={result && result.ok && result.delayToBaseline !== null ? `${result.delayToBaseline > 0 ? '+' : ''}${result.delayToBaseline} j ouvrés` : 'pas de référence'} tone={result && result.ok && (result.delayToBaseline ?? 0) > 0 ? 'text-red-300' : 'text-white'} sub={doc.baseline ? `enregistrée le ${frDate(doc.baseline.savedAt.slice(0, 10))} par ${doc.baseline.by}` : 'Enregistrez la référence'} />
        <Card label="Activités" value={`${critCount} critiques · ${lateCount} en retard`} sub={`${doc.activities.length} activités · ${pending.length} à confirmer`} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'gantt', label: 'Gantt' },
            { value: 'confirm', label: `À confirmer (${pending.length})` },
            { value: 'settings', label: 'Calendrier et réglages' },
          ]}
        />
        {tab === 'gantt' && (
          <>
            <div className="w-56">
              <Segmented<Zoom> value={zoom} onChange={setZoom} options={[{ value: 'day', label: 'Jour' }, { value: 'week', label: 'Semaine' }, { value: 'month', label: 'Mois' }]} />
            </div>
            <details className="relative">
              <summary className="cursor-pointer rounded-md border border-navy-600 px-3 py-1.5 text-xs text-slate-300">Colonnes</summary>
              <div className="absolute z-30 mt-1 w-44 rounded-md border border-navy-600 bg-navy-900 p-2 shadow-xl">
                {COLUMNS.map((c) => (
                  <label key={c.key} className="flex items-center gap-2 py-0.5 text-xs text-slate-200">
                    <input type="checkbox" checked={cols.includes(c.key)} onChange={(e) => setCols((v) => (e.target.checked ? COLUMNS.map((x) => x.key).filter((k) => k === c.key || v.includes(k)) : v.filter((k) => k !== c.key)))} />
                    {c.label}
                  </label>
                ))}
              </div>
            </details>
          </>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {manager && result && result.ok && (
            <Button
              size="sm"
              onClick={() => {
                if (doc.baseline && !confirm('Remplacer la référence actuelle par les dates prévues d’aujourd’hui ?')) return;
                s.commit(saveBaseline(doc, rows, who, new Date().toISOString()));
                toast('Référence enregistrée.', 'success');
              }}
            >
              Enregistrer la référence
            </Button>
          )}
          {manager && (
            <Button
              size="sm"
              icon="plus"
              onClick={() => {
                const n = doc.activities.length + 1;
                const id = `a${Date.now().toString(36)}`;
                const a: Activity = { id, code: `ACT-${n}`, name: 'Nouvelle activité', tank: sel?.tank ?? doc.activities[0]?.tank ?? null, duration: 3, deps: [], crew: 2 };
                s.commit(logged({ ...doc, activities: [...doc.activities, a] }, id, 'activité ajoutée'));
                setSelected(id);
              }}
            >
              Activité
            </Button>
          )}
          <Button
            size="sm"
            icon="download"
            disabled={exporting || !result || !result.ok}
            onClick={async () => {
              if (!result || !result.ok) return;
              setExporting(true);
              try {
                const { buildScheduleWorkbook, scheduleFileName } = await import('./scheduleExport');
                const bytes = await buildScheduleWorkbook({ doc, result, tankName, planned, by: who, now: new Date() });
                downloadBlob(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), scheduleFileName(project, new Date()));
              } catch (e) {
                toast(`Export impossible : ${(e as Error).message}`, 'error');
              } finally {
                setExporting(false);
              }
            }}
          >
            Exporter vers Excel
          </Button>
        </div>
      </div>

      {result && !result.ok && <p className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{result.error}</p>}
      {result && result.ok && result.warnings.length > 0 && (
        <details className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
          <summary className="cursor-pointer">{result.warnings.length} avertissement(s)</summary>
          <ul className="mt-1 list-disc pl-5">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}

      {tab === 'gantt' && result && result.ok && (
        <>
          <Gantt doc={doc} rows={rows} today={today} zoom={zoom} cols={cols} selected={selected} canMove={manager} onSelect={setSelected} onMove={(id, start) => edit((d) => moveActivity(d, id, start, who, new Date().toISOString()))} tankName={tankName} />
          <Legend manager={manager} />
          {sel && <ActivityPanel key={sel.id} act={sel} doc={doc} row={result.byId.get(sel.id)} manager={manager} canDeclare={auth.canEdit} stageLinked={sel.id in auto} onChange={(next) => edit((d) => logged({ ...d, activities: d.activities.map((a) => (a.id === next.id ? next : a)) }, next.id, `${next.code} modifiée`))} onDelete={() => { edit((d) => logged({ ...d, activities: d.activities.filter((a) => a.id !== sel.id).map((a) => ({ ...a, deps: a.deps.filter((x) => x.from !== sel.id) })) }, sel.id, `${sel.code} supprimée`)); setSelected(null); }} onDeclare={(change) => s.act(() => declareOnServer(project, sel.id, change))} />}
          <CrewHistogram planned={planned} actual={s.crew} today={today} />
          <details className="rounded-lg border border-navy-700 bg-navy-900/60 p-3 text-xs text-slate-300">
            <summary className="cursor-pointer font-semibold text-slate-200">Historique des modifications ({doc.log.length})</summary>
            <ul className="mt-2 max-h-60 space-y-0.5 overflow-auto">
              {[...doc.log].reverse().map((l, i) => (
                <li key={i}>
                  <span className="text-slate-500">{new Date(l.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span> · {l.by} · {l.what}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}

      {tab === 'confirm' && <ConfirmList doc={doc} manager={manager} onDecide={(id, d, reason) => s.act(() => decideOnServer(project, id, d, reason))} onOpen={(id) => { setSelected(id); setTab('gantt'); }} />}
      {tab === 'settings' && <Settings doc={doc} manager={manager} onChange={(d) => edit(() => logged(d, '', 'réglages modifiés'))} />}
    </>
  );
}

function Card({ label, value, sub, tone = 'text-white' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">{label}</p>
      <p className={`mt-0.5 text-xl font-bold tabular-nums ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400">{sub}</p>}
    </div>
  );
}

function Legend({ manager }: { manager: boolean }) {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
      <span><b className="text-accent">▬</b> chemin critique</span>
      <span><b className="text-brand-light">▬</b> activité (avancement plein)</span>
      <span><b className="text-slate-500">▬</b> référence</span>
      <span><b className="text-emerald-300">▬</b> réel</span>
      <span><b className="text-amber-300">◆</b> jalon</span>
      {manager && <span>Glissez une barre pour la décaler (début au plus tôt).</span>}
    </p>
  );
}

function CreateModal({ open, onClose, onCreate, today }: { open: boolean; onClose: () => void; onCreate: (start: string, end: string) => void; today: string }) {
  const [start, setStart] = useState(nextWorkday({ workDays: [1, 2, 3, 4, 5, 6], holidays: [] }, today));
  const [end, setEnd] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Créer le planning">
      <div className="space-y-3 text-left">
        <Field label="Début du projet">
          <input type="date" className={inputCls} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Date de fin contractuelle (facultatif)">
          <input type="date" className={inputCls} value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" disabled={!start} onClick={() => onCreate(start, end)}>
            Créer
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ActivityPanel({ act, doc, row, manager, canDeclare, stageLinked, onChange, onDelete, onDeclare }: { act: Activity; doc: ScheduleDoc; row?: { start: string; finish: string; totalFloat: number; freeFloat: number; progress: number }; manager: boolean; canDeclare: boolean; stageLinked: boolean; onChange: (a: Activity) => void; onDelete: () => void; onDeclare: (c: { actualStart?: string | null; actualFinish?: string | null; progress?: number | null }) => Promise<boolean> }) {
  const [a, setA] = useState(act);
  const [rs, setRs] = useState(act.actualStart ?? '');
  const [rf, setRf] = useState(act.actualFinish ?? '');
  const [pr, setPr] = useState(act.progress === undefined ? '' : String(Math.round(act.progress * 100)));
  const dirty = JSON.stringify(a) !== JSON.stringify(act);
  const others = doc.activities.filter((x) => x.id !== act.id);
  const num = (v: string) => (v === '' ? 0 : Number(v.replace(',', '.')) || 0);
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-3" aria-label={`Activité ${act.code}`}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 className="text-sm font-bold text-white">{act.code} · {act.name}</h3>
        {row && <span className="text-xs text-slate-400">{frDate(row.start)} → {frDate(row.finish)} · marge totale {row.totalFloat} j · marge libre {row.freeFloat} j · {fr(row.progress * 100)} %{stageLinked ? ' (avancement réel des ateliers)' : ''}</span>}
        {act.confirm && <span className={`rounded px-1.5 py-0.5 text-[11px] ${act.confirm.state === 'pending' ? 'bg-amber-500/20 text-amber-200' : act.confirm.state === 'rejected' ? 'bg-red-500/20 text-red-200' : 'bg-emerald-500/15 text-emerald-200'}`}>{act.confirm.state === 'pending' ? `à confirmer (déclaré par ${act.confirm.claim?.by})` : act.confirm.state === 'rejected' ? `rejeté par ${act.confirm.decidedBy}${act.confirm.reason ? ` : ${act.confirm.reason}` : ''}` : `confirmé${act.confirm.decidedBy ? ` par ${act.confirm.decidedBy}` : ''}`}</span>}
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <fieldset disabled={!manager} className="space-y-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-steel">Prévu {manager ? '' : '(lecture seule)'}</legend>
          <div className="grid grid-cols-[1fr_5rem_5rem] gap-2">
            <Field label="Nom"><input className={inputCls} value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} /></Field>
            <Field label="Durée (j)"><input className={inputCls} inputMode="numeric" disabled={a.milestone} value={a.duration} onChange={(e) => setA({ ...a, duration: Math.max(0, Math.round(num(e.target.value))) })} /></Field>
            <Field label="Effectif"><input className={inputCls} inputMode="numeric" value={a.crew} onChange={(e) => setA({ ...a, crew: Math.max(0, Math.round(num(e.target.value))) })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Étape d’atelier (avancement automatique)">
              <select className={inputCls} value={a.stage ?? ''} onChange={(e) => setA({ ...a, stage: (e.target.value || undefined) as Activity['stage'] })}>
                <option value="">Aucune (saisie manuelle)</option>
                {Object.entries(STAGE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <label className="mt-6 flex items-center gap-2 text-xs text-slate-200"><input type="checkbox" checked={!!a.milestone} onChange={(e) => setA({ ...a, milestone: e.target.checked || undefined })} /> Jalon (durée 0)</label>
          </div>
          <div>
            <p className="mb-1 text-xs text-slate-400">Prédécesseurs (type et décalage en jours ouvrés)</p>
            {a.deps.map((d, i) => (
              <div key={i} className="mb-1 flex gap-1">
                <select className={inputCls} value={d.from} onChange={(e) => setA({ ...a, deps: a.deps.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)) })}>
                  {others.map((o) => <option key={o.id} value={o.id}>{o.code}</option>)}
                </select>
                <select className={`${inputCls} w-20`} value={d.type} onChange={(e) => setA({ ...a, deps: a.deps.map((x, j) => (j === i ? { ...x, type: e.target.value as Activity['deps'][0]['type'] } : x)) })}>
                  {LINK_TYPES.map((t) => <option key={t}>{t}</option>)}
                </select>
                <input aria-label="Décalage" className={`${inputCls} w-16`} inputMode="numeric" value={d.lag} onChange={(e) => setA({ ...a, deps: a.deps.map((x, j) => (j === i ? { ...x, lag: Math.round(num(e.target.value.replace(/^-$/, '0'))) } : x)) })} />
                <Button size="sm" variant="ghost" aria-label="Retirer le lien" onClick={() => setA({ ...a, deps: a.deps.filter((_, j) => j !== i) })}>×</Button>
              </div>
            ))}
            <Button size="sm" disabled={!others.length} onClick={() => setA({ ...a, deps: [...a.deps, { from: others.find((o) => !a.deps.some((d) => d.from === o.id))?.id ?? others[0].id, type: 'FS', lag: 0 }] })}>+ Prédécesseur</Button>
          </div>
          {manager && (
            <div className="flex gap-2 pt-1">
              <Button variant="primary" size="sm" disabled={!dirty} onClick={() => onChange(a)}>Appliquer</Button>
              <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setA(act)}>Annuler</Button>
              <Button size="sm" variant="danger" className="ml-auto" onClick={() => confirm(`Supprimer l’activité ${act.code} ?`) && onDelete()}>Supprimer</Button>
            </div>
          )}
        </fieldset>
        <fieldset disabled={!canDeclare} className="space-y-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-steel">Réel {manager ? '(confirmé tout de suite)' : '(sera à confirmer par un chef)'}</legend>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Début réel"><input type="date" className={inputCls} value={rs} onChange={(e) => setRs(e.target.value)} /></Field>
            <Field label="Fin réelle"><input type="date" className={inputCls} value={rf} onChange={(e) => setRf(e.target.value)} /></Field>
            <Field label={stageLinked ? 'Avancement (automatique)' : 'Avancement %'}><input className={inputCls} inputMode="numeric" disabled={stageLinked} value={pr} onChange={(e) => setPr(e.target.value)} /></Field>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={async () => {
              const ok = await onDeclare({ actualStart: rs || null, actualFinish: rf || null, progress: stageLinked || pr === '' ? undefined : Math.min(1, Math.max(0, num(pr) / 100)) });
              if (ok) toast(manager ? 'Enregistré.' : 'Enregistré : à confirmer par un chef.', 'success');
            }}
          >
            {manager ? 'Enregistrer le réel' : 'Déclarer'}
          </Button>
        </fieldset>
      </div>
    </section>
  );
}

function ConfirmList({ doc, manager, onDecide, onOpen }: { doc: ScheduleDoc; manager: boolean; onDecide: (id: string, d: 'confirm' | 'reject', reason: string) => Promise<boolean>; onOpen: (id: string) => void }) {
  const items = pendingConfirmations(doc);
  const [reject, setReject] = useState<{ id: string; reason: string } | null>(null);
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/70 p-3" aria-label="Activités à confirmer">
      <h3 className="text-sm font-bold text-white">À confirmer ({items.length})</h3>
      {!items.length && <p className="mt-2 text-sm text-slate-400">Rien à confirmer.</p>}
      <ul className="mt-2 space-y-2">
        {items.map((a) => {
          const c = a.confirm!.claim!;
          return (
            <li key={a.id} className="rounded-md border border-navy-700 bg-navy-850 p-2 text-sm text-slate-200">
              <button type="button" className="font-semibold text-white underline-offset-2 hover:underline" onClick={() => onOpen(a.id)}>{a.code}</button> · {a.name}
              <p className="text-xs text-slate-400">
                Déclaré par {c.by} le {new Date(c.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} : {c.after.actualStart ? `début ${frDate(c.after.actualStart)}` : 'sans début'}
                {c.after.actualFinish ? `, fin ${frDate(c.after.actualFinish)}` : ''}
                {c.after.progress !== undefined ? `, ${fr(c.after.progress * 100)} %` : ''}
              </p>
              {manager && (
                <div className="mt-1 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" onClick={() => void onDecide(a.id, 'confirm', '')}>Confirmer</Button>
                  <Button size="sm" variant="danger" onClick={() => setReject({ id: a.id, reason: '' })}>Rejeter</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!manager && items.length > 0 && <p className="mt-2 text-xs text-slate-500">Seuls l’administrateur et les managers confirment ou rejettent.</p>}
      <Modal open={!!reject} onClose={() => setReject(null)} title="Rejeter la déclaration">
        <div className="space-y-3 text-left">
          <p className="text-sm text-slate-300">Les anciennes valeurs reviennent. Indiquez la raison (facultatif).</p>
          <input className={inputCls} autoFocus value={reject?.reason ?? ''} onChange={(e) => setReject((r) => r && { ...r, reason: e.target.value })} placeholder="Raison du rejet" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReject(null)}>Annuler</Button>
            <Button variant="danger" onClick={async () => { if (reject) await onDecide(reject.id, 'reject', reject.reason); setReject(null); }}>Rejeter</Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}

function Settings({ doc, manager, onChange }: { doc: ScheduleDoc; manager: boolean; onChange: (d: ScheduleDoc) => void }) {
  const [hol, setHol] = useState('');
  const cal = doc.calendar;
  const setCal = (c: ScheduleDoc['calendar']) => onChange({ ...doc, calendar: c });
  return (
    <section className="grid gap-4 rounded-lg border border-navy-700 bg-navy-900/70 p-3 lg:grid-cols-2" aria-label="Calendrier et réglages">
      <fieldset disabled={!manager} className="space-y-3">
        <legend className="text-sm font-bold text-white">Calendrier de travail</legend>
        <div className="flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <label key={d} className="flex items-center gap-1 text-xs text-slate-200">
              <input type="checkbox" checked={cal.workDays.includes(d)} onChange={(e) => setCal({ ...cal, workDays: e.target.checked ? [...cal.workDays, d].sort() : cal.workDays.filter((x) => x !== d) })} /> {DAYS[d]}
            </label>
          ))}
        </div>
        <div>
          <p className="mb-1 text-xs text-slate-400">Jours fériés ({cal.holidays.length})</p>
          <div className="flex gap-2">
            <input type="date" className={`${inputCls} w-44`} value={hol} onChange={(e) => setHol(e.target.value)} />
            <Button size="sm" disabled={!hol} onClick={() => { setCal(withHoliday(cal, hol, true)); setHol(''); }}>Ajouter</Button>
          </div>
          <ul className="mt-2 flex flex-wrap gap-1">
            {cal.holidays.map((h) => (
              <li key={h} className="rounded bg-navy-800 px-2 py-0.5 text-xs text-slate-200">
                {frDate(h)} <button type="button" aria-label={`Retirer le ${frDate(h)}`} className="ml-1 text-slate-400 hover:text-white" onClick={() => setCal(withHoliday(cal, h, false))} disabled={!manager}>×</button>
              </li>
            ))}
          </ul>
        </div>
      </fieldset>
      <fieldset disabled={!manager} className="space-y-3">
        <legend className="text-sm font-bold text-white">Dates du projet</legend>
        <Field label="Début du projet"><input type="date" className={inputCls} value={doc.projectStart} onChange={(e) => e.target.value && onChange({ ...doc, projectStart: e.target.value })} /></Field>
        <Field label="Fin contractuelle"><input type="date" className={inputCls} value={doc.contractEnd ?? ''} onChange={(e) => onChange({ ...doc, contractEnd: e.target.value || undefined })} /></Field>
        <Field label="Date d’état (avancement mesuré à cette date ; vide = aujourd’hui)">
          <input type="date" className={inputCls} value={doc.dataDate ?? ''} onChange={(e) => onChange({ ...doc, dataDate: e.target.value || undefined })} />
        </Field>
        <p className="text-xs text-slate-500">Semaine ISO de la date d’état : {isoWeekOf(doc.dataDate ?? toISO(new Date())).week}. Le reste à faire est reprogrammé à partir de cette date.</p>
        {!manager && <p className="text-xs text-slate-500">Lecture seule : réservé à l’administrateur et aux managers.</p>}
      </fieldset>
    </section>
  );
}
