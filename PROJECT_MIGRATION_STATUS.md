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
| 7. Final validation | **Done** (2026-12-01); commit pending |

## Next exact action

Owner: the full functional test is done (6 of 6). Remaining: switch checklist (everyone online, local app no longer
used, a ZIP backup copy off this PC), then commit.

## Roadmap: interactive progress entry (local only, nothing applied to Supabase until deployment day)

Replaces the weekly Excel progress files. Stages: 1 calculation engine, 2 storage + initial load from W48,
3 entry screen + weekly close/compare/monthly, 4 Site role + receipt/installed/blockage + Bon de réception upload
(DB migration written, NOT applied), 5 daily-report link modes, 6 Excel export in the workbook layout.

- Stage 1 (2026-12-02): DONE. `src/core/partprogress.ts` (stage weights per project, figures per part/section/tank,
  set stage / section shortcut, add and edit part). 23 tests pass, including a golden test against the W48 workbook:
  1494 part lines match the workbook's own formula. 50 lines have a typed value over the formula; 12 of them disagree
  with their own stages (workbook errors, e.g. FSA SEAL TANK r32): the app computes from the stages. Full suite
  128 pass, 4 skipped, typecheck clean.
- Stage 2 (2026-12-02): DONE (code + tests only, nothing stored anywhere yet). `src/core/partstore.ts`: one document per
  tank (`partprogress:<project>:<tank>`) and one per project for the weights (`partweights:<project>`), saved with
  versions so two people on two tanks never collide, and on the same tank both changes are kept (retry on conflict).
  Uses the existing `documents` table: NO new table, nothing to apply to Supabase for this stage. Seeding never
  overwrites a tank that exists. `src/features/progress/partsimport.ts` reads the W48 workbook (read only):
  57 tanks, 2,682 part lines, 3,686 t; each tank's weight checked against its own subtotal in the file (all match
  except Sump Tank AK, off by 373 kg in the file itself). 22 remarks listed (14 parts with no weight, 3 unreadable
  quantities, 2 Excel errors). Tests: 38 pass (part-store, part-progress, W48 golden).
- Stage 3 (2026-12-02): DONE locally. Avancement now has a switch "Vue d'ensemble (fichiers Excel)" (unchanged) /
  "Saisie par pièce" (new, `src/features/progress/PartEntry.tsx`). Tabs: Saisie (tanks list, parts table, % per stage,
  "tout…" shortcut per section, add / edit part), Semaines (close a week, list, compare any two weeks), Mois (monthly
  total), Pondération (weights per project, total must be 100). Core: `src/core/partweeks.ts` (snapshot with the
  weights of the week, compare, monthly = last closed week of the month minus the last one before it; a week counts in
  the month of its Thursday). `versionedKv` in `shared/db.ts` gives the same versioned access on cloud / local server /
  browser storage. Tests 154 pass (4 skipped as before), typecheck and production build OK. Checked in the browser
  (browser-storage mode, 3 real W48 tanks, test data removed afterwards): cell entry, section shortcut, add part
  (validation), close two weeks, comparison, month, invalid weights refused. Then checked on the local server
  (SQLite mode, on an EMPTY scratch database, never the real one): file picker loads the real W48 file in the
  browser (57 tanks, 2,682 parts, 3,686.4 t, 22 remarks = same as the Node test) and saves it through the server;
  a cell edit survives a page reload; a save made on a stale version is answered with a conflict and overwrites
  nothing; weights and a closed week are stored with their frozen weights; a change made by another client shows up
  without reloading. data/annotator.db untouched. Nothing stored in Supabase; nothing committed.
- Stage 3 follow-up (2026-12-02, user feedback): every stage except welding is now done / not done (✓ toggle = 0 or
  100 %; `BINARY_STAGES` in `src/core/partprogress.ts`, change it there to alter which stages are partial). Welding
  keeps a % input (assumption: a big part can be half welded). Delivery is entered in kg like the Excel column
  "Total Weight delivered" (`setDeliveredKg`), with the % shown beside it. New "Notes" column (the Excel Notes column,
  41 remarks loaded from W48; `setNote`, `note` on each part). Section shortcut offers only 0 / 100 % for the toggle
  stages. Tests 158 (154 pass, 4 skipped), typecheck OK. Checked in the browser; test data and the temporary seed
  file removed.
