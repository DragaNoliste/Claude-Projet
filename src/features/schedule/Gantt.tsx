/**
 * Gantt chart, Primavera style, in plain SVG: WBS table on the left (collapsible), bars on the right.
 * Planned bar (progress inside), actual bar, baseline (thin grey), dependency links, critical path in red,
 * milestones as diamonds, today line, zoom day / week / month, drag a bar to move it (when allowed).
 */
import { useMemo, useRef, useState } from 'react';
import { addDays, calendarDays, frDate, fromISO, toISO, type Activity, type Row, type ScheduleDoc } from '../../core';

export type Zoom = 'day' | 'week' | 'month';
const PPD: Record<Zoom, number> = { day: 26, week: 9, month: 3 };
const ROW = 28;
const HEAD = 44;
export const COLUMNS = [
  { key: 'code', label: 'Code', w: 110 },
  { key: 'dur', label: 'Durée', w: 52 },
  { key: 'start', label: 'Début', w: 78 },
  { key: 'finish', label: 'Fin', w: 78 },
  { key: 'float', label: 'Marge', w: 52 },
  { key: 'pct', label: '%', w: 48 },
  { key: 'crew', label: 'Effectif', w: 58 },
  { key: 'slip', label: 'Écart réf.', w: 66 },
  { key: 'state', label: 'État', w: 92 },
] as const;
export type ColKey = (typeof COLUMNS)[number]['key'];
export const DEFAULT_COLS: ColKey[] = ['code', 'dur', 'start', 'finish', 'float', 'pct', 'state'];

const STATE_LABEL: Record<Row['status'], string> = { todo: 'À faire', doing: 'En cours', done: 'Terminée', late: 'En retard' };
const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

interface Line {
  kind: 'tank' | 'act';
  key: string;
  label: string;
  act?: Activity;
  row?: Row;
  /** tank summary */
  sum?: { start: string; finish: string; progress: number; critical: boolean; count: number; baseStart: string | null; baseFinish: string | null };
}

