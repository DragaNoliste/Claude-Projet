/**
 * Progress entered part by part: the interactive replacement of the weekly Excel follow-up.
 * Tabs: entry (tanks → parts → stages), weeks (close, compare), months, stage weights of the project.
 * All calculations come from src/core (partprogress, partstore, partweeks); this file is only the screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CLIENT_ID, versionedKv } from '../../shared/db';
import { useAuth } from '../account/auth';
import { useLive, type LiveEvent } from '../../shared/live';
import { Button, Field, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { SitePanel } from './SitePage';
import { ReportLinkTab, useReportLink } from './ReportLink';
import { buildPartsWorkbook, exportFileName } from './partsexport';
import { downloadBlob } from '../photos/exporter';
import {
  DEFAULT_STAGE_WEIGHTS,
  STAGES,
  addPart,
  closeWeek,
  compareWeeks,
  currentWeek,
  editPart,
  figuresOf,
  listReceipts,
  listSites,
  listTanks,
  listWeeks,
  loadWeights,
  monthlyProgress,
  partFabrication,
  saveWeights,
  isBinaryStage,
  sectionsOf,
  seedTanks,
  setDeliveredKg,
  setNote,
  setSectionStage,
  setStage,
  updateTank,
  weekLabel,
  weekMonday,
  weightsError,
  type LoadedTank,
  type PartLine,
  type PartResult,
  type StageKey,
  type StageWeights,
  type TankPartsDoc,
  type WeekSnapshot,
} from '../../core';

const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? '—' : `${fr(v * 100, d)} %`);
const pts = (v: number | null, d = 1) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${fr(v * 100, d)} pts`);
const tonnes = (kg: number) => `${fr(kg / 1000, 1)} t`;
const frMonth = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
type Tab = 'saisie' | 'chantier' | 'rapports' | 'semaines' | 'mois' | 'ponderation';
type Target = StageKey | 'delivered';
const PART_KEY = /^(partprogress|partweights|partweek):/;

// ------------------------------------------------------------------ data
function usePartData() {
  const [projects, setProjects] = useState<string[] | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [tanks, setTanks] = useState<LoadedTank[]>([]);
  const [weights, setWeights] = useState<StageWeights>(DEFAULT_STAGE_WEIGHTS);
  const [custom, setCustom] = useState(false);
  const [weeks, setWeeks] = useState<WeekSnapshot[]>([]);
  const reloadAll = useRef<() => void>(() => {});

  const reload = useCallback(async () => {
    try {
      const names = [...new Set((await versionedKv.listVersioned<TankPartsDoc>('partprogress:')).map(([, d]) => d?.project).filter((p): p is string => !!p))].sort();
      setProjects(names);
      const cur = project && names.includes(project) ? project : names[0] ?? null;
      if (cur !== project) setProject(cur);
      if (!cur) {
        setTanks([]);
        setWeeks([]);
        return;
      }
      const [t, w, ws] = await Promise.all([listTanks(versionedKv, cur), loadWeights(versionedKv, cur), listWeeks(versionedKv, cur)]);
      setTanks(t);
      setWeights(w.weights);
      setCustom(w.custom);
      setWeeks(ws);
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
      setProjects((p) => p ?? []);
    }
  }, [project]);
  reloadAll.current = () => void reload();
  useEffect(() => void reload(), [reload]);
  // a change made by someone else (or from another tab): refresh
  useLive(useCallback((e: LiveEvent) => PART_KEY.test(e.key) && e.client !== CLIENT_ID && reloadAll.current(), []));
  return { projects, project, setProject, tanks, setTanks, weights, custom, weeks, reload };
}

// ------------------------------------------------------------------ small pieces
function Bar({ value, className = 'bg-accent' }: { value: number; className?: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-navy-700">
      <div className={`h-full ${className}`} style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  );
}

/** A done / not done stage: one click switches between 0 % and 100 %. A value in between (kept from an old file) is shown and a click completes it. */
function ToggleCell({ value, disabled, onCommit, label }: { value: number; disabled: boolean; onCommit: (v: number) => void; label: string }) {
  const done = value >= 0.999;
  const partial = !done && value > 0;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done ? true : partial ? 'mixed' : false}
      aria-label={label}
      disabled={disabled}
      title={partial ? `${fr(value * 100, 0)} % : cliquer pour terminer` : done ? 'Fait : cliquer pour annuler' : 'Pas fait : cliquer pour valider'}
      onClick={() => onCommit(done ? 0 : 1)}
      className={`inline-flex h-6 w-14 items-center justify-center rounded border text-xs font-bold disabled:cursor-default ${done ? 'border-emerald-400/40 bg-emerald-500/25 text-emerald-200' : partial ? 'border-amber-400/40 bg-amber-500/15 text-amber-200' : 'border-navy-600 text-slate-600 hover:border-slate-400'}`}
    >
      {done ? '✓' : partial ? `${fr(value * 100, 0)} %` : ''}
    </button>
  );
}

