/**
 * Link between the daily reports and the part progress, per project: manual / suggest then confirm / automatic.
 * The rules are in src/core/partlink.ts; this file reads the reports, shows the suggestions and applies them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CLIENT_ID, db, versionedKv } from '../../shared/db';
import { useLive, type LiveEvent } from '../../shared/live';
import { Button, Icon, inputCls, toast } from '../../shared/ui';
import {
  LINK_MODES,
  STAGE_LABEL,
  applySuggestions,
  defaultLink,
  ignoreSuggestions,
  loadLink,
  suggestFromReports,
  updateLink,
  type LinkDoc,
  type LinkMode,
  type LoadedTank,
  type ReportLine,
  type Suggestion,
} from '../../core';
import type { DailyReport } from '../reports/types';

const todayISO = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local time
const pct = (v: number) => `${Math.round(v * 100)} %`;
const frDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });

/** Activity lines of the reports, in the shape the link understands. */
export function linesOf(reports: readonly DailyReport[]): ReportLine[] {
  const out: ReportLine[] = [];
  for (const r of reports) {
    if (!r?.activities) continue;
    for (const a of r.activities) {
      if (a.type !== 'ACTIVITE') continue;
      out.push({
        reportId: r.id,
        date: r.date,
        id: a.lineId || a.id,
        projet: a.projet,
        equipement: a.equipement,
        tank: a.tank,
        phase: a.phase,
        activite: a.activite,
        avancement: a.avancement,
        pieces: a.pieces?.map((p) => ({ rep: p.rep, des: p.des, qty: p.qty, qtyMax: p.qtyMax, free: p.free })),
      });
    }
  }
  return out;
}

