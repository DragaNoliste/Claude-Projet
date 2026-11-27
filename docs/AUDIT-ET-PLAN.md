# Controle Production — Audit, dependency map and integration plan

Version audited: **2.6.0** (26/11/2026). Live data at the time of the audit:
- 21 daily reports: KHALID 19, NAJIB 2.
- 12 weekly follow-up snapshots: PAP / PAT / SMP, weeks S45–S48.
- 3 parts lists (nomenclatures): PAP 2,236 repères, PAT 108, SMP 660.
- 11 photo projects.
- 1,701 stored images (240 MB).
- 3 login accounts.

This document is phase 0 (audit) and phase 1 (function mapping) of the master prompt. **No code was changed
for it.** Sections 6 and 7 list the decisions that need your approval before any structural change.

---

## 1. Existing features inventory

The application has 4 modules, plus a set of shared services. Code is in `src/features/<module>`, and
the server is in `server/`.

### 1.1 Accounts and access (`features/account`, `server/auth.mjs`)

| Feature | Purpose | Input → Output | Storage | Depends on it |
|---|---|---|---|---|
| Login / logout | Identify each user | user + password → session cookie (30 days) | `accounts`, `sessions` tables | everything (every API call needs a session) |
| First admin setup | Create the admin from the server PC only | name, password → admin account | `accounts` | — |
| Administration page | Create accounts and set their role, edit right, space and active flag | form → account | `accounts` | Rapports (space), every write (edit right) |
| Password change / reset | Users change their own password; `npm run reset-password` on the server | — | `accounts` | — |
| Roles and rights | Roles are admin / manager / user, plus a "can edit" flag. The server enforces them: a user without edit rights is read-only, and a "user" is limited to their own space | session → allowed / denied | — | every module |
| Backup / restore (admin) | Export or restore all data as a file | the whole database → .zip | all tables | — |

### 1.2 Data spaces and equipment lists (`features/spaces`)

| Feature | Purpose | Input → Output | Storage | Depends on it |
|---|---|---|---|---|
| Spaces (KHALID, NAJIB…) | Separate work areas, each with its own reports, photo projects and equipment list | — | kv `users` | Rapports, Photos |
| Equipment list import | List of tanks: "No. \| Tank Name \| Client Tag", e.g. `5555-TB01 \| SUMP TANK \| M76AAR15` | Excel → groups of equipment | kv `users` (inside each space) | Rapports (Équipement dropdown), Photos (Projet dropdown) |

### 1.3 Rapports — daily reports (`features/reports`), the main data-entry module

| Feature | Purpose | Input → Output | Storage | Calculations | Depends on it |
|---|---|---|---|---|---|
| Daily report | Daily site report: header, activities, waiting items, staffing, problems, HSE, photos | form → one report per space per day | kv `report:<space>:<date>` (a whole JSON document) | — | everything below |
| Activity lines | Project, equipment, activity, phase, trades (one entry per person), Qté, progress %, state, observations, repères | line | inside the report | `statusOf` (TERMINÉ, EN COURS…) | Semaine, Excel export, Poids travaillé, effectif |
| Waiting items | Items on hold: carried into each new report with the day count increased; ▶ Démarrer turns them into an activity; "Bloqué" sends an activity to waiting | — | inside the report | `carryWaiting`, `startWaiting`, `blockActivity` | the next day's report |
| Trades | "18 SOUDEUR + 2 AIDE-SOUDEUR" | grouped by trade | `moList` | `moGroups`, `moText` | effectif |
| Staffing (effectif) | People per trade per project, morning / afternoon | computed from the trades, or typed | `effectif` | `computeAutoEffectif`, `hoursOf`, `cumulHours` | Effectif & heures, Excel |
| Repères from the parts list | Choose the tank's parts with a quantity, or type one by hand (noted in Observations) | parts list → `pieces[]` with kg | inside the line | `withQty`, `lineKg`, `withFreeNote` | Poids travaillé |
| Poids travaillé | Tonnes worked per day / week = weight of the repères × progress gained that day | reports → tonnes | none (computed) | `workedOn`, `workedAll` | — |
| Semaine view | Week KPIs, activities per day by status, summary per equipment, activity list with its trend over the week | reports → views | none | `statusOf` | — |
| Effectif & heures | Hours per trade and project, cumulative hours | reports + settings → hours | none | `hoursOf`, `metierHours`, `cumulHours` | Excel |
| Report photos | Photos attached to an activity line, annotated with project / designation / repère / task | image → stored photo | blobs `rp:<id>`, the report's `photos[]` | rendering | Excel export, waiting items (shared photos) |
| Excel export (day / week) | The site's Excel template, 4K photos, waiting items marked in orange | reports → .xlsx | none | — | sent to the client |
| Excel import | Load past daily reports into the app | .xlsx → reports | kv `report:` | `readDailyWorkbook` | history |
| Report settings | Projects, staffing columns (hours, time slots, starting cumulative hours), trades, phases, logo | — | kv `reportSettings:<space>` | — | every report view |

