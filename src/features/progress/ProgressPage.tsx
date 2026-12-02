import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../../shared/db';
import { useAuth } from '../account/auth';
import { Button, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { readProgressWorkbook } from './reader';
import { PartEntry } from './PartEntry';
import { NOMENCLATURE_KEY, readNomenclature, type Nomenclature } from './nomenclature';
import { reloadNomenclatures } from '../reports/RepPicker';
import { STAGES, STATUS_ORDER, weekLabel, weightedStage, type Diagnostic, type ProgressSnapshot, type Tank, type TankStatus } from './parse';
import { Gauge, HeatCell, Legend, ProgressCurve, SERIES_COLORS, StageFlow, WeightSplit } from './charts';
import { navigate } from '../../shared/nav';
import { useLive, type LiveEvent } from '../../shared/live';
import { excelLinkKey, sectionWelding } from '../../core';

const KEY = 'progress:';
const fr = (v: number, d: number) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? 'n.d.' : `${fr(v * 100, d)} %`);
const pts = (v: number) => `${v >= 0 ? '+' : ''}${fr(v * 100, 1)}`;
const t1 = (v: number) => v.toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const frDate = (iso: string) => iso.split('-').reverse().join('/');

const STATUS_STYLE: Record<TankStatus, { chip: string; bar: string }> = {
  TERMINÉ: { chip: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200', bar: 'bg-emerald-400' },
  'EN LIVRAISON': { chip: 'border-sky-400/40 bg-sky-500/15 text-sky-200', bar: 'bg-sky-400' },
  'EN FABRICATION': { chip: 'border-amber-400/40 bg-amber-500/15 text-amber-200', bar: 'bg-amber-400' },
  'NON DÉMARRÉ': { chip: 'border-slate-500/40 bg-slate-500/10 text-slate-300', bar: 'bg-slate-500' },
};
function StatusChip({ s }: { s: TankStatus }) {
  return <span className={`inline-flex whitespace-nowrap rounded border px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${STATUS_STYLE[s].chip}`}>{s}</span>;
}

function Donut({ value, size = 92 }: { value: number; size?: number }) {
  const r = 40;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={`Livré ${pct(value)}`}>
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-navy-700)" strokeWidth="11" />
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-accent)" strokeWidth="11" strokeLinecap="round" strokeDasharray={`${c * Math.min(1, value)} ${c}`} transform="rotate(-90 50 50)" />
      <text x="50" y="49" textAnchor="middle" className="fill-white text-[19px] font-bold">
        {Math.round(value * 100)}%
      </text>
      <text x="50" y="65" textAnchor="middle" className="fill-[var(--color-steel)] text-[9px] uppercase tracking-wider">
        livré
      </text>
    </svg>
  );
}

type PTank = Tank & { project: string };
const SOURCE_TEXT = {
  weld: 'repris de la feuille WELDING (mètres de soudure)',
  deduced: 'déduit des étapes suivantes : au moins ce qui est passé au CND / peint / livré',
  recalc: 'recalculé depuis les lignes de pièces',
} as const;

const DIAG_STYLE: Record<Diagnostic['level'], { box: string; icon: string; label: string }> = {
  fixed: { box: 'border-emerald-400/30 bg-emerald-500/5', icon: 'text-emerald-300', label: 'Corrigé à la lecture' },
  warning: { box: 'border-amber-400/30 bg-amber-500/5', icon: 'text-amber-300', label: 'À vérifier' },
  info: { box: 'border-sky-400/30 bg-sky-500/5', icon: 'text-sky-300', label: 'Information' },
};

