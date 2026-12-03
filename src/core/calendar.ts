/**
 * Working calendar (shared core): which days are worked, public holidays, working-day arithmetic.
 *
 * Working days are numbered in a "working-day ordinal" (0, 1, 2…) so that the schedule maths are plain integers.
 * A non-working date maps to the ordinal of the NEXT working day. Pure functions, no browser API.
 */
import { addDays, fromISO } from './dates.ts';

export interface WorkCalendar {
  /** worked weekdays, 0 = Sunday … 6 = Saturday. Default: Monday to Saturday. */
  workDays: number[];
  /** public holidays and other days off, YYYY-MM-DD */
  holidays: string[];
}

export const DEFAULT_CALENDAR: WorkCalendar = { workDays: [1, 2, 3, 4, 5, 6], holidays: [] };

const EPOCH = '2020-01-01';
const SPAN = 365 * 22; // calendar days covered: 2020 … 2041

interface Index {
  /** working dates, ascending */
  days: string[];
  ord: Map<string, number>;
}
const cache = new Map<string, Index>();

/** A usable calendar: at least one worked weekday, valid dates only. */
export function cleanCalendar(c: Partial<WorkCalendar> | null | undefined): WorkCalendar {
  const wd = [...new Set((c?.workDays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  const hol = [...new Set((c?.holidays ?? []).filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h)))].sort();
  return { workDays: wd.length ? wd : DEFAULT_CALENDAR.workDays, holidays: hol };
}

function indexOf(cal: WorkCalendar): Index {
  const key = `${cal.workDays.join('')}|${cal.holidays.join(',')}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const off = new Set(cal.holidays);
  const days: string[] = [];
  const ord = new Map<string, number>();
  let d = EPOCH;
  for (let i = 0; i < SPAN; i++) {
    const wd = fromISO(d).getDay();
    if (cal.workDays.includes(wd) && !off.has(d)) {
      ord.set(d, days.length);
      days.push(d);
    }
    d = addDays(d, 1);
  }
  const idx = { days, ord };
  if (cache.size > 20) cache.clear();
  cache.set(key, idx);
  return idx;
}

export const isWorkday = (cal: WorkCalendar, iso: string) => indexOf(cal).ord.has(iso);

/** Ordinal of a date; a day off counts as the next working day. Dates outside 2020-2041 are clamped. */
export function ordOf(cal: WorkCalendar, iso: string): number {
  const { days, ord } = indexOf(cal);
  const o = ord.get(iso);
  if (o !== undefined) return o;
  let lo = 0;
  let hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid] < iso) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, days.length - 1);
}

/** Date of a working-day ordinal (clamped to the covered span). */
export function dateOfOrd(cal: WorkCalendar, o: number): string {
  const { days } = indexOf(cal);
  return days[Math.max(0, Math.min(days.length - 1, o))];
}

/** Working days from a to b: positive when b is later. a and b themselves are both counted as "on the day". */
export const workdaysBetween = (cal: WorkCalendar, a: string, b: string) => ordOf(cal, b) - ordOf(cal, a);

/** The working date `n` working days after (or before, n < 0) the date. */
export const addWorkdays = (cal: WorkCalendar, iso: string, n: number) => dateOfOrd(cal, ordOf(cal, iso) + n);

/** The date itself when worked, else the next working day. */
export const nextWorkday = (cal: WorkCalendar, iso: string) => dateOfOrd(cal, ordOf(cal, iso));
