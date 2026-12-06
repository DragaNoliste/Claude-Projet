import { useMemo, useState } from 'react';
import { Button, Icon, inputCls, toast } from '../../shared/ui';
import { dayQuestions, journeyDays, opStates, partProgress, startOf, timing, type Catalogue, type JourneyEvent, type JourneyPart } from '../../core';
import type { JourneyStore } from './useJourney';

export const today = () => new Date().toISOString().slice(0, 10);
export const labelOf = (c: Catalogue, key: string) => c.ops.find((o) => o.key === key)?.label ?? key;
export const partName = (p: JourneyPart) => `${p.equipment ? p.equipment + ' · ' : ''}${p.rep}${p.des ? ' — ' + p.des : ''}`;
const dayText = (n: number) => `${n} j`;

// ------------------------------------------------------------------ The journey of one part, operation by operation
export function OpChain({ part, store, now = today() }: { part: JourneyPart; store: JourneyStore; now?: string }) {
  const { catalogue, events } = store;
  const states = opStates(part, events);
  const tm = timing(part, events, now, startOf(part, events, now));
  return (
    <div className="flex flex-wrap gap-1.5">
      {states.map((s, i) => {
        const pct = part.qty ? Math.round((s.done / part.qty) * 100) : 0;
        const t = tm[i];
        const complete = s.done >= part.qty;
        return (
          <div key={s.op} className={`min-w-[104px] flex-1 rounded-md border px-2 py-1.5 ${complete ? 'border-emerald-500/40 bg-emerald-500/10' : s.ready > 0 ? 'border-amber-500/40 bg-amber-500/10' : 'border-navy-700 bg-navy-900/60'}`}>
            <p className="truncate text-[10.5px] font-bold uppercase tracking-wide text-slate-300">{labelOf(catalogue, s.op)}</p>
            <p className="text-sm font-bold tabular-nums text-white">
              {s.done}
              <span className="text-slate-500"> / {part.qty}</span>
            </p>
            <span className="block h-1 overflow-hidden rounded-full bg-navy-700">
              <span className={`block h-full ${complete ? 'bg-emerald-400' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
            </span>
            <p className="mt-0.5 min-h-[14px] text-[10.5px] text-slate-400">
              {t.waitingPieces > 0 && s.ready > 0 ? <span className="text-amber-300">{s.ready} prête(s) · attend {dayText(t.waitingNow)}</span> : t.waitedDays > 0 ? `attente cumulée ${dayText(t.waitedDays)}` : ''}
            </p>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Record work on a part (bounded by what is left)
export function EntryForm({ store, date, parts, onDone }: { store: JourneyStore; date: string; parts?: JourneyPart[]; onDone?: () => void }) {
  const list = parts ?? store.parts;
  const equipments = useMemo(() => [...new Set(list.map((p) => p.equipment))].sort(), [list]);
  const [eq, setEq] = useState('');
  const [partId, setPartId] = useState('');
  const [op, setOp] = useState('');
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const inEq = list.filter((p) => !eq || p.equipment === eq);
  const part = list.find((p) => p.id === partId);
  const states = part ? opStates(part, store.events) : [];
  const state = states.find((s) => s.op === op);
  const left = state?.ready ?? 0;

  const send = async (kind: 'work' | 'hold') => {
    if (!part || !op) return;
    setBusy(true);
    try {
      const why = await store.addEvent(part, { op, date, qty: kind === 'hold' ? 0 : qty, kind, note: note.trim() || undefined });
      if (why) return toast(why, 'error');
      toast(kind === 'hold' ? 'Mise en attente enregistrée.' : `${qty} pièce(s) enregistrée(s) : ${labelOf(store.catalogue, op)}.`, 'success');
      setQty(1);
      setNote('');
      onDone?.();
    } catch (e) {
      toast(`Échec : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="grid gap-2 md:grid-cols-[1fr_1.4fr_1.2fr_90px]">
        <select aria-label="Équipement" className={inputCls} value={eq} onChange={(e) => (setEq(e.target.value), setPartId(''), setOp(''))}>
          <option value="">Tous les équipements</option>
          {equipments.map((e) => (
            <option key={e} value={e}>
              {e || '—'}
            </option>
          ))}
        </select>
        <select aria-label="Pièce" className={inputCls} value={partId} onChange={(e) => (setPartId(e.target.value), setOp(''), setQty(1))}>
          <option value="">— pièce —</option>
          {inEq.map((p) => (
            <option key={p.id} value={p.id}>
              {partName(p)} (×{p.qty})
            </option>
          ))}
        </select>
        <select aria-label="Opération" className={inputCls} value={op} disabled={!part} onChange={(e) => (setOp(e.target.value), setQty(1))}>
          <option value="">— opération —</option>
          {states.map((s) => (
            <option key={s.op} value={s.op} disabled={s.ready === 0}>
              {labelOf(store.catalogue, s.op)} — reste {s.ready}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          max={Math.max(1, left)}
          aria-label="Quantité travaillée"
          className={`${inputCls} text-center font-bold`}
          value={qty}
          disabled={!op || !left}
          onChange={(e) => setQty(Math.max(1, Math.min(left || 1, Math.round(+e.target.value) || 1)))}
        />
      </div>
      {part && op && (
        <p className="text-xs text-slate-400">
          <b className="text-slate-200">{state?.done}</b> déjà faite(s) · <b className="text-amber-300">{left}</b> restante(s) pour « {labelOf(store.catalogue, op)} » sur {part.qty}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${inputCls} min-w-[200px] flex-1`} placeholder="Remarque (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button variant="primary" icon="check" disabled={busy || !part || !op || !left} onClick={() => void send('work')}>
          Enregistrer le travail
        </Button>
        <Button variant="ghost" disabled={busy || !part || !op} onClick={() => void send('hold')}>
          Mettre en attente
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Question of the day: what happened to the pieces that were waiting?
export function DayQuestions({ store, date }: { store: JourneyStore; date: string }) {
  const { parts, events, catalogue } = store;
  const qs = useMemo(() => dayQuestions(parts, events, date, (p) => startOf(p, events, date)), [parts, events, date]);
  const [qty, setQty] = useState<Record<string, number>>({});
  if (!qs.length) return <p className="px-4 py-3 text-sm text-slate-500">Aucune pièce en attente d’une opération : tout ce qui est commencé a été traité ce jour.</p>;
  return (
    <ul className="divide-y divide-navy-800">
      {qs.map((q) => {
        const part = parts.find((p) => p.id === q.partId)!;
        const k = `${q.partId}:${q.op}`;
        const n = Math.min(q.pieces, Math.max(1, qty[k] ?? q.pieces));
        const act = async (kind: 'work' | 'hold') => {
          const why = await store.addEvent(part, { op: q.op, date, qty: n, kind });
          if (why) toast(why, 'error');
          else toast(kind === 'work' ? `${n} pièce(s) : ${labelOf(catalogue, q.op)} enregistré.` : 'Laissé en attente : le temps continue de compter.', kind === 'work' ? 'success' : 'info');
        };
        return (
          <li key={k} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
            <span className="min-w-[200px] flex-1">
              <b className="text-white">{partName(part)}</b>
              <span className="block text-xs text-slate-400">
                {q.pieces} pièce(s) prête(s) pour <b className="text-amber-300">{labelOf(catalogue, q.op)}</b> · en attente depuis {q.since.split('-').reverse().join('/')} ({dayText(q.days)})
              </span>
            </span>
            <input type="number" min={1} max={q.pieces} aria-label="Quantité faite" className={`${inputCls} !w-16 text-center font-bold`} value={n} onChange={(e) => setQty({ ...qty, [k]: Math.round(+e.target.value) || 1 })} />
            <Button variant="primary" icon="check" disabled={!store.canEdit} onClick={() => void act('work')}>
              Fait aujourd’hui
            </Button>
            <Button variant="ghost" disabled={!store.canEdit} onClick={() => void act('hold')}>
              Rien : attente
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ Entries of a day (with cancel)
export function DayEntries({ store, date }: { store: JourneyStore; date: string }) {
  const list = store.events.filter((e) => e.date === date && !e.voided);
  if (!list.length) return null;
  return (
    <ul className="divide-y divide-navy-800 text-sm">
      {list.map((e: JourneyEvent) => {
        const part = store.parts.find((p) => p.id === e.partId);
        return (
          <li key={e.id} className="flex items-center gap-3 px-4 py-1.5">
            <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold ${e.kind === 'hold' ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{e.kind === 'hold' ? 'ATTENTE' : `×${e.qty}`}</span>
            <span className="min-w-0 flex-1 truncate">
              {part ? partName(part) : e.partId} · <b>{labelOf(store.catalogue, e.op)}</b>
              {e.note && <span className="text-slate-500"> — {e.note}</span>}
              {e.by && <span className="text-slate-600"> · {e.by}</span>}
            </span>
            {store.canEdit && (
              <button type="button" aria-label="Annuler cette saisie" title="Annuler cette saisie (reste dans l’historique)" className="rounded p-1 text-slate-500 hover:bg-red-500/20 hover:text-red-300" onClick={() => void store.voidEvent(e.id)}>
                <Icon name="x" className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ Summary numbers of a part
export function partFacts(part: JourneyPart, store: JourneyStore, now = today()) {
  const prog = partProgress(part, store.events, store.catalogue.ops);
  const tm = timing(part, store.events, now, startOf(part, store.events, now));
  const waited = tm.reduce((t, x) => t + x.waitedDays, 0);
  const waitingNow = Math.max(0, ...tm.map((x) => x.waitingNow));
  const done = journeyDays(part, store.events);
  return { prog, waited, waitingNow, finished: done.length, avgDays: done.length ? Math.round(done.reduce((a, b) => a + b, 0) / done.length) : null };
}
