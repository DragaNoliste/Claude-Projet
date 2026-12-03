/** Light / dark theme. The choice is kept in this browser; the first visit follows the system setting. */
import { useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';
const KEY = 'ipa-theme';

export function currentTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* storage unavailable */
  }
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  window.dispatchEvent(new CustomEvent('ipa-theme', { detail: t }));
}

export function setTheme(t: Theme) {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* ignore */
  }
  applyTheme(t);
}

/** The current theme, updated when it changes (for the canvases that cannot use the CSS variables). */
export function useTheme(): Theme {
  const [t, setT] = useState<Theme>(() => (document.documentElement.dataset.theme as Theme) || currentTheme());
  useEffect(() => {
    const on = (e: Event) => setT((e as CustomEvent<Theme>).detail);
    window.addEventListener('ipa-theme', on);
    return () => window.removeEventListener('ipa-theme', on);
  }, []);
  return t;
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const t = useTheme();
  const light = t === 'light';
  return (
    <button
      type="button"
      onClick={() => setTheme(light ? 'dark' : 'light')}
      title={light ? 'Passer au thème sombre' : 'Passer au thème clair'}
      aria-label={light ? 'Thème sombre' : 'Thème clair'}
      aria-pressed={light}
      className={`theme-switch inline-flex h-9 w-9 items-center justify-center rounded-full border border-navy-600 bg-navy-900 text-slate-300 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${className}`}
    >
      {light ? (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      )}
    </button>
  );
}