/** Delivered weight of the line in kg, like the "Total Weight delivered" column of the Excel file. */
function KgCell({ kg, max, disabled, onCommit, label }: { kg: number; max: number; disabled: boolean; onCommit: (v: number) => void; label: string }) {
  const shown = String(Math.round(kg * 10) / 10);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(n)) return setText(shown);
    const v = Math.min(max, Math.max(0, n));
    if (Math.abs(v - kg) > 0.05) onCommit(v);
    else setText(shown);
  };
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      disabled={disabled}
      value={text}
      title={`0 à ${fr(max, 1)} kg`}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), undefined)}
      onFocus={(e) => e.currentTarget.select()}
      className={`w-20 rounded border border-transparent px-1 py-0.5 text-right text-xs tabular-nums hover:border-navy-500 focus:border-accent focus:outline-none disabled:cursor-default ${kg >= max - 0.05 ? 'bg-emerald-500/20 text-emerald-200' : kg > 0 ? 'bg-amber-500/15 text-amber-200' : 'text-slate-500'}`}
    />
  );
}

/** Free remark of a line (the "Notes" column of the Excel file). */
function NoteCell({ value, disabled, onCommit, label }: { value: string; disabled: boolean; onCommit: (v: string) => void; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      aria-label={label}
      disabled={disabled}
      value={text}
      title={value}
      placeholder={disabled ? '' : '…'}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value.trim() && onCommit(text)}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), undefined)}
      className="w-56 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-slate-300 placeholder:text-slate-600 hover:border-navy-500 focus:border-accent focus:outline-none disabled:cursor-default"
    />
  );
}

/** A stage cell: percent 0..100, saved when the field is left or Enter is pressed. */
function ShareCell({ value, disabled, onCommit, label }: { value: number; disabled: boolean; onCommit: (v: number) => void; label: string }) {
  const shown = String(Math.round(value * 1000) / 10);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(n)) return setText(shown);
    const v = Math.min(100, Math.max(0, n)) / 100;
    if (Math.abs(v - value) > 1e-9) onCommit(v);
    else setText(shown);
  };
  const tone = value >= 0.999 ? 'bg-emerald-500/20 text-emerald-200' : value > 0 ? 'bg-amber-500/15 text-amber-200' : 'text-slate-500';
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      disabled={disabled}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), undefined)}
      onFocus={(e) => e.currentTarget.select()}
      className={`w-14 rounded border border-transparent px-1 py-0.5 text-right text-xs tabular-nums hover:border-navy-500 focus:border-accent focus:outline-none disabled:cursor-default ${tone}`}
    />
  );
}