/** State of the link of one project; in "automatic" mode it applies the reports' changes itself. */
export function useReportLink(project: string | null, tanks: LoadedTank[], canEdit: boolean, who: string, reloadTanks: () => Promise<void>) {
  const [link, setLink] = useState<LinkDoc | null>(null);
  const [lines, setLines] = useState<ReportLine[]>([]);
  const [busy, setBusy] = useState(false);
  const stuck = useRef(false); // an automatic application failed: wait for a manual action
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (!project) return;
    try {
      const [l, reports] = await Promise.all([loadLink(versionedKv, project, todayISO()), db.kvPrefix<DailyReport>('report:')]);
      setLink(l.doc);
      setLines(linesOf(reports.map(([, v]) => v)));
    } catch (e) {
      toast(`Lecture des rapports impossible : ${(e as Error).message}`, 'error');
    }
  }, [project]);
  const ref = useRef(refresh);
  ref.current = refresh;
  useEffect(() => {
    setLink(null);
    stuck.current = false;
    void refresh();
  }, [refresh]);
  useLive(useCallback((e: LiveEvent) => /^(report|partlink):/.test(e.key) && e.client !== CLIENT_ID && void ref.current(), []));

  const result = useMemo(() => (link && link.mode !== 'manual' ? suggestFromReports(tanks.map((t) => t.doc), lines, link) : { suggestions: [], notRecognised: [] }), [link, lines, tanks]);

  const apply = useCallback(
    async (list: Suggestion[], by: string, quiet = false) => {
      if (!project || !list.length || running.current) return;
      running.current = true;
      setBusy(true);
      try {
        const r = await applySuggestions(versionedKv, project, todayISO(), list, by, new Date().toISOString());
        if (r.failed.length) {
          stuck.current = true;
          toast(`Mise à jour impossible : ${r.failed[0]}`, 'error');
        } else if (!quiet || r.applied) toast(r.applied ? `${r.applied} étape${r.applied > 1 ? 's' : ''} mise${r.applied > 1 ? 's' : ''} à jour depuis les rapports.` : 'Déjà à jour.', 'success');
        await reloadTanks();
        await refresh();
      } catch (e) {
        stuck.current = true;
        toast((e as Error).message, 'error');
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [project, reloadTanks, refresh],
  );

  // automatic mode: whoever may write applies the changes as soon as there are some
  useEffect(() => {
    if (link?.mode === 'auto' && canEdit && !stuck.current && result.suggestions.length) void apply(result.suggestions, 'Rapports (automatique)', true);
  }, [link?.mode, canEdit, result.suggestions, apply]);

  const setMode = async (mode: LinkMode) => {
    if (!project) return;
    stuck.current = false;
    setLink(await updateLink(versionedKv, project, todayISO(), (d) => ({ ...d, mode })));
  };
  const setSince = async (since: string) => {
    if (!project || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return;
    setLink(await updateLink(versionedKv, project, todayISO(), (d) => ({ ...d, since })));
  };
  const ignore = async (list: Suggestion[]) => {
    if (!project || !list.length) return;
    setLink(await ignoreSuggestions(versionedKv, project, todayISO(), list.map((s) => s.id)));
  };
  return { link: link ?? (project ? defaultLink(project, todayISO()) : null), loaded: link !== null, result, busy, setMode, setSince, apply: (l: Suggestion[]) => apply(l, who), ignore, refresh };
}

// ------------------------------------------------------------------ the tab
export function ReportLinkTab({ state, canEdit }: { state: ReturnType<typeof useReportLink>; canEdit: boolean }) {
  const { link, result, busy } = state;
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [showUnknown, setShowUnknown] = useState(false);
  useEffect(() => setSel((s) => new Set([...s].filter((id) => result.suggestions.some((x) => x.id === id)))), [result.suggestions]);
  if (!link) return null;
  const picked = result.suggestions.filter((s) => sel.has(s.id));
  const all = result.suggestions.length > 0 && picked.length === result.suggestions.length;
  const unknown = [...new Map(result.notRecognised.map((n) => [`${n.text}|${n.reason}|${n.date}`, n])).values()];
  const tog = (id: string) => setSel((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
        <h3 className="mb-1 text-sm font-bold text-white">Lien avec les rapports journaliers · projet {link.project}</h3>
        <p className="mb-3 text-xs text-slate-400">
          Une ligne de rapport qui cite des pièces, une étape (sa phase ou son texte) et un avancement peut faire avancer ces pièces. Une mise à jour ne fait que monter une étape, jamais la baisser.
        </p>
        <div role="radiogroup" aria-label="Mode du lien" className="space-y-1.5">
          {LINK_MODES.map((m) => (
            <label key={m.mode} className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 ${link.mode === m.mode ? 'border-accent bg-accent/10' : 'border-navy-700 hover:border-navy-500'} ${canEdit ? '' : 'cursor-default opacity-80'}`}>
              <input type="radio" name="linkmode" className="mt-1" checked={link.mode === m.mode} disabled={!canEdit} onChange={() => void state.setMode(m.mode)} />
              <span>
                <span className="block text-sm font-semibold text-white">{m.label}</span>
                <span className="block text-xs text-slate-400">{m.help}</span>
              </span>
            </label>
          ))}
        </div>
        {link.mode !== 'manual' && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-300">
            <label htmlFor="link-since" className="font-semibold">
              Rapports pris en compte à partir du
            </label>
            <input id="link-since" type="date" className={`${inputCls} !w-auto`} value={link.since} disabled={!canEdit} onChange={(e) => void state.setSince(e.target.value)} />
            <span className="text-slate-500">Avant cette date, le fichier de départ fait foi.</span>
          </div>
        )}
        {link.last && (
          <p className="mt-2 text-xs text-slate-500">
            Dernière mise à jour : {link.last.count} étape{link.last.count > 1 ? 's' : ''} le {new Date(link.last.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} ({link.last.by}).
          </p>
        )}
      </div>

      {link.mode === 'manual' ? (
        <p className="rounded-lg border border-dashed border-navy-600 p-5 text-sm text-slate-400">Mode manuel : les rapports ne sont pas lus. Choisissez un autre mode pour recevoir des propositions.</p>
      ) : (
        <>
          <div className="rounded-lg border border-navy-700">
            <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-3 py-2">
              <h3 className="text-sm font-bold text-white">{link.mode === 'auto' ? 'En attente d’application' : 'Propositions des rapports'}</h3>
              <span className="text-xs text-slate-400">{result.suggestions.length} proposition{result.suggestions.length > 1 ? 's' : ''}</span>
              {canEdit && result.suggestions.length > 0 && (
                <span className="ml-auto flex gap-2">
                  <Button variant="primary" icon="check" disabled={busy || !picked.length} onClick={() => void state.apply(picked)}>
                    Appliquer ({picked.length})
                  </Button>
                  <Button variant="secondary" icon="x" disabled={busy || !picked.length} onClick={() => void state.ignore(picked)}>
                    Ignorer ({picked.length})
                  </Button>
                </span>
              )}
            </div>
            {result.suggestions.length === 0 ? (
              <p className="p-5 text-sm text-slate-400">{link.mode === 'auto' ? 'Tout est à jour : rien à appliquer.' : 'Aucune proposition : l’avancement est déjà au niveau des rapports.'}</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-navy-900 text-left text-[11px] uppercase tracking-wider text-steel">
                  <tr>
                    <th className="w-8 px-2 py-2">{canEdit && <input type="checkbox" aria-label="Tout cocher" checked={all} onChange={(e) => setSel(e.target.checked ? new Set(result.suggestions.map((s) => s.id)) : new Set())} />}</th>
                    <th className="px-2 py-2">Réservoir</th>
                    <th className="px-2 py-2">Pièce</th>
                    <th className="px-2 py-2">Étape</th>
                    <th className="px-2 py-2">Avant → après</th>
                    <th className="px-2 py-2">Rapport</th>
                  </tr>
                </thead>
                <tbody>
                  {result.suggestions.map((s) => (
                    <tr key={s.id} className="border-t border-navy-800">
                      <td className="px-2 py-1">{canEdit && <input type="checkbox" aria-label={`${s.tankCode} ${s.rep} : ${STAGE_LABEL[s.stage]}`} checked={sel.has(s.id)} onChange={() => tog(s.id)} />}</td>
                      <td className="px-2 py-1 text-slate-300">{s.tankCode}</td>
                      <td className="px-2 py-1 font-semibold text-white">
                        {s.rep} <span className="text-[10.5px] font-normal text-slate-500">{s.section}</span>
                      </td>
                      <td className="px-2 py-1">{STAGE_LABEL[s.stage]}</td>
                      <td className="px-2 py-1 tabular-nums">
                        {pct(s.from)} → <b className="text-emerald-300">{pct(s.to)}</b>
                      </td>
                      <td className="px-2 py-1 text-xs text-slate-400">
                        {frDay(s.date)} · {s.text}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {unknown.length > 0 && (
            <div className="rounded-lg border border-navy-700">
              <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-300" onClick={() => setShowUnknown((v) => !v)}>
                <Icon name={showUnknown ? 'down' : 'right'} className="h-4 w-4" />
                {unknown.length} ligne{unknown.length > 1 ? 's' : ''} de rapport non reconnue{unknown.length > 1 ? 's' : ''} (jamais devinée{unknown.length > 1 ? 's' : ''})
              </button>
              {showUnknown && (
                <ul className="divide-y divide-navy-800 border-t border-navy-700 text-xs">
                  {unknown.map((n, i) => (
                    <li key={i} className="flex flex-wrap gap-x-3 px-3 py-1.5">
                      <span className="text-slate-500">{frDay(n.date)}</span>
                      <span className="text-slate-300">{n.text}</span>
                      <span className="text-amber-300">{n.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
