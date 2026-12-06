/**
 * Site follow-up screen: for each part, received (approved with a name, a date and a Bon de réception), installed
 * and a blockage note. Used in two places:
 *   - SitePage: the whole screen of the "Chantier" role (no dashboard: choose a project, see its parts and their
 *     progress, fill the three site columns);
 *   - SitePanel: the "Chantier" tab of the office screen (Avancement → Saisie par pièce).
 * All the rules are in src/core/partsite.ts; this file is only the screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CLIENT_ID, db, versionedKv } from '../../shared/db';
import { useAuth } from '../account/auth';
import { useLive, type LiveEvent } from '../../shared/live';
import { BrandMark } from '../../shared/Brand';
import { Button, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { JourneyDaySection } from '../journey/JourneyDay';
import {
  DEFAULT_STAGE_WEIGHTS,
  RECEIPT_MAX_BYTES,
  figuresOf,
  listReceipts,
  listSites,
  listTanks,
  loadWeights,
  RECEIPT_KINDS,
  isActiveReceipt,
  kindLabel,
  kindOf,
  markReceived,
  partFabrication,
  receiptBlobKey,
  receiptFileError,
  retireReceipt,
  saveReceipt,
  setBlocked,
  setInstalled,
  setInstalledAt,
  siteFigures,
  unmarkReceived,
  updateSite,
  type LoadedTank,
  type PartLine,
  type ReceiptDoc,
  type ReceiptKind,
  type SiteDoc,
  type SiteResult,
  type StageWeights,
  type TankPartsDoc,
} from '../../core';

const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v: number) => `${fr(v * 100, 0)} %`;
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const SITE_KEY = /^(partprogress|partweights|partsite|partreceipt):/;
const newId = () => `br${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ------------------------------------------------------------------ data
/** Sites and receipts of a project, refreshed when someone else changes them. */
function useSiteData(project: string | null) {
  const [sites, setSites] = useState<Map<string, SiteDoc>>(new Map());
  const [receipts, setReceipts] = useState<ReceiptDoc[]>([]);
  const reload = useCallback(async () => {
    if (!project) return;
    try {
      const [s, r] = await Promise.all([listSites(versionedKv, project), listReceipts(versionedKv, project)]);
      setSites(s);
      setReceipts(r);
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
    }
  }, [project]);
  const ref = useRef(reload);
  ref.current = reload;
  useEffect(() => void reload(), [reload]);
  useLive(useCallback((e: LiveEvent) => /^(partsite|partreceipt):/.test(e.key) && e.client !== CLIENT_ID && void ref.current(), []));
  return { sites, receipts, reload };
}