- Stage 4 (2026-12-02): DONE locally (local server + browser mode), cloud side WRITTEN BUT NOT APPLIED.
  * Core `src/core/partsite.ts`: per part, "received" (approved by a named person with a date, needs at least one
    Bon de réception attached; one document can cover several parts), "installed" (only after received; a received
    part that is installed cannot be un-received first) and a blockage note (author + date; empty text clears it).
    Stored in separate documents so the site role never writes the parts: `partsite:<project>:<tank>`,
    `partreceipt:<project>:<id>` (document description), `receipt:<project>:<id>` (the PDF / Excel file, blob store,
    15 MB max). Same version-checked save as the rest: two people on site on the same tank both keep their changes.
  * New role "Chantier" (`site`): server (`server/api.mjs` allow-list, `events.mjs`, `auth.mjs`) lets it read
    partprogress / partweights / partsite / partreceipt, write only partsite / partreceipt and `receipt:` files;
    everything else (reports, costs, photos, tanks, history, accounts, bulk restore, blob list or delete) answers 403,
    and it only receives live events of those keys. A site account always has the modification right. Screen
    `SitePage.tsx`: no dashboard, project choice, table of the parts with progress, columns Reçu / Posé / Blocage,
    multi-select + "Valider la réception" dialog (pick or upload bons de réception), bon opens or downloads on click.
    The office sees the same table in Avancement → Saisie par pièce → Chantier. Admin page can create / switch the role.
  * Tests: 178 (174 pass, 4 skipped, 0 fail): `part-site` (rules and storage, 11), `site-role` (real server on a scratch
    DB: allowed calls, every other call refused, live events limited, 8), cloud role mapping. Typecheck and build OK.
    Checked in the browser on a scratch server and scratch DB (never data/annotator.db): login as a site account,
    reception with a real file picker (wrong type refused), installed, blockage, persistence after reload, office tab.
  * NOT DONE, for deployment day (nothing was sent to Supabase): `supabase/migrations/20261202000007_site_role.sql`
    (role + helpers tightened so a site member is not a general reader + policies on the parts documents + private
    "receipts" bucket) and the edge function `manage-users` accept the role, but the migration has never been run and
    is untested on a database; `src/cloud/store.ts` still sends every blob to the photos bucket (images only), so
    uploading a receipt in the cloud needs a small change there (route `receipt:` keys to the "receipts" bucket, skip
    the image sniffing) plus a case added to `supabase/tests/role_rules.sql`.
  * Assumptions to confirm: installing needs the reception first; reception needs a Bon attached; a site person can
    take back a reception (not once installed) but nobody can delete a Bon de réception.
- Stage 5 (2026-12-02): DONE locally. Link between the daily reports and the part progress, chosen PER PROJECT in
  Avancement → Saisie par pièce → Rapports: Manuel (default, reports never read) / Suggestion puis confirmation /
  Automatique. Core `src/core/partlink.ts` (document `partlink:<project>`), screen `ReportLink.tsx`.
  * A report line moves parts when it names parts (the pieces chosen on the line), a stage (its phase, else its text,
    same detection as before) and an avancement. Done / not done stages need the line at 100 % and the whole quantity;
    welding takes the line % scaled by the quantity worked; delivery is never moved by reports.
  * Safety rules: a change only RAISES a stage (never undoes manual work); only reports dated on or after a "since"
    date (default: the day the mode is chosen, editable) count; the tank is found by its client tag or code inside the
    equipment text (tags / codes of 4+ characters only) or by the tank chosen on the line; any doubt (unknown tank,
    two tanks, unknown repère, repère in several sections) = the line is listed as "non reconnue" with the reason,
    never guessed; applied or ignored suggestions are remembered (cap 4000) and never come back, even if a value is
    later lowered by hand.
  * Automatic = applied by the first office person who has the progress screen open (and when a report changes while
    it is open), not at the moment a report is saved. If nobody opens Avancement, nothing is applied until someone does.
  * Tests: 195 (191 pass, 4 skipped, 0 fail on two final runs; one earlier full run showed 3 failures that I could not
    reproduce in two reruns, cause not identified). New `part-link` (17). Checked in the browser on a scratch server and
    DB: default manual, suggestions from a report with 3 proposals and 2 unrecognised lines, apply 2, ignore 1, a report
    added elsewhere appears live, automatic mode applied 1 step and did not bring the ignored one back.
