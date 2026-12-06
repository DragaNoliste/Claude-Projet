/**
 * Links between pages: "open this tank", "open the report of 24/11"…
 * A page asks for a target with navigate(); App switches the module (and the space), and the page that
 * opens takes the target with takeTarget() — also when it was not mounted yet.
 */
import { useEffect } from 'react';

export type NavTarget = { mode: 'reservoirs'; tankId?: string; projet?: string; equipement?: string; excelKey?: string } | { mode: 'rapports'; date: string; space?: string } | { mode: 'avancement' } | { mode: 'parcours' };

const EVENT = 'cp:navigate';
let pending: NavTarget | null = null;

export function navigate(t: NavTarget) {
  pending = t;
  window.dispatchEvent(new CustomEvent<NavTarget>(EVENT, { detail: t }));
}

/** The waiting target of a module (once). */
export function takeTarget<M extends NavTarget['mode']>(mode: M): Extract<NavTarget, { mode: M }> | null {
  if (pending?.mode !== mode) return null;
  const t = pending as Extract<NavTarget, { mode: M }>;
  pending = null;
  return t;
}

/** Called for every navigation request (App: switch module; pages: take their target). */
export function useNavigation(fn: (t: NavTarget) => void) {
  useEffect(() => {
    const h = (e: Event) => fn((e as CustomEvent<NavTarget>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, [fn]);
}

/** The waiting target of a module, without taking it. */
export function peekTarget<M extends NavTarget['mode']>(mode: M): Extract<NavTarget, { mode: M }> | null {
  return pending?.mode === mode ? (pending as Extract<NavTarget, { mode: M }>) : null;
}