### 1.4 Avancement — weekly fabrication progress (`features/progress`)

| Feature | Purpose | Input → Output | Storage | Calculations | Depends on it |
|---|---|---|---|---|---|
| Follow-up file import | Reads `Suivi d'avancement …W48.xlsm` (PAP / PAT / SMP) | .xlsm → one snapshot per project per week | kv `progress:<P>:<week>` | formula engine (`engine.ts` / `reader.ts`): the SUMIFS of SUPERVISOR are recalculated from the part lines; WELDING sheets; checks | Avancement page |
| Parts lists | Repères, designation, quantity, kg for each tank | .xlsm → parts list | kv `nomenclature:<P>` (replaced on each import) | — | Rapports › Repères, Poids travaillé |
| Avancement page | KPIs, weekly curve, flow per stage, weight per status, heat map, tank detail, Excel analysis | snapshots → views | none | `weightedStage`, `computeStatus` | — |

### 1.5 Photos — annotated photos (`features/photos`), a side tool

| Feature | Purpose | Storage |
|---|---|---|
| Photo projects | A series of photos for one piece of equipment, each with repère / task / observations; history of projects | `projects` table, blobs |
| Style and annotation templates | How the label is drawn on the photo | kv `defaultStyle`, `templates` |
| Task library | Reusable task texts | kv `taskLibrary` |
| Export | Annotated photos at full resolution, as files or a ZIP | none |

### 1.6 Shared services
- `shared/db.ts`: API client, read-only mode, session expiry.
- `server/api.mjs`: generic routes `projects`, `kv`, `blobs`, plus `auth` and `accounts`.
- PM2 (automatic restart).
- `Lancer.bat`.

### 1.7 What does **not** exist today

The master prompt names these, but they are not in the app:
- **Planning:** only "Planned start" from the Excel SUPERVISOR sheet.
- **Costs and budgets.**
- **Man-hours per employee or team:** hours exist only per trade × project, computed from the staffing.
- **Employees and teams.**
- **Delivery records:** only the "delivered %" read from Excel.
- **Documents:** plans, certificates.
- **3D viewer.**
- **AI assistant.**
- **QR codes.**
- **PDF export.**
- **Notifications.**
- **Validation workflow.**
- **Audit log.**
- **Real-time sync between users.**
- **Automated tests.**

All of these are **new features**. Following your rule, they come after the integration work.

---

## 2. Module dependency map (how information flows today)

