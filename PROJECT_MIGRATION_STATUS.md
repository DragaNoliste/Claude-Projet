# Migration to Supabase and Cloudflare: status

Last update: 2026-11-29. The **local version stays the working system** until the cloud data is validated and the
switch is approved. No secret (password, secret key, token) is ever written in this file.

## Phases

| Phase | State |
|---|---|
| 1. Project audit | **Done** (2026-11-29) |
| 2. Supabase setup | **Done** (2026-11-29; region still to note) |
| 3. Backend integration | **Done** (2026-11-29) |
| 4. Data migration | **Done** (2026-11-29; last import to repeat before the switch) |
| 5. Multi-user testing | **Done** (2026-11-29) |
| 6. Cloudflare deployment | **Done** (2026-12-01): https://app.controlefab.org |
| 7. Final validation | Next, waiting for the owner's go-ahead |

## Next exact action

After the owner's go-ahead, Phase 7: automatic backup of the cloud data, final import of the work entered locally
since the frozen copy, removal of the "essai" labels and a new deployment, full functional test, switch checklist.
Until the switch the local application stays the working system and the team does not enter work in the cloud.

## Phase 4: progress

- [x] Step 4.1: frozen copy `Sauvegardes/migration/2026-11-29_042909/` (`npm run migrate:freeze`; live database only
      read). Integrity ok; 11 projects, 49 entries, 1,821 images (256.3 MB; 1,446 distinct, 200.2 MB), 3 accounts,
      2 tank links, 13 history entries; reports khalid 20 (29/10 → 27/11), najib 3 (25/11 → 27/11); no missing image.
- [x] Step 4.2: cloud inventory reviewed; the owner approved removing report `khalid:2026-11-29`, the two empty
      photo projects and the 3 test image keys (list in `approved-removals.json` next to the frozen copy). History kept.
- [x] Import script written (`scripts/migration-core.mjs`, `migrate-to-cloud.mjs`; `npm run migrate:plan | apply |
      verify`). Never overwrites an item changed in the cloud, removes only approved items. 100 tests; rehearsal on the
      real frozen copy into a simulated cloud: validation without failure, second run writes nothing, 139 tanks.
      Expected upload: 1,446 distinct images, 200.2 MB.
- [x] Step 4.3: dry run against Supabase (2026-11-29, nothing written; report `dry-run.txt` next to the frozen copy):
      0 conflicts, 0 problems; create 23 reports, 11 projects, 20 documents, 1 cost settings, 3 personal settings,
      2 tank links, 1,821 images (1,446 files, 200.2 MB), 13 history entries; update 2 spaces and 1 personal setting
      that pointed to a test project; remove the approved test items. The disabled test user `TEST` still exists in the
      cloud (its personal setting is kept until the user is deleted).
- [x] Step 4.4: import done (2026-11-29, approved by the owner): 1,446 files uploaded, 1,821 image keys indexed;
      approved test items removed.
- [x] Step 4.5: validation (`validation.txt`): every local item identical in the cloud (2 spaces, 23 reports, 11
      projects, 20 documents, 1 cost settings, 4 personal settings, 2 tank links, 1,821 images); 1,446 stored files
      downloaded and checksums correct. Only extra cloud item: the personal setting of the disabled `TEST` user.
      Figures computed from the cloud equal the local server's on the frozen copy (139 tanks, 139 tank pages,
      performance). The frozen copy is unchanged.
- [x] Owner's visual check (2026-11-29, reported): the cloud data matches the local application
- [ ] Delete `.env.migration.local` (and the `migration` secret key, if one was created) when no further import is
      needed (2026-11-29: the owner chose to keep it for now); delete the `TEST` user
- [ ] Before switching: import again what was entered locally after the frozen copy (`migrate:freeze`, `plan`,
      `apply`, `verify`)
- [ ] Step 4.4: import
- [ ] Step 4.5: validation report

## Phase 5: progress

- [x] `npm run test:cloud` (2026-11-29, approved by the owner): **25 of 25 passed** against Supabase (report
      `Sauvegardes/phase5-report.txt`): sign-in, visibility by space, costs, forbidden writes, conflict and merge of
      two editors, photos, live updates, restore rights, user management, disabled account, password change, sign-out.
      Temporary accounts and data removed; real counts unchanged.
- [x] Read-only comparison after the tests: every imported item still identical (this run replaced `dry-run.txt`).
- [x] The 5 cloud members confirmed: the owner added the three new accounts

## Phase 6: progress

- [x] Production build prepared (2026-11-30): `npm run build:cloud` → `dist-cloud/` (with a `_headers` file added by
      `vite.config.ts`). Checked: no secret key and no e-mail or local address in the published files; sign-in screen
      renders from the built files without console errors. 99 tests pass; 2 skipped because the PAP W48 follow-up file
      they read is not found on this PC.
- [x] Step 6.1: published at https://controle-production.pages.dev (drag and drop, Direct Upload; nothing pushed to
      GitHub). 2026-11-30: all files served, sign-in screen renders without console errors in the built-in browser; the
      owner first saw only the background, then confirmed the sign-in screen shows.
- [x] Owner reset the forgotten administrator password (2026-11-30, reported) with `Mot-de-passe-cloud.bat`
      (`scripts/reset-cloud-password.mjs --page`: one-time page on this PC; needs the secret key file)
- [x] Owner signed in on the online address and saw all the data (2026-11-30, reported)
- [x] Step 6.2: https://app.controlefab.org active (checked 2026-12-01 from this PC: same page as `pages.dev`, files
      served, HTTP redirects to HTTPS, HSTS). No Cloudflare Access screen appears: the address is protected by the
      application's sign-in only (to confirm with the owner).
- [x] Step 6.3: Supabase Site URL set to `https://app.controlefab.org` (reported). Checked 2026-12-01: a visitor is
      refused on all tables and photos, the user function refuses calls without sign-in, no secret key in the online
      files.
- [x] Owner signed in at `app.controlefab.org` and saw the data (2026-12-01, reported)

## Tests

2026-12-01: 100 pass, 0 fail (four runs), 4 skipped because the week 48 follow-up files (PAP, PAT, SMP) they read are
not found on this PC (`CP_XLSM_DIR`).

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