export function Gantt({
  doc,
  rows,
  today,
  zoom,
  cols,
  selected,
  canMove,
  onSelect,
  onMove,
  tankName,
}: {
  doc: ScheduleDoc;
  rows: Row[];
  today: string;
  zoom: Zoom;
  cols: ColKey[];
  selected: string | null;
  canMove: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, start: string) => void;
  tankName: (code: string) => string;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null);
  const dragRef = useRef<{ id: string; x0: number; ppd: number } | null>(null);
  const ppd = PPD[zoom];
  const byRow = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const lines = useMemo(() => {
    const out: Line[] = [];
    const tanks = [...new Set(doc.activities.map((a) => a.tank ?? ''))];
    for (const t of tanks) {
      const acts = doc.activities.filter((a) => (a.tank ?? '') === t);
      const rs = acts.map((a) => byRow.get(a.id)).filter((r): r is Row => !!r);
      if (!rs.length) continue;
      const w = (a: Activity) => (a.milestone ? 0 : Math.max(1, a.duration) * Math.max(1, a.crew));
      const tot = acts.reduce((s, a) => s + w(a), 0);
      const done = acts.reduce((s, a) => s + w(a) * (byRow.get(a.id)?.progress ?? 0), 0);
      const bases = rs.filter((r) => r.baseStart);
      out.push({
        kind: 'tank',
        key: `tank:${t}`,
        label: t ? tankName(t) : 'Projet',
        sum: {
          start: rs.reduce((m, r) => (r.start < m ? r.start : m), rs[0].start),
          finish: rs.reduce((m, r) => (r.finish > m ? r.finish : m), rs[0].finish),
          progress: tot ? done / tot : 0,
          critical: rs.some((r) => r.critical),
          count: acts.length,
          baseStart: bases.length ? bases.reduce((m, r) => (r.baseStart! < m ? r.baseStart! : m), bases[0].baseStart!) : null,
          baseFinish: bases.length ? bases.reduce((m, r) => (r.baseFinish! > m ? r.baseFinish! : m), bases[0].baseFinish!) : null,
        },
      });
      if (!closed.has(`tank:${t}`)) for (const a of acts) out.push({ kind: 'act', key: a.id, label: a.name, act: a, row: byRow.get(a.id) });
    }
    return out;
  }, [doc.activities, byRow, closed, tankName]);

  // time scale
  const t0 = useMemo(() => {
    let m = today;
    for (const r of rows) {
      if (r.start < m) m = r.start;
      if (r.baseStart && r.baseStart < m) m = r.baseStart;
    }
    return addDays(m, -4);
  }, [rows, today]);
  const tEnd = useMemo(() => {
    let m = today;
    for (const r of rows) {
      if (r.finish > m) m = r.finish;
      if (r.baseFinish && r.baseFinish > m) m = r.baseFinish;
    }
    if (doc.contractEnd && doc.contractEnd > m) m = doc.contractEnd;
    return addDays(m, 10);
  }, [rows, today, doc.contractEnd]);
  const days = calendarDays(t0, tEnd);
  const W = Math.max(600, days * ppd);
  const x = (iso: string) => calendarDays(t0, iso) * ppd;
  const H = HEAD + lines.length * ROW;
  const ids = new Map(lines.map((l, i) => [l.key, i]));

  // header: months, then days / weeks
  const months: { x: number; w: number; label: string }[] = [];
  for (let d = t0; d <= tEnd; ) {
    const dt = fromISO(d);
    const next = toISO(new Date(dt.getFullYear(), dt.getMonth() + 1, 1));
    const end = next > tEnd ? tEnd : addDays(next, -1);
    months.push({ x: x(d), w: (calendarDays(d, end) + 1) * ppd, label: dt.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) });
    d = next;
  }
  const ticks: { x: number; label: string; off?: boolean }[] = [];
  if (zoom === 'day') for (let i = 0; i <= days; i++) {
    const d = addDays(t0, i);
    ticks.push({ x: i * ppd, label: String(fromISO(d).getDate()), off: !doc.calendar.workDays.includes(fromISO(d).getDay()) || doc.calendar.holidays.includes(d) });
  }
  else if (zoom === 'week') for (let d = t0; d <= tEnd; d = addDays(d, 1)) if (fromISO(d).getDay() === 1) ticks.push({ x: x(d), label: String(fromISO(d).getDate()) });

  const barX = (r: Row) => x(r.start);
  const barW = (r: Row) => (calendarDays(r.start, r.finish) + 1) * ppd;
  const links = useMemo(() => {
    const out: { d: string; crit: boolean }[] = [];
    for (const a of doc.activities) {
      const r = byRow.get(a.id);
      const to = ids.get(a.id);
      if (!r || to === undefined) continue;
      for (const dep of a.deps) {
        const pr = byRow.get(dep.from);
        const from = ids.get(dep.from);
        if (!pr || from === undefined) continue;
        const pa = doc.activities.find((z) => z.id === dep.from);
        const fromEnd = dep.type === 'FS' || dep.type === 'FF';
        const toEnd = dep.type === 'FF' || dep.type === 'SF';
        const x1 = fromEnd ? x(pr.finish) + (pa?.milestone ? ppd / 2 : ppd) : x(pr.start);
        const x2 = toEnd ? x(r.finish) + (a.milestone ? ppd / 2 : ppd) : x(r.start);
        const y1 = HEAD + from * ROW + ROW / 2;
        const y2 = HEAD + to * ROW + ROW / 2;
        const xm = fromEnd ? x1 + 6 : x1 - 6;
        out.push({ d: `M${x1},${y1} H${xm} V${y2} H${x2}`, crit: !!r.critical && !!pr.critical });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.activities, byRow, lines, ppd, t0]);

  const startDrag = (e: React.PointerEvent, id: string) => {
    if (!canMove) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { id, x0: e.clientX, ppd };
    setDrag({ id, dx: 0 });
  };
  const moveDrag = (e: React.PointerEvent) => {
    if (dragRef.current) setDrag({ id: dragRef.current.id, dx: e.clientX - dragRef.current.x0 });
  };
  const endDrag = () => {
    const d = dragRef.current;
    const cur = drag;
    dragRef.current = null;
    setDrag(null);
    if (!d || !cur) return;
    const delta = Math.round(cur.dx / d.ppd);
    const r = byRow.get(d.id);
    if (r && delta !== 0) onMove(d.id, addDays(r.start, delta));
  };

  const colDefs = COLUMNS.filter((c) => cols.includes(c.key));
  const tableW = colDefs.reduce((s, c) => s + c.w, 0) + 250;
  const cell = (l: Line, k: ColKey) => {
    if (l.kind === 'tank') {
      const s = l.sum!;
      if (k === 'start') return frDate(s.start);
      if (k === 'finish') return frDate(s.finish);
      if (k === 'pct') return `${fr(s.progress * 100)} %`;
      if (k === 'code') return `${s.count} act.`;
      return '';
    }
    const a = l.act!;
    const r = l.row;
    if (!r) return '';
    switch (k) {
      case 'code': return a.code;
      case 'dur': return a.milestone ? '—' : `${a.duration} j`;
      case 'start': return frDate(r.start);
      case 'finish': return frDate(r.finish);
      case 'float': return `${r.totalFloat} j`;
      case 'pct': return `${fr(r.progress * 100)} %`;
      case 'crew': return a.milestone ? '' : String(a.crew);
      case 'slip': return r.slip === null ? '—' : r.slip === 0 ? '0' : `${r.slip > 0 ? '+' : ''}${r.slip} j`;
      case 'state': return a.confirm?.state === 'pending' ? 'À confirmer' : STATE_LABEL[r.status];
    }
  };

  return (
    <div className="overflow-auto rounded-lg border border-navy-700 bg-navy-900/60" style={{ maxHeight: '70vh' }} role="region" aria-label="Diagramme de Gantt">
      <div className="flex" style={{ width: tableW + W }}>
        {/* WBS table */}
        <div className="sticky left-0 z-10 shrink-0 border-r border-navy-600 bg-navy-900" style={{ width: tableW }}>
          <div className="sticky top-0 z-20 flex items-end border-b border-navy-600 bg-navy-850 text-[10.5px] font-semibold uppercase tracking-wider text-steel" style={{ height: HEAD }}>
            <div className="px-2 pb-1" style={{ width: 250 }}>
              Activité (WBS)
            </div>
            {colDefs.map((c) => (
              <div key={c.key} className="px-1 pb-1 text-right" style={{ width: c.w }}>
                {c.label}
              </div>
            ))}
          </div>
          {lines.map((l) => {
            const sel = selected === l.key;
            return (
              <div
                key={l.key}
                className={`flex items-center border-b border-navy-800 text-xs ${l.kind === 'tank' ? 'bg-navy-800/70 font-bold text-white' : sel ? 'bg-accent/15 text-white' : 'text-slate-300 hover:bg-navy-800/50'} ${l.row?.critical ? 'border-l-2 border-l-accent' : ''}`}
                style={{ height: ROW }}
                onClick={() => l.kind === 'act' && onSelect(sel ? null : l.key)}
              >
                <div className="flex items-center gap-1 truncate px-2" style={{ width: 250 }} title={l.label}>
                  {l.kind === 'tank' ? (
                    <button
                      type="button"
                      aria-label={closed.has(l.key) ? `Déplier ${l.label}` : `Replier ${l.label}`}
                      className="w-4 text-slate-400"
                      onClick={(e) => {
                        e.stopPropagation();
                        setClosed((s) => {
                          const n = new Set(s);
                          if (!n.delete(l.key)) n.add(l.key);
                          return n;
                        });
                      }}
                    >
                      {closed.has(l.key) ? '▸' : '▾'}
                    </button>
                  ) : (
                    <span className="w-4" />
                  )}
                  <span className="truncate">{l.label}</span>
                </div>
                {colDefs.map((c) => (
                  <div key={c.key} className={`px-1 text-right tabular-nums ${c.key === 'state' && l.row?.status === 'late' ? 'text-red-300' : ''} ${c.key === 'float' && l.row && l.row.totalFloat <= 0 ? 'text-accent' : ''}`} style={{ width: c.w }}>
                    {cell(l, c.key)}
                  </div>
                ))}
              </div>
            );
          })}
        </div>

        {/* bars */}
        <svg width={W} height={H} className="shrink-0" role="img" aria-label="Barres du planning" onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
          <rect x={0} y={0} width={W} height={HEAD} className="fill-navy-850" />
          {months.map((m) => (
            <g key={m.x}>
              <line x1={m.x} x2={m.x} y1={0} y2={H} className="stroke-navy-700" />
              <text x={m.x + 4} y={14} className="fill-slate-300" fontSize={11} fontWeight={600}>
                {m.label}
              </text>
            </g>
          ))}
          {ticks.map((tk, i) => (
            <g key={i}>
              {zoom === 'day' && tk.off && <rect x={tk.x} y={HEAD} width={ppd} height={H - HEAD} className="fill-navy-950/50" />}
              <text x={tk.x + (zoom === 'day' ? ppd / 2 : 2)} y={34} textAnchor={zoom === 'day' ? 'middle' : 'start'} className="fill-slate-400" fontSize={10}>
                {tk.label}
              </text>
              {zoom === 'week' && <line x1={tk.x} x2={tk.x} y1={HEAD} y2={H} className="stroke-navy-800" />}
            </g>
          ))}
          {lines.map((_, i) => (
            <line key={i} x1={0} x2={W} y1={HEAD + (i + 1) * ROW} y2={HEAD + (i + 1) * ROW} className="stroke-navy-800" />
          ))}
          {/* contract date */}
          {doc.contractEnd && (
            <g>
              <line x1={x(doc.contractEnd) + ppd} x2={x(doc.contractEnd) + ppd} y1={HEAD} y2={H} className="stroke-amber-400" strokeDasharray="6 4" strokeWidth={1.5} />
              <text x={x(doc.contractEnd) + ppd + 3} y={HEAD + 10} className="fill-amber-300" fontSize={10}>
                Contrat
              </text>
            </g>
          )}
          {/* today */}
          <line x1={x(today) + ppd / 2} x2={x(today) + ppd / 2} y1={HEAD - 8} y2={H} className="stroke-accent" strokeWidth={1.5} />
          <text x={x(today) + ppd / 2 + 3} y={HEAD - 10} className="fill-accent" fontSize={10} fontWeight={700}>
            Aujourd’hui
          </text>
          {/* links under the bars */}
          {links.map((l, i) => (
            <path key={i} d={l.d} fill="none" strokeWidth={1} className={l.crit ? 'stroke-accent/70' : 'stroke-slate-500'} />
          ))}
          {lines.map((l, i) => {
            const y = HEAD + i * ROW;
            if (l.kind === 'tank') {
              const s = l.sum!;
              const x1 = x(s.start);
              const w = (calendarDays(s.start, s.finish) + 1) * ppd;
              return (
                <g key={l.key}>
                  {s.baseStart && s.baseFinish && <rect x={x(s.baseStart)} y={y + 20} width={(calendarDays(s.baseStart, s.baseFinish) + 1) * ppd} height={3} className="fill-slate-500" />}
                  <path d={`M${x1},${y + 7} h${w} v8 l-5,5 h${-(w - 10)} l-5,-5 z`} className={s.critical ? 'fill-accent/60' : 'fill-brand-light/50'} />
                  <path d={`M${x1},${y + 7} h${w * s.progress} v6 h${-(w * s.progress)} z`} className={s.critical ? 'fill-accent' : 'fill-brand-light'} />
                </g>
              );
            }
            const r = l.row!;
            const a = l.act!;
            const dragging = drag?.id === a.id ? drag.dx : 0;
            const bx = barX(r) + dragging;
            const sel = selected === a.id;
            const color = r.critical ? 'fill-accent' : r.status === 'done' ? 'fill-emerald-500' : 'fill-brand-light';
            return (
              <g key={l.key} onClick={() => onSelect(sel ? null : a.id)} className="cursor-pointer">
                {sel && <rect x={0} y={y} width={W} height={ROW} className="fill-accent/10" />}
                {r.baseStart && r.baseFinish && <rect x={x(r.baseStart)} y={y + 21} width={(calendarDays(r.baseStart, r.baseFinish) + 1) * ppd} height={3} className="fill-slate-500" />}
                {a.milestone ? (
                  <path d={`M${bx + ppd / 2},${y + 6} l8,8 l-8,8 l-8,-8 z`} className={r.critical ? 'fill-accent' : 'fill-amber-300'} onPointerDown={(e) => startDrag(e, a.id)} />
                ) : (
                  <>
                    <rect x={bx} y={y + 6} width={barW(r)} height={13} rx={3} className={`${color} opacity-40 ${canMove ? 'cursor-grab' : ''}`} onPointerDown={(e) => startDrag(e, a.id)}>
                      <title>{`${a.name}\n${frDate(r.start)} → ${frDate(r.finish)} · ${fr(r.progress * 100)} % · marge ${r.totalFloat} j`}</title>
                    </rect>
                    <rect x={bx} y={y + 6} width={barW(r) * r.progress} height={13} rx={3} className={color} pointerEvents="none" />
                    {a.actualStart && <rect x={x(a.actualStart)} y={y + 20} width={(calendarDays(a.actualStart, a.actualFinish ?? (today > a.actualStart ? today : a.actualStart)) + 1) * ppd} height={3} className="fill-emerald-300" />}
                  </>
                )}
                {a.confirm?.state === 'pending' && (
                  <text x={bx + barW(r) + 4} y={y + 17} fontSize={10} className="fill-amber-300">
                    à confirmer
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
