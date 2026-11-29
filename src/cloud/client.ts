/**
 * The connection to Supabase. Only loaded by the cloud build (`npm run dev:cloud` / `build:cloud`).
 * Only the project address and the PUBLISHABLE key are used here: both are visible in the browser by design.
 */
import { createClient } from '@supabase/supabase-js';

const url = String(import.meta.env.VITE_SUPABASE_URL ?? '')
  .trim()
  .replace(/\/(rest\/v1)?\/?$/, '');
const key = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();

/** A secret key must never reach the browser: refuse to start with anything but the publishable key. */
export const configError = !url || !key ? 'Adresse ou clé du projet absente (.env.local).' : !key.startsWith('sb_publishable_') ? 'La clé doit être la clé « publishable » (sb_publishable_…).' : '';

export const supabase = configError ? null : createClient(url, key);
