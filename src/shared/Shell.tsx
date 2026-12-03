/**
 * Application shell pieces of the emerald design: floating left rail, command palette (Ctrl/Cmd+K), bell with count,
 * "Live" pill. Colours and glass come from src/theme.css; nothing here knows a colour.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { pendingConfirmations } from '../core';
import { getSchedule } from '../features/schedule/api';
import { BrandMark } from './Brand';
import { Icon } from './ui';

export interface NavItem {
  id: string;
  icon: string;
  label: string;
  group: 'main' | 'project' | 'admin';
}

/** Left rail: logo tile, grouped icons with active glow, then the photo tool and the account at the bottom. */
export function SideRail({
  items,
  current,
  onPick,
  bottom,
  badges = {},
}: {
  items: NavItem[];
  current: string;
  onPick: (id: string) => void;
  bottom?: React.ReactNode;
  badges?: Record<string, boolean>;
}) {
  const groups: NavItem['group'][] = ['main', 'project', 'admin'];
  return (
    <aside className="side-rail" aria-label="Navigation">
      <div className="mb-2 grid h-10 w-10 place-items-center overflow-hidden rounded-xl btn-glow" aria-hidden>
        <BrandMark className="h-7 w-7 rounded-md" />
      </div>
      {groups.map((g, gi) => {
        const list = items.filter((i) => i.group === g);
        if (!list.length) return null;
        return (
          <div key={g} className="flex flex-col items-center gap-1">
            {gi > 0 && <div className="rail-sep" />}
            {list.map((i) => (
              <button key={i.id} type="button" className="rail-btn" data-tip={i.label} aria-label={i.label} aria-current={current === i.id ? 'page' : undefined} onClick={() => onPick(i.id)}>
                <Icon name={i.icon} className="h-[18px] w-[18px]" />
                {badges[i.id] && <span className="dot" />}
              </button>
            ))}
          </div>
        );
      })}
      <div className="mt-auto flex flex-col items-center gap-1">{bottom}</div>
    </aside>
  );
}

/** Number of dates declared on site waiting for confirmation (planning), for the bell. Local server only; 0 when unreachable. */
export function usePendingConfirmations(enabled: boolean): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      try {
        const project = localStorage.getItem('ipa-schedule-project');
        if (!project) return;
        const s = await getSchedule(project);
        if (alive) setN(s.doc ? pendingConfirmations(s.doc).length : 0);
      } catch {
        if (alive) setN(0);
      }
    };
    void load();
    const t = window.setInterval(() => void load(), 60000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [enabled]);
  return n;
}

export function Bell({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button type="button" className="icon-btn" onClick={onClick} title={count ? `${count} date(s) à confirmer` : 'Aucune notification'} aria-label="Notifications">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
        <path d="M6 9a6 6 0 1112 0c0 5 2 6 2 6H4s2-1 2-6zM10 19a2 2 0 004 0" />
      </svg>
      {count > 0 && <span className="badge-count">{count > 99 ? '99+' : count}</span>}
    </button>
  );
}

export const LivePill = ({ className = '' }: { className?: string }) => <span className={`live-pill ${className}`}>Live</span>;

/** Breadcrumb "Section › Page › Sub". */
export function Breadcrumbs({ parts }: { parts: string[] }) {
  return (
    <nav aria-label="Fil d’Ariane" className="flex min-w-0 items-center gap-1.5 text-xs">
      {parts.map((p, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1.5">
          {i > 0 && <span className="text-slate-500">›</span>}
          <span className={`truncate ${i === parts.length - 1 ? 'font-semibold text-white' : 'text-slate-400'}`}>{p}</span>
        </span>
      ))}
    </nav>
  );
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-9 min-w-0 items-center gap-2 rounded-xl border border-navy-700 bg-navy-900/60 px-3 text-xs text-slate-400 hover:text-white md:w-60" aria-label="Rechercher">
      <Icon name="search" className="h-4 w-4 shrink-0" />
      <span className="hidden flex-1 truncate text-left md:inline">Rechercher une page…</span>
      <span className="kbd hidden md:inline">{IS_MAC ? '⌘K' : 'Ctrl K'}</span>
    </button>
  );
}

/** Command palette: jump to any page of the application with the keyboard. */
export function CommandPalette({ open, onClose, items, onPick }: { open: boolean; onClose: () => void; items: NavItem[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useMemo(() => items.filter((i) => i.label.toLowerCase().includes(q.trim().toLowerCase())), [items, q]);
  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      window.setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);
  if (!open) return null;
  const go = (i: NavItem | undefined) => {
    if (!i) return;
    onPick(i.id);
    onClose();
  };
  return (
    <div className="palette-backdrop" onMouseDown={onClose} role="dialog" aria-modal aria-label="Recherche">
      <div className="glass w-[min(520px,92vw)] self-start overflow-hidden border border-navy-700 bg-navy-900/90" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-navy-700 px-3 py-2.5">
          <Icon name="search" className="h-4 w-4 text-slate-400" />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.min(list.length - 1, s + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === 'Enter') go(list[sel]);
            }}
            placeholder="Aller à…"
            className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
          />
          <span className="kbd">Échap</span>
        </div>
        <ul className="max-h-72 overflow-auto p-1.5">
          {list.map((i, idx) => (
            <li key={i.id}>
              <button
                type="button"
                onMouseEnter={() => setSel(idx)}
                onClick={() => go(i)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${idx === sel ? 'bg-accent/15 text-white' : 'text-slate-300'}`}
              >
                <Icon name={i.icon} className="h-4 w-4 text-accent" />
                {i.label}
              </button>
            </li>
          ))}
          {!list.length && <li className="px-3 py-4 text-center text-xs text-slate-500">Aucun résultat</li>}
        </ul>
      </div>
    </div>
  );
}

/** Opens the palette with Ctrl/Cmd+K. */
export function useCommandKey(toggle: () => void) {
  const ref = useRef(toggle);
  ref.current = toggle;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        ref.current();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
}