```mermaid
flowchart LR
  subgraph Sources["Sources (entered or imported)"]
    XL["Weekly .xlsm<br/>SUPERVISOR · SYNTHESE_DATA · tank sheets · WELDING"]
    EQ["Equipment list<br/>(per space)"]
    RJ["Daily report<br/>(per space, per day)"]
    PH["Photos (report lines / photo projects)"]
    AC["Accounts / spaces"]
  end
  XL -->|reader.ts| SNAP["progress:P:week<br/>(tank progress by stage)"]
  XL -->|nomenclature.ts| NOM["nomenclature:P<br/>(parts, qty, kg)"]
  EQ --> RJ
  NOM -->|Repères + kg| RJ
  RJ -->|trades| EFF["Effectif → hours"]
  RJ -->|repères × progress| PT["Poids travaillé"]
  RJ --> SEM["Semaine view / KPIs"]
  RJ --> XLS["Excel export day / week"]
  PH --> RJ
  RJ -->|waiting items + photos| RJN["Next report"]
  SNAP --> AV["Avancement page"]
  AC -.rights.-> RJ & AV & PH
```

**Missing connections found:**

1. **There are two separate sources of truth for progress.**
   - The daily report gives a progress % per activity line, typed by hand.
   - The weekly Excel file gives the % per tank and per stage.
   - They are never compared. A tank can be "EN COURS 40 %" in the daily report and "Assemblage 78 %" in the Excel file.
2. **Equipment is matched as free text.** A report line stores "5555-TB01 | SUMP TANK | M76AAR15". The link to the parts-list tank and the Avancement tank is rebuilt each time from that text, by code, then name, then drawing number (`findTank`). There is no shared tank identifier.
3. **Parts have no identifier.** A repère chosen on a line is a copy (rep, designation, kg). If the parts list is re-imported with changes, nothing links the old line to the new part. That protects history, but nothing can be traced.
4. **Each parts-list import replaces the previous one** (`nomenclature:<P>`). There is no version history.
5. **Spaces are separate.** KHALID's and NAJIB's reports are never combined, so no view gives the total for a tank across all supervisors.
6. **Photo projects (Photos) and report photos are separate.** Both have equipment and repère, but no link between them.
7. **Hours are not linked to tanks.** They exist per trade × project (SMP / PAP / PAT), never per tank or per repère. Productivity (t per hour) therefore can't be calculated today.
8. **Saving has no conflict check.** A report is saved as a whole document, and the last save wins. If two people edit the same space on the same day, one person's changes are lost without warning.
9. **Other users' screens don't refresh.** Another user only sees a change after reloading the page.
10. **Calculations live in the browser** (`logic.ts`, `parse.ts`). The server stores JSON documents and can't check or recalculate anything.

---

## 3. Database relationship map

### 3.1 Today

```mermaid
erDiagram
  accounts ||--o{ sessions : "account_id"
  accounts }o--o| SPACE : "profile (text)"
  SPACE ||--o{ REPORT : "kv report:space:date"
  SPACE ||--|| SETTINGS : "kv reportSettings:space"
  SPACE ||--o{ projects : "ownerId (inside JSON)"
  REPORT ||--o{ ACTIVITY : "JSON array"
  REPORT ||--o{ RPHOTO : "JSON array"
  RPHOTO }o--|| blobs : "rp:id"
  ACTIVITY }o..o| TANK_NOM : "text match (findTank)"
  ACTIVITY ||--o{ PIECE : "JSON array (copy of the part)"
  PROJECT_NOM ||--o{ TANK_NOM : "kv nomenclature:P"
  TANK_NOM ||--o{ PART : ""
  PROGRESS ||--o{ TANK_PROG : "kv progress:P:week"
  TANK_PROG }o..o| TANK_NOM : "same code (not linked)"
```

The real tables are `accounts`, `sessions`, `projects`, `kv` and `blobs`. Everything else is JSON inside
`kv`. Dotted lines are links made from matching text, not real keys.

### 3.2 Proposed (additive: the current tables and documents stay as they are)

```mermaid
erDiagram
  tanks ||--o{ components : "tank_id"
  tanks ||--o{ tank_progress : "tank_id + week"
  tanks }o--o{ equipment_alias : "the texts that designate it"
  components ||--o{ component_versions : "nomenclature history"
  REPORT ||--o{ production_lines : "index, rebuilt on each save"
  production_lines }o--o| tanks : "tank_id"
  production_lines }o--o{ components : "component_id + qty"
  production_lines ||--o{ line_hours : "hours from the trades"
  audit_log }o--|| accounts : "who, when, before / after"
  REPORT ||--|| report_status : "draft / submitted / validated / locked + revision"
```

