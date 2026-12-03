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
  partColor,
  stateAt,
  statusAt,
  timelineSpan,
  toISO,
  weekMonday,
  addDays,
  type ElementKind,
  type GeoDoc,
  type PartLine,
  type PartStatus,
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


const STATUS_LABEL: Record<PartStatus, string> = { livre: 'Livré', partiel: 'Partiel', manque: 'Manque', avenir: 'À venir' };
const STATUS_CLASS: Record<PartStatus, string> = {
  livre: 'border-emerald-400/40 bg-emerald-400/15 text-emerald-300',
  partiel: 'border-amber-400/40 bg-amber-400/15 text-amber-300',
  manque: 'border-red-400/50 bg-red-500/15 text-red-300',
  avenir: 'border-slate-400/30 bg-slate-400/10 text-slate-400',
};
const SPEEDS = [1, 2, 5, 10] as const;
const fmtQty = (n: number) => fr(Math.round(n * 10) / 10, Number.isInteger(Math.round(n * 10) / 10) ? 0 : 1);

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
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [cut, setCut] = useState(false);
  const [auto, setAuto] = useState(false);
  const [labelsOn, setLabelsOn] = useState(true);
  const [marks, setMarks] = useState(true);
  const [isolate, setIsolate] = useState(false);
  const [colors, setColors] = useState(true);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [stageFilter, setStageFilter] = useState<StageKey | ''>('');
  const [labels, setLabels] = useState<LabelPos[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  const [exporting, setExporting] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<TankScene | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const prevIdx = useRef(-1);
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const safeIdx = Math.min(idx, Math.max(0, dates.length - 1));
  const date = dates[safeIdx] ?? fallback;
  const snap = useMemo(() => stateAt(doc.parts, deliveries, date), [doc.parts, deliveries, date]);
  const stat = useMemo(() => statusAt(doc.parts, deliveries, date, { due: plannedEnd, partialFrom: fallback }), [doc.parts, deliveries, date, plannedEnd, fallback]);
  const figs = useMemo(() => figuresOf(doc.parts, weights), [doc.parts, weights]);
  const stageNow = currentStageOfTank(doc.parts, weights);
  const stageNo = stageNow ? STAGES.findIndex((s) => s.key === stageNow) + 1 : STAGES.length;
  const partById = useMemo(() => new Map(doc.parts.map((p) => [p.id, p])), [doc.parts]);
  const colorOf = useMemo(() => new Map(doc.parts.map((p, i) => [p.id, partColor(i)])), [doc.parts]);
  const fracOf = useMemo(() => new Map(doc.parts.map((p) => [p.id, p.delivered])), [doc.parts]);
  const drawn = useMemo(() => new Map(model.elements.map((e) => [e.partId, e])), [model]);

  // keep the cursor at the end when the timeline changes (mode switch, new data)
  useEffect(() => setIdx(Math.max(0, dates.length - 1)), [dates.length, mode]);

  // delivery days: caption, ticks, previous / next delivery
  const deliveryDays = useMemo(() => [...new Set(deliveries.map((d) => d.date).filter((d): d is string => !!d))].sort(), [deliveries]);
  const lastDay = [...deliveryDays].reverse().find((d) => d <= date) ?? null;
  const dayNo = lastDay ? deliveryDays.indexOf(lastDay) + 1 : 0;
  const dayParts = lastDay ? deliveries.filter((d) => d.date === lastDay).length : 0;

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
        sc = new mod.TankScene(T, oc.OrbitControls, host.current, {
          reducedMotion: reduced,
          onLabels: setLabels,
          onUserMove: () => setAuto(false),
          onHover: (id, x, y) => setHover((h) => (id ? { id, x, y } : h ? null : h)),
          onPick: (id) => setHighlight((h) => (h === id ? null : id)),
        });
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
    scene.current?.setModel(
      model,
      (id) => {
        const p = partById.get(id);
        return p ? currentStageOf(p) : null;
      },
      (id) => colorOf.get(id) ?? '#b4bfd9',
    );
    prevIdx.current = -1;
  }, [ready, model, partById, colorOf]);

  // state at the cursor → scene (parts that become delivered while playing slide in)
  useEffect(() => {
    if (!ready) return;
    const forward = prevIdx.current >= 0 && safeIdx - prevIdx.current > 0 && safeIdx - prevIdx.current <= 4;
    scene.current?.setStatuses(stat.status, fracOf, { animate: forward, stageFilter: stageFilter || null, stageDone: (id, st) => (partById.get(id)?.stages[st] ?? 0) >= 0.999 });
    prevIdx.current = safeIdx;
  }, [ready, stat, stageFilter, partById, fracOf, safeIdx, model]);

  useEffect(() => {
    scene.current?.setCut(cut);
  }, [cut, ready, model]);
  useEffect(() => {
    scene.current?.setAutoRotate(auto);
  }, [auto, ready]);
  useEffect(() => {
    scene.current?.setMarks(marks);
  }, [marks, ready, model]);
  useEffect(() => {
    scene.current?.setIsolate(isolate);
  }, [isolate, ready, model, stat]);
  useEffect(() => {
    scene.current?.setColorMode(colors);
  }, [colors, ready, model]);
  useEffect(() => {
    scene.current?.setHighlight(highlight);
  }, [highlight, ready, model, stat]);

  // labels: missing parts (name and position), partly delivered parts (x / y), the parts that arrived last
  useEffect(() => {
    if (!ready) return;
    if (!labelsOn) return scene.current?.setLabels([]);
    const ids: string[] = [];
    const text = new Map<string, string>();
    const xyz = new Map(scene.current?.missing().map((m) => [m.partId, m.xyz]) ?? []);
    for (const e of model.elements) {
      const s = stat.status.get(e.partId);
      if (s === 'manque' && ids.filter((i) => text.get(i)?.startsWith('⚠')).length < 10) {
        const c = xyz.get(e.partId);
        ids.push(e.id);
        text.set(e.id, `⚠ MANQUE : ${e.label}${c ? ` — (${c.map((n) => fr(n, 1)).join(', ')})` : ''}`);
      } else if (s === 'partiel') {
        const p = partById.get(e.partId);
        ids.push(e.id);
        text.set(e.id, `${e.label} · ${fmtQty((p?.qty || 1) * (p?.delivered ?? 0))} / ${p?.qty || 1}`);
      }
    }
    const delivered = model.elements.filter((e) => stat.status.get(e.partId) === 'livre');
    const recent = [...delivered].sort((a, b) => (deliveries.find((d) => d.partId === b.partId)?.date ?? '').localeCompare(deliveries.find((d) => d.partId === a.partId)?.date ?? '')).slice(0, 2);
    for (const e of recent) if (!ids.includes(e.id)) ids.push(e.id);
    if (highlight) {
      const e = drawn.get(highlight);
      if (e && !ids.includes(e.id)) ids.push(e.id);
    }
    scene.current?.setLabels(ids, text);
  }, [ready, labelsOn, stat, model, deliveries, partById, highlight, drawn]);

  // playback: the whole timeline in ~18 seconds at x1
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let pos = safeIdx;
    const rate = Math.min(30, Math.max(3, dates.length / 18)) * speed;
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
  }, [playing, dates.length, speed]);

  // end of a recorded playback: stop and download the video
  useEffect(() => {
    if (!exporting || playing) return;
    const t = setTimeout(() => recorder.current?.stop(), 1200);
    return () => clearTimeout(t);
  }, [exporting, playing]);

  const exportVideo = () => {
    const canvas = scene.current?.canvas;
    if (!canvas || typeof MediaRecorder === 'undefined' || !canvas.captureStream) return toast('L’export vidéo n’est pas disponible dans ce navigateur.', 'error');
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(canvas.captureStream(30), type ? { mimeType: type, videoBitsPerSecond: 6_000_000 } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const url = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${doc.code || 'reservoir'}-animation.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setExporting(false);
      toast('Animation enregistrée (WebM).', 'success');
    };
    recorder.current = rec;
    setExporting(true);
    setIdx(0);
    rec.start();
    setPlaying(true);
  };

  const step = (dir: 1 | -1) => {
    setPlaying(false);
    const target = dir > 0 ? deliveryDays.find((d) => d > date) : [...deliveryDays].reverse().find((d) => d < date);
    const i = target ? dates.indexOf(target) : dir > 0 ? dates.length - 1 : 0;
    setIdx(Math.max(0, i));
  };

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

  // deliveries per week (for the small chart)
  const perWeek = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of deliveries) {
      if (!d.date) continue;
      const w = isoWeekOf(d.date);
      const k = `${w.year}-${String(w.week).padStart(2, '0')}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [deliveries]);

  const legend = useMemo(() => {
    const order: Record<PartStatus, number> = { manque: 0, partiel: 1, livre: 2, avenir: 3 };
    return doc.parts
      .map((p, i) => ({ p, i, s: stat.status.get(p.id) ?? 'avenir' }))
      .filter((r) => drawn.has(r.p.id))
      .sort((a, b) => order[a.s] - order[b.s] || a.i - b.i);
  }, [doc.parts, stat, drawn]);

  const estimatedDates = real.filter((d) => d.source === 'estimé').length;
  const wk = isoWeekOf(date);
  const shown = model.elements.length;
  const [admin, setAdmin] = useState(false);
  const missingN = stat.counts.manque;
  const hoverPart = hover ? partById.get(hover.id) : null;
  const hoverEl = hover ? drawn.get(hover.id) : null;

  if (failed) return <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">Vue 3D indisponible : {failed}</p>;

  const tb = (on: boolean) => (on ? 'primary' : 'secondary');
  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-3">
          <div className="tank3d-stage relative overflow-hidden rounded-xl border border-navy-700 bg-[#0b0f2c]" style={{ height: 'min(68vh, 640px)' }}>
            <div ref={host} className="absolute inset-0" aria-label={`Vue 3D du réservoir ${doc.name}`} role="img" />
            {!ready && <p className="absolute inset-0 grid place-items-center text-sm text-slate-400">Chargement de la 3D…</p>}
            {/* labels with a leader line */}
            {labels.map((l, n) => (
              <div key={l.id} className="pointer-events-none absolute" style={{ left: l.x, top: l.y }}>
                <span className={`absolute -left-1 -top-1 h-2 w-2 rounded-full ${l.kind === 'miss' ? 'bg-red-500' : 'bg-accent'}`} />
                <span className={`absolute left-0 top-0 h-px w-10 origin-left -rotate-45 ${l.kind === 'miss' ? 'bg-red-400/90' : 'bg-accent/80'}`} />
                <span style={{ marginTop: -(n % 6) * 17 }} className={`absolute left-8 -top-9 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10.5px] ${l.kind === 'miss' ? 'border border-red-400/60 bg-red-950/85 text-red-100' : 'bg-navy-950/80 text-white'}`}>{l.text}</span>
              </div>
            ))}
            {hover && hoverPart && (
              <div className="pointer-events-none absolute z-10 max-w-[260px] rounded-lg border border-white/10 bg-navy-950/90 px-2.5 py-1.5 text-[11px] text-slate-200 backdrop-blur" style={{ left: Math.min(hover.x + 14, 9999), top: hover.y + 14 }}>
                <p className="font-bold text-white">{hoverPart.rep} · {hoverPart.des}</p>
                <p className="text-slate-400">{STATUS_LABEL[stat.status.get(hoverPart.id) ?? 'avenir']} · {fmtQty((hoverPart.qty || 1) * hoverPart.delivered)} / {hoverPart.qty || 1}{hoverEl ? ` · ${KIND_LABEL[hoverEl.kind]}` : ''}</p>
              </div>
            )}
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
            {missingN > 0 && (
              <div className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full border border-red-400/50 bg-red-950/70 px-3 py-1 text-xs font-bold text-red-200 backdrop-blur">
                {missingN} pièce{missingN > 1 ? 's' : ''} manquante{missingN > 1 ? 's' : ''}
              </div>
            )}
            <div className="pointer-events-none absolute right-5 top-4 text-right text-white">
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-steel">{mode === 'forecast' ? 'Prévision' : 'Semaine'}</p>
              <p className="font-mono text-2xl font-extrabold tabular-nums">S{String(wk.week).padStart(2, '0')}<span className="text-sm text-slate-400"> · {wk.year}</span></p>
              <p className="font-mono text-xs text-slate-300">{frDate(date)}</p>
            </div>
            {lastDay && (
              <div key={lastDay} className="toast-in pointer-events-none absolute left-1/2 top-14 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 font-mono text-[11px] text-white backdrop-blur">
                {frDate(lastDay)} · Livraison n° {dayNo} — {dayParts} pièce{dayParts > 1 ? 's' : ''}
              </div>
            )}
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

          {/* view toolbar */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-navy-700 bg-navy-900/70 p-2" aria-label="Outils de la vue 3D">
            <Button size="sm" variant="secondary" disabled={!missingN} onClick={() => scene.current?.focusMissing()}>Focus manque</Button>
            <Button size="sm" variant={tb(isolate)} disabled={!missingN} onClick={() => setIsolate((v) => !v)} aria-pressed={isolate}>Isoler manque</Button>
            <Button size="sm" variant={tb(marks)} onClick={() => setMarks((v) => !v)} aria-pressed={marks}>Repère</Button>
            <Button size="sm" variant={tb(colors)} onClick={() => setColors((v) => !v)} aria-pressed={colors}>Couleurs</Button>
            <span className="mx-1 h-5 w-px bg-navy-600" aria-hidden />
            <Button size="sm" onClick={() => scene.current?.setView('front')}>Face</Button>
            <Button size="sm" onClick={() => scene.current?.setView('top')}>Dessus</Button>
            <Button size="sm" onClick={() => scene.current?.setView('side')}>Côté</Button>
            <Button size="sm" onClick={() => scene.current?.setView('iso')}>Iso</Button>
            <Button size="sm" variant="ghost" onClick={() => { setHighlight(null); scene.current?.setView('reset'); }}>Reset vue</Button>
            <label className="ml-auto flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} disabled={reduced} /> Caméra auto</label>
            <label className="flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={cut} onChange={(e) => setCut(e.target.checked)} /> Coupe</label>
            <label className="flex items-center gap-1 text-xs text-slate-300"><input type="checkbox" checked={labelsOn} onChange={(e) => setLabelsOn(e.target.checked)} /> Étiquettes</label>
          </div>

          {/* playback */}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => step(-1)} aria-label="Livraison précédente" title="Livraison précédente">◀︎ Préc.</Button>
            <Button variant="primary" size="sm" icon={playing ? 'pause' : 'play'} onClick={() => { if (!playing && safeIdx >= dates.length - 1) setIdx(0); setPlaying((p) => !p); }} aria-label={playing ? 'Pause' : 'Lecture'}>
              {playing ? 'Pause' : 'Lecture'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => step(1)} aria-label="Livraison suivante" title="Livraison suivante">Suiv. ▶︎</Button>
            <Button size="sm" onClick={() => { setPlaying(false); setIdx(0); }}>Recommencer</Button>
            <div className="w-40">
              <Segmented<string> value={String(speed)} onChange={(v) => setSpeed(Number(v) as (typeof SPEEDS)[number])} options={SPEEDS.map((s) => ({ value: String(s), label: `×${s}` }))} />
            </div>
            <select aria-label="Filtrer par étape" className="rounded-md border border-navy-600 bg-navy-950 px-2 py-1 text-xs text-slate-200" value={stageFilter} onChange={(e) => setStageFilter(e.target.value as StageKey | '')}>
              <option value="">Toutes les étapes</option>
              {STAGES.map((s) => <option key={s.key} value={s.key}>Terminé : {s.label}</option>)}
            </select>
            <div className="w-44">
              <Segmented<Mode> value={mode} onChange={setMode} options={[{ value: 'real', label: 'Réel' }, { value: 'forecast', label: 'Prévision', title: plannedEnd ? `Fin de livraison planifiée : ${frDate(plannedEnd)}` : 'Demande un planning' }]} />
            </div>
            <Button size="sm" variant="secondary" disabled={exporting || !ready} onClick={exportVideo}>{exporting ? 'Enregistrement…' : 'Exporter l’animation'}</Button>
            {mode === 'forecast' && !plannedEnd && <span className="text-xs text-amber-300">Pas de planning pour ce réservoir : la prévision n’a pas de date de fin.</span>}
            {isAdmin && <Button size="sm" className="ml-auto" onClick={() => setAdmin((a) => !a)}>{admin ? 'Fermer la fiche géométrie' : 'Fiche géométrie et liaison'}</Button>}
          </div>

          {/* time bar: one clickable segment per week, a tick on each delivery date, a draggable scrubber */}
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
          <div className="relative h-5">
            {dates.length > 1 && deliveryDays.map((d) => <span key={d} className="absolute top-0 h-2 w-px bg-accent/80" style={{ left: `${(dates.indexOf(d) / (dates.length - 1)) * 100}%` }} title={`Livraison du ${frDate(d)}`} />)}
            <input type="range" aria-label="Défilement de la chronologie" className="absolute inset-x-0 bottom-0 w-full" min={0} max={Math.max(0, dates.length - 1)} value={safeIdx} onChange={(e) => { setPlaying(false); setIdx(Number(e.target.value)); }} />
          </div>
        </div>

        {/* right column: global avancement + legend */}
        <aside className="flex min-h-0 flex-col gap-3" aria-label="Avancement et légende">
          <section className="rounded-xl border border-navy-700 bg-navy-900/70 p-3">
            <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-steel">Avancement à la date</h3>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div>
                <p className="font-mono text-2xl font-extrabold tabular-nums text-white">{fr(stat.qtyShare * 100, 1)}<span className="text-sm text-slate-400"> %</span></p>
                <p className="text-[11px] text-slate-400">en quantité</p>
              </div>
              <div>
                <p className="font-mono text-2xl font-extrabold tabular-nums text-white">{fr(stat.partShare * 100, 1)}<span className="text-sm text-slate-400"> %</span></p>
                <p className="text-[11px] text-slate-400">en nombre de pièces</p>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(['livre', 'partiel', 'manque', 'avenir'] as const).map((s) => (
                <span key={s} className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASS[s]}`}>{stat.counts[s]} {STATUS_LABEL[s].toLowerCase()}</span>
              ))}
            </div>
            <h4 className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Livraisons par semaine</h4>
            <div className="mt-1 flex h-16 items-end gap-1" role="img" aria-label="Pièces livrées par semaine">
              {perWeek.length === 0 && <p className="text-[11px] text-slate-500">Aucune livraison datée.</p>}
              {perWeek.map(([k, n]) => {
                const max = Math.max(...perWeek.map(([, v]) => v));
                return (
                  <div key={k} className="flex h-full min-w-[8px] flex-1 flex-col items-center justify-end" title={`S${+k.split('-')[1]} · ${n} pièce(s)`}>
                    <div className="w-full rounded-t bg-gradient-to-t from-accent/60 to-accent" style={{ height: `${Math.max(8, (n / max) * 100)}%` }} />
                  </div>
                );
              })}
            </div>
          </section>
          <section className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-navy-700 bg-navy-900/70" style={{ maxHeight: 'min(54vh, 520px)' }}>
            <h3 className="border-b border-navy-700 px-3 py-2 text-xs font-bold uppercase tracking-[0.14em] text-steel">Légende · {legend.length} pièces</h3>
            <ul className="min-h-0 flex-1 overflow-auto p-1">
              {legend.map(({ p, i, s }) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => { setHighlight((h) => (h === p.id ? null : p.id)); scene.current?.focusPart(p.id); }}
                    onMouseEnter={() => scene.current?.setHighlight(p.id)}
                    onMouseLeave={() => scene.current?.setHighlight(highlight)}
                    aria-pressed={highlight === p.id}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-navy-800 ${highlight === p.id ? 'bg-navy-800 ring-1 ring-accent' : ''}`}
                  >
                    <span className="h-3 w-3 shrink-0 rounded-sm border border-white/30" style={{ background: colorOf.get(p.id) ?? partColor(i) }} />
                    <span className="min-w-0 flex-1 truncate text-slate-200">{p.rep} <span className="text-slate-400">{p.des}</span></span>
                    <span className="font-mono text-[10.5px] text-slate-400">{fmtQty(s === 'livre' ? p.qty || 1 : s === 'partiel' ? (p.qty || 1) * p.delivered : 0)}/{p.qty || 1}</span>
                    <span className={`rounded-full border px-1.5 py-px text-[10px] font-semibold ${STATUS_CLASS[s]}`}>{STATUS_LABEL[s]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>

      <p className="text-xs text-slate-400">
        {shown} élément(s) dessiné(s) pour {doc.parts.length} repère(s) ({fr(linkedShare(doc.parts, model) * 100)} % du poids).
        {model.estimated.length > 0 && <> Géométrie estimée : {model.estimated.join(', ')}.</>}
        {estimatedDates > 0 && <> Date de livraison estimée pour {estimatedDates} repère(s) (aucune date connue : dernière date connue utilisée).</>}
        {plannedEnd ? <> Une pièce non livrée est « à venir » avant la fin de livraison planifiée ({frDate(plannedEnd)}), « manque » après.</> : <> Sans planning, toute pièce non livrée est « manque ».</>}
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