// ------------------------------------------------------------------ part form
function PartForm({ open, onClose, initial, sections, onSubmit }: { open: boolean; onClose: () => void; initial: PartLine | null; sections: string[]; onSubmit: (v: { rep: string; des: string; section: string; qty: number; kg: number }) => string | null }) {
  const [v, setV] = useState({ rep: '', des: '', section: '', qty: '1', kg: '' });
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setV(initial ? { rep: initial.rep, des: initial.des, section: initial.section, qty: String(initial.qty), kg: String(initial.kg) } : { rep: '', des: '', section: sections[0] ?? '', qty: '1', kg: '' });
      setErr(null);
    }
  }, [open, initial, sections]);
  const submit = () => {
    const e = onSubmit({ rep: v.rep, des: v.des, section: v.section, qty: Number(v.qty.replace(',', '.')), kg: Number(v.kg.replace(',', '.')) });
    if (e) setErr(e);
  };
  return (
    <Modal open={open} onClose={onClose} title={initial ? `Modifier la pièce ${initial.rep}` : 'Ajouter une pièce'}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Repère">
            <input className={inputCls} value={v.rep} onChange={(e) => setV({ ...v, rep: e.target.value })} autoFocus />
          </Field>
          <Field label="Partie du réservoir">
            <input className={inputCls} list="part-sections" value={v.section} onChange={(e) => setV({ ...v, section: e.target.value })} />
            <datalist id="part-sections">
              {sections.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Field>
        </div>
        <Field label="Désignation">
          <input className={inputCls} value={v.des} onChange={(e) => setV({ ...v, des: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantité">
            <input className={inputCls} inputMode="numeric" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} />
          </Field>
          <Field label="Poids de la ligne (kg)" hint="quantité comprise">
            <input className={inputCls} inputMode="decimal" value={v.kg} onChange={(e) => setV({ ...v, kg: e.target.value })} />
          </Field>
        </div>
        {err && <p className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</p>}
        {!initial && <p className="text-xs text-slate-400">La nouvelle pièce démarre à 0 % sur toutes les étapes.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" icon="check" onClick={submit}>
            {initial ? 'Enregistrer' : 'Ajouter'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ load from the Excel follow-up
function LoadModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [project, setProject] = useState('PAP');
  const [res, setRes] = useState<Awaited<ReturnType<typeof import('./partsimport').readPartsWorkbook>> | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setRes(null);
      setName('');
    }
  }, [open]);
  const pick = async (f: File) => {
    setBusy(true);
    try {
      const guess = /[_-]([A-Z]{2,})[-_]W\d+/.exec(f.name)?.[1];
      const p = guess ?? project;
      setProject(p);
      setName(f.name);
      const { readPartsWorkbook } = await import('./partsimport');
      setRes(await readPartsWorkbook(await f.arrayBuffer(), p, f.name));
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const load = async () => {
    if (!res) return;
    setBusy(true);
    try {
      const docs = res.tanks.map((t) => ({ ...t, project: project.trim() }));
      const r = await seedTanks(versionedKv, docs);
      toast(`${r.created.length} réservoir(s) chargé(s)${r.kept.length ? `, ${r.kept.length} déjà présent(s) laissé(s) tels quels` : ''}.`, 'success');
      onDone();
      onClose();
    } catch (e) {
      toast(`Chargement impossible : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Charger les pièces depuis un fichier de suivi" wide>
      <div className="space-y-3">
        <p className="text-sm text-slate-300">
          Choisissez le fichier Excel « Suivi d’avancement … » : le fichier est seulement lu. Les pièces et leur avancement actuel deviennent le point de départ de la saisie. Un réservoir déjà chargé n’est jamais écrasé.
        </p>
        <input ref={ref} type="file" accept=".xlsx,.xlsm" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
        <Button icon="upload" disabled={busy} onClick={() => ref.current?.click()}>
          {name || 'Choisir le fichier…'}
        </Button>
        {busy && <p className="text-sm text-slate-400">Lecture en cours…</p>}
        {res && (
          <>
            <Field label="Nom du projet">
              <input className={inputCls} value={project} onChange={(e) => setProject(e.target.value)} />
            </Field>
            <div className="rounded-md border border-navy-600 bg-navy-950/50 p-3 text-sm">
              <p className="font-semibold text-white">
                {res.tanks.length} réservoirs · {fr(res.lines)} pièces · {tonnes(res.kg)}
              </p>
              {!!res.issues.length && (
                <details className="mt-2 text-xs text-amber-200">
                  <summary className="cursor-pointer">{res.issues.length} remarque(s) sur le fichier</summary>
                  <ul className="mt-1 max-h-40 list-disc space-y-0.5 overflow-auto pl-5">
                    {res.issues.map((i, k) => (
                      <li key={k}>
                        {i.sheet}
                        {i.row ? ` ligne ${i.row}` : ''} : {i.text}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" icon="check" disabled={!res || busy || !project.trim()} onClick={() => void load()}>
            Charger
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ entry tab
function Entry({ project, tanks, weights, canEdit, setTanks, reload }: { project: string; tanks: LoadedTank[]; weights: StageWeights; canEdit: boolean; setTanks: (f: (t: LoadedTank[]) => LoadedTank[]) => void; reload: () => Promise<void> }) {
  const [code, setCode] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [form, setForm] = useState<{ part: PartLine | null } | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const sel = tanks.find((t) => t.doc.code === code) ?? tanks[0];
  const doc = sel?.doc;
  const sections = useMemo(() => (doc ? sectionsOf(doc.parts, weights) : []), [doc, weights]);
  const total = useMemo(() => figuresOf(tanks.flatMap((t) => t.doc.parts), weights), [tanks, weights]);
  const groups = useMemo(() => {
    const m = new Map<string, LoadedTank[]>();
    for (const t of tanks) if (!q || `${t.doc.name} ${t.doc.code} ${t.doc.clientTag}`.toLowerCase().includes(q.toLowerCase())) (m.get(t.doc.group) ?? m.set(t.doc.group, []).get(t.doc.group)!).push(t);
    return [...m.entries()];
  }, [tanks, q]);

  /** Changes the parts of the selected tank: shown at once, saved in order, the saved version replaces the shown one. */
  const apply = (fn: (parts: readonly PartLine[]) => PartResult): string | null => {
    if (!doc) return null;
    const local = fn(doc.parts);
    if (!local.ok) return local.error;
    const c = doc.code;
    setTanks((all) => all.map((t) => (t.doc.code === c ? { ...t, doc: { ...t.doc, parts: local.parts } } : t)));
    queue.current = queue.current
      .then(() => updateTank(versionedKv, project, c, (parts) => fn(parts)))
      .then((r) => {
        if (!r.ok) {
          toast(r.error, 'error');
          return reload();
        }
        setTanks((all) => all.map((t) => (t.doc.code === c ? { ...t, doc: r.doc } : t)));
      })
      .catch((e: Error) => {
        toast(`Enregistrement impossible : ${e.message}`, 'error');
        return reload();
      });
    return null;
  };
  const set = (id: string, target: Target, v: number) => apply((p) => ({ ok: true, parts: setStage(p, [id], target, v) }));
  const setKg = (id: string, kg: number) => apply((p) => ({ ok: true, parts: setDeliveredKg(p, id, kg) }));
  const note = (id: string, text: string) => apply((p) => ({ ok: true, parts: setNote(p, id, text) }));
  const setSection = (section: string, target: Target, v: number) => apply((p) => ({ ok: true, parts: setSectionStage(p, section, target, v) }));

  if (!tanks.length) return null;
  const f = doc ? figuresOf(doc.parts, weights) : null;
  const cols: { key: Target; label: string }[] = [...STAGES.map((s) => ({ key: s.key as Target, label: s.label })), { key: 'delivered', label: 'Livré (kg)' }];

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
      {/* tanks */}
      <aside className="space-y-2 lg:sticky lg:top-[72px] lg:max-h-[calc(100vh-90px)] lg:self-start lg:overflow-auto">
        <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">Projet {project}</p>
          <p className="text-xl font-bold text-white tabular-nums">{pct(total.fabrication)}</p>
          <p className="text-xs text-slate-400">
            fabrication · livré {pct(total.delivered)} · {tonnes(total.kg)}
          </p>
          <div className="mt-2">
            <Bar value={total.fabrication} />
          </div>
        </div>
        <input className={inputCls} placeholder="Chercher un réservoir…" aria-label="Chercher un réservoir" value={q} onChange={(e) => setQ(e.target.value)} />
        {groups.map(([group, list]) => (
          <div key={group} className="rounded-lg border border-navy-700 bg-navy-900/60">
            <p className="border-b border-navy-700 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-steel">{group}</p>
            {list.map((t) => {
              const g = figuresOf(t.doc.parts, weights);
              const on = t.doc.code === doc?.code;
              return (
                <button key={t.doc.code} type="button" onClick={() => setCode(t.doc.code)} className={`block w-full border-b border-navy-800 px-3 py-2 text-left last:border-0 ${on ? 'bg-accent/15' : 'hover:bg-navy-800'}`}>
                  <span className="flex items-baseline justify-between gap-2 text-sm">
                    <span className={`truncate ${on ? 'font-semibold text-white' : 'text-slate-200'}`}>{t.doc.name}</span>
                    <span className="tabular-nums text-xs text-slate-300">{pct(g.fabrication, 0)}</span>
                  </span>
                  <Bar value={g.fabrication} className={g.fabrication >= 0.999 ? 'bg-emerald-400' : 'bg-accent'} />
                </button>
              );
            })}
          </div>
        ))}
      </aside>

      {/* parts */}
      {doc && f && (
        <section className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
            <div className="mr-auto min-w-0">
              <h3 className="truncate text-base font-bold text-white">{doc.name}</h3>
              <p className="text-xs text-slate-400">
                {[doc.clientTag, doc.drawing, `${doc.parts.length} pièces`, tonnes(f.kg)].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="w-40">
              <p className="text-right text-lg font-bold tabular-nums text-white">{pct(f.fabrication)}</p>
              <Bar value={f.fabrication} />
              <p className="mt-0.5 text-right text-[11px] text-slate-400">livré {pct(f.delivered, 0)}</p>
            </div>
            {canEdit && (
              <Button variant="primary" icon="plus" onClick={() => setForm({ part: null })}>
                Ajouter une pièce
              </Button>
            )}
          </div>
          <div className="overflow-x-auto rounded-lg border border-navy-700 bg-navy-900/60">
            <table className="w-full min-w-[1400px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-navy-700 text-left text-[10.5px] uppercase tracking-wider text-steel">
                  <th className="px-2 py-2">Repère</th>
                  <th className="px-2 py-2">Désignation</th>
                  <th className="px-2 py-2 text-right">Qté</th>
                  <th className="px-2 py-2 text-right">kg</th>
                  {cols.map((c) => (
                    <th key={c.key} className="px-1 py-2 text-right">
                      {c.label}
                    </th>
                  ))}
                  <th className="px-2 py-2 text-right">Livré %</th>
                  <th className="px-2 py-2 text-right">Fabriqué</th>
                  <th className="px-2 py-2">Notes</th>
                  <th className="w-8" />
                </tr>
              </thead>
              {sections.map(({ section, figures }) => (
                <tbody key={section}>
                  <tr className="bg-navy-800/70">
                    <td colSpan={4} className="px-2 py-1.5 text-xs font-bold uppercase tracking-wide text-white">
                      {section} <span className="font-normal normal-case text-slate-400">· {fr(figures.parts)} pièces · {fr(figures.kg)} kg · {pct(figures.fabrication, 0)}</span>
                    </td>
                    {cols.map((c) => (
                      <td key={c.key} className="px-1 py-1 text-right">
                        {canEdit ? (
                          <select
                            aria-label={`${section} : ${c.label} pour toute la partie`}
                            title={`Appliquer à toute la partie « ${section} »`}
                            className="w-14 rounded border border-navy-600 bg-navy-950 px-0.5 py-0.5 text-[11px] text-slate-300"
                            value=""
                            onChange={(e) => e.target.value !== '' && setSection(section, c.key, Number(e.target.value))}
                          >
                            <option value="">tout…</option>
                            {(c.key === 'delivered' || isBinaryStage(c.key) ? [0, 100] : [0, 25, 50, 75, 100]).map((n) => (
                              <option key={n} value={n / 100}>
                                {n} %
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-[11px] text-slate-400">{pct(c.key === 'delivered' ? figures.delivered : figures.stages[c.key], 0)}</span>
                        )}
                      </td>
                    ))}
                    <td className="px-2 text-right text-[11px] text-slate-400">{pct(figures.delivered, 0)}</td>
                    <td colSpan={3} />
                  </tr>
                  {doc.parts
                    .filter((p) => p.section === section)
                    .map((p) => (
                      <tr key={p.id} className="border-b border-navy-800 hover:bg-navy-800/40">
                        <td className="px-2 py-1 font-semibold text-slate-100">{p.rep}</td>
                        <td className="max-w-[260px] truncate px-2 py-1 text-slate-300" title={p.des}>
                          {p.des}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums text-slate-300">{p.qty}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-slate-300">{fr(p.kg, 1)}</td>
                        {cols.map((c) => (
                          <td key={c.key} className="px-1 py-0.5 text-right">
                            {c.key === 'delivered' ? (
                              <KgCell label={`${p.rep} : Livré (kg)`} kg={p.delivered * p.kg} max={p.kg} disabled={!canEdit} onCommit={(v) => setKg(p.id, v)} />
                            ) : isBinaryStage(c.key) ? (
                              <ToggleCell label={`${p.rep} : ${c.label}`} value={p.stages[c.key]} disabled={!canEdit} onCommit={(v) => set(p.id, c.key, v)} />
                            ) : (
                              <ShareCell label={`${p.rep} : ${c.label}`} value={p.stages[c.key]} disabled={!canEdit} onCommit={(v) => set(p.id, c.key, v)} />
                            )}
                          </td>
                        ))}
                        <td className="px-2 py-1 text-right text-xs tabular-nums text-slate-300">{pct(p.delivered, 0)}</td>
                        <td className="px-2 py-1 text-right text-xs tabular-nums text-slate-200">{pct(partFabrication(p, weights), 0)}</td>
                        <td className="px-1 py-0.5">
                          <NoteCell label={`${p.rep} : Notes`} value={p.note ?? ''} disabled={!canEdit} onCommit={(t) => note(p.id, t)} />
                        </td>
                        <td className="px-1">
                          {canEdit && (
                            <button type="button" aria-label={`Modifier ${p.rep}`} title="Modifier la pièce" className="rounded p-1 text-slate-400 hover:bg-navy-700 hover:text-white" onClick={() => setForm({ part: p })}>
                              <Icon name="edit" className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              ))}
            </table>
          </div>
          {canEdit && <p className="text-xs text-slate-500">Les étapes se cochent : ✓ = fait (100 %), vide = pas fait. Seul le soudage accepte un pourcentage intermédiaire. Le livré se saisit en kg, comme dans le fichier Excel. Chaque modification est enregistrée aussitôt. La ligne « tout… » d’une partie applique la valeur à toutes ses pièces.</p>}
          <PartForm
            open={!!form}
            onClose={() => setForm(null)}
            initial={form?.part ?? null}
            sections={sections.map((s) => s.section)}
            onSubmit={(v) => {
              const part = form?.part;
              const id = `n${Date.now().toString(36)}`;
              const err = apply((p) => (part ? editPart(p, part.id, v) : addPart(p, v, id)));
              if (!err) setForm(null);
              return err;
            }}
          />
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ weeks tab
function Weeks({ project, weeks, canEdit, who, reload }: { project: string; weeks: WeekSnapshot[]; canEdit: boolean; who: string; reload: () => Promise<void> }) {
  const [week, setWeek] = useState(currentWeek());
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const ids = weeks.map((w) => w.week);
  const to = ids.includes(b) ? b : ids[ids.length - 1] ?? '';
  const from = ids.includes(a) ? a : ids[ids.length - 2] ?? '';
  const cmp = useMemo(() => {
    const x = weeks.find((w) => w.week === from);
    const y = weeks.find((w) => w.week === to);
    return x && y && x.week !== y.week ? compareWeeks(x, y) : null;
  }, [weeks, from, to]);
  const exists = ids.includes(week);
  const close = async () => {
    if (exists && !window.confirm(`La semaine ${week} est déjà clôturée. La remplacer par les chiffres d’aujourd’hui ? (l’ancienne version reste dans l’historique)`)) return;
    setBusy(true);
    try {
      const r = await closeWeek(versionedKv, project, week, who, { replace: exists });
      if (r.ok) {
        toast(`Semaine ${week} clôturée : fabrication ${pct(r.snapshot.total.fabrication)}.`, 'success');
        await reload();
      } else toast(r.error, 'error');
    } catch (e) {
      toast(`Clôture impossible : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <Field label="Semaine à clôturer" hint={`du lundi ${weekMonday(week).split('-').reverse().join('/')}`}>
          <input type="week" className={inputCls} value={week} onChange={(e) => e.target.value && setWeek(e.target.value)} />
        </Field>
        {canEdit && (
          <Button variant="primary" icon="check" disabled={busy || !week} onClick={() => void close()}>
            {exists ? 'Remplacer la clôture' : 'Clôturer la semaine'}
          </Button>
        )}
        <p className="max-w-md text-xs text-slate-400">Clôturer fige les chiffres de tous les réservoirs avec les pondérations du moment. On peut continuer à saisir ensuite : la semaine clôturée ne bouge plus.</p>
      </div>

      {!weeks.length ? (
        <p className="rounded-lg border border-dashed border-navy-600 p-6 text-center text-sm text-slate-400">Aucune semaine clôturée pour l’instant.</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-navy-700 bg-navy-900/60">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-navy-700 text-left text-[10.5px] uppercase tracking-wider text-steel">
                  <th className="px-3 py-2">Semaine</th>
                  <th className="px-3 py-2 text-right">Fabrication</th>
                  <th className="px-3 py-2 text-right">Livré</th>
                  <th className="px-3 py-2 text-right">Poids</th>
                  <th className="px-3 py-2">Clôturée par</th>
                </tr>
              </thead>
              <tbody>
                {[...weeks].reverse().map((w) => (
                  <tr key={w.week} className="border-b border-navy-800">
                    <td className="px-3 py-1.5 font-semibold text-white">{weekLabel(w.week)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{pct(w.total.fabrication)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{pct(w.total.delivered)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{tonnes(w.total.kg)}</td>
                    <td className="px-3 py-1.5 text-xs text-slate-400">
                      {w.closedBy} · {new Date(w.closedAt).toLocaleDateString('fr-FR')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {weeks.length >= 2 && (
            <div className="space-y-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
              <div className="flex flex-wrap items-end gap-3">
                <h3 className="mr-auto text-sm font-bold text-white">Comparer deux semaines</h3>
                <select aria-label="De la semaine" className={`${inputCls} !w-auto`} value={from} onChange={(e) => setA(e.target.value)}>
                  {ids.map((i) => (
                    <option key={i} value={i}>
                      {weekLabel(i)}
                    </option>
                  ))}
                </select>
                <span className="text-slate-400">→</span>
                <select aria-label="À la semaine" className={`${inputCls} !w-auto`} value={to} onChange={(e) => setB(e.target.value)}>
                  {ids.map((i) => (
                    <option key={i} value={i}>
                      {weekLabel(i)}
                    </option>
                  ))}
                </select>
              </div>
              {!cmp ? (
                <p className="text-sm text-slate-400">Choisissez deux semaines différentes.</p>
              ) : (
                <>
                  {!cmp.sameWeights && <p className="rounded-md border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">Les pondérations des étapes ne sont pas les mêmes dans ces deux semaines : l’écart de fabrication mélange l’avancement et le changement de pondération.</p>}
                  <div className="grid gap-3 sm:grid-cols-4">
                    {(
                      [
                        ['Fabrication', pts(cmp.total.fabrication), `${pct(cmp.from.total.fabrication)} → ${pct(cmp.to.total.fabrication)}`],
                        ['Livré', pts(cmp.total.delivered), `${pct(cmp.from.total.delivered)} → ${pct(cmp.to.total.delivered)}`],
                        ['Fabriqué', `${cmp.total.fabricatedKg >= 0 ? '+' : ''}${tonnes(cmp.total.fabricatedKg)}`, 'poids équivalent fabriqué'],
                        ['Livré (poids)', `${cmp.total.deliveredKg >= 0 ? '+' : ''}${tonnes(cmp.total.deliveredKg)}`, 'sorti de l’atelier'],
                      ] as const
                    ).map(([l, v, s]) => (
                      <div key={l} className="rounded-md border border-navy-700 bg-navy-950/50 p-3">
                        <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">{l}</p>
                        <p className="text-xl font-bold tabular-nums text-white">{v}</p>
                        <p className="text-xs text-slate-400">{s}</p>
                      </div>
                    ))}
                  </div>
                  <div className="max-h-96 overflow-auto rounded-md border border-navy-700">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-navy-900">
                        <tr className="border-b border-navy-700 text-left text-[10.5px] uppercase tracking-wider text-steel">
                          <th className="px-3 py-2">Réservoir</th>
                          <th className="px-3 py-2 text-right">Avant</th>
                          <th className="px-3 py-2 text-right">Après</th>
                          <th className="px-3 py-2 text-right">Écart</th>
                          <th className="px-3 py-2 text-right">Fabriqué</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cmp.tanks
                          .filter((t) => Math.abs(t.fabrication) > 1e-9 || Math.abs(t.delivered) > 1e-9 || !t.from || !t.to)
                          .map((t) => (
                            <tr key={t.code} className="border-b border-navy-800">
                              <td className="px-3 py-1.5">
                                {t.name} {!t.from && <span className="text-xs text-sky-300">nouveau</span>} {!t.to && <span className="text-xs text-red-300">retiré</span>}
                              </td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-slate-400">{pct(t.from?.fabrication, 0)}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{pct(t.to?.fabrication, 0)}</td>
                              <td className={`px-3 py-1.5 text-right tabular-nums ${t.fabrication > 0 ? 'text-emerald-300' : t.fabrication < 0 ? 'text-red-300' : 'text-slate-400'}`}>{pts(t.fabrication)}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-slate-300">{tonnes(t.fabricatedKg)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ months tab
function Months({ weeks }: { weeks: WeekSnapshot[] }) {
  const months = useMemo(() => monthlyProgress(weeks).reverse(), [weeks]);
  if (!months.length) return <p className="rounded-lg border border-dashed border-navy-600 p-6 text-center text-sm text-slate-400">Le total du mois apparaît dès qu’une semaine est clôturée.</p>;
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-navy-700 bg-navy-900/60">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-navy-700 text-left text-[10.5px] uppercase tracking-wider text-steel">
              <th className="px-3 py-2">Mois</th>
              <th className="px-3 py-2">Semaines clôturées</th>
              <th className="px-3 py-2 text-right">Fabrication en fin de mois</th>
              <th className="px-3 py-2 text-right">Avancement du mois</th>
              <th className="px-3 py-2 text-right">Fabriqué dans le mois</th>
              <th className="px-3 py-2 text-right">Livré dans le mois</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month} className="border-b border-navy-800">
                <td className="px-3 py-1.5 font-semibold capitalize text-white">{frMonth(m.month)}</td>
                <td className="px-3 py-1.5 text-xs text-slate-400">{m.weeks.map((w) => `S${+w.split('-W')[1]}`).join(', ')}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{pct(m.end.total.fabrication)}</td>
                <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-emerald-300">{pts(m.fabrication)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{m.fabricatedKg === null ? '—' : tonnes(m.fabricatedKg)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{m.deliveredKg === null ? '—' : tonnes(m.deliveredKg)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">L’avancement d’un mois = sa dernière semaine clôturée moins la dernière semaine clôturée avant lui. Une semaine compte dans le mois de son jeudi. Le premier mois n’a pas de point de départ : « — ».</p>
    </div>
  );
}

// ------------------------------------------------------------------ weights tab
function Weights({ project, weights, custom, canEdit, reload }: { project: string; weights: StageWeights; custom: boolean; canEdit: boolean; reload: () => Promise<void> }) {
  const [w, setW] = useState<Record<StageKey, string>>(() => Object.fromEntries(STAGES.map((s) => [s.key, String(weights[s.key])])) as Record<StageKey, string>);
  useEffect(() => setW(Object.fromEntries(STAGES.map((s) => [s.key, String(weights[s.key])])) as Record<StageKey, string>), [weights]);
  const parsed = Object.fromEntries(STAGES.map((s) => [s.key, Number(w[s.key].replace(',', '.'))])) as Record<StageKey, number>;
  const total = STAGES.reduce((s, x) => s + (Number.isFinite(parsed[x.key]) ? parsed[x.key] : 0), 0);
  const err = weightsError(parsed);
  const save = async (value: StageWeights) => {
    const r = await saveWeights(versionedKv, project, value);
    if (r.ok) {
      toast('Pondération enregistrée.', 'success');
      await reload();
    } else toast(r.error, 'error');
  };
  return (
    <div className="max-w-xl space-y-3 rounded-lg border border-navy-700 bg-navy-900/80 p-4">
      <div>
        <h3 className="text-sm font-bold text-white">Pondération des étapes · projet {project}</h3>
        <p className="text-xs text-slate-400">{custom ? 'Pondération propre à ce projet.' : 'Pondération par défaut (celle du fichier de suivi).'} Le total doit faire 100 %. Les semaines déjà clôturées gardent la pondération qu’elles avaient.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {STAGES.map((s) => (
          <Field key={s.key} label={s.label}>
            <input className={inputCls} inputMode="decimal" disabled={!canEdit} value={w[s.key]} onChange={(e) => setW({ ...w, [s.key]: e.target.value })} aria-label={`Pondération ${s.label}`} />
          </Field>
        ))}
        <div className="flex flex-col justify-end">
          <p className={`text-lg font-bold tabular-nums ${err ? 'text-red-300' : 'text-emerald-300'}`}>{fr(total, 1)} %</p>
        </div>
      </div>
      {err && <p className="text-xs text-red-300">{err}</p>}
      {canEdit && (
        <div className="flex gap-2">
          <Button variant="primary" icon="save" disabled={!!err} onClick={() => void save(parsed)}>
            Enregistrer
          </Button>
          <Button variant="ghost" onClick={() => void save({ ...DEFAULT_STAGE_WEIGHTS })}>
            Remettre la pondération par défaut
          </Button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ page
export function PartEntry() {
  const auth = useAuth();
  const d = usePartData();
  const [tab, setTab] = useState<Tab>('saisie');
  const [loading, setLoading] = useState(false);
  const who = auth.user?.name ?? 'Utilisateur';
  const reportLink = useReportLink(d.project, d.tanks, auth.canEdit, who, d.reload);
  const [exporting, setExporting] = useState(false);
  /** Excel file in the layout of the weekly follow-up workbook (see partsexport.ts) */
  const exportExcel = async () => {
    if (!d.project || exporting) return;
    setExporting(true);
    try {
      const fresh = await listTanks(versionedKv, d.project); // what is stored now, not what the page showed a while ago
      const [sites, receipts, w] = await Promise.all([listSites(versionedKv, d.project), listReceipts(versionedKv, d.project), loadWeights(versionedKv, d.project)]);
      const now = new Date();
      const bytes = await buildPartsWorkbook({ project: d.project, weights: w.weights, tanks: fresh.map((t) => t.doc), sites, receipts, now, weekLabel: weekLabel(currentWeek(now)) });
      downloadBlob(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), exportFileName(d.project, now));
      toast('Fichier Excel exporté.', 'success');
    } catch (e) {
      toast(`Export impossible : ${(e as Error).message}`, 'error');
    } finally {
      setExporting(false);
    }
  };
  const empty = d.projects !== null && !d.projects.length;
  const tabs: [Tab, string][] = [
    ['saisie', 'Saisie'],
    ['chantier', 'Chantier'],
    ['rapports', 'Rapports'],
    ['semaines', 'Semaines'],
    ['mois', 'Mois'],
    ['ponderation', 'Pondération'],
  ];
  if (d.projects === null) return <p className="p-6 text-sm text-slate-400">Chargement de la saisie…</p>;
  return (
    <div className="mx-auto w-full max-w-[1800px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <div className="mr-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Icon name="edit" className="h-5 w-5 text-accent" /> Saisie de l’avancement par pièce
          </h2>
          <p className="text-xs text-slate-400">Remplace le fichier Excel de suivi : on saisit ici, les totaux se calculent seuls.</p>
        </div>
        {!empty && d.projects.length > 1 && (
          <select aria-label="Projet" className="rounded-md border border-navy-600 bg-navy-950 px-2 py-1.5 text-sm font-semibold" value={d.project ?? ''} onChange={(e) => d.setProject(e.target.value)}>
            {d.projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
        {!empty && (
          <div className="flex gap-1">
            {tabs.map(([k, l]) => (
              <button key={k} type="button" onClick={() => setTab(k)} className={`rounded-md border px-3 py-1.5 text-xs font-bold tracking-wide ${tab === k ? 'border-accent bg-accent/15 text-white' : 'border-navy-600 text-slate-300 hover:border-slate-400'}`}>
                {l}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {!empty && d.project && (
            <Button icon="download" disabled={exporting} onClick={() => void exportExcel()}>
              {exporting ? 'Export…' : 'Exporter vers Excel'}
            </Button>
          )}
          {auth.canEdit && (
            <Button icon="upload" onClick={() => setLoading(true)}>
              Charger depuis un fichier de suivi
            </Button>
          )}
        </div>
      </div>

      {empty ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed border-navy-600 bg-navy-900/50 px-6 py-16 text-center">
          <Icon name="edit" className="h-10 w-10 text-accent" />
          <p className="text-base font-semibold">Aucune pièce chargée</p>
          <p className="max-w-lg text-sm text-slate-400">{auth.canEdit ? 'Chargez une première fois le fichier de suivi hebdomadaire : les pièces et leur avancement actuel deviennent le point de départ. Ensuite on ne saisit plus que dans l’application.' : 'L’administrateur n’a pas encore chargé les pièces.'}</p>
        </div>
      ) : d.project ? (
        <>
          {tab === 'saisie' && <Entry project={d.project} tanks={d.tanks} weights={d.weights} canEdit={auth.canEdit} setTanks={(f) => d.setTanks(f)} reload={d.reload} />}
          {tab === 'chantier' && <SitePanel project={d.project} tanks={d.tanks} weights={d.weights} canEdit={auth.canEdit} who={who} />}
          {tab === 'rapports' && <ReportLinkTab state={reportLink} canEdit={auth.canEdit} />}
          {tab === 'semaines' && <Weeks project={d.project} weeks={d.weeks} canEdit={auth.canEdit} who={who} reload={d.reload} />}
          {tab === 'mois' && <Months weeks={d.weeks} />}
          {tab === 'ponderation' && <Weights project={d.project} weights={d.weights} custom={d.custom} canEdit={auth.canEdit} reload={d.reload} />}
        </>
      ) : null}
      <LoadModal open={loading} onClose={() => setLoading(false)} onDone={() => void d.reload()} />
    </div>
  );
}
