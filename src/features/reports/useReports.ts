import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../../shared/db';
import { useLive, type LiveEvent } from '../../shared/live';
import { toast } from '../../shared/ui';
import type { EquipmentGroup } from '../spaces/projectList';
import type { DailyReport, ReportSettings } from './types';
import { carryWaiting, computeAutoEffectif, continueReport, defaultSettings, frDate, mergeReports, newReport, toISO } from './logic';
import { deleteReportPhotos, trackReports } from './photos';

/** Version of a report on the server, and the content it had (the base of a merge when two people save at once). */
interface Version {
  updated: number | 'new';
  base: DailyReport | undefined;
}

export function useReports(userId: string, userName: string, groups: EquipmentGroup[]) {
  const [settings, setSettings] = useState<ReportSettings | null>(null);
  const [reports, setReports] = useState<DailyReport[]>([]);
  // Lets photo deletion know which photos other reports still use (carried waiting items share them).
  const reportsRef = useRef(reports);
  reportsRef.current = reports;
  useEffect(() => trackReports(() => reportsRef.current), []);
  const [date, setDate] = useState(() => toISO(new Date()));
  const dateRef = useRef(date);
  dateRef.current = date;
  const [saving, setSaving] = useState(false);
  const pending = useRef(new Map<string, DailyReport>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const versions = useRef(new Map<string, Version>());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  /** saves run one after the other (two saves of the same report must not race each other) */
  const queue = useRef<Promise<void>>(Promise.resolve());

  // ---------- Load settings + reports of the user
  useEffect(() => {
    let alive = true;
    (async () => {
      const saved = await db.kvGet<ReportSettings>(`reportSettings:${userId}`);
      const base = defaultSettings(userId, userName, groups);
      const s = saved ? { ...base, ...saved, header: { ...base.header, ...saved.header }, phases: saved.phases?.length ? saved.phases : base.phases } : base;
      const list = await db.listReportsVersioned(userId);
      if (!alive) return;
      versions.current = new Map(list.map((x) => [x.report.id, { updated: x.updated, base: x.report }]));
      setSettings(s);
      setReports(list.map((x) => x.report));
      // Open the most recent report if today has none yet.
      const today = toISO(new Date());
      if (!list.some((x) => x.report.date === today) && list.length) setDate(list[list.length - 1].report.date);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  /** Replaces one report in the list (or adds it). */
  const put = useCallback((r: DailyReport) => {
    setReports((list) => [...list.filter((x) => x.id !== r.id), r].sort((a, b) => a.date.localeCompare(b.date)));
  }, []);

  /**
   * Saves one report on the version it was made from. If someone else saved it in between, both versions are
   * merged (every change of each side kept) and saved again; the person is told. Nothing is ever overwritten
   * silently: the server also keeps the previous value in its history.
   */
  const save = useCallback(
    async (r: DailyReport, base?: Version) => {
      let v = base ?? versions.current.get(r.id) ?? { updated: 'new' as const, base: undefined };
      let mine = r;
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await db.saveReport(mine, v.updated);
        if (res.ok) {
          versions.current.set(mine.id, { updated: res.updated, base: mine });
          return mine;
        }
        const theirs = res.conflict.value;
        const who = res.conflict.by ?? 'une autre personne';
        if (!theirs) {
          // deleted by someone else meanwhile: saved again as a new report (nothing lost)
          toast(`Le rapport du ${frDate(mine.date)} avait été supprimé par ${who} : votre version est enregistrée à nouveau.`, 'info');
          v = { updated: 'new', base: undefined };
          continue;
        }
        // merge with what is on screen now (it may have changed while saving)
        const local = reportsRef.current.find((x) => x.id === mine.id) ?? mine;
        const m = mergeReports(v.base, local, theirs);
        let merged = m.value;
        const s = settingsRef.current;
        if (merged.autoEffectif && s) merged = { ...merged, effectif: computeAutoEffectif(merged, s) };
        v = { updated: res.conflict.updated ?? 'new', base: theirs };
        mine = merged;
        put(merged);
        toast(
          `Rapport du ${frDate(mine.date)} modifié en même temps par ${who} : ses modifications et les vôtres sont réunies.` +
            (m.conflicts.length
              ? ` Même champ modifié des deux côtés (votre version gardée, la sienne reste dans l’historique) : ${m.conflicts.slice(0, 3).join(' ; ')}${m.conflicts.length > 3 ? '…' : ''}`
              : ''),
          m.conflicts.length ? 'error' : 'info',
        );
      }
      throw new Error('modifications simultanées répétées, réessayez');
    },
    [put],
  );

  // ---------- Persistence (debounced, flushed on page hide)
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const run = async () => {
      const items = [...pending.current.values()];
      pending.current.clear();
      for (const r of items) await save(r);
      if (!pending.current.size) setSaving(false);
    };
    queue.current = queue.current.then(run, run);
    return queue.current;
  }, [save]);
  useEffect(() => {
    const f = () => void flush();
    window.addEventListener('beforeunload', f);
    document.addEventListener('visibilitychange', f);
    return () => {
      window.removeEventListener('beforeunload', f);
      document.removeEventListener('visibilitychange', f);
      void flush();
    };
  }, [flush]);

  const schedule = useCallback(
    (r: DailyReport) => {
      pending.current.set(r.id, r);
      setSaving(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush().catch((e: Error) => toast(`Échec de la sauvegarde du rapport : ${e.message}`, 'error')), 500);
    },
    [flush],
  );

  // ---------- Changes made by other people (live)
  const onLive = useCallback(
    async (e: LiveEvent) => {
      if (e.type !== 'kv') return;
      if (e.key === `reportSettings:${userId}`) {
        const saved = await db.kvGet<ReportSettings>(e.key);
        if (saved) setSettings((cur) => (cur ? { ...cur, ...saved, header: { ...cur.header, ...saved.header } } : cur));
        return;
      }
      const prefix = `report:${userId}:`;
      if (!e.key.startsWith(prefix) && e.key !== '*') return;
      if (e.key === '*') return; // restore of a backup: the page is reloaded by the administrator
      const id = e.key.slice('report:'.length);
      // my own unsaved changes on that report: the merge happens when they are saved
      if (pending.current.has(id)) return;
      if (e.action === 'delete') {
        versions.current.delete(id);
        setReports((l) => l.filter((r) => r.id !== id));
        toast(`Rapport du ${frDate(id.split(':')[1])} supprimé par ${e.by ?? 'une autre personne'}.`, 'info');
        return;
      }
      await queue.current; // a save of mine in progress first
      if (pending.current.has(id)) return;
      const { report, updated } = await db.getReportVersioned(id);
      if (!report) return;
      versions.current.set(id, { updated, base: report });
      put(report);
      if (report.date === dateRef.current) toast(`Rapport mis à jour par ${e.by ?? 'une autre personne'}.`, 'info');
    },
    [userId, put],
  );
  useLive(useCallback((e: LiveEvent) => void onLive(e).catch(() => {}), [onLive]));

  const current = useMemo(() => reports.find((r) => r.date === date) ?? null, [reports, date]);

  const update = useCallback(
    (fn: (r: DailyReport) => DailyReport) => {
      setReports((list) =>
        list.map((r) => {
          if (r.date !== date) return r;
          let n = { ...fn(r), updatedAt: Date.now() };
          // Effectif follows the trades chosen in the activities (automatic mode).
          if (n.autoEffectif && settings) n = { ...n, effectif: computeAutoEffectif(n, settings) };
          schedule(n);
          return n;
        }),
      );
    },
    [date, schedule, settings],
  );

  /** Saves a whole report at once (import of an Excel report): replaces the stored one, which stays in the history. */
  const upsert = useCallback(
    async (r: DailyReport) => {
      const cur = versions.current.get(r.id);
      await save(r, { updated: cur?.updated ?? 'new', base: cur?.base });
      put(r);
    },
    [save, put],
  );

  const create = useCallback(
    async (mode: 'blank' | 'continue') => {
      if (!settings) return;
      const prev = [...reports].reverse().find((r) => r.date < date);
      const r = mode === 'continue' && prev ? continueReport(prev, date, settings) : newReport(userId, date, settings);
      // Waiting items always follow into the new report (also a blank one), with their day count increased.
      if (mode === 'blank' && prev) {
        const w = carryWaiting(prev, date);
        r.activities = w.activities;
        r.photos = w.photos;
      }
      try {
        const res = await db.saveReport(r, 'new');
        if (!res.ok) {
          // someone created the report of this day just before: open theirs
          if (res.conflict.value) {
            versions.current.set(r.id, { updated: res.conflict.updated ?? 'new', base: res.conflict.value });
            put(res.conflict.value);
          }
          toast(`Le rapport du ${frDate(date)} vient d’être créé par ${res.conflict.by ?? 'une autre personne'} : il est ouvert.`, 'info');
          return;
        }
        versions.current.set(r.id, { updated: res.updated, base: r });
        put(r);
      } catch (e) {
        toast(`Rapport non créé : ${(e as Error).message === 'Failed to fetch' ? 'serveur injoignable' : (e as Error).message}`, 'error');
        return;
      }
      const waits = r.activities.filter((a) => a.type === 'ATTENTE').length;
      const carried = waits ? ` · ${waits} élément(s) en attente repris${r.photos.length ? ` avec ${r.photos.length} photo(s)` : ''}` : '';
      toast(mode === 'continue' && prev ? `Rapport créé à partir du ${prev.date.split('-').reverse().join('/')}${carried}.` : `Rapport vierge créé${carried}.`, 'success');
    },
    [settings, reports, date, userId, put],
  );

  const remove = useCallback(async () => {
    if (!current) return;
    await db.deleteReport(current.id);
    versions.current.delete(current.id);
    await deleteReportPhotos(
      current.photos.map((p) => p.id),
      current.id,
    );
    setReports((l) => l.filter((r) => r.id !== current.id));
  }, [current]);

  const saveSettings = useCallback(
    (s: ReportSettings) => {
      setSettings(s);
      void db.kvSet(`reportSettings:${userId}`, s);
    },
    [userId],
  );

  return { settings, saveSettings, reports, date, setDate, current, update, create, remove, upsert, saving, flush };
}

export type ReportsStore = ReturnType<typeof useReports>;
