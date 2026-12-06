import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../../shared/db';
import { useLive, type LiveEvent } from '../../shared/live';
import { uid } from '../../shared/utils';
import { useAuth } from '../account/auth';
import { defaultCatalogue, eventError, usableCatalogue, type Catalogue, type JourneyEvent, type JourneyPart } from '../../core';

/**
 * Storage (generic kv, one small document per record so that two people never overwrite each other):
 *   journeycat:<PROJECT>             catalogue (operations + route templates)
 *   journeypart:<PROJECT>:<id>       one part card
 *   journeyev:<PROJECT>:<id>         one work / hold entry (a wrong one is voided, never deleted)
 */
const KEYS = { cat: (p: string) => `journeycat:${p}`, part: (p: string, id: string) => `journeypart:${p}:${id}`, ev: (p: string, id: string) => `journeyev:${p}:${id}` };
export const projectKey = (p: string) => p.trim().toUpperCase();

/** Projects that already have journey data, to fill the selectors. */
export async function journeyProjects(): Promise<string[]> {
  const rows = await db.kvPrefix<unknown>('journey');
  return [...new Set(rows.map(([k]) => k.split(':')[1]).filter(Boolean))].sort();
}

export function useJourney(project: string) {
  const p = projectKey(project);
  const auth = useAuth();
  const [catalogue, setCatalogue] = useState<Catalogue>(() => defaultCatalogue());
  const [parts, setParts] = useState<JourneyPart[]>([]);
  const [events, setEvents] = useState<JourneyEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const eventsRef = useRef(events);
  eventsRef.current = events;

  const load = useCallback(async () => {
    if (!p) return;
    const [cat, ps, es] = await Promise.all([db.kvGet<Catalogue>(KEYS.cat(p)), db.kvPrefix<JourneyPart>(`journeypart:${p}:`), db.kvPrefix<JourneyEvent>(`journeyev:${p}:`)]);
    setCatalogue(usableCatalogue(cat));
    setParts(ps.map(([, v]) => v).filter((x) => x?.id));
    setEvents(es.map(([, v]) => v).filter((x) => x?.id));
    setLoading(false);
  }, [p]);

  useEffect(() => {
    setLoading(true);
    void load().catch(() => setLoading(false));
  }, [load]);

  // changes made by other people (debounced: an import can send many)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive(
    useCallback(
      (e: LiveEvent) => {
        if (e.type !== 'kv' || !(e.key === '*' || e.key.startsWith('journey'))) return;
        if (e.key !== '*' && e.key.split(':')[1] !== p) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void load().catch(() => {}), 300);
      },
      [p, load],
    ),
  );

  const saveCatalogue = useCallback(
    async (c: Catalogue) => {
      setCatalogue(c);
      await db.kvSet(KEYS.cat(p), c);
    },
    [p],
  );

  const savePart = useCallback(
    async (part: JourneyPart) => {
      setParts((l) => [...l.filter((x) => x.id !== part.id), part]);
      await db.kvSet(KEYS.part(p, part.id), part);
    },
    [p],
  );

  /** A part with work recorded is never deleted (traceability): the screen offers it only when it is empty. */
  const deletePart = useCallback(
    async (id: string) => {
      if (eventsRef.current.some((e) => e.partId === id && !e.voided)) throw new Error('Cette pièce a du travail enregistré : annulez d’abord ses saisies.');
      setParts((l) => l.filter((x) => x.id !== id));
      await db.kvSet(KEYS.part(p, id), undefined);
    },
    [p],
  );

  /** Records work or a hold. Refused (with the reason) when the quantity is more than what is left. */
  const addEvent = useCallback(
    async (part: JourneyPart, e: Pick<JourneyEvent, 'op' | 'date' | 'qty' | 'kind' | 'note'>): Promise<string | null> => {
      // read again from the server first: another person may have just used the same pieces
      const fresh = (await db.kvPrefix<JourneyEvent>(`journeyev:${p}:`)).map(([, v]) => v).filter((x) => x?.id);
      const why = eventError(part, fresh, e);
      if (why) {
        setEvents(fresh);
        return why;
      }
      const ev: JourneyEvent = { id: uid(), partId: part.id, op: e.op, date: e.date, qty: e.kind === 'hold' ? 0 : e.qty, kind: e.kind, ...(e.note ? { note: e.note } : {}), ...(auth.user ? { by: auth.user.name } : {}) };
      setEvents([...fresh, ev]);
      await db.kvSet(KEYS.ev(p, ev.id), ev);
      return null;
    },
    [p, auth.user],
  );

  const voidEvent = useCallback(
    async (id: string) => {
      const ev = eventsRef.current.find((x) => x.id === id);
      if (!ev) return;
      const next = { ...ev, voided: true };
      setEvents((l) => l.map((x) => (x.id === id ? next : x)));
      await db.kvSet(KEYS.ev(p, id), next);
    },
    [p],
  );

  return { project: p, catalogue, parts, events, loading, canEdit: auth.canEdit, saveCatalogue, savePart, deletePart, addEvent, voidEvent, reload: load };
}

export type JourneyStore = ReturnType<typeof useJourney>;