/** One tank: stages per part of the tank, welding in metres, how each value was obtained. */
function TankModal({ t, onClose }: { t: PTank | null; onClose: () => void }) {
  if (!t) return null;
  const keys = [...STAGES.map((s) => ({ key: s.key, label: s.label })), { key: 'delivered' as const, label: 'Livré' }];
  const marks = Object.entries(t.source ?? {}).filter(([, s]) => s === 'weld' || s === 'deduced');
  return (
    <Modal open onClose={onClose} title={`${t.project} · ${t.code} — ${t.name}`} wide>
      <div className="space-y-4">
        <div className="flex justify-end">
          <Button
            variant="secondary"
            icon="layers"
            onClick={() => {
              onClose();
              navigate({ mode: 'reservoirs', excelKey: excelLinkKey(t.project, t) });
            }}
          >
            Fiche réservoir (rapports, heures, photos)
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded border border-navy-700 p-3">
            <p className="text-[10.5px] uppercase tracking-wider text-steel">Poids</p>
            <p className="text-xl font-bold text-white tabular-nums">{t1(t.weight)} t</p>
            <p className="text-xs text-slate-400">{t.lines ? `${t.lines} lignes de pièces` : 'valeurs de SUPERVISOR'}</p>
          </div>
          <div className="rounded border border-accent/40 p-3">
            <p className="text-[10.5px] uppercase tracking-wider text-steel">Livré</p>
            <p className="text-xl font-bold text-white tabular-nums">{pct(t.delivered, 1)}</p>
            <p className="text-xs text-slate-400">{t1(t.deliveredT)} t</p>
          </div>
          <div className="rounded border border-navy-700 p-3">
            <p className="text-[10.5px] uppercase tracking-wider text-steel">Statut</p>
            <div className="mt-1">
              <StatusChip s={t.status} />
            </div>
            <p className="mt-1 text-xs text-slate-400">{t.plannedStart ? `début prévu ${frDate(t.plannedStart)}` : t.sheet ? `feuille « ${t.sheet} »` : ''}</p>
          </div>
          <div className="flex items-center justify-center rounded border border-navy-700 p-2">
            {t.weld ? (
              <Gauge value={t.weld.total ? t.weld.done / t.weld.total : 0} label="Soudure" sub={`${t1(t.weld.done)} / ${t1(t.weld.total)} m`} />
            ) : (
              <p className="text-center text-xs text-slate-500">Pas de feuille WELDING pour ce réservoir</p>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-[10.5px] uppercase tracking-wider text-steel">
              <tr>
                <th className="px-2 py-1.5 text-left">Partie</th>
                <th className="px-2 py-1.5 text-right">Poids (t)</th>
                {keys.map((k) => (
                  <th key={k.key} className="px-1 py-1.5 text-center">
                    {k.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-navy-700 font-bold">
                <td className="px-2 py-1.5 text-white">Réservoir</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{t1(t.weight)}</td>
                {keys.map((k) => {
                  const v = k.key === 'delivered' ? t.delivered : t.stages[k.key];
                  const src = t.source?.[k.key];
                  return (
                    <td key={k.key} className="px-1 py-1">
                      <HeatCell v={v} mark={src === 'weld' || src === 'deduced' ? src : null} title={src ? `${k.label} : ${SOURCE_TEXT[src]}` : undefined} />
                    </td>
                  );
                })}
              </tr>
              {(t.sections ?? []).map((s) => (
                <tr key={s.name} className="border-t border-navy-800">
                  <td className="px-2 py-1.5 text-slate-300">{s.name}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-slate-400">{t1(s.weight)}</td>
                  {keys.map((k) => (
                    <td key={k.key} className="px-1 py-1">
                      <HeatCell v={k.key === 'delivered' ? s.delivered : k.key === 'welding' ? sectionWelding(s, t.source?.welding ?? 'recalc') : s.stages[k.key]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!t.sections?.length && <p className="mt-2 text-xs text-slate-500">Détail par partie non disponible (fichier importé avec l’ancienne lecture : réimportez-le).</p>}
        </div>

        <div className="space-y-1 text-xs text-slate-400">
          {marks.map(([k, s]) => (
            <p key={k}>
              <b className={s === 'weld' ? 'text-teal-300' : 'text-amber-300'}>{s === 'weld' ? 'ml' : '≥'}</b> {keys.find((x) => x.key === k)?.label} : {SOURCE_TEXT[s as 'weld' | 'deduced']}.
            </p>
          ))}
          {t.lineIssues && (t.lineIssues.zero > 0 || t.lineIssues.over > 0 || t.lineIssues.errors > 0) && (
            <p className="text-amber-200">
              Lignes de pièces à vérifier :{' '}
              {[
                t.lineIssues.zero && `${t.lineIssues.zero} sans poids`,
                t.lineIssues.over && `${t.lineIssues.over} avec un réalisé supérieur au poids`,
                t.lineIssues.errors && `${t.lineIssues.errors} en erreur Excel`,
              ]
                .filter(Boolean)
                .join(' · ')}
              .
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ data
function useSnapshots() {
  const [all, setAll] = useState<ProgressSnapshot[] | null>(null);
  const reload = useCallback(() => {
    db.kvPrefix<ProgressSnapshot>(KEY)
      .then((l) => setAll(l.map(([, v]) => v).filter(Boolean)))
      .catch((e: Error) => {
        toast(`Lecture impossible : ${e.message}`, 'error');
        setAll([]);
      });
  }, []);
  useEffect(reload, [reload]);
  // a follow-up file imported by another person: refresh
  useLive(useCallback((e: LiveEvent) => /^(progress|nomenclature):/.test(e.key) && reload(), [reload]));
  return { all, reload };
}

// ------------------------------------------------------------------ import
function ImportProgressModal({ open, onClose, existing, onDone, who }: { open: boolean; onClose: () => void; existing: ProgressSnapshot[]; onDone: () => void; who: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<ProgressSnapshot[]>([]);
  const [noms, setNoms] = useState<Record<string, Nomenclature>>({});
  const [bad, setBad] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setItems([]);
      setBad([]);
    }
  }, [open]);
  const read = async (files: File[]) => {
    const ok: ProgressSnapshot[] = [];
    const nm: Record<string, Nomenclature> = {};
    const ko: string[] = [];
    for (const [i, f] of files.entries()) {
      setBusy(`Analyse ${i + 1}/${files.length} : ${f.name}`);
      try {
        const snap = await readProgressWorkbook(f, who);
        ok.push(snap);
        // parts lists of the tanks (repères + weights) for the activity lines
        const n = await readNomenclature(f, snap.code).catch(() => null);
        if (n) nm[snap.code] = n;
      } catch (e) {
        ko.push(`${f.name} — ${(e as Error).message}`);
      }
    }
    setItems(ok);
    setNoms(nm);
    setBad(ko);
    setBusy(null);
  };
  const save = async () => {
    const twice = items.filter((s, i) => items.some((x, j) => j !== i && x.code === s.code && x.week === s.week));
    if (twice.length) return toast(`Deux fichiers ${twice[0].code} pour la même semaine : corrigez la semaine de l’un d’eux.`, 'error');
    const clash = items.filter((s) => existing.some((e) => e.code === s.code && e.week === s.week));
    if (clash.length && !confirm(`Remplacer les données déjà importées pour : ${clash.map((s) => `${s.code} (${weekLabel(s.week)})`).join(', ')} ?`)) return;
    setBusy('Enregistrement…');
    try {
      for (const s of items) await db.kvSet(`${KEY}${s.code}:${s.week}`, s);
      for (const n of Object.values(noms)) await db.kvSet(`${NOMENCLATURE_KEY}${n.project}`, n);
      reloadNomenclatures();
      toast(`${items.length} fichier(s) de suivi importé(s).`, 'success');
      onDone();
      onClose();
    } catch (e) {
      toast(`Échec : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Importer les fichiers de suivi d’avancement" wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          Choisissez les fichiers <b className="text-slate-200">Suivi d’avancement …W48.xlsm</b> (PAP, PAT, SMP…). Les formules de la feuille <b className="text-slate-200">SUPERVISOR</b> sont relues
          et recalculées à partir des lignes de pièces (erreurs #REF! contournées et expliquées), la soudure est lue dans les feuilles WELDING. Les anciens fichiers sans SUPERVISOR (semaines 2 à 4)
          sont lus directement depuis les feuilles des réservoirs. Une semaine = un fichier par projet.
        </p>
        <input
          ref={ref}
          type="file"
          accept=".xlsm,.xlsx"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []).filter((f) => !f.name.startsWith('~$'));
            e.target.value = '';
            if (files.length) void read(files);
          }}
        />
        <Button variant="primary" icon="upload" disabled={!!busy} onClick={() => ref.current?.click()}>
          Choisir les fichiers
        </Button>
        {busy && (
          <p className="flex items-center gap-2 text-sm text-slate-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-accent" /> {busy}
          </p>
        )}
        {!!bad.length && (
          <ul className="list-disc rounded border border-amber-500/30 bg-amber-500/10 p-2 pl-6 text-xs text-amber-200">
            {bad.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        {!!items.length && (
          <>
            <table className="w-full text-sm">
              <thead className="text-[10.5px] uppercase tracking-wider text-steel">
                <tr>
                  <th className="px-2 py-1 text-left">Projet</th>
                  <th className="px-2 py-1 text-left">Semaine</th>
                  <th className="px-2 py-1 text-right">Réservoirs</th>
                  <th className="px-2 py-1 text-right">Poids (t)</th>
                  <th className="px-2 py-1 text-right">Livré</th>
                  <th className="px-2 py-1 text-right">Lignes · constats</th>
                  <th className="px-2 py-1 text-right">Nomenclature</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.code + s.week} className="border-t border-navy-800">
                    <td className="px-2 py-1.5 font-semibold">
                      {s.code} <span className="text-xs font-normal text-slate-400">{s.file}</span>
                    </td>
                    <td className="px-2 py-1.5">
                      {/* the week can be corrected: "W2" in a file name is a project week, not a calendar week */}
                      <input
                        type="week"
                        aria-label={`Semaine de ${s.file}`}
                        className="rounded border border-navy-600 bg-navy-950 px-1.5 py-0.5 text-xs"
                        value={s.week}
                        onChange={(e) => e.target.value && setItems((l) => l.map((x) => (x === s ? { ...x, week: e.target.value } : x)))}
                      />{' '}
                      <span className="text-xs text-slate-400">fichier du {frDate(s.reportDate)}</span>
                      {existing.some((e) => e.code === s.code && e.week === s.week) && <span className="ml-1 text-xs text-amber-300">déjà importé</span>}
                      {items.some((x) => x !== s && x.code === s.code && x.week === s.week) && <span className="ml-1 text-xs font-semibold text-red-300">même semaine qu’un autre fichier</span>}
                    </td>
                    <td className="px-2 py-1.5 text-right">{s.tanks.length}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{t1(s.weight)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{pct(s.deliveredT / s.weight, 1)}</td>
                    <td className="px-2 py-1.5 text-right text-xs" title={(s.diagnostics ?? []).map((d) => d.title).join(' · ')}>
                      {s.lines ? `${s.lines} · ` : ''}
                      <span className={(s.diagnostics ?? []).some((d) => d.level === 'warning') ? 'text-amber-300' : (s.diagnostics ?? []).length ? 'text-emerald-300' : 'text-slate-400'}>
                        {(s.diagnostics ?? []).length || s.issues.length}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right text-xs text-sky-300">
                      {noms[s.code] ? `${noms[s.code].tanks.length} rés. · ${noms[s.code].tanks.reduce((t, x) => t + x.parts.length, 0)} repères` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={!!busy} onClick={onClose}>
                Annuler
              </Button>
              <Button variant="primary" icon="check" disabled={!!busy} onClick={() => void save()}>
                Importer {items.length} fichier(s)
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ page
/** The two ways to follow progress: the overview of the imported Excel files (unchanged), and the entry part by part. */
export function ProgressPage() {
  const [view, setView] = useState<'overview' | 'entry'>('overview');
  return (
    <>
      <div className="mx-auto flex w-full max-w-[1800px] gap-1 px-3 pt-3 sm:px-5">
        {(
          [
            ['overview', 'Vue d’ensemble (fichiers Excel)'],
            ['entry', 'Saisie par pièce'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setView(k)} className={`rounded-md border px-3 py-1.5 text-xs font-bold tracking-wide ${view === k ? 'border-accent bg-accent/15 text-white' : 'border-navy-600 text-slate-300 hover:border-slate-400'}`}>
            {l}
          </button>
        ))}
      </div>
      {view === 'overview' ? <ProgressOverview /> : <PartEntry />}
    </>
  );
}

function ProgressOverview() {
  const auth = useAuth();
  const { all, reload } = useSnapshots();
  const [week, setWeek] = useState<string | null>(null);
  const [project, setProject] = useState<string>('ALL');
  const [status, setStatus] = useState<TankStatus | 'ALL'>('ALL');
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState(false);
  const [openTank, setOpenTank] = useState<PTank | null>(null);

  const weeks = useMemo(() => [...new Set((all ?? []).map((s) => s.week))].sort().reverse(), [all]);
  const sel = week && weeks.includes(week) ? week : weeks[0];
  const snaps = useMemo(() => (all ?? []).filter((s) => s.week === sel).sort((a, b) => a.code.localeCompare(b.code)), [all, sel]);
  /** latest earlier snapshot of the same project, for the weekly change */
  const prevOf = useCallback((code: string) => (all ?? []).filter((s) => s.code === code && s.week < (sel ?? '')).sort((a, b) => b.week.localeCompare(a.week))[0], [all, sel]);

  const scoped = project === 'ALL' ? snaps : snaps.filter((s) => s.code === project);
  const tanks = scoped.flatMap((s) => s.tanks.map((t) => ({ ...t, project: s.code })));
  const weight = tanks.reduce((s, t) => s + t.weight, 0);
  const delivered = tanks.reduce((s, t) => s + t.deliveredT, 0);
  const count = (st: TankStatus) => tanks.filter((t) => t.status === st).length;
  const prevDelivered = scoped.reduce((s, x) => s + (prevOf(x.code)?.deliveredT ?? NaN), 0);
  const change = Number.isFinite(prevDelivered) && weight ? (delivered - prevDelivered) / weight : null;

  const lastWeekOf = (code: string, t: Tank) => {
    const p = prevOf(code)?.tanks.find((x) => x.code === t.code);
    return p ? p.delivered : t.lastWeekDelivered;
  };

  const shown = tanks.filter((t) => (status === 'ALL' || t.status === status) && (!q || `${t.name} ${t.code} ${t.group}`.toLowerCase().includes(q.toLowerCase())));
  const groups = [...new Set(shown.map((t) => `${t.project}|${t.group}`))];

  // Points of attention
  const notStarted = tanks.filter((t) => t.status === 'NON DÉMARRÉ');
  const noPlanned = notStarted.filter((t) => !t.plannedStart);
  const stuck = tanks.filter((t) => t.status === 'EN FABRICATION').sort((a, b) => b.weight - a.weight);
  const issues = scoped.flatMap((s) => s.issues.map((i) => ({ ...i, project: s.code })));
  const issueGroups = Object.values(
    issues.reduce<Record<string, { project: string; column: string; problem: string; tanks: string[] }>>((acc, i) => {
      const k = `${i.project}|${i.column}|${i.problem.split(' (')[0]}`;
      (acc[k] ??= { project: i.project, column: i.column, problem: i.problem.split(' (')[0], tanks: [] }).tanks.push(i.tank);
      return acc;
    }, {}),
  );

  // Weekly curve: for each imported week, each project of the scope at its latest file up to that week
  const curve = useMemo(() => {
    const list = all ?? [];
    const codes = project === 'ALL' ? [...new Set(list.map((s) => s.code))] : [project];
    const ws = [...new Set(list.map((s) => s.week))].sort();
    const at = (w: string) =>
      codes.flatMap((c) => {
        const s = list.filter((x) => x.code === c && x.week <= w).sort((a, b) => b.week.localeCompare(a.week))[0];
        return s ? s.tanks : [];
      });
    const keys = [
      ['cutting', 'Débitage'],
      ['assembly', 'Assemblage'],
      ['welding', 'Soudage'],
      ['delivered', 'Livré'],
    ] as const;
    return {
      labels: ws.map((w) => `S${+w.split('-W')[1]}`),
      series: keys.map(([k, name]) => ({ name, color: SERIES_COLORS[k], points: ws.map((w) => weightedStage(at(w), k)) })),
    };
  }, [all, project]);

  // Stage flow: which stages hold values obtained other than from the file cells
  const stageNote = (k: string) => {
    const n = tanks.filter((t) => t.source?.[k as keyof NonNullable<Tank['source']>] === 'weld' || t.source?.[k as keyof NonNullable<Tank['source']>] === 'deduced').length;
    return n ? `${n} réservoir(s) complété(s) : feuille WELDING ou déduit` : undefined;
  };
  const weightBy = (st: TankStatus) => tanks.filter((t) => t.status === st).reduce((s, t) => s + t.weight, 0);
  const diagnostics = scoped.flatMap((s) => (s.diagnostics ?? []).map((d) => ({ ...d, project: s.code })));
  const oldEngine = scoped.filter((s) => !s.engine).map((s) => s.code);

  if (!all) return <p className="p-6 text-sm text-slate-400">Chargement de l’avancement…</p>;

  return (
    <div className="mx-auto w-full max-w-[1800px] space-y-4 p-3 sm:p-5">
      {/* -------- Toolbar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <div className="mr-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Icon name="chart" className="h-5 w-5 text-accent" /> Avancement de fabrication
          </h2>
          <p className="text-xs text-slate-400">Vue d’ensemble des fichiers de suivi hebdomadaires (feuille SUPERVISOR)</p>
        </div>
        {!!weeks.length && (
          <select aria-label="Semaine" className="rounded-md border border-navy-600 bg-navy-950 px-2 py-1.5 text-sm font-semibold" value={sel} onChange={(e) => setWeek(e.target.value)}>
            {weeks.map((w) => (
              <option key={w} value={w}>
                {weekLabel(w)}
              </option>
            ))}
          </select>
        )}
        <div className="flex flex-wrap gap-1">
          {['ALL', ...snaps.map((s) => s.code)].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setProject(c)}
              className={`rounded-md border px-3 py-1.5 text-xs font-bold tracking-wide ${project === c ? 'border-accent bg-accent/15 text-white' : 'border-navy-600 text-slate-300 hover:border-slate-400'}`}
            >
              {c === 'ALL' ? 'Tous les projets' : c}
            </button>
          ))}
        </div>
        {auth.canEdit && (
          <Button className="ml-auto" variant="primary" icon="upload" onClick={() => setImporting(true)}>
            Importer les fichiers de suivi
          </Button>
        )}
      </div>

      {!snaps.length ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed border-navy-600 bg-navy-900/50 px-6 py-16 text-center">
          <Icon name="chart" className="h-10 w-10 text-accent" />
          <p className="text-base font-semibold">Aucun fichier de suivi importé</p>
          <p className="max-w-lg text-sm text-slate-400">
            {auth.canEdit
              ? 'Importez les fichiers « Suivi d’avancement …W48.xlsm » de PAP, PAT et SMP pour obtenir la vue d’ensemble.'
              : 'L’administrateur n’a pas encore importé les fichiers de suivi.'}
          </p>
        </div>
      ) : (
        <>
          {/* -------- KPIs */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">Poids total</p>
              <p className="mt-1 text-2xl font-bold text-white tabular-nums">
                {t1(weight)} <span className="text-sm font-medium text-slate-400">t</span>
              </p>
              <p className="text-xs text-slate-400">{tanks.length} réservoirs / équipements</p>
            </div>
            <div className="rounded-lg border border-accent/40 bg-gradient-to-br from-accent/15 to-navy-900/80 p-4">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">Livré</p>
              <p className="mt-1 text-2xl font-bold text-white tabular-nums">{pct(weight ? delivered / weight : 0, 1)}</p>
              <p className="text-xs text-slate-300">
                {t1(delivered)} t · reste {t1(weight - delivered)} t
              </p>
            </div>
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">Évolution de la semaine</p>
              <p className={`mt-1 text-2xl font-bold tabular-nums ${change === null ? 'text-slate-400' : change > 0 ? 'text-emerald-300' : 'text-white'}`}>
                {change === null ? '—' : `${pts(change)} pts`}
              </p>
              <p className="text-xs text-slate-400">{change === null ? 'première semaine importée' : 'livré, par rapport à la semaine précédente'}</p>
            </div>
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4 xl:col-span-2">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">Statut des réservoirs</p>
              <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-navy-700">
                {STATUS_ORDER.map((s) => (count(s) ? <div key={s} className={STATUS_STYLE[s].bar} style={{ width: `${(count(s) / tanks.length) * 100}%` }} title={`${s} : ${count(s)}`} /> : null))}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                {STATUS_ORDER.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatus(status === s ? 'ALL' : s)}
                    className={`flex items-center gap-1.5 rounded text-left text-xs ${status === s ? 'text-white underline' : 'text-slate-300 hover:text-white'}`}
                  >
                    <span className={`h-2 w-2 rounded-full ${STATUS_STYLE[s].bar}`} />
                    <span className="font-bold tabular-nums">{count(s)}</span> {s.toLowerCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* -------- Projects + stages */}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="grid content-start gap-3 md:grid-cols-2 xl:grid-cols-3">
              {snaps.map((s) => {
                const d = s.weight ? s.deliveredT / s.weight : 0;
                const prev = prevOf(s.code);
                return (
                  <button
                    key={s.code}
                    type="button"
                    onClick={() => setProject(project === s.code ? 'ALL' : s.code)}
                    className={`rounded-lg border bg-navy-900/80 p-4 text-left transition-colors ${project === s.code ? 'border-accent' : 'border-navy-700 hover:border-navy-600'}`}
                  >
                    <div className="flex items-start gap-3">
                      <Donut value={d} />
                      <div className="min-w-0 flex-1">
                        <p className="text-lg font-extrabold tracking-wide text-white">{s.code}</p>
                        <p className="line-clamp-2 text-xs text-slate-400" title={s.subtitle}>
                          {s.subtitle || `${new Set(s.tanks.map((t) => t.group)).size} familles d’équipements`}
                        </p>
                        <p className="mt-1.5 text-xs text-slate-300 tabular-nums">
                          {t1(s.deliveredT)} / {t1(s.weight)} t
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Rapport du {frDate(s.reportDate)}
                          {prev && ` · ${pts(d - prev.deliveredT / prev.weight)} pts vs ${weekLabel(prev.week).split(' ·')[0].toLowerCase()}`}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1">
                      {STATUS_ORDER.map((st) => {
                        const n = s.tanks.filter((t) => t.status === st).length;
                        return n ? (
                          <span key={st} className={`rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${STATUS_STYLE[st].chip}`}>
                            {n} {st.toLowerCase()}
                          </span>
                        ) : null;
                      })}
                      {!!s.issues.length && (
                        <span className="rounded border border-red-400/40 bg-red-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-red-200">{s.issues.length} anomalie(s) fichier</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="mb-3 text-xs font-bold uppercase tracking-[0.12em]">
                Avancement par étape <span className="font-normal normal-case tracking-normal text-slate-400">— pondéré par le poids{project !== 'ALL' && ` · ${project}`}</span>
              </p>
              <StageFlow
                total={weight}
                rows={[...STAGES.map((s) => ({ key: s.key, label: s.label })), { key: 'delivered' as const, label: 'Livré' }].map((s) => ({
                  ...s,
                  value: weightedStage(tanks, s.key),
                  note: stageNote(s.key),
                }))}
              />
              <p className="mt-3 text-[11px] text-slate-500">
                Part du poids passée à chaque étape. <span className="text-amber-300">*</span> complété pour certains réservoirs (survolez la barre). « n.d. » : donnée absente pour la majorité du
                poids.
              </p>
            </div>
          </div>

          {/* -------- Charts: weekly curve + weight by status */}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-[0.12em]">
                  Courbe d’avancement <span className="font-normal normal-case tracking-normal text-slate-400">— par semaine importée{project !== 'ALL' && ` · ${project}`}</span>
                </p>
                <Legend items={curve.series} />
              </div>
              <ProgressCurve labels={curve.labels} series={curve.series} />
              {curve.labels.length < 2 && <p className="mt-1 text-center text-xs text-slate-400">Importez les fichiers des semaines précédentes (dossiers WEEK 2, 3, 4…) pour voir l’évolution.</p>}
            </div>
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="mb-3 text-xs font-bold uppercase tracking-[0.12em]">
                Poids par statut <span className="font-normal normal-case tracking-normal text-slate-400">— {t1(weight)} t</span>
              </p>
              <WeightSplit parts={STATUS_ORDER.map((s) => ({ label: s.toLowerCase(), value: weightBy(s), className: STATUS_STYLE[s].bar }))} />
              <p className="mb-2 mt-5 text-xs font-bold uppercase tracking-[0.12em]">Livré par projet</p>
              <div className="space-y-2">
                {snaps.map((s) => {
                  const d = s.weight ? s.deliveredT / s.weight : 0;
                  return (
                    <div key={s.code} className="grid grid-cols-[48px_minmax(0,1fr)_120px] items-center gap-2 text-sm" title={`${s.code} : ${t1(s.deliveredT)} t livrées sur ${t1(s.weight)} t`}>
                      <b className="text-white">{s.code}</b>
                      <div className="h-3 overflow-hidden rounded bg-navy-800">
                        <div className="h-full rounded-r bg-accent" style={{ width: `${d * 100}%` }} />
                      </div>
                      <span className="text-right text-xs tabular-nums text-slate-300">
                        <b className="text-white">{pct(d)}</b> · {t1(s.deliveredT)} / {t1(s.weight)} t
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* -------- Attention */}
          <div className={`grid gap-3 ${diagnostics.length ? 'lg:grid-cols-2' : 'lg:grid-cols-3'}`}>
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
                <span className="h-2 w-2 rounded-full bg-slate-500" /> Non démarrés ({notStarted.length})
              </p>
              {notStarted.length ? (
                <p className="text-sm text-slate-300">
                  {notStarted.map((t) => t.code).join(', ')}
                  {!!noPlanned.length && <span className="mt-1 block text-xs text-amber-300">{noPlanned.length} sans date de début prévue dans le fichier.</span>}
                </p>
              ) : (
                <p className="text-sm text-slate-400">Tous les réservoirs ont démarré.</p>
              )}
            </div>
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
                <span className="h-2 w-2 rounded-full bg-amber-400" /> En fabrication, rien de livré ({stuck.length})
              </p>
              {stuck.length ? (
                <ul className="space-y-1 text-sm">
                  {stuck.slice(0, 6).map((t) => (
                    <li key={t.project + t.code} className="flex justify-between gap-2">
                      <span className="truncate text-slate-300">
                        {t.code} <span className="text-xs text-slate-500">{t.group}</span>
                      </span>
                      <span className="text-xs tabular-nums text-slate-400">{pct(t.stages.cutting)} débité</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-400">Aucun.</p>
              )}
            </div>
            <div className={`rounded-lg border p-4 ${issueGroups.length ? 'border-red-400/30 bg-red-950/20' : 'border-navy-700 bg-navy-900/80'} ${diagnostics.length ? 'hidden' : ''}`}>
              <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
                <Icon name="alert" className={`h-4 w-4 ${issueGroups.length ? 'text-red-300' : 'text-slate-500'}`} /> Contrôle des fichiers
              </p>
              {issueGroups.length ? (
                <ul className="space-y-1.5 text-sm">
                  {issueGroups.map((g) => (
                    <li key={g.project + g.column + g.problem} className="text-slate-300">
                      <b className="text-white">{g.project}</b> · colonne <b>{g.column}</b> : {g.problem} sur {g.tanks.length} réservoir(s)
                      <span className="block truncate text-xs text-slate-500" title={g.tanks.join(', ')}>
                        {g.tanks.join(', ')}
                      </span>
                    </li>
                  ))}
                  <li className="text-xs text-slate-400">Ces cellules sont ignorées ; les statuts en erreur sont recalculés à partir de l’avancement. À corriger dans le fichier source.</li>
                </ul>
              ) : (
                <p className="text-sm text-slate-400">Aucune erreur détectée dans les fichiers.</p>
              )}
            </div>
          </div>

          {/* -------- File check: what the reader found in the Excel files and what it did */}
          {(diagnostics.length > 0 || oldEngine.length > 0) && (
            <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
              <p className="mb-3 flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
                <Icon name="search" className="h-4 w-4 text-accent" /> Analyse des fichiers Excel
                <span className="font-normal normal-case tracking-normal text-slate-400">— les formules de SUPERVISOR sont relues et recalculées depuis les lignes de pièces</span>
              </p>
              {oldEngine.length > 0 && (
                <p className="mb-3 rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  {oldEngine.join(', ')} : importé(s) avec l’ancienne lecture. Réimportez le fichier pour obtenir les corrections, le détail par partie et la soudure en mètres.
                </p>
              )}
              <div className="grid gap-2 lg:grid-cols-2">
                {diagnostics.map((d, i) => (
                  <div key={i} className={`rounded border px-3 py-2 ${DIAG_STYLE[d.level].box}`}>
                    <p className="flex items-start gap-2 text-sm">
                      <Icon name={d.level === 'fixed' ? 'check' : d.level === 'warning' ? 'alert' : 'eye'} className={`mt-0.5 h-4 w-4 shrink-0 ${DIAG_STYLE[d.level].icon}`} />
                      <span>
                        <b className="text-white">{d.project}</b> · <b className="text-slate-100">{d.title}</b>
                        <span className={`ml-2 text-[10.5px] font-semibold uppercase tracking-wide ${DIAG_STYLE[d.level].icon}`}>{DIAG_STYLE[d.level].label}</span>
                      </span>
                    </p>
                    <p className="mt-1 pl-6 text-xs leading-relaxed text-slate-300">{d.detail}</p>
                    {d.tanks.length > 0 && (
                      <p className="mt-1 truncate pl-6 text-[11px] text-slate-500" title={d.tanks.join(', ')}>
                        {d.tanks.length} réservoir(s) : {d.tanks.join(', ')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* -------- Detail table */}
          <div className="rounded-lg border border-navy-700 bg-navy-900/80">
            <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
              <p className="text-xs font-bold uppercase tracking-[0.12em]">Détail par réservoir · {shown.length}</p>
              <div className="relative ml-auto">
                <Icon name="search" className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input aria-label="Rechercher un réservoir" className={`${inputCls} w-56 pl-8`} placeholder="Code, nom, famille…" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <select
                aria-label="Filtrer par statut"
                className="rounded-md border border-navy-600 bg-navy-950 px-2 py-1.5 text-sm"
                value={status}
                onChange={(e) => setStatus(e.target.value as TankStatus | 'ALL')}
              >
                <option value="ALL">Tous les statuts</option>
                {STATUS_ORDER.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] text-sm">
                <thead className="sticky top-0 bg-navy-850 text-[10.5px] uppercase tracking-wider text-steel">
                  <tr>
                    <th className="px-3 py-2 text-left">Réservoir</th>
                    <th className="px-2 py-2 text-right">Poids (t)</th>
                    {STAGES.map((s) => (
                      <th key={s.key} className="px-2 py-2 text-left">
                        {s.label}
                      </th>
                    ))}
                    <th className="px-2 py-2 text-left">Livré</th>
                    <th className="px-2 py-2 text-right">Livré (t)</th>
                    <th className="px-2 py-2 text-right">Sem.</th>
                    <th className="px-3 py-2 text-left">Statut</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => {
                    const [proj, group] = g.split('|');
                    const rows = shown.filter((t) => t.project === proj && t.group === group);
                    const gw = rows.reduce((s, t) => s + t.weight, 0);
                    return [
                      <tr key={g} className="border-t border-navy-700 bg-navy-850/60">
                        <td colSpan={2 + STAGES.length + 4} className="px-3 py-1.5 text-xs">
                          <b className="text-accent">{proj}</b> <b className="text-white">{group}</b>
                          <span className="ml-2 text-slate-400">
                            {rows.length} · {t1(gw)} t · livré {pct(weightedStage(rows, 'delivered'))}
                          </span>
                        </td>
                      </tr>,
                      ...rows.map((t) => {
                        const lw = lastWeekOf(t.project, t);
                        const dl = lw === null ? null : t.delivered - lw;
                        return (
                          <tr key={proj + t.code + t.name} className="cursor-pointer border-t border-navy-800 hover:bg-navy-800/40" onClick={() => setOpenTank(t)} title="Voir le détail du réservoir">
                            <td className="px-3 py-2">
                              <p className="font-semibold text-white">
                                {t.code} <Icon name="right" className="inline h-3 w-3 text-slate-500" />
                              </p>
                              <p className="max-w-[220px] truncate text-xs text-slate-500" title={t.name}>
                                {t.name}
                              </p>
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums">{t1(t.weight)}</td>
                            {STAGES.map((s) => {
                              const src = t.source?.[s.key];
                              return (
                                <td key={s.key} className="px-1 py-1.5">
                                  <HeatCell
                                    v={t.stages[s.key]}
                                    mark={src === 'weld' || src === 'deduced' ? src : null}
                                    title={src === 'weld' || src === 'deduced' ? `${s.label} : ${SOURCE_TEXT[src]}` : undefined}
                                  />
                                </td>
                              );
                            })}
                            <td className="px-1 py-1.5">
                              <HeatCell v={t.delivered} />
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums">{t1(t.deliveredT)}</td>
                            <td className={`px-2 py-2 text-right text-xs tabular-nums ${dl && dl > 0 ? 'text-emerald-300' : 'text-slate-500'}`}>{dl === null ? '—' : pts(dl)}</td>
                            <td className="px-3 py-2">
                              <StatusChip s={t.status} />
                            </td>
                          </tr>
                        );
                      }),
                    ];
                  })}
                  {!shown.length && (
                    <tr>
                      <td colSpan={2 + STAGES.length + 4} className="px-3 py-8 text-center text-slate-400">
                        Aucun réservoir ne correspond au filtre.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* -------- Sources */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Sources :</span>
            {snaps.map((s) => (
              <span key={s.code} className="inline-flex items-center gap-1 rounded border border-navy-700 px-2 py-1">
                <b className="text-slate-300">{s.code}</b> {s.file} · importé le {new Date(s.importedAt).toLocaleDateString('fr-FR')} par {s.importedBy}
                {auth.canEdit && (
                  <button
                    type="button"
                    aria-label={`Retirer ${s.code} de la ${weekLabel(s.week)}`}
                    className="ml-1 rounded p-0.5 text-slate-500 hover:bg-red-500/20 hover:text-red-300"
                    onClick={async () => {
                      if (!confirm(`Retirer les données ${s.code} de la ${weekLabel(s.week)} ?`)) return;
                      await db.kvSet(`${KEY}${s.code}:${s.week}`, undefined);
                      reload();
                    }}
                  >
                    <Icon name="x" className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        </>
      )}

      <TankModal t={openTank} onClose={() => setOpenTank(null)} />
      <ImportProgressModal open={importing} onClose={() => setImporting(false)} existing={all} onDone={reload} who={auth.user?.name ?? 'local'} />
    </div>
  );
}
