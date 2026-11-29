# Migration to Supabase and Cloudflare: status

Last update: 2026-11-29. The **local version stays the working system** until the cloud data is validated and the
switch is approved. No secret (password, secret key, token) is ever written in this file.

## Phases

| Phase | State |
|---|---|
| 1. Project audit | **Done** (2026-11-29) |
| 2. Supabase setup | **Done** (2026-11-29; region still to note) |
| 3. Backend integration | **Done** (2026-11-29) |
| 4. Data migration | Next, waiting for the owner's go-ahead |
| 5. Multi-user testing | Not started |
| 6. Cloudflare deployment | Not started |
| 7. Final validation | Not started |

## Next exact action

After the owner's go-ahead, Phase 4: review the test items in the cloud (remove them only with the owner's approval),
then write the repeatable import from a **frozen copy** of `data/annotator.db`, checked against the backup ZIP. Take a
fresh backup first: the local application is still in use.

## Phase 1: findings

- The data is in SQLite on the PC (`data/annotator.db`, 259 MB), not in IndexedDB. IndexedDB (database
  `industrial-photo-annotator`; stores `projects`, `blobs`, `kv`) is only the fallback without the server. Keep the
  browser data.
- Counts on 2026-11-29: `projects` 11 (48 photos), `kv` 49 (23 reports, 12 follow-up weeks, 3 parts lists),
  `blobs` 1,821 (256 MB; 200 MB without duplicates), `accounts` 3, `tank_links` 2, `audit_log` 13,
  `kv_history` 0. Integrity check ok, no missing photo original, no unused image.
- Reference backup: `Sauvegarde Controle Production 2026-11-29.zip` (Desktop, made before the migration work). Its
  1,821 images, 49 entries and 11 projects were identical to the database. It does **not** contain accounts, tank links
  or history.

## Phase 2: done

- Public and anonymous sign-up off; 13 tables with Row Level Security; private bucket `photos`; workspace, spaces
  `khalid` and `najib`, first administrator.
- Visitor check from this PC: 18 of 18 (`npm run check:cloud`). Role test `supabase/tests/role_rules.sql`: 57 cases,
  none failed (owner's report; run after migration 4).
- Open: note the project region.

## Phase 3: done

Cloud version: `npm run dev:cloud` (http://localhost:5175), `npm run build:cloud` → `dist-cloud/`. The local build
contains no cloud code.

| Part | Where | Verified |
|---|---|---|
| E-mail sign-in, roles, spaces | `src/cloud/session.ts`, `roles.ts` | Owner signed in |
| Reports, projects, settings, images | `src/cloud/store.ts`, `backend.ts` | Owner: report and photo saved and found again |
| Réservoirs, Pilotage | `src/core/figures.ts` (shared), `src/cloud/figures.ts` | Same figures as the server on a copy of the real data; owner opened both |
| History, restore, live updates | `src/cloud/history.ts`, `live.ts`, `src/core/history.ts` | Owner: restore works; both windows showed the change |
| Password change, ZIP download | `src/cloud/session.ts` | Owner: both work |
| User management | `supabase/functions/manage-users/index.ts`, `src/cloud/accounts.ts` | Function refuses calls without a valid sign-in; owner created, used, disabled and deleted a test user |

Differences from the local version:

- A person limited to one space sees only the tanks of that space's equipment list (the local server shows every
  list's tanks to them); the number of kept parts-list versions shows 0 to accounts without cost access.
- Report styles, templates and last-opened settings are personal.
- ZIP restore is hidden in the cloud until the data is imported and validated.
- The built-in browser pane blocks confirmation pop-ups: use a normal browser.

## Database migrations (all applied, reported by the owner)

| File (`supabase/migrations/`) | Content |
|---|---|
| `20261129000001_tables.sql` | 13 tables, Row Level Security on, no public access |
| `20261129000002_access_rules.sql` | Role rules (39 policies), profile creation, keeps one admin |
| `20261129000003_photo_storage.sql` | Private bucket `photos`, 4 rules, path `workspace/space/file` |
| `20261129000004_first_workspace.sql` | Workspace, spaces, first admin membership |
| `20261129000005_storage_support.sql` | `json` content, versions, kept versions, change history |
| `20261129000006_restore_and_live.sql` | Restore (administrator), live updates |

## Files

- Added: `src/cloud/`, `supabase/`, `src/core/figures.ts`, `src/core/history.ts`,
  `src/features/account/historyApi.ts`, `src/features/performance/api.ts`, `scripts/check-supabase.mjs`,
  `.env.example`, `tests/cloud-*.test.ts`, `tests/memory-backend.ts`. Local only, never committed: `.env.local`.
- Changed: `src/{App,main}.tsx`, `src/shared/{db,live,StorageTransfer}.ts(x)`, `src/features/account/` (auth, history,
  administration, backup), `src/features/{tanks/api.ts,performance/PerformancePage.tsx,reports/ReportsApp.tsx,
  spaces/UsersUI.tsx}`, `server/{tanks,performance,audit}.mjs` (logic moved to `src/core`, same output),
  `vite.config.ts`, `package.json`, `package-lock.json` (`@supabase/supabase-js`), `.gitignore`.

## Decisions

- Roles: administrator → admin; manager → viewer or editor with cost access; user → editor or viewer, optionally
  limited to a space.
- Cloudflare Tunnel setup paused; the Access application for `app.controlefab.org` is left as it is.
- To confirm in Phase 6: Cloudflare Workers static assets instead of Pages.

## Remaining and known issues

- Test items created in the cloud must be reviewed before the import.
- Free plan: 1 GB storage (data starts at about 200–256 MB and grows roughly 200–400 MB a month), 500 MB database,
  5 GB monthly traffic, pause after one week without activity.
- No automatic backup of the cloud data yet (to build before the switch).
- Passwords cannot be transferred: each person gets an account with an e-mail address and a new password.
- Photo projects have no version check: the last save wins.
- 423 local images are stored as `application/octet-stream` (417 JPEG, 6 PNG): the cloud storage detects the type.
- CSV import: listed as a feature, not found yet in the code.