- **`tanks`:** one row per real tank, keyed by `PROJECT|CODE|drawing`. Examples: `PAP|TB01|M76AAR15`, and the two TG01 tanks stay distinct thanks to their drawing numbers. Built from what already exists: equipment lists + parts lists + snapshots.
- **`components`:** a stable id for each part, `tank_id|repère|designation|n`. Re-importing a parts list adds a **version** instead of overwriting, so the parts already chosen on report lines keep their values.
- **`production_lines`:** a **read-only index** of the report lines. It is rebuilt by the server each time a report is saved. The report document stays the single source; the index only makes cross-space totals and consistent figures possible, so it is not a second copy of the data.
- **`audit_log` and `report_status`:** see section 5, phase 3.

---

## 4. Existing functions that can be connected

| # | Connection | Uses what already exists | Result |
|---|---|---|---|
| C1 | **One tank identifier** shared by Rapports, Repères, Poids travaillé, Avancement and Photos | `findTank`, equipment lists, snapshot codes | From any tank: its report lines, repères, weight worked, weekly progress, photos |
| C2 | **Daily vs weekly progress** | `workedOn` (daily) + `progress:` snapshots (weekly) | Per tank and week: the tonnes entered in the daily reports vs the tonnes the Excel file gained. Gaps are flagged (missed entries, or Excel not updated) |
| C3 | **All spaces together** (manager / admin view) | reports from KHALID + NAJIB | Totals per tank across all supervisors, without merging the spaces |
| C4 | **Hours per tank** | trades on each line × the project's time slots | Hours per tank and per stage, then **productivity in t/h**: weight worked ÷ hours on the same lines. Same units only |
| C5 | **Photos from both modules for each tank** | report photos + photo projects (equipment code) | One gallery per tank |
| C6 | **Tank page** (new page assembled from existing parts) | C1–C5 + the tank detail modal | The page the master prompt asks for in §8: production, hours, photos, weekly progress, parts, reports |
| C7 | **Parts list history** | nomenclature import | Versions with dates; parts already chosen stay traceable |
| C8 | **Planned start → delay** | `plannedStart` (SUPERVISOR) + first report line of the tank | Real start vs planned start |

---

## 5. Safe implementation plan

Rule followed: **preserve → connect → improve → add.** Each phase is tested on a copy of the database first.
A backup is taken before each phase goes live, and nothing existing is removed.

### Phase 1 — Shared calculation core (no visible change)
- Move the pure calculations from `logic.ts` and `parse.ts` into `src/core/`, used **by both the browser and the server**:
  - status;
  - hours;
  - staffing;
  - weight worked;
  - weighted stage.
  
  Node 26 runs TypeScript directly, so no new tool is needed.
- Add tests with `node:test`, which is built in, so no new dependency. They run on copies of the real data:
  - every existing calculation must give **exactly the same figures as today**;
  - the Excel reader is tested on the 12 real files.
- **Tests:** Test F (report figures = core figures). The rest are non-regression tests.

### Phase 2 — Integration
- C1, the `tanks` table: built from the existing data, with a review screen for the admin to confirm uncertain matches. Report lines get an optional `tankId` added. The existing text field stays.
- C2–C5 and C7, then C6: the **Tank page**.
- The server publishes **`/api/metrics`**: tank progress, tonnes, hours, productivity. Every page reads from it, so each KPI is calculated in one place.
- **Tests:** A (a production line → tank → project → dashboards), E (a parts-list change keeps the history).

