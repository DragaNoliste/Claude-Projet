/**
 * Dates and weeks — shared core (browser + server).
 * Pure functions, no browser API: also run by Node (`node --test`, server).
 */

export const toISO = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromISO = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (iso: string, n: number) => {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
};
export function mondayOf(iso: string) {
  const d = fromISO(iso);
  const wd = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - wd);
  return toISO(d);
}
export function isoWeek(iso: string) {
  const d = fromISO(iso);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y.getTime()) / 86400000 + 1) / 7);
}
/** ISO year and week of a date (the year can differ from the calendar year around 1 January). */
export function isoWeekOf(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear();
  const first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d.getTime() - first.getTime()) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return { year: y, week: w };
}
/** "2026-W48" → "Semaine 48 · 2026" */
export const weekLabel = (w: string) => `Semaine ${+w.split('-W')[1]} · ${w.split('-')[0]}`;
export const weekDays = (monday: string, n = 7) => Array.from({ length: n }, (_, i) => addDays(monday, i));
export const frShort = (iso: string) => fromISO(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit' }).replace('.', '');
export const frLong = (iso: string) => fromISO(iso).toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
export const frDate = (iso: string) => iso.split('-').reverse().join('/');
/** Sheet name used in Excel, e.g. 24-11-2026 */
export const sheetName = (iso: string) => iso.split('-').reverse().join('-');
