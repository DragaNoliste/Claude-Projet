/**
 * "Vue 3D" of a tank: the tank is rebuilt part by part, each part appears on the date it was delivered.
 * Data: part-by-part progress (same figures as the Avancement page), weekly snapshots, optional planning (forecast mode).
 * three.js is loaded only when this tab opens (dynamic import): the rest of the application stays light.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../account/auth';
import { versionedKv } from '../../shared/db';
import { Button, Segmented, toast } from '../../shared/ui';
import {
  ELEMENT_KINDS,
  KIND_LABEL,
  STAGES,
  buildModel,
  computeSchedule,
  currentStageOf,
  currentStageOfTank,
  deliveryDates,
  emptyGeo,
  figuresOf,
  findPartsDoc,
  forecastDates,
  frDate,
  geoKey,
  isoWeekOf,
  linkedShare,
  listTanks,
  listWeeks,
  loadWeights,
  stateAt,
  timelineSpan,
  toISO,
  weekMonday,
  addDays,
  type ElementKind,
  type GeoDoc,
  type PartLine,
  type RoofType,
  type StageKey,
  type StageWeights,
  type TankPartsDoc,
  type WeekSnapshot,
} from '../../core';
import { getSchedule } from '../schedule/api';
import type { LabelPos, TankScene } from './scene';

const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
type Mode = 'real' | 'forecast';

interface Data {
  doc: TankPartsDoc;
  weights: StageWeights;
  weeks: WeekSnapshot[];
  geo: GeoDoc;
  geoVersion: number;
  /** planned end of the delivery of this tank (planning), null without planning */
  plannedEnd: string | null;
}

export function Tank3DView({ project, tank }: { project: string; tank: { tag?: string; name?: string; no?: string } }) {
  const auth = useAuth();
  const [data, setData] = useState<Data | null | 'none'>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [tanks, w, weeks] = await Promise.all([listTanks(versionedKv, project), loadWeights(versionedKv, project), listWeeks(versionedKv, project)]);
      const doc = findPartsDoc(tanks.map((t) => t.doc), tank);
      if (!doc) return setData('none');
      const g = await versionedKv.getVersioned<GeoDoc>(geoKey(project, doc.code));
      let plannedEnd: string | null = null;
      if (!auth.cloud) {
        try {
          const s = (await getSchedule(project)).doc;
          if (s) {
            const r = computeSchedule(s, {});
            const a = s.activities.find((x) => x.tank === doc.code && x.stage === 'delivery');
            if (r.ok && a) plannedEnd = r.byId.get(a.id)?.finish ?? null;
          }
        } catch {
          /* no planning: forecast mode simply has no end date */
        }
      }
      setData({ doc, weights: w.weights, weeks, geo: g.value ?? emptyGeo(project, doc.code), geoVersion: g.updated, plannedEnd });
    } catch (e) {
      setError((e as Error).message);
    }
  }, [project, tank, auth.cloud]);
  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  if (error) return <p className="p-4 text-sm text-red-300">{error}</p>;
  if (data === null) return <p className="p-4 text-sm text-slate-400">Chargement de la vue 3D…</p>;
  if (data === 'none') return <p className="rounded-lg border border-navy-700 bg-navy-900/60 p-4 text-sm text-slate-300">Aucune saisie par pièce pour ce réservoir : chargez ses pièces dans Avancement → Saisie par pièce pour voir la vue 3D.</p>;
  return <Viewer data={data} project={project} isAdmin={auth.isAdmin} reload={load} />;
}