### Phase 3 — Reliability and multiple users
- **Conflict-safe saving:** every save sends the version it read. If someone else saved in between, the server answers "modified by X at 14:32" and the change is merged or shown, never lost.
- **Live refresh:** the server tells open screens that something changed (Server-Sent Events, built into Node, no Socket.IO needed). Events: `REPORT_SAVED`, `PROGRESS_IMPORTED`, `NOMENCLATURE_IMPORTED`. They refresh the KPIs and the Tank page.
- **Audit log:** who changed what, when, and the value before.
- **Report workflow:** Draft → Submitted → Validated (manager) → Locked. A correction to a validated report creates a numbered **revision**, and the original is kept.
- **Automatic nightly backup** of the database, keeping 14 days.
- **Tests:** D (two users, same report), B (hours → weekly report).

### Phase 4 onwards — new features

Each is added only after you approve it:
- **Planning:** planned dates per tank and stage, a forecast from the pace of the last weeks.
- **Costs:** rates per trade, then hours × rate, cost per kg.
- **Deliveries:** delivery records instead of a % typed in Excel.
- **PDF export.**
- **Notifications.**
- **QR code per part.**
- **AI assistant:** see question Q3.
- **3D viewer:** needs 3D models of the tanks. Which files exist?

---

## 6. What will be modified, and what is preserved

**Preserved unchanged:**
- every page and workflow;
- the kv documents (`report:`, `reportSettings:`, `progress:`, `nomenclature:`) and their format;
- the Excel import and export;
- photo storage;
- accounts and rights;
- the access address and PM2.

**Modified (no behaviour change, verified by tests):** `logic.ts` and `parse.ts` keep their exports but call `src/core/`.

**Additions:** new tables (`tanks`, `components`, `production_lines`, `audit_log`, `report_status`) and routes.
No existing table is altered or dropped.

**Nothing removed.**

---

## 7. Decisions that need your approval

- **Q1 — Source of truth for tank progress.** Today the weekly Excel file is the reference per tank and stage; the daily reports describe the work done. Proposal: keep the **Excel file as the reference** for progress, and use the daily reports for weight worked, hours and productivity. The app then **compares the two** (C2) and doesn't replace either. Alternative: the daily entries become the reference, and the Excel file only serves as a check (a much bigger change in how the workshop works).
- **Q2 — Combined view of the spaces.** Can a manager see the totals of KHALID + NAJIB per tank? Proposal: yes, read-only. Each supervisor keeps their own space.
- **Q3 — AI assistant.** An AI model runs online, so the analysed data (progress, tank names, hours) would leave your network. Today the app promises "100 % local". Options:
  - no AI, using rules-based alerts instead (delays, low productivity, gaps);
  - AI with your agreement, on figures only, without names;
  - decide later.
- **Q4 — Report validation.** Who validates: the manager, or you as admin? Should validation lock the report?
- **Q5 — Hours.** Today hours come from the staffing (trades × time slots), with no employee names. Is that enough? Or do you want named employees and teams (a new list to maintain)?
- **Q6 — 3D viewer.** Do 3D files exist for the tanks (IFC, STEP, OBJ…)? Without them, this feature can't be built on real geometry.

### Answers (26/11/2026)

| # | Decision | Effect on the plan |
|---|---|---|
| Q1 | **The Excel file stays the reference, and the daily reports are compared to it** | C2 becomes a gap check: tonnes entered in the reports vs tonnes gained in the Excel file, per tank and week. Neither source overwrites the other. |
| Q2 | **Managers see KHALID + NAJIB combined per tank, read-only** | C3 in phase 2, for managers and the admin only. Entry stays per space. |
| Q3 | **Rule-based alerts only, no AI** | No online service, so the app stays 100 % local. Phase 6 becomes local alerts: delay vs planned start, low productivity, gap between daily reports and Excel, stalled tank, inconsistencies found in the Excel files. |
| Q4 | **No validation step** | No Draft / Submitted / Validated / Locked workflow. Reports stay editable at any time. Phase 3 keeps the **audit log** (who, when, value before) and the **conflict check**, so nothing is lost or changed without a trace. |
| Q5 | **Hours per trade, as today** | No employee list. Hours are linked to tanks through the trades on each activity line × the time slots (C4). Productivity is in t/h per tank, stage and trade. |
| Q6 | **No 3D files** | No 3D viewer. It is replaced by a **2D tank diagram** (Virole / Fond / Toit / Accessoires coloured by progress) on the Tank page. Its data already exists (`sections` of the reader). |