- Stage 6 (2026-12-02): DONE locally. Button "Exporter vers Excel" (Avancement → Saisie par pièce, top right, every
  office user) writes `Suivi_Avancement_<project>_<date>.xlsx` from what is stored at that moment
  (`src/features/progress/partsexport.ts`). Layout of the weekly workbook: a "Synthèse" sheet first (one line per tank,
  totals, weights), then one sheet per family of tanks with rows 1-4 titles + the project's stage weights in
  O4/Q4/S4/U4/V4/X4/Z4, row 5 family total, row 6 titles ("POS MARK N°" in E), then tank / section title rows and part
  rows in the same columns as the original (A tank … M kg, N/O … Z stage kg + shares, AA fabrication, AB/AC delivered
  kg and %, AD notes) with live formulas (sums, weighted shares, fabrication = Σ share × weight) that also carry
  their result; after the notes, 5 extra columns for the site data (received by / on / Bon(s) de réception, installed,
  blockage). The Excel IMPORT is unchanged; the export is read back by it without loss.
  * Not kept by the application, so left empty in the export: type, material, dimensions (columns G to K). A tank with
    no client tag gets its name as tag (needed so the importer can recognise part rows).
  * The original W48 workbook (macros, dashboards, other sheets) is never modified: the export is a new file.
  * Tests: 202 (198 pass, 4 skipped, 0 fail). New `part-export` (7): layout and formulas, summary, site columns,
    round trip through the importer, and the REAL W48 file → import → export → import (same tanks, parts, kg,
    fabrication and delivered, no remark). Checked in the browser on a scratch server: file generated with the right
    name and type. Not opened in Excel itself (no Excel here): formulas are checked by reading them back.
- Stage 7 (2026-12-02): DONE locally (first part of the second change batch: A = part identity and entry screen).
  * Each part now has Tag N°, Shop drawing N°, Type and Material (optional fields of `PartLine`). Imported from columns
    B, C, G, H of the W48 file, written back by the export, editable in the add/edit form, shown in the entry table.
    A tag that only repeats the tank name is not stored; the table then shows the tank tag.
  * Button "Compléter depuis le fichier W48" (top of a tank): re-reads a follow-up file and fills ONLY empty tag /
    drawing / type / material of parts that match (same tank, section, mark). Progress is never touched
    (`completeIdentity`, tested).
  * EVERY operation is now a check box, welding included (`BINARY_STAGES`); fabrication = Σ stage × project weight.
    Old partial values (e.g. welding 60 %) are kept, shown as a partial tick, one click completes. Consequence: the
    report link no longer suggests a welding line below 100 % (tests adjusted).
  * "Livré" is a check box; the delivered weight column shows the part's weight when ticked.
  * Total % under every operation column (tank total row); each section row shows its fabrication % and assembly %.
  * Overview cards at the top of a tank: whole tank + one per section present (Shell, Bottom, Roof, Accessories,
    Baffle…), each with fabrication %, received at site %, installed % and global progress. Assumption: global
    progress = mean of fabrication, received at site and installed (kg-weighted). To confirm with the owner.
  * Tests: 205 (201 pass, 4 skipped, 0 fail) + a new export round trip for the four fields. Checked in the browser on
    a scratch server (cards, columns, totals, delivery tick showing 800 kg).
- Stage 8 (2026-12-02): DONE locally. Creating, editing and deleting a part (and loading / completing parts from a
  file) is kept for the administrator and the accounts he authorises; ticking progress, notes, delivery and the site
  columns stay open to every account that may edit.
  * New per-account right "Gérer les pièces" (Administration → column + switch; also in the "new account" form). The
    administrator always has it; it only counts together with the editing right; the site role never has it.
    SQLite: additive column `accounts.can_parts` (added at start-up if missing, default 0 = nobody but the admin).
    An older client that does not send the field changes nothing.
  * Enforced BY THE SERVER, not only the screen (`server/api.mjs`): a write on `partprogress:` keys is refused (403,
    explicit message) when it is "structural": tank created/deleted, part added/removed, or its repère, designation,
    section, quantity, weight, tag, drawing, type or material edited (`structureChange` in `src/core/partstore.ts`,
    pure, shared). Also checked on the bulk restore route. Anything unreadable counts as structural.
  * New "Supprimer" (trash) button per part with a confirmation window; the change is traced by the existing history
    (who, when) and the previous version of the tank stays restorable. Buttons Ajouter / Modifier / Supprimer /
    Compléter depuis W48 / Charger depuis un fichier are hidden for the others, with a one-line explanation.
  * Tests: 214 (210 pass, 4 skipped, 0 fail). New `part-permissions` (8): the pure rule and the real server
    (editor can tick but not add/edit/delete/create/bulk-restore; authorised account can; switching it off closes it).
    Checked in the browser on a scratch server as editor (no part buttons, ticks enabled) and as admin (delete flow).
  * CLOUD (deployment day): in the cloud version the right is "administrator only" (switch replaced by a label). To
    give it to other accounts there, add a `can_parts` flag to the cloud profile and a database-side rule that refuses
    the same structural changes (RLS / trigger on `documents` for `partprogress:` keys). Not written yet; to be
    done with the other deployment items.
