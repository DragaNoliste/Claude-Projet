/**
 * History of the changes (phase 3): who changed what and when, with the value before.
 * Administrator: can put a previous value back (the restore is itself recorded). Manager: read only.
 * Also: the automatic backups of the database (administrator).
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { SESSION_LOST } from '../../shared/db';
import { useLive } from '../../shared/live';
import { useAuth } from './auth';
import { reportChanges } from '../../core';
import type { DailyReport } from '../reports/types';

interface Entry {
  id: number;
  at: number;
  last_at: number;
  account_name: string | null;
  kind: string;
  key: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  summary: string | null;
  saves: number;
  has_before: number;
}
interface Backup {
  file: string;
  size: number;
  at: number;
}

async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/${path}`, { cache: 'no-store', ...init });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d as { error?: string } | null)?.error || `Serveur : ${r.status}`);
  return d as T;
}

const ACTION: Record<Entry['action'], [string, string]> = {
  create: ['créé', 'text-emerald-300'],
  update: ['modifié', 'text-sky-300'],
  delete: ['supprimé', 'text-red-300'],
  restore: ['restauré', 'text-amber-300'],
};
const when = (ms: number) => new Date(ms).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
/** "report:khalid:2026-11-26" → "Rapport KHALID du 26/11/2026" */
export function itemName(key: string) {
  let m = /^report:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (m) return `Rapport ${m[1].toUpperCase()} du ${m[2].split('-').reverse().join('/')}`;
  m = /^progress:([^:]+):(.+)$/.exec(key);
  if (m) return `Suivi ${m[1]} · ${m[2].replace('-W', ' S')}`;
  m = /^nomenclature:(.+)$/.exec(key);
  if (m) return `Nomenclature ${m[1]}`;
  m = /^reportSettings:(.+)$/.exec(key);
  if (m) return `Paramètres des rapports ${m[1].toUpperCase()}`;
  if (key === 'users') return 'Espaces et listes d’équipements';
  if (key.startsWith('project:')) return `Projet photo ${key.slice(8, 16)}…`;
  if (key.startsWith('link:')) return `Lien réservoir (${key.split(':')[1]})`;
  return key;
}

export function HistoryPanel({ keyPrefix = '', title = 'Historique des modifications', days: initialDays = 7 }: { keyPrefix?: string; title?: string; days?: number }) {
  const auth = useAuth();
  const [list, setList] = useState<Entry[] | null>(null);
  const [filter, setFilter] = useState(keyPrefix);
  const [days, setDays] = useState(initialDays);
  const [open, setOpen] = useState<Entry | null>(null);
  const load = useCallback(() => {
    get<Entry[]>(`audit?key=${encodeURIComponent(filter)}&days=${days}&limit=400`)
      .then(setList)
      .catch((e: Error) => toast(`Historique illisible : ${e.message}`, 'error'));
  }, [filter, days]);
  useEffect(load, [load]);
  useLive(useCallback(() => load(), [load]));

  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80">
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-4 py-2.5">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
          <Icon name="history" className="h-4 w-4 text-accent" /> {title}
        </p>
        {!keyPrefix && (
          <select aria-label="Filtrer l’historique" className={`${inputCls} !w-auto`} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">Tout</option>
            <option value="report:">Rapports</option>
            <option value="progress:">Fichiers de suivi</option>
            <option value="nomenclature:">Nomenclatures</option>
            <option value="reportSettings:">Paramètres des rapports</option>
            <option value="users">Espaces / listes</option>
            <option value="project:">Projets photo</option>
            <option value="link:">Liens réservoirs</option>
          </select>
        )}
        <select aria-label="Période" className={`${inputCls} !w-auto`} value={days} onChange={(e) => setDays(+e.target.value)}>
          <option value={1}>24 heures</option>
          <option value={7}>7 jours</option>
          <option value={30}>30 jours</option>
          <option value={365}>1 an</option>
        </select>
        <span className="ml-auto text-[11px] text-slate-500">Enregistrements d’une même personne à moins de 10 min = une ligne</span>
      </div>
      <div className="max-h-[460px] overflow-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="sticky top-0 bg-navy-900 text-[10.5px] uppercase tracking-wider text-steel">
            <tr>
              <th className="px-3 py-1.5 text-left">Quand</th>
              <th className="px-2 py-1.5 text-left">Qui</th>
              <th className="px-2 py-1.5 text-left">Quoi</th>
              <th className="px-2 py-1.5 text-left">Changements</th>
              <th className="px-3 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {(list ?? []).map((e) => (
              <tr key={e.id} className="border-t border-navy-800 align-top">
                <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-300">
                  {when(e.last_at)}
                  {e.saves > 1 && (
                    <span className="block text-[10px] text-slate-500">
                      {e.saves} enregistrements depuis {when(e.at).slice(-5)}
                    </span>
                  )}
                </td>
                <td className="px-2 py-1.5 text-xs font-semibold text-white">{e.account_name ?? '—'}</td>
                <td className="px-2 py-1.5 text-xs">
                  <span className="text-slate-200">{itemName(e.key)}</span> <span className={ACTION[e.action][1]}>{ACTION[e.action][0]}</span>
                </td>
                <td className="max-w-[420px] px-2 py-1.5 text-xs text-slate-400">{e.summary}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right">
                  {e.has_before ? (
                    <button type="button" className="rounded px-1.5 py-0.5 text-xs text-accent hover:bg-accent/10" onClick={() => setOpen(e)}>
                      Version d’avant
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {list && !list.length && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                  Aucune modification sur cette période.
                </td>
              </tr>
            )}
            {!list && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                  Chargement…
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && <BeforeModal entry={open} canRestore={auth.isAdmin && !!auth.user} onClose={() => setOpen(null)} onRestored={load} />}
    </section>
  );
}