**Recommended start:** phase 1.

---

## 8. Progress report

### Phase 1 — Shared calculation core: done (v2.6.1, 26/11/2026)

**What changed**
- `src/core/` now holds every business calculation once: dates, activities, man-power, weight and progress. The code is pure: no React, no browser, no network.
- Its files use `.ts` imports, so **Node runs them directly**. The server can use the same calculations in phase 2, with no build step and no new tool.
- `src/features/reports/logic.ts` and `src/features/progress/parse.ts` keep **all their exports**, which now come from the core. No page was changed.
- The Excel reader runs under Node too, for the tests and later for imports on the server.
- **Bug found by the tests and fixed** in the formula engine: when Excel stores one formula shared by several rows, a reference written right after a sheet name (`'SHEET'!C10`) was not shifted to each row. The 12 stored weekly files were re-read after the fix and are **identical**, so no stored figure changed.

**Files**
- New:
  - `src/core/{index,dates,activities,manpower,weight,progress}.ts`
  - `tests/{helpers,core-vs-2.6.0.test,core-rules.test,excel-reader.test}.ts`
  - `tests/reference/` (frozen copy of the v2.6.0 code)
- Modified:
  - `src/features/reports/logic.ts` (re-exports)
  - `src/features/progress/{parse,reader,nomenclature,engine}.ts`
  - `tsconfig.json` (`allowImportingTsExtensions`)
  - `package.json` (`npm test`)
  - `docs/STRUCTURE.md`

**Functions preserved:** all of them. Every one of the 50 calculation functions keeps the same name and gives the same result.

**Tests:** `npm test` runs 29 tests, and all pass.
- **Non-regression:** on every real report (KHALID 19, NAJIB 2) and every weekly snapshot (12), the core gives exactly the v2.6.0 results. That covers status, summaries, trades, staffing, hours, cumulative hours, repère weights, weight worked, carried waiting items, dates, tank status and weighted stages.
- **Business rules:** 12 hand-made cases (status, trades grouped, automatic staffing, hours, quantity × unit weight, weight worked 0 → 40 → 100 %, waiting items carried with their photos, tank status, weighting).
- **Excel:** on the real W48 files, wherever SUPERVISOR holds a valid value, the recalculation from the part lines gives the same number as Excel. The PAP #REF! diagnosis, the welding fallback and the old W2 file (no SUPERVISOR) are checked too.
- **App check:** on a database copy, every Rapports tab, Avancement and Administration load with no console error. The figures are unchanged (workforce 45/45, 373 h, 50 %; Avancement 71.6 % delivered, 59 tanks).

**Remaining:** none for phase 1.

### Phase 2 — Integration: done (v2.7.0, 26/11/2026)

**What changed**
- **One identity per tank (C1).** A tank is a line of the equipment lists (`PAP:5555-TB01:M76AAR15`). Every other source is matched to it:
  - weekly Excel tanks: PAP by number (TB01), SMP by client tag (M18AAR01), PAT as the project's only tank (flagged for review);
  - parts lists;
  - report lines: by number + tag + name, then number, then tag;
  - photo projects ("PAP-M76CAR06").
  - Result on the real data: 62 of 64 Excel tanks match automatically, and every report line that has an equipment text finds its tank.
- **Review by the administrator.** Anything that can't be matched with certainty is listed on the Réservoirs page ("Liens à vérifier"). The admin's choice is stored in `tank_links` and applied everywhere. Two items are waiting:
  - "Product Acid Pumping TG01": the Excel file calls it TG01, but the list has TE01–TE03;
  - the PAT tank: its tag in the list (M18AAR01) doesn't match the Excel file (440T1R16).