- Stage 9 (2026-12-02): DONE locally. Chantier documents and the installation date.
  * Every document has a REQUIRED type: MRR, Packing list or Bon de réception (`ReceiptDoc.kind`; older documents
    without a type count as "Bon de réception"). A reception is approved by at least one valid document of any of the
    three kinds; the upload window asks for the type first.
  * Documents can be REPLACED or REMOVED (Chantier tab → "Documents de réception", every account that may edit the
    site data: site staff and office), with a mandatory reason. Nothing is deleted: the old record gets
    `removed {by, at, why, replacedBy}` and its file stays in the storage; a collapsible "Historique" lists them. A
    replacement swaps the document on every part that used it (reception and installation kept) and chains
    `replaces` / `replacedBy`. A removed document can no longer approve a reception.
  * "A part stays received only if one valid document remains": removing the last valid document withdraws the
    reception; REFUSED (nothing changed, in any tank) if that part is already installed: undo the installation first
    or replace the document (`retireReceipt` / `detachReceipt`, all tanks checked before anything is written).
  * Date of installation is editable (date field next to the ✓ in the Posé column): not in the future, not before
    the reception date; each correction is kept in `installed.changes` (who, when, from → to); the installer stays.
    A change inside the same day is not recorded as a correction. Bug found and fixed in the browser check: the
    chosen date was read after React had reset the field.
  * The Excel export names documents as "<type> : <file>" and uses the corrected installation date.
  * Server: no change needed. The site role already may write `partreceipt:` / `partsite:` and read / write the
    `receipt:` files; removal is a marker, so no blob DELETE is needed. Cloud: same keys, nothing new to apply.
  * Tests: 224 (220 pass, 4 skipped, 0 fail). New / changed in `part-site`: document type, removed document cannot
    approve, date corrections and refusals, remove / replace (reason, several documents, last document, installed part,
    several tanks atomic, history chain). Checked in the browser on a scratch server: types shown, empty reason
    refused, removal withdrew one reception and filled the history, date corrected and traced.
- Stage 10 (2026-12-02): DONE locally. Weeks and months redesigned for managers (cards + charts, no chart library).
  * New `PartCharts.tsx` (KpiCard, ChartCard, TrendChart, GainChart, ShareBars; hand-written SVG with text alternatives;
    the tables stay next to the charts, so nothing depends on colour alone).
  * Core helpers in `partweeks.ts`: `weeklySeries`, `stageRows`, `paceForecast` (average of the last 3 months with
    progress; "indicative, not a commitment").
  * Semaines: KPI cards (fabrication with change vs previous week, delivered, project weight, weeks closed), trend
    chart, weekly gain chart, share per operation, tanks that moved most, warning when the stage weights changed.
    Mois: KPI cards (fabrication at month end, delivered, average pace, estimated end of fabrication), gain per month,
    end-of-month situation, slower/faster comment. Checked in the browser with 5 seeded closed weeks over 3 months.
- Stage 11 (2026-12-02): DONE locally. Traceability and standard wording (ISO 9001 / EN 1090), as chosen: traceability +
  wording, no extra EN 1090 data fields.
  * Every part line carries its last change (`upd {by, at}`) set by check boxes, section "tout…", notes, add and edit;
    unchanged lines are never stamped; `upd` is not a structural change (editors are not blocked). New column "Modifié
    par · le" in the entry table.
  * Legend "Référentiels de management" under the entry table and a line on Pondération: EN 1090-2 (§6/§8
    preparation and assembly, §7 welding, §10 painting, §12 NDT), EN ISO 3834, EN ISO 17635, EN ISO 12944, EN 10204 3.1,
    ISO 9001 §8.5.2.
  * Excel export: last modification column (AJ), "Établi par", traceability note and referentials on the Synthèse sheet,
    corrected installation dates noted; the importer ignores the extra column (round trip tested).
  * Server and cloud: nothing new to apply (the stamp is inside the part document).
  * Tests: 231 (227 pass, 4 skipped, 0 fail).