/** The value before a change; administrator: put it back. */
function BeforeModal({ entry, canRestore, onClose, onRestored }: { entry: Entry; canRestore: boolean; onClose: () => void; onRestored: () => void }) {
  const [before, setBefore] = useState<unknown>(undefined);
  const [current, setCurrent] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ before: unknown }>(`audit/${entry.id}`)
      .then((d) => setBefore(d.before))
      .catch((e: Error) => toast(e.message, 'error'));
    if (entry.key.startsWith('report:'))
      get<unknown>(`kv/${encodeURIComponent(entry.key)}`)
        .then(setCurrent)
        .catch(() => setCurrent(null));
  }, [entry]);
  const isReport = entry.key.startsWith('report:');
  const diff = isReport && before !== undefined && current !== undefined ? reportChanges(before as DailyReport, (current as DailyReport) ?? undefined) : null;
  const restore = async () => {
    if (!confirm(`Remettre « ${itemName(entry.key)} » dans l’état d’avant le ${when(entry.at)} ? La version actuelle reste dans l’historique.`)) return;
    setBusy(true);
    try {
      await get(`audit/${entry.id}/restore`, { method: 'POST' });
      toast('Version d’avant remise en place.', 'success');
      onRestored();
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${itemName(entry.key)} — avant le ${when(entry.at)}`} wide>
      <div className="space-y-3">
        <p className="text-sm text-slate-300">
          Modifié par <b className="text-white">{entry.account_name ?? '—'}</b> : {entry.summary}
        </p>
        {diff && (
          <div className="rounded border border-navy-700 p-3 text-xs">
            <p className="mb-1 font-bold uppercase tracking-wider text-steel">Différences entre cette version et la version actuelle</p>
            {diff.length ? (
              <ul className="list-disc space-y-0.5 pl-5 text-slate-300">
                {diff.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-400">Identique à la version actuelle.</p>
            )}
          </div>
        )}
        {isReport && before && typeof before === 'object' ? (
          <div className="max-h-[40vh] overflow-auto rounded border border-navy-700">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-navy-900 text-[10px] uppercase tracking-wider text-steel">
                <tr>
                  <th className="px-2 py-1 text-left">Projet</th>
                  <th className="px-2 py-1 text-left">Équipement</th>
                  <th className="px-2 py-1 text-left">Activité</th>
                  <th className="px-2 py-1 text-right">Avanc.</th>
                </tr>
              </thead>
              <tbody>
                {(before as DailyReport).activities.map((a) => (
                  <tr key={a.id} className="border-t border-navy-800">
                    <td className="px-2 py-1">{a.projet}</td>
                    <td className="max-w-[220px] truncate px-2 py-1 text-slate-400">{a.equipement}</td>
                    <td className="px-2 py-1">
                      {a.type === 'ATTENTE' && <span className="text-amber-300">[attente] </span>}
                      {a.activite}
                    </td>
                    <td className="px-2 py-1 text-right">{a.avancement === null ? '—' : `${a.avancement} %`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : before !== undefined ? (
          <pre className="max-h-[40vh] overflow-auto rounded border border-navy-700 p-2 text-[11px] text-slate-300">{JSON.stringify(before, null, 1).slice(0, 20000)}</pre>
        ) : (
          <p className="text-sm text-slate-400">Chargement…</p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Fermer
          </Button>
          {canRestore && (
            <Button variant="primary" icon="history" disabled={busy || before === undefined} onClick={() => void restore()}>
              Remettre cette version
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Automatic backups of the database (administrator). */
export function BackupsPanel() {
  const [list, setList] = useState<Backup[] | null>(null);
  useEffect(() => {
    get<Backup[]>('backups')
      .then(setList)
      .catch(() => setList([]));
  }, []);
  const last = list?.[0];
  const old = last && Date.now() - last.at > 36 * 3600 * 1000;
  return (
    <section className={`rounded-lg border p-4 ${old || (list && !list.length) ? 'border-amber-400/40 bg-amber-500/5' : 'border-navy-700 bg-navy-900/80'}`}>
      <p className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
        <Icon name="shield" className="h-4 w-4 text-accent" /> Sauvegardes automatiques
      </p>
      <p className="mb-2 text-xs text-slate-400">Une copie complète de la base chaque nuit (Sauvegardes\auto sur le PC serveur), les 14 dernières conservées.</p>
      {!list ? (
        <p className="text-sm text-slate-400">Chargement…</p>
      ) : list.length ? (
        <ul className="space-y-0.5 text-sm">
          {list.slice(0, 5).map((b) => (
            <li key={b.file} className="flex justify-between gap-3 text-slate-300">
              <span className="font-mono text-xs">{b.file}</span>
              <span className="text-xs text-slate-500">
                {when(b.at)} · {(b.size / 1048576).toFixed(0)} Mo
              </span>
            </li>
          ))}
          {list.length > 5 && <li className="text-xs text-slate-500">… et {list.length - 5} autre(s)</li>}
        </ul>
      ) : (
        <p className="text-sm text-amber-200">Aucune sauvegarde automatique pour l’instant (la première est faite dans la minute qui suit le démarrage du serveur).</p>
      )}
      {old && <p className="mt-2 text-xs text-amber-200">La dernière sauvegarde a plus de 36 heures : vérifiez que le serveur tourne la nuit.</p>}
    </section>
  );
}