- **Daily reports vs the Excel file (C2).** Per tank, week and stage: tonnes gained in the Excel file, compared with the report lines of that stage and their weight worked. Gaps are flagged:
  - the file progressed but no line was reported;
  - lines were reported but the file didn't move.
  
  The stage of a line comes from its phase, otherwise from its text.
- **All spaces (C3).** Managers and the admin see the lines of every space, read-only. A "user" account sees only its own space. The server enforces this.
- **Hours and productivity per tank (C4).** Hours of a line = its people × the day's hours of its project, the same rule as the automatic staffing. Productivity = kg worked ÷ hours, measured only on the lines that have repères, so both sides count the same lines.
- **Photos per tank (C5):** report photos plus photo projects.
- **Réservoirs page (C6), a new module:**
  - a list of tanks;
  - a tank sheet with a 2D diagram by stage (replacing the 3D viewer), the weekly Excel curve, the comparison table, the report history, the nomenclature with the repères cited and the photos.
- **Links between pages:**
  - report line → tank sheet;
  - Avancement → tank sheet;
  - tank sheet → report of the day (it switches space if needed).
- **Nomenclature history (C7).** Before a parts list or an Excel snapshot is overwritten, the server keeps the previous version in `kv_history`, inside the same transaction. A file re-imported unchanged doesn't create a version.
- **Fix:** for a tank whose welding comes from the WELDING sheets or is deduced, the per-part view (shell, bottom…) showed welding at 0 %. The same rule now applies per part.

**Deliberate deviations from section 3.2**
- **No `tanks` table.** The registry is recalculated from the equipment lists each time. Only the admin's links are stored, so no second copy of the lists exists.
- **No `production_lines` table either.** The lines are read from the report documents on each request, which is fast at today's volume.
- **The report documents are not modified.** No `tankId` is written into them; the link goes through matching plus `tank_links`.

**Files**
- New:
  - `src/core/tanks.ts`
  - `server/tanks.mjs`
  - `src/features/tanks/{TanksPage,TankDiagram,api}.ts(x)`
  - `src/shared/nav.ts`
  - `tests/workflows.test.ts`
- Modified:
  - `src/core/{progress,manpower,index}.ts` (`stageOfLine`, `lineHours`, `sectionWelding`)
  - `server/database.mjs` (2 additive tables)
  - `server/api.mjs` (`/api/tanks` route, versions)
  - `src/App.tsx` (Réservoirs module, links)
  - `ReportsApp.tsx` (opens a date on request)
  - `DayView.tsx` (tank link)
  - `ProgressPage.tsx` (tank sheet link, welding per part)
  - `reader.ts` (welding per part)

**Functions preserved:** all of them. The v2.6.0 non-regression tests still pass, and no page lost a feature.

**Tests:** `npm test` runs 37 tests, and all pass.
- **TEST A** (real server, temporary database): a production line is saved, and the tank's lines, hours, weight worked and productivity update. The comparison with the Excel file sees the line. An unknown equipment goes to review and, once linked, is counted.
- **TEST E:** a parts list is re-imported. The previous version is kept and readable, report lines keep their saved weight, and an identical re-import creates no version.
- **Rights:** a "user" sees only their space and doesn't get the review list. A manager sees every space. Linking is admin-only.
- **On a copy of the real database:** the Réservoirs list and sheet, the 3 links between pages and the admin linking were all checked, with no console errors.

**Deployment:** the backup is `Sauvegardes/annotator-avant-phase-2.db`. PM2 was restarted, and the new tables were created empty on the live database.

**Remaining**
- C8, real start vs planned start, needs planning data. It moves to phase 4.
- The two links to review are waiting for your choice on the Réservoirs page.

### Phase 3 — Reliability and multiple users: done (v2.8.0, 27/11/2026)

