/**
 * Live updates from the server (Server-Sent Events): when another person saves a report, imports a follow-up
 * file, links a tank…, every open page that shows it refreshes. One connection per tab, reconnected automatically.
 */
import { useEffect, useState } from 'react';
import { CLIENT_ID, storageInfo } from './db';

export interface LiveEvent {
  type: 'kv' | 'project' | 'link';
  key: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  by?: string;
  byId?: string;
  at: number;
  client?: string;
  updated?: number | null;
}

const EVENT = 'cp:live';
const STATE = 'cp:live-state';
let source: EventSource | null = null;
let connected = false;

/** Opens the connection (once, after sign-in). */
export async function startLive() {
  // a connection closed for good (refused: session ended) is replaced at the next sign-in
  if (source && source.readyState !== EventSource.CLOSED) return;
  if (typeof EventSource === 'undefined' || (await storageInfo()).mode !== 'sqlite') return;
  const es = new EventSource('/api/events');
  source = es;
  es.onopen = () => setState(true);
  es.onerror = () => {
    setState(false);
    // network cut / server restart: the browser reconnects by itself; refused (401): closed until the next sign-in
    if (es.readyState === EventSource.CLOSED && source === es) source = null;
  };
  es.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data) as LiveEvent;
      if (e.client && e.client === CLIENT_ID) return; // my own change
      window.dispatchEvent(new CustomEvent<LiveEvent>(EVENT, { detail: e }));
    } catch {
      /* ignore */
    }
  };
}
export function stopLive() {
  source?.close();
  source = null;
  setState(false);
}
function setState(v: boolean) {
  connected = v;
  window.dispatchEvent(new Event(STATE));
}

/** The cloud version receives its changes from Supabase (cloud/live.ts) and passes them on here. */
export function emitLive(e: LiveEvent) {
  window.dispatchEvent(new CustomEvent<LiveEvent>(EVENT, { detail: e }));
}
export const setLiveConnected = setState;

/** Called for every change made by someone else. */
export function useLive(fn: (e: LiveEvent) => void) {
  useEffect(() => {
    const h = (e: Event) => fn((e as CustomEvent<LiveEvent>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, [fn]);
}

/** Is the live connection open (for the indicator in the footer)? */
export function useLiveState() {
  const [v, setV] = useState(connected);
  useEffect(() => {
    const h = () => setV(connected);
    window.addEventListener(STATE, h);
    h(); // the connection may have opened between the first render and now
    return () => window.removeEventListener(STATE, h);
  }, []);
  return v;
}