/** Opens a Bon de réception (the file is read from the storage and shown by the browser). */
async function openReceipt(r: ReceiptDoc) {
  const blob = await db.getBlob(receiptBlobKey(r.project, r.id));
  if (!blob) return toast('Fichier introuvable.', 'error');
  const url = URL.createObjectURL(new Blob([blob], { type: r.type || blob.type }));
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = /\.pdf$/i.test(r.name) ? '' : r.name; // a PDF opens in a tab, an Excel file is downloaded
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ------------------------------------------------------------------ reception dialog
function ReceiveModal({ open, onClose, project, who, count, receipts, onConfirm }: { open: boolean; onClose: () => void; project: string; who: string; count: number; receipts: ReceiptDoc[]; onConfirm: (docs: string[]) => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [kind, setKind] = useState<ReceiptKind | ''>('');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setPicked([]);
      setErr('');
      setKind('');
    }
  }, [open]);

  const upload = async (f: File) => {
    const bad = receiptFileError(f.name, f.size);
    if (bad) return setErr(bad);
    if (!kind) return setErr('Choisissez d’abord le type du document : MRR, packing list ou bon de réception.');
    setBusy(true);
    setErr('');
    try {
      const id = newId();
      await db.putBlobs([[receiptBlobKey(project, id), f]]);
      const r = await saveReceipt(versionedKv, { v: 1, id, project, name: f.name, type: f.type || 'application/octet-stream', size: f.size, by: who, at: new Date().toISOString(), kind });
      if (!r.ok) return setErr(r.error);
      setPicked((p) => [...p, id]);
      await onConfirm([]).catch(() => undefined); // refresh the list of documents only (no part is touched: empty list is refused below)
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!picked.length) return setErr('Joignez au moins un document : MRR, packing list ou bon de réception (PDF ou Excel).');
    setBusy(true);
    try {
      await onConfirm(picked);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Valider la réception de ${count} pièce${count > 1 ? 's' : ''}`}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-300">
          Validé par <b className="text-white">{who}</b>, le <b className="text-white">{new Date().toLocaleDateString('fr-FR')}</b>. La réception est approuvée par un document : MRR, packing list ou bon de réception. Un même document peut couvrir plusieurs pièces.
        </p>
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-steel">Documents de réception</p>
          <ul className="max-h-48 space-y-1 overflow-auto rounded-md border border-navy-700 p-1">
            {receipts.length === 0 && <li className="px-2 py-1.5 text-slate-500">Aucun document pour l’instant : ajoutez-en un ci-dessous.</li>}
            {receipts.map((r) => (
              <li key={r.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-navy-800">
                  <input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} />
                  <KindBadge r={r} />
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className="shrink-0 text-xs text-slate-500">
                    {r.by} · {day(r.at)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
        <input ref={file} type="file" hidden accept=".pdf,.xlsx,.xlsm,.xls,application/pdf" onChange={(e) => { const f0 = e.target.files?.[0]; e.target.value = ''; if (f0) void upload(f0); }} />
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Type du document" className={`${inputCls} max-w-[13rem]`} value={kind} onChange={(e) => setKind(e.target.value as ReceiptKind | '')}>
            <option value="">Type du document…</option>
            {RECEIPT_KINDS.map((k) => (
              <option key={k.key} value={k.key}>
                {k.long}
              </option>
            ))}
          </select>
          <Button icon="upload" disabled={busy} onClick={() => (kind ? file.current?.click() : setErr('Choisissez d’abord le type du document : MRR, packing list ou bon de réception.'))}>
            Ajouter le document (PDF / Excel, {fr(RECEIPT_MAX_BYTES / 1048576)} Mo max)
          </Button>
        </div>
        {err && (
          <p role="alert" className="rounded-md border border-red-500/40 bg-red-950/60 px-3 py-2 text-red-200">
            {err}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" icon="check" disabled={busy || !picked.length} onClick={() => void confirm()}>
            Valider la réception
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const KIND_TONE: Record<ReceiptKind, string> = { mrr: 'border-sky-400/40 bg-sky-500/15 text-sky-200', packing: 'border-violet-400/40 bg-violet-500/15 text-violet-200', bon: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' };
function KindBadge({ r }: { r: ReceiptDoc }) {
  return <span className={`shrink-0 rounded border px-1 py-px text-[10px] font-bold uppercase tracking-wide ${KIND_TONE[kindOf(r)]}`}>{kindLabel(r)}</span>;
}

// ------------------------------------------------------------------ documents: replace, remove, history
function DocsPanel({ project, receipts, sites, tanks, who, canEdit, reload }: { project: string; receipts: ReceiptDoc[]; sites: Map<string, SiteDoc>; tanks: LoadedTank[]; who: string; canEdit: boolean; reload: () => Promise<void> }) {
  const [action, setAction] = useState<{ mode: 'replace' | 'remove'; doc: ReceiptDoc } | null>(null);
  const [why, setWhy] = useState('');
  const [kind, setKind] = useState<ReceiptKind>('bon');
  const [fileObj, setFileObj] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const pick = useRef<HTMLInputElement>(null);
  const active = receipts.filter(isActiveReceipt);
  const history = receipts.filter((r) => r.removed).sort((a, b) => (b.removed!.at).localeCompare(a.removed!.at));
  const usedBy = (id: string) => [...sites.values()].reduce((n, s) => n + Object.values(s.entries).filter((e) => e.received?.docs.includes(id)).length, 0);
  const repOf = (code: string, id: string) => tanks.find((t) => t.doc.code === code)?.doc.parts.find((p) => p.id === id)?.rep ?? id;
  const nameOf = (id?: string) => receipts.find((r) => r.id === id)?.name ?? '—';
  const open = (mode: 'replace' | 'remove', doc: ReceiptDoc) => {
    setAction({ mode, doc });
    setWhy('');
    setErr('');
    setFileObj(null);
    setKind(kindOf(doc));
  };
  const submit = async () => {
    if (!action) return;
    if (!why.trim()) return setErr('Indiquez la raison (elle est conservée dans l’historique).');
    setBusy(true);
    setErr('');
    try {
      const at = new Date().toISOString();
      let newId2: string | null = null;
      if (action.mode === 'replace') {
        if (!fileObj) return setErr('Choisissez le nouveau fichier (PDF ou Excel).');
        const bad = receiptFileError(fileObj.name, fileObj.size);
        if (bad) return setErr(bad);
        newId2 = newId();
        await db.putBlobs([[receiptBlobKey(project, newId2), fileObj]]);
        const saved = await saveReceipt(versionedKv, { v: 1, id: newId2, project, name: fileObj.name, type: fileObj.type || 'application/octet-stream', size: fileObj.size, by: who, at, kind, replaces: action.doc.id });
        if (!saved.ok) return setErr(saved.error);
      }
      const r = await retireReceipt(versionedKv, project, action.doc.id, why, who, at, newId2, repOf);
      if (!r.ok) return setErr(newId2 ? `${r.error} (le nouveau fichier est enregistré mais n’est rattaché à aucune pièce).` : r.error);
      toast(action.mode === 'replace' ? 'Document remplacé : l’ancien reste dans l’historique.' : r.withdrawn ? `Document retiré. ${r.withdrawn} réception(s) retirée(s) faute de document valide.` : 'Document retiré : il reste dans l’historique.', 'success');
      setAction(null);
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!receipts.length) return null;
  return (
    <section className="space-y-2 rounded-lg border border-navy-700 bg-navy-900/60 p-3" aria-label="Documents de réception">
      <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-steel">Documents de réception (MRR · packing list · bon de réception)</h3>
      <ul className="divide-y divide-navy-800 text-sm">
        {active.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5">
            <KindBadge r={r} />
            <button type="button" className="min-w-0 max-w-md truncate text-left underline decoration-dotted hover:text-white" title={r.name} onClick={() => void openReceipt(r)}>
              {r.name}
            </button>
            <span className="text-xs text-slate-500">
              {r.by} · {day(r.at)} · {usedBy(r.id)} pièce{usedBy(r.id) > 1 ? 's' : ''}
              {r.replaces && ` · remplace « ${nameOf(r.replaces)} »`}
            </span>
            {canEdit && (
              <span className="ml-auto flex gap-1">
                <Button variant="ghost" onClick={() => open('replace', r)}>
                  Remplacer
                </Button>
                <Button variant="ghost" icon="trash" onClick={() => open('remove', r)}>
                  Retirer
                </Button>
              </span>
            )}
          </li>
        ))}
        {!active.length && <li className="py-1.5 text-slate-500">Aucun document valide.</li>}
      </ul>
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-slate-400">Historique : {history.length} document{history.length > 1 ? 's' : ''} retiré{history.length > 1 ? 's' : ''} ou remplacé{history.length > 1 ? 's' : ''}</summary>
          <ul className="mt-1 space-y-1 text-xs text-slate-400">
            {history.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 opacity-80">
                <KindBadge r={r} />
                <button type="button" className="max-w-xs truncate underline decoration-dotted hover:text-white" title={r.name} onClick={() => void openReceipt(r)}>
                  {r.name}
                </button>
                <span>
                  {r.removed!.replacedBy ? `remplacé par « ${nameOf(r.removed!.replacedBy)} »` : 'retiré'} par {r.removed!.by} le {day(r.removed!.at)} — raison : {r.removed!.why}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Modal open={!!action} onClose={() => setAction(null)} title={action?.mode === 'replace' ? 'Remplacer le document' : 'Retirer le document'}>
        {action && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-300">
              <KindBadge r={action.doc} /> <b className="text-white">{action.doc.name}</b> est utilisé par {usedBy(action.doc.id)} pièce(s).{' '}
              {action.mode === 'replace' ? 'Les pièces passent au nouveau document ; l’ancien reste dans l’historique.' : 'Une pièce reçue qui n’a plus aucun document valide n’est plus considérée comme reçue (refusé si elle est déjà posée).'}
            </p>
            {action.mode === 'replace' && (
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Type du nouveau document" className={`${inputCls} max-w-[13rem]`} value={kind} onChange={(e) => setKind(e.target.value as ReceiptKind)}>
                  {RECEIPT_KINDS.map((k) => (
                    <option key={k.key} value={k.key}>
                      {k.long}
                    </option>
                  ))}
                </select>
                <input ref={pick} type="file" hidden accept=".pdf,.xlsx,.xlsm,.xls,application/pdf" onChange={(e) => setFileObj(e.target.files?.[0] ?? null)} />
                <Button icon="upload" onClick={() => pick.current?.click()}>
                  {fileObj ? fileObj.name : 'Choisir le nouveau fichier'}
                </Button>
              </div>
            )}
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-wider text-steel">Raison (obligatoire)</span>
              <input aria-label="Raison" className={inputCls} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="ex. mauvais fichier, version signée reçue…" />
            </label>
            {err && (
              <p role="alert" className="rounded-md border border-red-500/40 bg-red-950/60 px-3 py-2 text-red-200">
                {err}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setAction(null)}>
                Annuler
              </Button>
              <Button variant="primary" icon="check" disabled={busy} onClick={() => void submit()}>
                {action.mode === 'replace' ? 'Remplacer' : 'Retirer'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

// ------------------------------------------------------------------ blockage cell
function BlockCell({ value, disabled, onCommit, label }: { value: string; disabled: boolean; onCommit: (t: string) => void; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      aria-label={label}
      disabled={disabled}
      value={text}
      placeholder={disabled ? '' : 'Rien ne bloque'}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value.trim() && onCommit(text)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      className={`w-56 rounded border px-1.5 py-0.5 text-xs ${value ? 'border-amber-400/50 bg-amber-500/10 text-amber-100' : 'border-navy-600 bg-navy-950'}`}
    />
  );
}

// ------------------------------------------------------------------ the table
export function SitePanel({ project, tanks, weights, canEdit, who }: { project: string; tanks: LoadedTank[]; weights: StageWeights; canEdit: boolean; who: string }) {
  const { sites, receipts, reload } = useSiteData(project);
  const [code, setCode] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [receiving, setReceiving] = useState(false);
  const cur: LoadedTank | undefined = tanks.find((t) => t.doc.code === code) ?? tanks[0];
  const doc: TankPartsDoc | undefined = cur?.doc;
  const site: SiteDoc | undefined = doc ? sites.get(doc.code) : undefined;
  const byId = useMemo(() => new Map(receipts.map((r) => [r.id, r])), [receipts]);
  useEffect(() => setSel(new Set()), [doc?.code]);

  const run = async (fn: (d: SiteDoc, parts: readonly PartLine[]) => SiteResult) => {
    if (!doc) return;
    const r = await updateSite(versionedKv, project, doc.code, (d) => fn(d, doc.parts));
    if (!r.ok) {
      toast(r.error, 'error');
      throw new Error(r.error);
    }
    await reload();
  };
  const now = () => new Date().toISOString();
  const safe = (p: Promise<void>) => void p.catch(() => undefined);

  const groups = useMemo(() => {
    const m = new Map<string, LoadedTank[]>();
    for (const t of tanks) m.set(t.doc.group, [...(m.get(t.doc.group) ?? []), t]);
    return [...m.entries()];
  }, [tanks]);

  if (!tanks.length) return <p className="rounded-lg border border-navy-700 p-6 text-sm text-slate-400">Aucune pièce dans ce projet.</p>;
  const needle = q.trim().toLowerCase();
  const rows = (doc?.parts ?? []).filter((p) => !needle || `${p.rep} ${p.des} ${p.section}`.toLowerCase().includes(needle));
  const f = siteFigures(doc?.parts ?? [], site);
  const allFig = figuresOf(doc?.parts ?? [], weights);
  const ids = rows.map((p) => p.id);
  const picked = ids.filter((i) => sel.has(i));
  const toggle = (id: string) => setSel((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <select aria-label="Réservoir" className={`${inputCls} max-w-xs`} value={doc?.code ?? ''} onChange={(e) => setCode(e.target.value)}>
          {groups.map(([g, list]) => (
            <optgroup key={g} label={g}>
              {list.map((t) => (
                <option key={t.doc.code} value={t.doc.code}>
                  {t.doc.code}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <input aria-label="Chercher une pièce" className={`${inputCls} max-w-[14rem]`} placeholder="Chercher une pièce…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="ml-auto flex flex-wrap gap-4 text-xs text-slate-300">
          <span>
            Fabriqué <b className="text-white">{pct(allFig.fabrication)}</b>
          </span>
          <span>
            Reçu <b className="text-white">{f.receivedParts}/{f.parts}</b> ({pct(f.received)})
          </span>
          <span>
            Posé <b className="text-white">{f.installedParts}/{f.parts}</b> ({pct(f.installed)})
          </span>
          {f.blockedParts > 0 && (
            <span className="text-amber-300">
              <Icon name="alert" className="mr-1 inline h-3.5 w-3.5" />
              {f.blockedParts} bloquée{f.blockedParts > 1 ? 's' : ''}
            </span>
          )}
        </div>
      </div>

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon="check" disabled={!picked.length} onClick={() => setReceiving(true)}>
            Valider la réception ({picked.length})
          </Button>
          <Button disabled={!picked.length} onClick={() => safe(run((d, p) => setInstalled(d, p, picked, true, who, now())))}>
            Marquer posées
          </Button>
          <Button variant="ghost" disabled={!picked.length} onClick={() => safe(run((d) => unmarkReceived(d, picked)))}>
            Annuler la réception
          </Button>
          <span className="text-xs text-slate-500">Cochez des pièces puis une action, ou saisissez directement dans le tableau.</span>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-navy-700">
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="bg-navy-900 text-left text-[11px] uppercase tracking-wider text-steel">
            <tr>
              <th className="w-8 px-2 py-2">
                {canEdit && <input type="checkbox" aria-label="Tout cocher" checked={ids.length > 0 && picked.length === ids.length} onChange={(e) => setSel(e.target.checked ? new Set(ids) : new Set())} />}
              </th>
              <th className="px-2 py-2">Repère</th>
              <th className="px-2 py-2">Désignation</th>
              <th className="px-2 py-2 text-right">Qté</th>
              <th className="px-2 py-2 text-right">kg</th>
              <th className="px-2 py-2 text-right">Fabriqué</th>
              <th className="px-2 py-2 text-right">Livré</th>
              <th className="px-2 py-2">Reçu (validé par · date · document)</th>
              <th className="px-2 py-2 text-center">Posé</th>
              <th className="px-2 py-2">Blocage</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const e = site?.entries[p.id];
              return (
                <tr key={p.id} className="border-t border-navy-800 hover:bg-navy-900/50">
                  <td className="px-2 py-1">{canEdit && <input type="checkbox" aria-label={`${p.rep} : choisir`} checked={sel.has(p.id)} onChange={() => toggle(p.id)} />}</td>
                  <td className="px-2 py-1 font-semibold text-white">{p.rep}</td>
                  <td className="px-2 py-1 text-slate-300">
                    {p.des}
                    <span className="ml-1 text-[10.5px] text-slate-500">{p.section}</span>
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{p.qty}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{fr(p.kg, 1)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{pct(partFabrication(p, weights))}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{pct(p.delivered)}</td>
                  <td className="px-2 py-1 text-xs">
                    {e?.received ? (
                      <span className="text-emerald-300">
                        ✓ {e.received.by} · {day(e.received.at)}
                        {e.received.docs.map((d) => {
                          const r = byId.get(d);
                          return r ? (
                            <button key={d} type="button" className="ml-1.5 underline decoration-dotted hover:text-white" title={`${kindLabel(r)} : ${r.name}`} onClick={() => void openReceipt(r)}>
                              <span className="mr-0.5 text-[10px] font-bold uppercase text-slate-400">{kindLabel(r)}</span>
                              {r.name.length > 22 ? `${r.name.slice(0, 20)}…` : r.name}
                            </button>
                          ) : null;
                        })}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-center">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={!!e?.installed}
                      aria-label={`${p.rep} : posé`}
                      disabled={!canEdit || (!e?.installed && !e?.received)}
                      title={e?.installed ? `Posé par ${e.installed.by} le ${day(e.installed.at)}` : e?.received ? 'Cliquer pour marquer posée' : 'Validez d’abord la réception'}
                      onClick={() => safe(run((d, parts) => setInstalled(d, parts, [p.id], !e?.installed, who, now())))}
                      className={`inline-flex h-6 min-w-14 items-center justify-center rounded border px-1 text-[11px] font-bold disabled:cursor-default ${e?.installed ? 'border-emerald-400/40 bg-emerald-500/25 text-emerald-200' : 'border-navy-600 text-slate-600 enabled:hover:border-slate-400'}`}
                    >
                      {e?.installed ? `✓ ${day(e.installed.at)}` : ''}
                    </button>
                    {e?.installed && canEdit && (
                      <input
                        type="date"
                        aria-label={`${p.rep} : date de pose`}
                        title={e.installed.changes?.length ? `Date corrigée ${e.installed.changes.length} fois (dernière par ${e.installed.changes[e.installed.changes.length - 1].by})` : 'Corriger la date de pose'}
                        max={new Date().toISOString().slice(0, 10)}
                        min={e.received?.at.slice(0, 10)}
                        value={e.installed.at.slice(0, 10)}
                        onChange={(ev) => {
                          const picked = ev.target.value; // read now: the field is controlled and is reset right after this handler
                          if (picked) safe(run((d, parts) => setInstalledAt(d, parts, p.id, new Date(`${picked}T12:00:00`).toISOString(), who, now())));
                        }}
                        className="ml-1 rounded border border-navy-600 bg-navy-950 px-1 py-0.5 text-[11px] text-slate-200"
                      />
                    )}
                  </td>
                  <td className="px-2 py-1">
                    <BlockCell
                      label={`${p.rep} : blocage`}
                      value={e?.blocked?.text ?? ''}
                      disabled={!canEdit}
                      onCommit={(t) => safe(run((d, parts) => setBlocked(d, parts, p.id, t, who, now())))}
                    />
                    {e?.blocked && (
                      <span className="ml-1.5 text-[10.5px] text-slate-500">
                        {e.blocked.by} · {day(e.blocked.at)}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={10} className="px-3 py-6 text-center text-slate-500">
                  Aucune pièce.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <ReceiveModal
        open={receiving}
        onClose={() => setReceiving(false)}
        project={project}
        who={who}
        count={picked.length}
        receipts={receipts.filter(isActiveReceipt)}
        onConfirm={async (docs) => {
          if (!docs.length) return reload(); // a document was just added: refresh the list
          await run((d, parts) => markReceived(d, parts, picked, docs, who, now(), receipts));
          setSel(new Set());
        }}
      />
      <DocsPanel project={project} receipts={receipts} sites={sites} tanks={tanks} who={who} canEdit={canEdit} reload={reload} />
    </div>
  );
}

// ------------------------------------------------------------------ whole screen of the "Chantier" role
export function SitePage() {
  const auth = useAuth();
  const [projects, setProjects] = useState<string[] | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [tanks, setTanks] = useState<LoadedTank[]>([]);
  const [weights, setWeights] = useState<StageWeights>(DEFAULT_STAGE_WEIGHTS);
  const load = useCallback(async () => {
    try {
      const names = [...new Set((await versionedKv.listVersioned<TankPartsDoc>('partprogress:')).map(([, d]) => d?.project).filter((p): p is string => !!p))].sort();
      setProjects(names);
      const cur = project && names.includes(project) ? project : names[0] ?? null;
      if (cur !== project) setProject(cur);
      if (!cur) return setTanks([]);
      const [t, w] = await Promise.all([listTanks(versionedKv, cur), loadWeights(versionedKv, cur)]);
      setTanks(t);
      setWeights(w.weights);
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
      setProjects((p) => p ?? []);
    }
  }, [project]);
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => void load(), [load]);
  useLive(useCallback((e: LiveEvent) => SITE_KEY.test(e.key) && !/^(partsite|partreceipt):/.test(e.key) && e.client !== CLIENT_ID && void ref.current(), []));
  const who = auth.user?.name ?? 'Chantier';

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-navy-700 bg-navy-900 px-4 py-2.5">
        <BrandMark className="h-8 w-8 rounded" />
        <div>
          <h1 className="text-sm font-bold uppercase tracking-[0.14em] text-white">Controle Production · Chantier</h1>
          <p className="text-[11px] text-steel">{who}</p>
        </div>
        {projects && projects.length > 1 && (
          <select aria-label="Projet" className="ml-4 rounded-md border border-navy-600 bg-navy-950 px-2 py-1.5 text-sm font-semibold" value={project ?? ''} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
        {projects && projects.length === 1 && <span className="ml-4 text-sm font-semibold text-white">Projet {projects[0]}</span>}
        <Button className="ml-auto" variant="ghost" icon="logout" onClick={auth.logout}>
          Déconnexion
        </Button>
      </header>
      <main className="mx-auto w-full max-w-[1800px] flex-1 p-3 sm:p-5">
        {projects === null ? <p className="text-sm text-slate-400">Chargement…</p> : project ? (
          <div className="space-y-4">
            <SitePanel project={project} tanks={tanks} weights={weights} canEdit={auth.canEdit} who={who} />
            <JourneyDaySection projects={[project]} date={new Date().toISOString().slice(0, 10)} readOnly={!auth.canEdit} />
          </div>
        ) : <p className="rounded-lg border border-navy-700 p-6 text-sm text-slate-400">Aucun projet n’est encore chargé.</p>}
      </main>
    </div>
  );
}