**What changed**
- **No more silent overwrite.** Every report save sends the version it was made on (`X-Base`). If someone saved in between, the server refuses and returns that person's version and name. The page then merges the two versions line by line and field by field, using `core/merge.ts`:
  - lines added on either side are kept;
  - a line deleted on one side and untouched on the other is deleted;
  - a field changed on one side only takes that change;
  - when both people changed the same field of the same line, the second save wins, the person is told, and the overwritten value stays in the history.
  
  Creating the same day's report twice opens the one that already exists. Saves of one tab run one after another, so a tab never conflicts with itself.
- **Live updates.** Server-Sent Events (`/api/events`) are built into HTTP, so no Socket.IO was needed. Every save, import, link or restore is pushed to the open pages:
  - the report on screen refreshes when someone else saves it, unless you have unsaved changes, in which case the merge happens when you save;
  - Réservoirs and Avancement refresh;
  - a "en direct" indicator in the footer shows the connection.
  
  A "user" account only receives the events of its own space.
- **Change history (`audit_log`).** For every change of a report, settings, parts list, Excel file, photo project or tank link, the history records:
  - who and when;
  - the value before;
  - a summary in words, e.g. "ligne modifiée « Bac … » : avancement 75 → 85 %".
  
  Saves by the same person within 10 minutes form one entry, so automatic saving doesn't flood it.
  - **Where to see it:** the Administration page (full history) and an "Historique" button on each report (managers and admin).
  - **Restoring:** the admin can put a previous version back, and the restore is itself recorded.
- **Automatic backup.** One full copy of the database per day (`VACUUM INTO`, consistent even while the app is in use) goes into `Sauvegardes/auto/`; the last 14 are kept. The copy is made at night, or within one minute of starting the server if the last copy is more than 36 hours old. The Administration page shows the list.
- **Validation workflow:** none, as decided in Q4. Reports stay editable, but nothing changes without a trace.

**Files**
- New:
  - `src/core/merge.ts`
  - `server/{audit,events,history,backup}.mjs`
  - `src/shared/live.ts`
  - `src/features/account/HistoryPanel.tsx`
  - `tests/multiuser.test.ts`
- Modified:
  - `server/database.mjs` (`audit_log` table, additive)
  - `server/api.mjs` (versions, history, events on every save)
  - `server/tanks.mjs` (link history)
  - `server/index.mjs` (backup schedule)
  - `src/shared/db.ts` (versioned saves, tab identifier)
  - `src/features/reports/useReports.ts` (merge, save queue, live)
  - `ReportsApp.tsx` (Historique button)
  - `AdminPage.tsx` (history + backups)
  - `TanksPage.tsx`, `ProgressPage.tsx` (live refresh)
  - `Root.tsx`, `App.tsx` (live connection and indicator)

**Functions preserved:** all of them. Calls without `X-Base` (settings, imports, restore) behave as before, and the existing data didn't change.

**Tests:** `npm test` runs 47 tests, and all pass.
- **TEST D** (real server, temporary database):
  - the same day created twice;
  - different changes from two people, all kept, with the live event received;
  - the same field changed by both, with the first value found again in the history;
  - restore by the admin, refused for a manager.
- **TEST B:** workers on the lines feed the day's hours, the week's cumulative hours and the tank's hours, and adding one worker adds 8 h everywhere.
- **Merge rules:** 4 unit tests. **Backup:** a consistent copy, the admin-only list, no leftover temporary file.
- **In the browser** (database copy, a second user through the API):
  - a change from the other user appears live in the open report;
  - forced simultaneous saves are merged with the message, both changes are on the server, and the console stays clean;
  - the history and "version d'avant" windows work.

**Fixes found while testing:** a conflict is answered as a normal response (not HTTP 409), so the console stays clean, and the "en direct" indicator no longer misses a connection that opens right after the page appears.

**Deployment:** the backup is `Sauvegardes/annotator-avant-phase-3.db`, and PM2 was restarted. It is invisible to users and adds no new tables, so it carries no risk to the data, and every later phase rests on it.
