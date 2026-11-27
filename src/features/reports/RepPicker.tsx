import { useEffect, useMemo, useState } from 'react';
import { db } from '../../shared/db';
import { Button, Icon, inputCls, Modal } from '../../shared/ui';
import { findTank, NOMENCLATURE_KEY, tankKey, type Nomenclature, type Part, type Tank } from '../progress/nomenclature';
import type { Activity, Piece } from './types';
import { cellCls } from './ui';
import { lineKg, piecesQty, piecesQtyText, withFreeNote } from './logic';

// ------------------------------------------------------------------ Parts lists (loaded once, shared by all lines)
let cache: Promise<Record<string, Nomenclature>> | null = null;
export function reloadNomenclatures() {
  cache = null;
}
/** Parts lists by project (PAP, PAT, SMP…), imported with the follow-up files on the Avancement page. */
export function useNomenclatures() {
  const [list, setList] = useState<Record<string, Nomenclature>>({});
  useEffect(() => {
    cache ??= db
      .kvPrefix<Nomenclature>(NOMENCLATURE_KEY)
      .then((l) => Object.fromEntries(l.filter(([, v]) => v?.tanks?.length).map(([, v]) => [v.project.toUpperCase(), v])))
      .catch(() => ({}));
    let alive = true;
    void cache.then((v) => alive && setList(v));
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

export const kgText = (kg: number) => (kg >= 1000 ? `${(kg / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} t` : `${Math.round(kg).toLocaleString('fr-FR')} kg`);

// ------------------------------------------------------------------ Cell of the activity line
export function RepCell({ a, nomenclature, onChange, onText }: { a: Activity; nomenclature?: Nomenclature; onChange: (p: Partial<Activity>) => void; onText: (rep: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!nomenclature) {
    // No parts list for this project: free text, as before.
    return <input className={`${cellCls} font-mono text-[11px] text-slate-400`} placeholder="Repère (photo)" value={a.repere} onChange={(e) => onText(e.target.value)} />;
  }
  const kg = lineKg(a);
  const label = piecesQtyText(a) || a.repere;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Choisir les repères dans la nomenclature du réservoir"
        className={`${cellCls} flex items-center gap-1 text-left font-mono text-[11px] ${label ? 'text-slate-200' : 'text-slate-500'}`}
      >
        <Icon name="list" className="h-3 w-3 shrink-0 text-accent" />
        <span className="truncate">{label || 'Repères (nomenclature)…'}</span>
      </button>
      {kg > 0 && (
        <p className="px-1.5 text-[10.5px] font-semibold text-sky-300" title="Poids des repères choisis (non exporté dans l’Excel)">
          ⚖ {kgText(kg)} · {piecesQty(a)} pce
        </p>
      )}
      {open && <RepModal a={a} nomenclature={nomenclature} onClose={() => setOpen(false)} onSave={(p) => (onChange(p), setOpen(false))} />}
    </>
  );
}

// ------------------------------------------------------------------ Choice window
function RepModal({ a, nomenclature, onClose, onSave }: { a: Activity; nomenclature: Nomenclature; onClose: () => void; onSave: (p: Partial<Activity>) => void }) {
  const auto = findTank(nomenclature, a.equipement);
  const [tk, setTk] = useState<string>(a.tank ?? (auto ? tankKey(auto) : ''));
  const tank: Tank | undefined = nomenclature.tanks.find((t) => tankKey(t) === tk);
  const [q, setQ] = useState('');
  // A part is identified by repère + designation + its weight in the list (a tank may list "1A COURS PLAT" twice).
  const partKey = (p: Part) => `${p.rep}|${p.des}|${Math.round(p.kg)}`;
  const pieceKey = (p: Piece) => `${p.rep}|${p.des}|${Math.round(p.unitKg && p.qtyMax ? p.unitKg * p.qtyMax : p.kg)}`;
  const unit = (p: Part) => p.kg / (p.qty || 1);
  /** chosen parts → number of units */
  const [sel, setSel] = useState<Map<string, number>>(
    () => new Map((a.pieces ?? []).filter((p) => !p.free).map((p) => [pieceKey(p), p.qty ?? (p.unitKg ? Math.round(p.kg / p.unitKg) : 0)] as [string, number])),
  );
  /** repères typed by hand, not in the parts list */
  const [free, setFree] = useState<Piece[]>(() => (a.pieces ?? []).filter((p) => p.free));
  const [fRep, setFRep] = useState('');
  const [fDes, setFDes] = useState('');
  const [fQty, setFQty] = useState(1);
  const addFree = () => {
    const rep = fRep.trim().toUpperCase();
    if (!rep) return;
    setFree((l) => [...l.filter((p) => p.rep !== rep), { rep, des: fDes.trim(), qty: Math.max(1, Math.round(fQty) || 1), kg: 0, free: true }]);
    setFRep('');
    setFDes('');
    setFQty(1);
  };
  const eqCode = /\b(\w+)$/.exec(a.equipement.split('|')[0].trim())?.[1]?.toUpperCase() ?? '';
  const otherModel = tank && eqCode && !a.equipement.toUpperCase().includes(tank.code) ? tank.code : '';

  const parts = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (tank?.parts ?? []).filter((p) => !t || `${p.rep} ${p.des} ${p.part}`.toLowerCase().includes(t));
  }, [tank, q]);
  const groups = [...new Set(parts.map((p) => p.part || 'Autres'))];
  // quantity of a chosen part (older lines without quantity = the whole quantity of the list)
  const qtyOf = (p: Part) => {
    const n = sel.get(partKey(p)) ?? 0;
    return Math.max(1, Math.min(p.qty || 1, n || p.qty || 1));
  };
  const chosen = (tank?.parts ?? []).filter((p) => sel.has(partKey(p)));
  const total = chosen.reduce((t, p) => t + unit(p) * qtyOf(p), 0);
  const units = chosen.reduce((t, p) => t + qtyOf(p), 0);
  const toggle = (k: string, on: boolean, qty = 1) =>
    setSel((s) => {
      const n = new Map(s);
      if (on) n.set(k, qty);
      else n.delete(k);
      return n;
    });

  return (
    <Modal open onClose={onClose} title="Repères de la nomenclature" wide>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Réservoir"
            className={`${inputCls} w-auto max-w-full`}
            value={tk}
            onChange={(e) => {
              setTk(e.target.value);
              setSel(new Map());
            }}
          >
            <option value="">— choisir le réservoir —</option>
            {nomenclature.tanks.map((t) => (
              <option key={tankKey(t)} value={tankKey(t)}>
                {t.code} — {t.name} ({t.parts.length} repères)
              </option>
            ))}
          </select>
          <div className="relative min-w-[200px] flex-1">
            <Icon name="search" className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input autoFocus aria-label="Rechercher un repère" className={`${inputCls} pl-8`} placeholder="Repère, désignation, partie…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-slate-400">
          Équipement de la ligne : <b className="text-slate-200">{a.equipement || '—'}</b>
          {otherModel && <span className="ml-1 text-amber-300">· nomenclature de {otherModel} (même modèle, ce réservoir n’a pas sa propre liste dans le fichier de suivi)</span>}
          {!tank && <span className="ml-1 text-amber-300">· choisissez le réservoir dans la liste, ou ajoutez le repère hors nomenclature en bas</span>}
        </p>

        <div className="max-h-[52vh] overflow-auto rounded border border-navy-700">
          {groups.map((g) => {
            const list = parts.filter((p) => (p.part || 'Autres') === g);
            const all = list.every((p) => sel.has(partKey(p)));
            return (
              <div key={g}>
                <div className="sticky top-0 z-10 flex items-center justify-between bg-navy-850 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-steel">
                  <span>
                    {g} · {list.length}
                  </span>
                  <button type="button" className="rounded px-1.5 py-0.5 text-accent hover:bg-accent/10" onClick={() => list.forEach((p) => toggle(partKey(p), !all, p.qty || 1))}>
                    {all ? 'Tout retirer' : 'Tout choisir'}
                  </button>
                </div>
                {list.map((p) => {
                  const k = partKey(p);
                  const on = sel.has(k);
                  return (
                    <label key={k} className={`flex cursor-pointer items-center gap-3 border-t border-navy-800 px-3 py-1.5 text-sm hover:bg-navy-800/60 ${on ? 'bg-accent/10' : ''}`}>
                      <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={on} onChange={(e) => toggle(k, e.target.checked)} />
                      <span className="w-20 shrink-0 font-mono font-bold text-white">{p.rep}</span>
                      <span className="min-w-0 flex-1 truncate text-slate-300">{p.des || '—'}</span>
                      {p.qty > 1 &&
                        (on ? (
                          <span className="flex shrink-0 items-center gap-1 text-xs text-slate-300" onClick={(e) => e.preventDefault()}>
                            Qté
                            <input
                              type="number"
                              min={1}
                              max={p.qty}
                              aria-label={`Quantité de ${p.rep}`}
                              className="w-14 rounded border border-accent/60 bg-navy-950 px-1.5 py-0.5 text-center font-bold text-white"
                              value={qtyOf(p)}
                              onChange={(e) => toggle(k, true, Math.max(1, Math.min(p.qty, Math.round(+e.target.value) || 1)))}
                            />
                            <span className="text-slate-500">/ {p.qty}</span>
                          </span>
                        ) : (
                          <span className="shrink-0 text-xs text-slate-500">
                            {p.qty} pce · {kgText(unit(p))}/pce
                          </span>
                        ))}
                      <span className="w-20 shrink-0 text-right text-xs tabular-nums text-sky-300" title={on ? `${kgText(unit(p))} × ${qtyOf(p)}` : 'poids de la ligne de nomenclature'}>
                        {kgText(on ? unit(p) * qtyOf(p) : p.kg)}
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })}
          {tank && !parts.length && <p className="p-4 text-sm text-slate-400">Aucun repère ne correspond à la recherche.</p>}
        </div>

        {/* Repère not in the parts list: typed by hand, noted in the observations (the line is not blocked) */}
        <div className="rounded border border-dashed border-amber-400/40 bg-amber-400/5 p-2.5">
          <p className="mb-2 text-xs font-semibold text-amber-200">
            Repère absent de la nomenclature ? Ajoutez-le ici : il sera noté dans les observations (sans bloquer la ligne, poids non compté).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Repère hors nomenclature"
              className={`${inputCls} w-28 font-mono`}
              placeholder="Repère"
              value={fRep}
              onChange={(e) => setFRep(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addFree())}
            />
            <input aria-label="Désignation" className={`${inputCls} min-w-[160px] flex-1`} placeholder="Désignation (facultatif)" value={fDes} onChange={(e) => setFDes(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addFree())} />
            <span className="flex items-center gap-1 text-xs text-slate-300">
              Qté
              <input aria-label="Quantité hors nomenclature" type="number" min={1} className={`${inputCls} w-16 text-center`} value={fQty} onChange={(e) => setFQty(+e.target.value)} />
            </span>
            <Button variant="ghost" icon="plus" disabled={!fRep.trim()} onClick={addFree}>
              Ajouter
            </Button>
          </div>
          {free.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {free.map((p) => (
                <li key={p.rep} className="flex items-center gap-1.5 rounded bg-navy-800 px-2 py-0.5 text-xs">
                  <span className="font-mono font-bold text-white">{p.rep}</span>
                  {p.des && <span className="text-slate-400">{p.des}</span>}
                  {(p.qty ?? 1) > 1 && <span className="text-slate-300">×{p.qty}</span>}
                  <button type="button" aria-label={`Retirer ${p.rep}`} className="text-slate-400 hover:text-red-400" onClick={() => setFree((l) => l.filter((x) => x.rep !== p.rep))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm">
            <b className="text-white">{chosen.length + free.length}</b> repère(s) · <b className="text-white">{units + free.reduce((t, p) => t + (p.qty ?? 1), 0)}</b> pce · <b className="text-sky-300">{kgText(total)}</b>
            {free.length > 0 && <span className="ml-1 text-xs text-amber-200">({free.length} hors nomenclature)</span>}
            <span className="ml-2 text-xs text-slate-500">le poids n’apparaît pas dans l’Excel</span>
          </p>
          <Button
            variant="ghost"
            disabled={!sel.size && !free.length}
            onClick={() => {
              setSel(new Map());
              setFree([]);
            }}
          >
            Tout effacer
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button
            variant="primary"
            icon="check"
            onClick={() => {
              // a repère typed in the box but not added yet counts too
              const typed = fRep.trim().toUpperCase();
              const extra: Piece[] = typed && !free.some((p) => p.rep === typed) ? [{ rep: typed, des: fDes.trim(), qty: Math.max(1, Math.round(fQty) || 1), kg: 0, free: true }] : [];
              const pieces: Piece[] = [
                ...chosen.map((p) => ({ rep: p.rep, des: p.des, qty: qtyOf(p), unitKg: unit(p), qtyMax: p.qty || 1, kg: unit(p) * qtyOf(p) })),
                ...free,
                ...extra,
              ];
              const n = pieces.reduce((t, p) => t + (p.qty ?? 1), 0);
              onSave({
                pieces,
                repere: pieces.map((p) => p.rep).join(', '),
                // repères outside the parts list are noted in the observations (never as "bloqué")
                obs: withFreeNote(a.obs, pieces),
                tank: auto && tank && tankKey(auto) === tk ? undefined : tk || undefined,
                // the line quantity follows the repères (pieces)
                ...(pieces.length ? { qte: String(n), unite: 'pcs' } : {}),
              });
            }}
          >
            Valider
          </Button>
        </div>
      </div>
    </Modal>
  );
}