function Viewer({ data, project, isAdmin, reload }: { data: Data; project: string; isAdmin: boolean; reload: () => Promise<void> }) {
  const { doc, weights, weeks, geo, plannedEnd } = data;
  const today = toISO(new Date());
  const lastWeekDate = weeks.length ? addDays(weekMonday(weeks[weeks.length - 1].week), 5) : today;
  const fallback = lastWeekDate < today ? lastWeekDate : today;

  const model = useMemo(() => buildModel(doc.parts, geo), [doc.parts, geo]);
  const real = useMemo(() => deliveryDates(doc.parts, doc.code, weeks, fallback), [doc.parts, doc.code, weeks, fallback]);
  const [mode, setMode] = useState<Mode>('real');
  const deliveries = useMemo(() => (mode === 'forecast' && plannedEnd ? forecastDates(doc.parts, real, fallback > today ? fallback : today, plannedEnd) : real), [mode, plannedEnd, doc.parts, real, fallback, today]);
  const span = useMemo(() => timelineSpan(deliveries, fallback), [deliveries, fallback]);
  const dates = span.dates;
  const [idx, setIdx] = useState(() => Math.max(0, dates.length - 1));
  const [playing, setPlaying] = useState(false);
  const [cut, setCut] = useState(false);
  const [auto, setAuto] = useState(false);
  const [labelsOn, setLabelsOn] = useState(true);
  const [stageFilter, setStageFilter] = useState<StageKey | ''>('');
  const [labels, setLabels] = useState<LabelPos[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<TankScene | null>(null);
  const prevIdx = useRef(-1);
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const safeIdx = Math.min(idx, Math.max(0, dates.length - 1));
  const date = dates[safeIdx] ?? fallback;
  const snap = useMemo(() => stateAt(doc.parts, deliveries, date), [doc.parts, deliveries, date]);
  const figs = useMemo(() => figuresOf(doc.parts, weights), [doc.parts, weights]);
  const stageNow = currentStageOfTank(doc.parts, weights);
  const stageNo = stageNow ? STAGES.findIndex((s) => s.key === stageNow) + 1 : STAGES.length;
  const partById = useMemo(() => new Map(doc.parts.map((p) => [p.id, p])), [doc.parts]);

  // keep the cursor at the end when the timeline changes (mode switch, new data)
  useEffect(() => setIdx(Math.max(0, dates.length - 1)), [dates.length, mode]);

  // scene: created once, three.js loaded on demand
  useEffect(() => {
    let dead = false;
    let sc: TankScene | null = null;
    (async () => {
      try {
        const probe = document.createElement('canvas');
        if (!probe.getContext('webgl2') && !probe.getContext('webgl')) throw new Error('WebGL n’est pas disponible dans ce navigateur.');
        const [T, oc, mod] = await Promise.all([import('three'), import('three/examples/jsm/controls/OrbitControls.js'), import('./scene')]);
        if (dead || !host.current) return;
        sc = new mod.TankScene(T, oc.OrbitControls, host.current, { reducedMotion: reduced, onLabels: setLabels, onUserMove: () => setAuto(false) });
        scene.current = sc;
        setReady(true);
      } catch (e) {
        if (!dead) setFailed((e as Error).message);
      }
    })();
    return () => {
      dead = true;
      scene.current = null;
      sc?.dispose();
      setReady(false);
    };
  }, [reduced]);

  // model → scene
  useEffect(() => {
    if (!ready) return;
    scene.current?.setModel(model, (id) => {
      const p = partById.get(id);
      return p ? currentStageOf(p) : null;
    });
    prevIdx.current = -1;
  }, [ready, model, partById]);

  // state at the cursor → scene (parts that become delivered while playing slide in)
  useEffect(() => {
    if (!ready) return;
    const forward = prevIdx.current >= 0 && safeIdx - prevIdx.current > 0 && safeIdx - prevIdx.current <= 4;
    scene.current?.setStates(snap.states, { animate: forward, stageFilter: stageFilter || null, stageDone: (id, st) => (partById.get(id)?.stages[st] ?? 0) >= 0.999 });
    prevIdx.current = safeIdx;
  }, [ready, snap, stageFilter, partById, safeIdx, model]);

  useEffect(() => {
    scene.current?.setCut(cut);
  }, [cut, ready, model]);
  useEffect(() => {
    scene.current?.setAutoRotate(auto);
  }, [auto, ready]);
  useEffect(() => {
    // labels: the parts that arrived last (and the first nozzle / manway), when enabled
    if (!ready) return;
    if (!labelsOn) return scene.current?.setLabels([]);
    const delivered = model.elements.filter((e) => snap.states.get(e.partId) === 'delivered');
    const recent = [...delivered].sort((a, b) => (deliveries.find((d) => d.partId === b.partId)?.date ?? '').localeCompare(deliveries.find((d) => d.partId === a.partId)?.date ?? '')).slice(0, 3);
    const acc = delivered.filter((e) => e.kind === 'manway' || e.kind === 'ladder').slice(0, 2);
    scene.current?.setLabels([...new Set([...recent, ...acc].map((e) => e.id))]);
  }, [ready, labelsOn, snap, model, deliveries]);

  // playback: the whole timeline in ~18 seconds
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let pos = safeIdx;
    const rate = Math.min(30, Math.max(3, dates.length / 18));
    const tick = (now: number) => {
      pos += ((now - last) / 1000) * rate;
      last = now;
      if (pos >= dates.length - 1) {
        setIdx(dates.length - 1);
        setPlaying(false);
        return;
      }
      setIdx(Math.floor(pos));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, dates.length]);

  // time bar: one segment per ISO week
  const weekSegs = useMemo(() => {
    const segs: { week: number; year: number; from: number; to: number }[] = [];
    dates.forEach((d, i) => {
      const w = isoWeekOf(d);
      const last = segs[segs.length - 1];
      if (last && last.week === w.week && last.year === w.year) last.to = i;
      else segs.push({ week: w.week, year: w.year, from: i, to: i });
    });
    return segs;
  }, [dates]);

  const estimatedDates = real.filter((d) => d.source === 'estimé').length;
  const wk = isoWeekOf(date);
  const shown = model.elements.length;
  const [admin, setAdmin] = useState(false);

  if (failed) return <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">Vue 3D indisponible : {failed}</p>;

  return (
    <div className="space-y-3">
      <div className="tank3d-stage relative overflow-hidden rounded-xl border border-navy-700 bg-[#0b0f2c]" style={{ height: 'min(68vh, 640px)' }}>
        <div ref={host} className="absolute inset-0" aria-label={`Vue 3D du réservoir ${doc.name}`} role="img" />
        {!ready && <p className="absolute inset-0 grid place-items-center text-sm text-slate-400">Chargement de la 3D…</p>}
        {/* labels with a leader line */}
        {labels.map((l) => (
          <div key={l.id} className="pointer-events-none absolute" style={{ left: l.x, top: l.y }}>
            <span className="absolute -left-1 -top-1 h-2 w-2 rounded-full bg-accent" />
            <span className="absolute left-0 top-0 h-px w-10 origin-left -rotate-45 bg-accent/80" />
            <span className="absolute left-8 -top-9 whitespace-nowrap rounded bg-navy-950/80 px-1.5 py-0.5 font-mono text-[10.5px] text-white">{l.text}</span>
          </div>
        ))}
        {/* HUD with corner brackets */}
        <Bracket pos="tl" />
        <Bracket pos="tr" />
        <Bracket pos="bl" />
        <Bracket pos="br" />
        <div className="pointer-events-none absolute left-5 top-4 text-white">
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-steel">Projet {project}</p>
          <p className="text-lg font-extrabold leading-tight">{doc.name}</p>
          <p className="font-mono text-xs text-slate-300">{doc.clientTag || doc.code}</p>
        </div>
        <div className="pointer-events-none absolute right-5 top-4 text-right text-white">
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-steel">{mode === 'forecast' ? 'Prévision' : 'Semaine'}</p>
          <p className="font-mono text-2xl font-extrabold tabular-nums">S{String(wk.week).padStart(2, '0')}<span className="text-sm text-slate-400"> · {wk.year}</span></p>
          <p className="font-mono text-xs text-slate-300">{frDate(date)}</p>
        </div>
        <div className="pointer-events-none absolute bottom-5 left-5 text-white">
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-steel">Livré (pondéré au kg)</p>
          <p className="font-mono text-4xl font-extrabold tabular-nums">{fr(snap.deliveredShare * 100, 1)}<span className="text-lg text-slate-400"> %</span></p>
          <p className="font-mono text-xs text-slate-300">{snap.deliveredParts} / {snap.total} repères</p>
        </div>
        <div className="pointer-events-none absolute bottom-5 right-5 flex items-end gap-3 text-right text-white">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-steel">Étape en cours</p>
            <p className="text-sm font-bold">{stageNow ? STAGES[stageNo - 1].label : 'Toutes terminées'}</p>
          </div>
          <p className="font-mono text-5xl font-extrabold leading-none text-accent">{String(stageNo).padStart(2, '0')}</p>
        </div>
      </div>

      {/* controls */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={playing ? 'pause' : 'play'} onClick={() => { if (!playing && safeIdx >= dates.length - 1) setIdx(0); setPlaying((p) => !p); }} aria-label={playing ? 'Pause' : 'Lecture'}>
          {playing ? 'Pause' : 'Lecture'}
        </Button>
        <Button size="sm" onClick={() => { setPlaying(false); setIdx(0); }}>Recommencer</Button>
        <label className="flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} disabled={reduced} /> Caméra auto</label>
        <label className="flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={cut} onChange={(e) => setCut(e.target.checked)} /> Coupe</label>
        <label className="flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={labelsOn} onChange={(e) => setLabelsOn(e.target.checked)} /> Étiquettes</label>
        <select aria-label="Filtrer par étape" className="rounded-md border border-navy-600 bg-navy-950 px-2 py-1 text-xs text-slate-200" value={stageFilter} onChange={(e) => setStageFilter(e.target.value as StageKey | '')}>
          <option value="">Toutes les étapes</option>
          {STAGES.map((s) => <option key={s.key} value={s.key}>Terminé : {s.label}</option>)}
        </select>
        <div className="w-44">
          <Segmented<Mode> value={mode} onChange={setMode} options={[{ value: 'real', label: 'Réel' }, { value: 'forecast', label: 'Prévision', title: plannedEnd ? `Fin de livraison planifiée : ${frDate(plannedEnd)}` : 'Demande un planning' }]} />
        </div>
        {mode === 'forecast' && !plannedEnd && <span className="text-xs text-amber-300">Pas de planning pour ce réservoir : la prévision n’a pas de date de fin.</span>}
        {isAdmin && <Button size="sm" className="ml-auto" onClick={() => setAdmin((a) => !a)}>{admin ? 'Fermer la fiche géométrie' : 'Fiche géométrie et liaison'}</Button>}
      </div>

      {/* time bar: one clickable segment per week */}
      <div role="slider" aria-label="Chronologie" aria-valuemin={0} aria-valuemax={Math.max(0, dates.length - 1)} aria-valuenow={safeIdx} aria-valuetext={`${frDate(date)}, semaine ${wk.week}`} tabIndex={0} className="flex h-7 gap-px overflow-hidden rounded border border-navy-700 bg-navy-950 outline-none focus-visible:ring-1 focus-visible:ring-accent"
        onKeyDown={(e) => { if (e.key === 'ArrowRight') setIdx((i) => Math.min(dates.length - 1, i + 1)); if (e.key === 'ArrowLeft') setIdx((i) => Math.max(0, i - 1)); }}>
        {weekSegs.map((s) => {
          const done = safeIdx >= s.to ? 1 : safeIdx < s.from ? 0 : (safeIdx - s.from + 1) / (s.to - s.from + 1);
          return (
            <button key={`${s.year}-${s.week}`} type="button" title={`Semaine ${s.week} · ${s.year}`} className="relative min-w-[6px] flex-1 bg-navy-800 hover:bg-navy-700" style={{ flexGrow: s.to - s.from + 1 }} onClick={() => { setPlaying(false); setIdx(s.to); }}>
              <span className="absolute inset-y-0 left-0 bg-accent/80" style={{ width: `${done * 100}%` }} />
              {weekSegs.length < 28 && <span className="relative font-mono text-[9px] text-white/80">S{s.week}</span>}
            </button>
          );
        })}
      </div>

      <p className="text-xs text-slate-400">
        {shown} élément(s) dessiné(s) pour {doc.parts.length} repère(s) ({fr(linkedShare(doc.parts, model) * 100)} % du poids).
        {model.estimated.length > 0 && <> Géométrie estimée : {model.estimated.join(', ')}.</>}
        {estimatedDates > 0 && <> Date de livraison estimée pour {estimatedDates} repère(s) (aucune date connue : dernière date connue utilisée).</>}
        {' '}Livré total {fr(figs.delivered * 100, 1)} % (identique à la page Avancement).
      </p>

      {admin && isAdmin && <GeometryEditor data={data} project={project} model={model} onSaved={reload} />}
    </div>
  );
}

function Bracket({ pos }: { pos: 'tl' | 'tr' | 'bl' | 'br' }) {
  const c = { tl: 'left-2 top-2 border-l-2 border-t-2', tr: 'right-2 top-2 border-r-2 border-t-2', bl: 'bottom-2 left-2 border-b-2 border-l-2', br: 'bottom-2 right-2 border-b-2 border-r-2' }[pos];
  return <span className={`pointer-events-none absolute h-5 w-5 border-accent ${c}`} aria-hidden />;
}

/** Geometry sheet + manual linking (administrator). */
function GeometryEditor({ data, project, model, onSaved }: { data: Data; project: string; model: ReturnType<typeof buildModel>; onSaved: () => Promise<void> }) {
  const { doc, geo } = data;
  const p = model.params;
  const [diameter, setDiameter] = useState(String(Math.round(p.diameter * 100) / 100));
  const [courses, setCourses] = useState(String(p.courses.length));
  const [height, setHeight] = useState(String(Math.round(model.height * 100) / 100));
  const [thick, setThick] = useState(String(p.courses[0]?.t ?? 10));
  const [roof, setRoof] = useState<RoofType>(p.roof);
  const [kinds, setKinds] = useState<Record<string, ElementKind | 'none'>>(geo.kinds);
  const [busy, setBusy] = useState(false);
  const num = (s: string) => Number(s.replace(',', '.')) || 0;
  const kindOf = (pt: PartLine) => kinds[pt.id] ?? model.elements.find((e) => e.partId === pt.id)?.kind ?? 'none';

  const save = async () => {
    const d = num(diameter);
    const n = Math.max(1, Math.round(num(courses)));
    const h = num(height);
    if (d < 1 || h < 1) return toast('Diamètre et hauteur doivent être positifs.', 'error');
    setBusy(true);
    try {
      const next: GeoDoc = { ...geo, params: { diameter: d, courses: Array.from({ length: n }, () => ({ h: h / n, t: num(thick) || 10 })), roof }, kinds: Object.fromEntries(Object.entries(kinds).filter(([, v]) => v !== undefined)), at: new Date().toISOString() };
      const r = await versionedKv.saveVersioned(geoKey(project, doc.code), next, data.geoVersion || 'new');
      if (!r.ok) toast('Quelqu’un a modifié la fiche en même temps : rechargement.', 'error');
      else toast('Fiche géométrie enregistrée.', 'success');
      await onSaved();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const inp = 'w-full rounded-md border border-navy-600 bg-navy-950/70 px-2 py-1 text-sm text-slate-100';
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/70 p-3" aria-label="Fiche géométrie">
      <h3 className="text-sm font-bold text-white">Fiche géométrie · {doc.name}</h3>
      <p className="text-xs text-slate-400">Les valeurs saisies remplacent les valeurs estimées. Réservé à l’administrateur.</p>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <label className="text-xs text-slate-300">Diamètre (m)<input className={inp} value={diameter} onChange={(e) => setDiameter(e.target.value)} /></label>
        <label className="text-xs text-slate-300">Hauteur totale (m)<input className={inp} value={height} onChange={(e) => setHeight(e.target.value)} /></label>
        <label className="text-xs text-slate-300">Viroles<input className={inp} value={courses} onChange={(e) => setCourses(e.target.value)} /></label>
        <label className="text-xs text-slate-300">Épaisseur (mm)<input className={inp} value={thick} onChange={(e) => setThick(e.target.value)} /></label>
        <label className="text-xs text-slate-300">Toit
          <select className={inp} value={roof} onChange={(e) => setRoof(e.target.value as RoofType)}>
            <option value="open">Ouvert</option><option value="cone">Conique fixe</option><option value="dome">Dôme</option><option value="floating">Flottant</option>
          </select>
        </label>
      </div>
      <h4 className="mt-3 text-xs font-semibold uppercase tracking-wider text-steel">Liaison repère → élément ({doc.parts.length} repères{model.hidden.length ? `, ${model.hidden.length} masqué(s)` : ''})</h4>
      <div className="mt-1 max-h-72 overflow-auto rounded border border-navy-800">
        <table className="w-full text-xs">
          <tbody>
            {doc.parts.map((pt) => (
              <tr key={pt.id} className="border-b border-navy-800">
                <td className="px-2 py-1 font-mono text-slate-200">{pt.rep}</td>
                <td className="px-2 py-1 text-slate-300">{pt.section} · {pt.des}</td>
                <td className="px-2 py-1">
                  <select aria-label={`Élément de ${pt.rep}`} className="rounded border border-navy-600 bg-navy-950 px-1 py-0.5" value={kindOf(pt)} onChange={(e) => setKinds((k) => ({ ...k, [pt.id]: e.target.value as ElementKind | 'none' }))}>
                    {ELEMENT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    <option value="none">Ne pas afficher (non lié)</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void save()}>Enregistrer</Button>
        <Button size="sm" variant="ghost" onClick={() => setKinds({})}>Rétablir la liaison automatique</Button>
      </div>
    </section>
  );
}