- Not committed: Stages 7 to 11 are local changes only (nothing pushed; the repository is public).
- Roadmap status: Stages 1 to 11 done locally. Stages 1-6 committed locally; Stages 7-11 not committed. Nothing in Supabase. Deployment-day list: apply the
  site-role migration and the store change for receipts (Stage 4), back up first, explicit approval, then load the
  parts into the cloud (seed does not overwrite existing tanks).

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

## Phase 7: progress

- [x] Cloud backup tools written (`scripts/backup-core.mjs`, `cloud-backup.mjs`): `npm run backup:cloud | backup:check
      | backup:restore`; `Sauvegarde-cloud.bat` (now), `Installer-sauvegarde-cloud.bat` (daily 12:30 on this PC),
      `Retirer-sauvegarde-cloud.bat`. Copies in `Sauvegardes\cloud` (14 latest and one per month for 6 months; images
      stored once; only new images are downloaded). Restore only puts back missing items; accounts and passwords are not
      restored (the list of accounts is recorded). Tested with a simulated cloud (108 tests: 104 pass, 4 skipped).
- [x] First real backup (2026-12-01, approved by the owner): `2026-12-01_143227`, 197 MB; 24 reports, 11 projects,
      20 documents, 1,485 images; check: complete and readable; restore dry run: nothing missing. The first try stopped
      on "Too many connections issued to the database" (free plan): requests are now retried (109 tests).
- [x] The owner confirmed (2026-12-01) that the cloud report `khalid:2026-11-30` (16 lines, 18 photos) is **real
      work**. No local report or image changed since the frozen copy, so no further import is needed. **From now on the
      cloud holds the newest data**: work should be entered there only, and nothing in the cloud may be overwritten
      from the local database.
- Known issue: the application itself does not yet retry an image download refused by a busy server
- [x] Daily task installed by the owner (2026-12-01); checked: runs daily 12:30, catches up if missed, a test run
      ended with result 0
- [x] New version prepared: "essai" labels removed, the application opens directly after sign-in (the access summary
      page is gone), an image download refused by a busy server is retried. 109 tests (105 pass, 4 skipped), sign-in
      screen of the build displayed. The signed-in opening is not yet tested.
- [x] Owner deployed `dist-cloud` and confirmed it works (2026-12-01)
- [x] Dedicated secret key `backup` saved in `.env.backup.local` (`Enregistrer-cle-sauvegarde.bat`); backup
      `2026-12-01_161138` taken with that key only, complete and readable
- [x] `.env.migration.local` deleted (approved by the owner, 2026-12-01); scheduled backup and restore dry run work
      with the backup key. `npm run migrate:*` and `test:cloud` would need that file again. The `default` secret key
      must never be deleted (used by `manage-users`).
- [ ] Owner may delete a separate old migration key in Supabase
- [ ] Full functional test online, by the owner (test report dated 2000-01-03, deleted at the end):
  - [x] 1. Daily report: create, activity, photo, save, reload, Excel of the day (reported passed)
  - [x] 2. Week, month, hours, weight and settings views; weekly Excel; Excel report import preview (reported passed)
  - [x] 3. Photo annotation: open a project, preview, ZIP export; delete the test report (reported passed)
  - [x] 4. Avancement (follow-up files), Réservoirs, Pilotage (reported passed)
  - [x] 5. Historique, administration, password, ZIP backup download (reported passed; a ZIP copy off this PC not yet
        confirmed)
  - [x] 6. A colleague signs in on another device (viewer or editor rights, live update) (reported passed)
  - [x] 2000 test reports deleted and a ZIP backup copy kept off this PC (reported, 2026-12-01)
- [x] Switch checklist (2026-12-01): everyone online (reported); backup copy off this PC (reported); local app retired:
      not running, its Windows startup file moved (not deleted) to `Sauvegardes\ancienne-application-locale`, local
      database `data/annotator.db` kept untouched as a read-only archive (last changed 2026-11-29)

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
