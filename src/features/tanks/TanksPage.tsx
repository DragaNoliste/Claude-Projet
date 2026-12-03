/**
 * Réservoirs — one page per tank, joining every module (phase 2):
 * weekly follow-up file (Excel), daily report lines of every visible space, hours and productivity,
 * parts list, photos, and the comparison "daily reports vs follow-up file".
 * All figures come from the server (/api/tanks), computed by the shared core.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLive, type LiveEvent } from '../../shared/live';
import { Button, Icon, inputCls, toast } from '../../shared/ui';
import { navigate, takeTarget, useNavigation, type NavTarget } from '../../shared/nav';
import { useAuth } from '../account/auth';
import { sectionWelding, STAGES, PROGRESS_KEYS, PROGRESS_LABEL, frDate, frShort, weekLabel, type ProgressKey, type TankSummary } from '../../core';
import { HeatCell, Legend, ProgressCurve, SERIES_COLORS, Gauge } from '../progress/charts';
import { StatusPill, Thumb } from '../reports/ui';
import { TankDiagram } from './TankDiagram';
import { TankPlanning } from '../performance/PerformancePage';
import { tanksApi, type ReviewItems, type TankList, type TankPage } from './api';

const Tank3DView = lazy(() => import('../tank3d/Tank3DView').then((m) => ({ default: m.Tank3DView })));

const t1 = (v: number) => v.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)} %`);
const kgT = (kg: number) => (kg >= 1000 ? `${t1(kg / 1000)} t` : `${Math.round(kg)} kg`);
const HOW: Record<string, string> = {
  code: 'par numéro',
  tag: 'par repère client',
  single: 'seul réservoir du projet (à vérifier)',
  manual: 'lien choisi par l’administrateur',
  none: 'non relié à la liste',
};
const STATUS_CHIP: Record<string, string> = {
  TERMINÉ: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
  'EN LIVRAISON': 'border-sky-400/40 bg-sky-500/15 text-sky-200',
  'EN FABRICATION': 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  'NON DÉMARRÉ': 'border-slate-500/40 bg-slate-500/10 text-slate-300',
};

export function TanksPage() {
  const [data, setData] = useState<TankList | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const reload = useCallback(() => {
    tanksApi
      .list()
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(reload, [reload]);
  // another person saved a report, imported a file, linked a tank…: refresh (grouped, at most every 2 s)
  const [version, setVersion] = useState(0);
  const live = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive(
    useCallback(
      (e: LiveEvent) => {
        if (!/^(report|progress|nomenclature|users|link|project)[:*]?/.test(e.key) && e.key !== '*') return;
        if (live.current) return;
        live.current = setTimeout(() => {
          live.current = null;
          reload();
          setVersion((v) => v + 1);
        }, 2000);
      },
      [reload],
    ),
  );

  // a link from another page ("fiche réservoir")
  const go = useCallback(async (t: NavTarget | null) => {
    if (!t || t.mode !== 'reservoirs') return;
    takeTarget('reservoirs');
    if (t.tankId) return setOpen(t.tankId);
    try {
      const r = await tanksApi.resolve(t);
      if (r.id) setOpen(r.id);
      else toast('Ce réservoir n’est relié à aucun équipement de la liste : l’administrateur peut le relier depuis la page Réservoirs.', 'info');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }, []);
  useEffect(() => void go(takeTarget('reservoirs')), [go]);
  useNavigation(useCallback((t: NavTarget) => void go(t), [go]));

  if (error) return <p className="p-6 text-sm text-red-300">Lecture impossible : {error}</p>;
  if (!data) return <p className="p-6 text-sm text-slate-400">Chargement des réservoirs…</p>;
  return open ? <TankView id={open} version={version} onBack={() => setOpen(null)} list={data} /> : <TankListView data={data} onOpen={setOpen} onLinked={reload} />;
}

// ------------------------------------------------------------------ list
function TankListView({ data, onOpen, onLinked }: { data: TankList; onOpen: (id: string) => void; onLinked: () => void }) {
  const [q, setQ] = useState('');
  const [project, setProject] = useState('ALL');
  const [onlyActive, setOnlyActive] = useState(true);
  const projects = useMemo(() => [...new Set(data.tanks.map((t) => t.project))].sort(), [data]);
  const shown = data.tanks
    .filter(
      (t) =>
        (project === 'ALL' || t.project === project) &&
        (!onlyActive || t.lines || t.excel || t.photos) &&
        (!q || `${t.no} ${t.name} ${t.tag} ${t.excel?.code ?? ''}`.toLowerCase().includes(q.toLowerCase())),
    )
    .sort((a, b) => (b.lastDate ?? '').localeCompare(a.lastDate ?? '') || a.project.localeCompare(b.project) || a.no.localeCompare(b.no));
  const withExcel = data.tanks.filter((t) => t.excel);
  const kpi = {
    tanks: data.tanks.filter((t) => t.source === 'list').length,
    excel: withExcel.length,
    active: data.tanks.filter((t) => t.lines).length,
    hours: data.tanks.reduce((s, t) => s + t.hours, 0),
    worked: data.tanks.reduce((s, t) => s + t.workedKg, 0),
  };

  return (
    <div className="mx-auto w-full max-w-[1800px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <div className="mr-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Icon name="layers" className="h-5 w-5 text-accent" /> Réservoirs
          </h2>
          <p className="text-xs text-slate-400">
            Chaque réservoir réunit son suivi Excel, les lignes des rapports{data.spaces.length > 1 ? ` de tous les espaces (${data.spaces.join(', ').toUpperCase()})` : ''}, les heures, la
            nomenclature et les photos
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {['ALL', ...projects].map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProject(p)}
              className={`rounded-md border px-3 py-1.5 text-xs font-bold tracking-wide ${project === p ? 'border-accent bg-accent/15 text-white' : 'border-navy-600 text-slate-300 hover:border-slate-400'}`}
            >
              {p === 'ALL' ? 'Tous' : p}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          <input type="checkbox" className="accent-[var(--color-accent)]" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} /> avec suivi, activité ou photos
        </label>
        <div className="relative ml-auto">
          <Icon name="search" className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input aria-label="Rechercher un réservoir" className={`${inputCls} !w-64 pl-8`} placeholder="Numéro, nom, repère client…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Card label="Réservoirs (listes)" value={kpi.tanks} sub={`${kpi.excel} avec fichier de suivi`} />
        <Card label="Avec activité" value={kpi.active} sub="dans les rapports" />
        <Card label="Heures (lignes)" value={`${Math.round(kpi.hours).toLocaleString('fr-FR')} h`} sub="personnes × horaires du projet" />
        <Card label="Poids travaillé" value={kgT(kpi.worked)} sub="repères × progression" />
        <Card
          label="À relier"
          value={(data.review?.excel.length ?? 0) + (data.review?.lines.length ?? 0)}
          sub={data.review ? 'liens à vérifier (admin)' : '—'}
          warn={!!data.review && data.review.excel.length + data.review.lines.length > 0}
        />
      </div>

      {data.review && data.review.excel.length + data.review.lines.length > 0 && <Review review={data.review} tanks={data.tanks} onLinked={onLinked} />}

      <div className="overflow-x-auto rounded-lg border border-navy-700 bg-navy-900/80">
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="bg-navy-850 text-[10.5px] uppercase tracking-wider text-steel">
            <tr>
              <th className="px-3 py-2 text-left">Réservoir</th>
              <th className="px-2 py-2 text-left">Suivi Excel</th>
              <th className="px-2 py-2 text-left">Livré</th>
              <th className="px-2 py-2 text-right">Lignes</th>
              <th className="px-2 py-2 text-left">Dernière activité</th>
              <th className="px-2 py-2 text-right">Heures</th>
              <th className="px-2 py-2 text-right">Travaillé</th>
              <th className="px-2 py-2 text-right">kg/h</th>
              <th className="px-2 py-2 text-right">Photos</th>
              <th className="px-3 py-2 text-right">En attente</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.id} className="cursor-pointer border-t border-navy-800 hover:bg-navy-800/40" onClick={() => onOpen(t.id)}>
                <td className="px-3 py-2">
                  <p className="font-semibold text-white">
                    <span className="mr-1.5 text-xs font-bold text-accent">{t.project}</span>
                    {t.no} <Icon name="right" className="inline h-3 w-3 text-slate-500" />
                  </p>
                  <p className="max-w-[300px] truncate text-xs text-slate-500">
                    {t.name}
                    {t.tag && ` · ${t.tag}`}
                    {t.source === 'excel' && <span className="ml-1 text-amber-300">(fichier de suivi seulement)</span>}
                  </p>
                </td>
                <td className="px-2 py-2 text-xs">
                  {t.excel ? (
                    <span className={`inline-flex rounded border px-1.5 py-0.5 font-bold uppercase ${STATUS_CHIP[t.excel.status]}`}>{t.excel.status}</span>
                  ) : (
                    <span className="text-slate-600">—</span>
                  )}
                </td>
                <td className="w-40 px-2 py-2">
                  {t.excel ? (
                    <div className="flex items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded bg-navy-800">
                        <div className="h-full rounded-r bg-accent" style={{ width: `${t.excel.delivered * 100}%` }} />
                      </div>
                      <span className="w-10 text-right text-xs tabular-nums">{pct(t.excel.delivered)}</span>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-600">—</span>
                  )}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{t.lines || <span className="text-slate-600">0</span>}</td>
                <td className="px-2 py-2 text-xs capitalize text-slate-300">
                  {t.lastDate ? frShort(t.lastDate) + ' ' + t.lastDate.slice(5).split('-').reverse().join('/') : <span className="text-slate-600">—</span>}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{t.hours ? `${Math.round(t.hours)} h` : <span className="text-slate-600">—</span>}</td>
                <td className="px-2 py-2 text-right tabular-nums text-sky-300">{t.workedKg ? kgT(t.workedKg) : <span className="text-slate-600">—</span>}</td>
                <td className="px-2 py-2 text-right tabular-nums">{t.kgPerHour !== null ? t1(t.kgPerHour) : <span className="text-slate-600">—</span>}</td>
                <td className="px-2 py-2 text-right tabular-nums">{t.photos || <span className="text-slate-600">0</span>}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${t.waiting ? 'font-bold text-amber-300' : 'text-slate-600'}`}>{t.waiting}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={10} className="px-3 py-8 text-center text-slate-400">
                  Aucun réservoir ne correspond.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">
        Productivité (kg/h) : poids travaillé ÷ heures, calculée seulement sur les lignes qui ont des repères (mêmes lignes des deux côtés). Les lignes de rapport sans équipement ne sont rattachées à
        aucun réservoir.
      </p>
    </div>
  );
}

function Card({ label, value, sub, warn }: { label: string; value: React.ReactNode; sub?: string; warn?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 ${warn ? 'border-amber-400/40 bg-amber-500/5' : 'border-navy-700 bg-navy-900/80'}`}>
      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">{label}</p>
      <p className="mt-0.5 text-xl font-bold tabular-nums text-white">{value}</p>
      {sub && <p className="text-xs text-slate-400">{sub}</p>}
    </div>
  );
}

/** Administrator: link what the automatic matching could not place. */
function Review({ review, tanks, onLinked }: { review: ReviewItems; tanks: TankSummary[]; onLinked: () => void }) {
  const auth = useAuth();
  const [busy, setBusy] = useState('');
  const list = tanks.filter((t) => t.source === 'list');
  const link = async (kind: 'line' | 'excel', key: string, v: string) => {
    setBusy(key);
    try {
      await tanksApi.link(kind, key, v === '__none' ? null : v);
      toast('Lien enregistré.', 'success');
      onLinked();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy('');
    }
  };
  if (!auth.isAdmin) return null;
  return (
    <div className="rounded-lg border border-amber-400/30 bg-amber-500/5 p-4">
      <p className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em] text-amber-200">
        <Icon name="alert" className="h-4 w-4" /> Liens à vérifier
      </p>
      <p className="mb-3 text-xs text-slate-300">
        Ces éléments n’ont pas pu être reliés avec certitude à un équipement des listes. Choisissez le bon réservoir ; le choix est enregistré et appliqué partout.
      </p>
      <div className="space-y-2">
        {review.excel.map((x) => (
          <div key={x.key} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-[280px] text-slate-200">
              <b className="text-white">{x.project}</b> · fichier de suivi <b>{x.code}</b> {x.group}
              <span className="ml-1 text-xs text-amber-300">({HOW[x.how]})</span>
            </span>
            <select
              aria-label={`Réservoir de ${x.code} ${x.group}`}
              className={`${inputCls} !w-auto max-w-full`}
              disabled={busy === x.key}
              value={x.how === 'single' ? x.id : ''}
              onChange={(e) => e.target.value && void link('excel', x.key, e.target.value)}
            >
              <option value="">— choisir le réservoir —</option>
              {list
                .filter((t) => t.project === x.project)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.no} · {t.name} · {t.tag}
                  </option>
                ))}
              <option value="__none">Aucun (garder séparé)</option>
            </select>
          </div>
        ))}
        {review.lines.map((x) => (
          <div key={x.key} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-[280px] text-slate-200">
              <b className="text-white">{x.projet}</b> · « {x.equipement} » <span className="text-xs text-slate-400">({x.count} ligne(s) de rapport)</span>
            </span>
            <select
              aria-label={`Réservoir de ${x.equipement}`}
              className={`${inputCls} !w-auto max-w-full`}
              disabled={busy === x.key}
              value=""
              onChange={(e) => e.target.value && void link('line', x.key, e.target.value)}
            >
              <option value="">— choisir le réservoir —</option>
              {list.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.project} · {t.no} · {t.name} · {t.tag}
                </option>
              ))}
              <option value="__none">Aucun</option>
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ one tank
function TankView({ id, version, onBack, list }: { id: string; version: number; onBack: () => void; list: TankList }) {
  const [t, setT] = useState<TankPage | null>(null);
  const [error, setError] = useState('');
  const [stage, setStage] = useState<ProgressKey>('assembly');
  const [onlyWorked, setOnlyWorked] = useState(true);
  const [view3d, setView3d] = useState(false);
  // another tank: show the loading state (a live refresh of the same tank keeps the page on screen)
  useEffect(() => setT(null), [id]);
  useEffect(() => {
    let alive = true;
    tanksApi
      .get(id)
      .then((d) => alive && setT(d))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id, version]);
  if (error) return <p className="p-6 text-sm text-red-300">{error}</p>;
  if (!t) return <p className="p-6 text-sm text-slate-400">Chargement du réservoir…</p>;

  const last = t.weeks[t.weeks.length - 1];
  const acts = t.history.filter((l) => l.type === 'ACTIVITE');
  const waiting = t.history.filter((l) => l.type === 'ATTENTE');
  const photos = t.history.flatMap((l) => l.photos.map((p) => ({ id: p, date: l.date, text: l.activite })));
  const curve = {
    labels: t.weeks.map((w) => `S${+w.week.split('-W')[1]}`),
    series: (['cutting', 'assembly', 'welding', 'delivered'] as const).map((k) => ({
      name: PROGRESS_LABEL[k],
      color: SERIES_COLORS[k],
      points: t.weeks.map((w) => (k === 'delivered' ? w.delivered : w.stages[k])),
    })),
  };
  const weeksCmp = [...new Set(t.compare.map((c) => c.week))].sort().reverse();
  const flagged = t.compare.filter((c) => c.flag !== 'ok').length;
  const parts = onlyWorked ? t.parts.filter((p) => p.lines) : t.parts;
  const rel = list.review?.excel.find((x) => x.id === t.id);

  return (
    <div className="mx-auto w-full max-w-[1800px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <Button variant="ghost" icon="left" onClick={onBack}>
          Réservoirs
        </Button>
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold text-white">
            <span className="mr-2 text-sm text-accent">{t.project}</span>
            {t.no} <span className="font-semibold text-slate-300">— {t.name}</span>
          </h2>
          <p className="text-xs text-slate-400">
            {t.tag && `Repère client ${t.tag} · `}
            {t.excel ? `Fichier de suivi : ${t.excel.code} (${HOW[t.excel.how]})` : 'Pas de fichier de suivi pour ce réservoir'}
            {t.spaces.length > 0 && ` · listes : ${t.spaces.join(', ').toUpperCase()}`}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant={view3d ? 'primary' : 'ghost'} icon="chart" onClick={() => setView3d((v) => !v)}>
            Vue 3D
          </Button>
          {t.excel && (
            <Button variant="ghost" icon="chart" onClick={() => navigate({ mode: 'avancement' })}>
              Avancement
            </Button>
          )}
        </div>
      </div>
      {rel && (
        <p className="rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Le lien avec le fichier de suivi est à vérifier ({HOW[rel.how]}). L’administrateur peut le corriger dans la liste des réservoirs.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Card label="Livré (Excel)" value={last ? pct(last.delivered) : '—'} sub={last ? `${weekLabel(last.week)} · ${t1(last.weight)} t` : 'pas de suivi'} />
        <Card label="Statut" value={last ? <span className={`inline-flex rounded border px-1.5 py-0.5 text-sm font-bold uppercase ${STATUS_CHIP[last.status]}`}>{last.status}</span> : '—'} />
        <Card label="Lignes de rapport" value={t.lines} sub={`${t.days} jour(s)${t.firstDate ? ` · depuis le ${frDate(t.firstDate)}` : ''}`} />
        <Card label="Heures" value={`${Math.round(t.hours)} h`} sub="personnes × horaires" />
        <Card label="Poids travaillé" value={t.workedKg ? kgT(t.workedKg) : '—'} sub="repères × progression" />
        <Card label="Productivité" value={t.kgPerHour !== null ? `${t1(t.kgPerHour)} kg/h` : '—'} sub="lignes avec repères" />
        <Card label="En attente" value={waiting.filter((l) => l.date === t.lastDate || !t.lastDate).length || t.waiting} sub={`${photos.length} photo(s) de rapport`} warn={t.waiting > 0} />
      </div>

      {view3d && (
        <Suspense fallback={<p className="p-6 text-sm text-slate-400">Chargement de la vue 3D…</p>}>
          <Tank3DView project={t.project} tank={{ tag: t.tag, name: t.name, no: t.no }} />
        </Suspense>
      )}

      <div className="grid gap-4 xl:grid-cols-[380px_minmax(0,1fr)]">
        <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-[0.12em]">Schéma du réservoir</p>
            <select aria-label="Étape affichée" className="rounded border border-navy-600 bg-navy-950 px-2 py-1 text-xs" value={stage} onChange={(e) => setStage(e.target.value as ProgressKey)}>
              {PROGRESS_KEYS.map((k) => (
                <option key={k} value={k}>
                  {PROGRESS_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          {last?.sections?.length ? (
            <div className="flex flex-col items-center">
              <TankDiagram
                sections={last.sections}
                value={(s) => (stage === 'delivered' ? s.delivered : stage === 'welding' ? sectionWelding(s, last.source?.welding ?? 'recalc') : s.stages[stage])}
              />
              <p className="mt-1 text-center text-[11px] text-slate-500">
                Couleur = part du poids passée à l’étape « {PROGRESS_LABEL[stage]} » ({weekLabel(last.week)}).
              </p>
            </div>
          ) : (
            <p className="py-10 text-center text-sm text-slate-500">Pas de détail par partie pour ce réservoir.</p>
          )}
          {last?.weld && (
            <div className="mt-3 flex justify-center">
              <Gauge value={last.weld.total ? last.weld.done / last.weld.total : 0} label="Soudure (feuille WELDING)" sub={`${t1(last.weld.done)} / ${t1(last.weld.total)} m`} />
            </div>
          )}
        </section>
        <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-[0.12em]">Évolution dans le fichier de suivi</p>
            <Legend items={curve.series} />
          </div>
          {t.weeks.length ? <ProgressCurve labels={curve.labels} series={curve.series} /> : <p className="py-10 text-center text-sm text-slate-500">Aucune semaine importée pour ce réservoir.</p>}
          {last && (
            <div className="mt-2 grid grid-cols-4 gap-1 sm:grid-cols-8">
              {PROGRESS_KEYS.map((k) => (
                <div key={k} className="text-center">
                  <p className="mb-0.5 text-[10px] uppercase text-steel">{PROGRESS_LABEL[k]}</p>
                  <HeatCell v={k === 'delivered' ? last.delivered : last.stages[k]} />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <TankPlanning id={t.id} />

      {/* daily reports vs follow-up file */}
      <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
        <p className="mb-1 text-xs font-bold uppercase tracking-[0.12em]">
          Rapports journaliers ↔ fichier de suivi{' '}
          {flagged > 0 && <span className="ml-2 rounded border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] normal-case tracking-normal text-amber-200">{flagged} écart(s)</span>}
        </p>
        <p className="mb-3 text-xs text-slate-400">
          Le fichier Excel reste la référence. Pour chaque semaine et étape : tonnes gagnées dans le fichier, et lignes déclarées dans les rapports (avec le poids travaillé quand elles ont des
          repères). Un écart signale une saisie manquante d’un côté ou de l’autre.
        </p>
        {weeksCmp.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-xs">
              <thead className="text-[10.5px] uppercase tracking-wider text-steel">
                <tr>
                  <th className="px-2 py-1.5 text-left">Semaine</th>
                  {PROGRESS_KEYS.map((k) => (
                    <th key={k} className="px-1 py-1.5 text-center">
                      {PROGRESS_LABEL[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeksCmp.map((w) => (
                  <tr key={w} className="border-t border-navy-800">
                    <td className="whitespace-nowrap px-2 py-1.5 font-semibold text-white">S{+w.split('-W')[1]}</td>
                    {PROGRESS_KEYS.map((k) => {
                      const c = t.compare.find((x) => x.week === w && x.key === k);
                      if (!c)
                        return (
                          <td key={k} className="px-1 py-1.5 text-center text-slate-700">
                            ·
                          </td>
                        );
                      const tone = c.flag === 'excel-only' ? 'border-amber-400/40 bg-amber-500/10' : c.flag === 'reports-only' ? 'border-sky-400/40 bg-sky-500/10' : 'border-navy-700';
                      return (
                        <td key={k} className="px-1 py-1">
                          <div
                            className={`rounded border px-1.5 py-1 text-center ${tone}`}
                            title={
                              c.flag === 'excel-only'
                                ? 'Le fichier a progressé, aucune ligne de rapport pour cette étape'
                                : c.flag === 'reports-only'
                                  ? 'Lignes déclarées, le fichier n’a pas progressé'
                                  : ''
                            }
                          >
                            <p className="tabular-nums text-white">{c.excelT === null ? '—' : `${c.excelT >= 0 ? '+' : ''}${t1(c.excelT)} t`}</p>
                            <p className="text-slate-400">
                              {c.reportLines} ligne(s){c.reportT > 0 && ` · ${t1(c.reportT)} t`}
                            </p>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 flex flex-wrap gap-4 text-[11px] text-slate-400">
              <span>
                <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-amber-400" /> le fichier progresse, aucune ligne de rapport
              </span>
              <span>
                <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-sky-400" /> lignes déclarées, le fichier ne bouge pas
              </span>
            </p>
          </div>
        ) : (
          <p className="text-sm text-slate-500">Rien à comparer : il faut au moins deux semaines de fichier de suivi ou des lignes de rapport.</p>
        )}
      </section>

      {/* report lines */}
      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <p className="border-b border-navy-700 px-4 py-2.5 text-xs font-bold uppercase tracking-[0.12em]">
          Historique dans les rapports · {acts.length} activité(s), {waiting.length} élément(s) en attente
        </p>
        <div className="max-h-[520px] overflow-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="sticky top-0 bg-navy-900 text-[10.5px] uppercase tracking-wider text-steel">
              <tr>
                <th className="px-3 py-1.5 text-left">Date</th>
                <th className="px-2 py-1.5 text-left">Activité</th>
                <th className="px-2 py-1.5 text-left">Étape</th>
                <th className="px-2 py-1.5 text-left">Main-d’œuvre</th>
                <th className="px-2 py-1.5 text-right">Heures</th>
                <th className="px-2 py-1.5 text-left">Repères</th>
                <th className="px-2 py-1.5 text-right">Avanc.</th>
                <th className="px-2 py-1.5 text-right">Travaillé</th>
                <th className="px-2 py-1.5 text-left">Statut</th>
                <th className="px-3 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {t.history.map((l) => (
                <tr key={l.space + l.activityId} className="border-t border-navy-800 align-top">
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs capitalize text-slate-300">
                    {frShort(l.date)} {l.date.slice(5).split('-').reverse().join('/')}
                    {list.spaces.length > 1 && <span className="block text-[10px] uppercase text-slate-500">{l.space}</span>}
                  </td>
                  <td className="max-w-[320px] px-2 py-1.5">
                    {l.activite}
                    {l.type === 'ATTENTE' && <span className="block text-xs text-amber-300">en attente {l.depuis && `· ${l.depuis}`}</span>}
                  </td>
                  <td className="px-2 py-1.5 text-xs text-slate-300">{l.stage ? PROGRESS_LABEL[l.stage] : <span className="text-slate-600">autre</span>}</td>
                  <td className="max-w-[200px] px-2 py-1.5 text-xs text-slate-300">{l.mo || '—'}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{l.hours ? `${l.hours} h` : '—'}</td>
                  <td className="max-w-[160px] truncate px-2 py-1.5 font-mono text-xs text-slate-300" title={l.pieces}>
                    {l.pieces || '—'}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{l.avancement === null ? '—' : `${l.avancement} %`}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-sky-300">{l.worked ? kgT(l.worked) : '—'}</td>
                  <td className="px-2 py-1.5">
                    <StatusPill s={l.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right">
                    <button type="button" className="rounded px-1.5 py-0.5 text-xs text-accent hover:bg-accent/10" onClick={() => navigate({ mode: 'rapports', date: l.date, space: l.space })}>
                      Ouvrir le rapport
                    </button>
                  </td>
                </tr>
              ))}
              {!t.history.length && (
                <tr>
                  <td colSpan={10} className="px-3 py-6 text-center text-slate-400">
                    Aucune ligne de rapport pour ce réservoir.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* parts list */}
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-4 py-2.5">
            <p className="text-xs font-bold uppercase tracking-[0.12em]">Nomenclature · {t.parts.length} repère(s)</p>
            {t.nomenclature && (
              <span className="text-[11px] text-slate-500">
                {t.nomenclature.file} · importée le {new Date(t.nomenclature.importedAt).toLocaleDateString('fr-FR')}
                {t.nomenclature.versions > 0 && ` · ${t.nomenclature.versions} version(s) précédente(s) conservée(s)`}
              </span>
            )}
            <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-300">
              <input type="checkbox" className="accent-[var(--color-accent)]" checked={onlyWorked} onChange={(e) => setOnlyWorked(e.target.checked)} /> cités dans les rapports
            </label>
          </div>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-navy-900 text-[10.5px] uppercase tracking-wider text-steel">
                <tr>
                  <th className="px-3 py-1.5 text-left">Repère</th>
                  <th className="px-2 py-1.5 text-left">Désignation</th>
                  <th className="px-2 py-1.5 text-left">Partie</th>
                  <th className="px-2 py-1.5 text-right">Qté</th>
                  <th className="px-2 py-1.5 text-right">Poids</th>
                  <th className="px-2 py-1.5 text-right">Lignes</th>
                  <th className="px-3 py-1.5 text-right">Avanc. max</th>
                </tr>
              </thead>
              <tbody>
                {parts.map((p) => (
                  <tr key={p.id} className="border-t border-navy-800" title={p.id}>
                    <td className="px-3 py-1 font-mono font-bold text-white">{p.rep}</td>
                    <td className="max-w-[220px] truncate px-2 py-1 text-slate-300">{p.des || '—'}</td>
                    <td className="px-2 py-1 text-xs text-slate-400">{p.part}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{p.lines ? `${p.qtyWorked} / ${p.qty}` : p.qty}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-sky-300">{kgT(p.kg)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{p.lines || '—'}</td>
                    <td className="px-3 py-1 text-right tabular-nums">{p.maxProgress === null ? '—' : `${p.maxProgress} %`}</td>
                  </tr>
                ))}
                {!parts.length && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                      {t.parts.length ? 'Aucun repère de la nomenclature n’est cité dans les rapports.' : 'Pas de nomenclature pour ce réservoir.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* photos */}
        <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
          <p className="mb-3 text-xs font-bold uppercase tracking-[0.12em]">Photos · {t.photos}</p>
          {photos.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {photos.slice(0, 60).map((p) => (
                <figure key={p.id} className="w-28" title={`${frDate(p.date)} — ${p.text}`}>
                  <Thumb id={p.id} className="h-20 w-28" />
                  <figcaption className="truncate text-[10px] text-slate-400">{frDate(p.date)}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-500">Aucune photo de rapport.</p>
          )}
          {t.photoProjects.length > 0 && (
            <div className="mt-3 border-t border-navy-700 pt-3 text-sm">
              <p className="mb-1 text-xs text-slate-400">Projets de l’outil Photos :</p>
              {t.photoProjects.map((p) => (
                <p key={p.id} className="text-slate-300">
                  <Icon name="image" className="mr-1 inline h-3.5 w-3.5 text-accent" />
                  {p.name} · {p.photos} photo(s)
                </p>
              ))}
            </div>
          )}
        </section>
      </div>
      <p className="text-[11px] text-slate-500">Étapes de l’atelier : {STAGES.map((s) => s.label).join(' → ')} → Livraison. L’étape d’une ligne vient de sa phase, sinon du texte de l’activité.</p>
    </div>
  );
}
