# ControleFab — Phase 1 technical audit (for your review)

Status: **audit only. From this point I change no code and no data until you approve.** This document is the only file written for this request; it is not committed.

## 0. What was already modified before this brief (to be transparent)
Your earlier Phase 1 brief authorised "safe corrections", and I made three. Each can be reverted; tell me if you want any reverted.

| Change | Where | Revert |
|---|---|---|
| Report Excel import keeps the file's people (`autoEffectif = false` when the file carries people) | code, branch `feature/phase1-integrity`, `excelImport.ts` | revert commit 6a2af56 (or that hunk) |
| Project cost shows "not calculable / partial" instead of 0 when hours have no rate | code, same branch, `PerformancePage.tsx` | same commit |
| Client tags of 2 PAP part documents corrected: TA02→TA03 ("Gypsum Slurry Tank 03"), TN05→TN04 ("WEAK FSA Seal TANK A4") | **live database** `data/annotator.db`, keys `partprogress:pap:gypsum-slurry-tank-03` and `…weak-fsa-seal-tank-a4` | restore from the history screen (`kv_history`), or full backup `Sauvegardes/annotator-avant-phase1-tags.db` |

Also added on that branch, read-only: `src/core/reconcile.ts`, `scripts/reconcile.mjs`, 19 tests. Nothing is merged into `main`. Everything below was measured on a read-only copy of the database taken 3 Dec 2026.

**About your figures.** 55/58 equipment, 3,193.7/3,686.4 t, 16 h/32 h and 16 trades are not in my copy. The copy gives PAP: Excel 50 equipment / 3,325.3 t, piece-level 57 / 3,687.4 t, 20 trades without rate. The mechanisms are real; to reproduce your exact numbers run `node --experimental-strip-types scripts/reconcile.mjs <copy of the db>` on the state you looked at.

## 1. Application structure
- **Frontend** `src/` React 19 + TypeScript + Vite + Tailwind. One shell `App.tsx` with modules: Reports, Tanks, Progress (Avancement), Pilotage (dashboard), Planning, Suivi projet, Admin, Photos. Features in `src/features/{reports,tanks,progress,performance,photos,account,spaces}`.
- **Shared calculation core** `src/core/*.ts`: pure functions used by browser and server (dates, activities, manpower, weight, progress, partprogress, partstore, partweeks, tanks, planning, costs, performance, monthly, merge; `reconcile` added by me).
- **Backend** `server/*.mjs`: plain Node HTTP (`api.mjs` routes, `auth.mjs` sessions/roles, `database.mjs` SQLite, `history.mjs`, `audit.mjs`, `backup.mjs`, `tanks.mjs`, `performance.mjs`). Started by `Lancer.bat`/pm2 on port 5173. A second backend (Supabase, `src/cloud`, `supabase/`) exists for the cloud version.
- **Tests** `tests/*.test.ts` (node:test, 200+ tests, some read real data or the weekly Excel workbooks).

## 2. Database schema and relationships
SQLite `data/annotator.db` (~262 MB). Relational tables: `accounts`, `sessions`, `projects` (photo-annotation projects), `blobs` (images), `kv` (JSON documents, the main store), `kv_history` (previous versions), `audit_log`, `tank_links` (manual links activity line/Excel tank → tank id). **No foreign keys and no business tables: all business data is JSON in `kv`, related by key naming conventions.**

kv key families on the copy (count): `report:<space>:<date>` (23), `reportSettings:<space>` (2), `progress:<PROJECT>:<ISO week>` (12; Excel weekly snapshots), `partprogress:<project>:<tank>` (57; one doc per tank with `parts[]`), `partweights:<project>`, `partlink:<project>`, `partweek:*`, `partsite:*`, `partreceipt:*`, `planning` (project/tank dates and hour budgets), `costSettings` (currency, rates per trade, budgets per project), `nomenclature:*` (3), `users`, `taskLibrary`.

Relationships and the mermaid diagram: `docs/PHASE1-DATA-INTEGRITY.md` §2. Key point: the same tank exists under up to three identities (Excel code, part-document `clientTag`/name, activity-line equipment text), joined by `core/tanks.ts` (`buildRegistry`, `matchEquipment`: manual link, code, tag, single, none) and `partlink`.

## 3. Sources of truth (today)
| Item | Holds the truth | Competing / derived |
|---|---|---|
| Project | no master record: names from `effectifProjects`, `progress` code, `partprogress.project`, `planning.projects` | 3 independent lists |
| Equipment / tank | registry built in `core/tanks.ts` from Excel + part docs + report lines + manual links | Excel code vs `clientTag` |
| Component / piece | `PartLine` (`rep`, `section`, `qty`, `kg`, `stages`, `delivered`) in the tank document | Excel tank sheet (import only), activity `pieces[]` in reports |
| Weight | `PartLine.kg` (quantity already included); Excel weight in t | differ on 13 PAP tanks |
| Production operation | 7 stages per piece (0..1) + project stage weights | Excel stage %, and report line `avancement` (third measure) |
| Workforce / man-hours | `DailyReport.effectif[trade][project] = [am, pm]` × slot hours of `effectifProjects` | `computeAutoEffectif` (from activity lines) |
| Dates | `planning` (Pilotage settings), plus `schedule:*` on the Planning branch | no precedence rule |
| Budget | `costSettings.budgets` (money), `planning.projects[p].hoursBudget` (hours) | empty on the copy |

## 4. Calculation formulas and where they are
| Calculation | Formula | Code |
|---|---|---|
| Piece fabrication | Σ stage share × stage weight / 100 (default 10/5/5/25/45/5/5: cutting, bevelling, bending, assembly, welding, NDT, painting; validated to total 100) | `partprogress.ts` `partFabrication`, `weightsError` |
| Tank / section / project progress | Σ(value × kg) / Σ kg (weight-weighted, never by piece count) | `figuresOf`, `sectionsOf` |
| Delivered | Σ(delivered × kg) / Σ kg; `setDeliveredKg` = kg/line kg | `figuresOf`, `setDeliveredKg` |
| Weighted stage over tanks | Σ(weight×value)/Σweight over tanks where the stage is known; `null` if known tanks < 50 % of weight | `progress.ts` `weightedStage` |
| Tank status | delivered ≥ 0.995 finished; >0 in delivery; any stage >0 in fabrication; else not started | `computeStatus` |
| Weight worked (day) | line kg × (progress today − progress in previous report) / 100 | `weight.ts` `workedOn`, `workedAll` |
| Hours | per project/day: people AM × AM hours + people PM × PM hours; day = Σ projects; week/month = Σ days by ISO week | `manpower.ts` `hoursOf`, `dayHours`; `monthly.ts`; `WeekViews.tsx` |
| Automatic effectif | one person per trade named on a line (AM=PM); chef d'atelier and contremaître = 1 if the project has a line | `computeAutoEffectif` |
| Line hours | people (NBR) × (AM+PM hours) of the project | `lineHours` |
| Planned progress | straight line start→end | `planning.ts` `plannedAt` |
| Forecast | least squares on the last ≤4 weekly points, projected to 100 % (null if slope < 0.02 %/day or > 10 years) | `forecast` |
| Schedule status | actual − planned gap, forecast end − planned end (> 7 days = late) | `schedule()` |
| Productivity | Σ worked kg / Σ hours of lines that have weight | `performance.ts` (`kgPerHour`) |
| Cost | hours × rate of trade; unrated hours counted apart (`hoursWithoutRate`) | `costs.ts` |
| Cost forecast | cost to date / delivered share (linear) | `estimateAtCompletion` |
| Hour budget vs actual | `planning.projects[p].hoursBudget` against Σ hours + `cumulStart` | `performance.ts`, `Budget` in `PerformancePage.tsx` |
| Excel weekly progress | computed inside the workbook (W48 rules), imported as snapshot | `features/progress/parse.ts` |

## 5. Root cause of each discrepancy
Details and numbers: `PHASE1-DATA-INTEGRITY.md` §1 and `PHASE1-RECONCILIATION-AVANT-APRES.md`.

1. **Excel 55 equipment / 3,193.7 t vs pieces 58 / 3,686.4 t.** Two independent tank lists. On my copy (PAP): 8 tanks exist only in the part documents (TE01–03, TH02, TQ02–03, TR02–03; 394.9 t), the Excel file codes "Product Acid Pumping" as TG01 which collides with Strong Acid Aging Tank TG01 (−58.9 t), 13 tanks differ in weight (+26.1 t), and two part documents reused a tag (now corrected). The explained pieces add up exactly to the 362.1 t gap. **Safe correction:** none automatic; the items need your answers (§11).
2. **16 h daily vs 32 h weekly.** Same formula everywhere, so it is stored data: a day copied from the previous one (1 Nov and 2 Nov identical, 200 h twice) and an import that left `autoEffectif` on so imported hours were recomputed at the next save (e.g. 472 h stored vs 48 h automatic). 17 of 23 reports currently store hours that differ from their automatic value. **Safe correction:** import fix (done); per-report decision for existing ones (§11).
3. **16 trades without rate.** `costSettings.rates` is empty (also no currency or budgets). The core already left unpriced hours out and counted them; the card printed 0 which looked like a result. **Correction:** display fix done; rates are the administrator's to enter. I counted 20 trades with hours on my copy.
4. **Dates differ between dashboard and details.** Pilotage reads only `planning` (empty on the copy); other screens read the follow-up files, forecast, or the Planning module. No precedence rule. **Correction:** proposed date model, awaiting your validation.

## 6. Validation of industrial calculations (Task 3)
Findings, with severity.

1. **Tank sections Shell / Bottom / Top / Accessories cannot be computed reliably today.** The piece `section` is free text: 45 spellings on the copy (Shell 1,437 t, Bottom 1,062 t, Grillage beam 270 t, Baffles 205 t, BAFFLE 97 t, Baffle 63 t, Roof Nozzeles 89 t, Roof 41 t, TOIT/Toit/Roof structure…, Nozzeles, Anchor chairs…). `sectionsOf` groups by exact text, so "Baffle", "BAFFLE", "Baffles" are three sections. *Proposal:* a mapping table spelling → category (Shell, Bottom, Top, Accessories, Internals) that you validate; data untouched, the grouping read through the mapping.
2. **Three progress measures that can disagree:** (a) part-by-part stages (target source), (b) the Excel weekly file, (c) the `avancement` % on report activity lines (used for weight worked, productivity). They are never reconciled; kg/h can be computed on progress that contradicts the part-by-part record. *Proposal:* define (a) as the reference and show (c) as site-reported only.
3. **Quantity progress does not exist as a separate figure**: `kg` already includes quantity, all progress is weight-weighted. Reasonable for fabrication (weight is the proxy for effort); state it as the business rule. Piece-count progress would differ for many small parts.
4. **Stage weights are one set per project** (PAP W48: 10/5/5/25/45/5/5). Assembly-vs-welding weights are an industrial assumption, not derived from hours; validate per project and per tank type.
5. **Delivered vs fabricated:** the schedule and the cost forecast use *delivered* share, planning line and status use a mix; for a tank fabricated but not shipped, forecast cost-at-completion overstates cost. `estimateAtCompletion` is a linear extrapolation, not an earned-value method.
6. **Planned vs actual** is a straight line between two dates; a Gantt-based plan (S-curve with real loading) exists only on the Planning branch and is not what the dashboard uses.
7. **Man-hours:** hours are *derived from headcount × fixed slot hours*, not from clocked time; the automatic effectif and the line hours both count one full day per worker slot named on each line, and workers have no identity: someone working on two lines (or two trades on one line) is counted for each. In automatic mode, hours are therefore only as accurate as the way lines are filled in; the code documents "same man-power, no cost counted twice" for the project total only. The chef d'atelier and foreman are added by rule (1 each when the project has a line), not by attendance.
8. **Budget hours:** `hoursBudget` exists per project/tank but empty here; no budget by trade or by operation, so productivity cannot be compared with a budget per kg.
9. **Month view:** 4 ISO weeks ending on the selected week, not a calendar month (naming risk).
10. **Weekly file dependency:** forecast and weekly deltas need ≥ 2 weekly snapshots; with part-by-part entry the series should come from `partweeks` (exists) rather than Excel files.
11. Quality of hours data: Sunday reports exist (1 Nov), one report with 0 h (Najib 27 Nov), copied days (see §5).

## 7. Proposed unified data model (additive, compatible)
Principle: **keep `kv` and every existing document as is.** Add relational tables next to them (new tables only), filled by a read-only importer and kept in sync by the existing save paths later. Existing screens keep reading `kv` until each module is moved, one at a time, behind a feature switch.

Core entities (industry-neutral, with an `industry` profile that holds the vocabulary: Tank Fabrication and Steel Construction first):
- `org`, `site`, `industry_profile(code, vocabulary json)`.
- `project(id, code, name, client, industry, status, contract_start, contract_end, baseline_start, baseline_end)`: one master project record (today three lists).
- `item(id, project_id, parent_id, kind, code, client_tag, name, drawing_no, revision)`, `kind` = equipment | tank | assembly | component | piece. One generic tree replaces the Excel code / client tag / equipment text identities; `item_alias(item_id, source, text)` keeps every old identity (this is the link table that fixes §5.1).
- `bom_line(parent_item_id, child_item_id, qty, unit, unit_kg, material, section_category)`; `section_map(spelling → category)` (§6.1).
- `operation_def(code, label, industry)` and `routing(item_kind, operation_code, order, weight_pct)` (the stage weights, per project/override); `operation_record(item_id, operation_code, share, qty_done, at, by, source)` (today `PartLine.stages`).
- `schedule_activity` / `schedule_link` (Planning, already a document: map as is), `baseline`.
- `resource(trade)`, `rate(trade, from_date, amount, currency)`, `timesheet(project_id, item_id?, trade, date, hours, source, report_id)`, `budget(project_id, kind hours|cost|material, scope, amount)`.
- `material(code, spec, unit)`, `stock_move(material_id, project_id, qty, kind receipt|issue, doc_id)` (today `partreceipt` / site receipts).
- `inspection(item_id, type NDT|dimensional|paint, result, at, by, document_id)`, `nonconformity`.
- `document(id, project_id, kind, number, title)`, `document_revision(document_id, rev, file blob_key, issued_at, by)`.
- `activity_log` (generic audit; `audit_log` kept).

Compatibility: every new table carries `source_key` (the kv key it came from) so the importer is idempotent and can be re-run; a reconciliation script (like `reconcile.mjs`) compares new tables to kv after every import and must show zero difference before any screen is switched.

## 8. Safe implementation plan
Each step is independently releasable and reversible; I stop for your approval before every step.
- **S0 (no risk):** merge nothing. Review this audit, answer the decisions of §11.
- **S1 Data decisions:** corrections you approve (tags, Excel code, 2 Nov report, effectif of the 17 reports) applied one by one with backup, history entry, audit entry.
- **S2 Rules:** write down and validate the business rules of §6 (section mapping, reference progress, date precedence); no code change besides tests that freeze them.
- **S3 Read-only master data:** create the new tables empty; build the importer from kv; run it on a copy; reconcile.
- **S4 Pilotage/cost display on master data** behind a switch; compare old vs new figures screen by screen.
- **S5 Dual write** for the module you choose first; **S6** remaining modules; BOM/materials/quality are added only when asked (no invented data).

## 9. Migration and rollback
- Before any write: full copy with `VACUUM INTO` (or `Sauvegardes` zip), checked by opening it read-only. Writes in one transaction, each with a `kv_history` row and an `audit_log` row.
- New tables are additive (`CREATE TABLE IF NOT EXISTS`), never `ALTER`/`DROP` on existing ones; the importer never updates `kv`.
- Rollback: restore the document from `kv_history`; for the new tables, drop only the new tables (kv untouched); code behind a switch, so turning it off restores the old path.
- Dry run first on a copy, in the scratchpad, never on the live file.

## 10. Test plan and validation criteria
- Freeze the formulas of §4 as tests with hand-computed cases (some exist: part progress, performance, reconcile).
- Golden test: the W48 PAP workbook totals vs part-by-part totals on the same piece list (exists, depends on the workbook).
- Reconciliation must be exactly 0 in: tonnes per project (old vs new), equipment count, hours per day/week/month (screen vs sum of reports), cost = Σ hours × rate for rated hours and `hoursWithoutRate` shown.
- Invariants: no duplicate (project, tag) in `item`; every piece belongs to one item; Σ section weights = tank weight; shares in [0,1]; stage weights total 100.
- Migration tests: importer idempotent (run twice = same result), kv unchanged byte-for-byte after import, rollback restores the exact document.
- Acceptance for Phase 1: every discrepancy of §5 either corrected with your approval or explained line by line by `reconcile.mjs`; no figure changes on a screen without a documented rule.

## 11. Decisions I need from you
1. Equipment: are TE01–03, TH02, TQ02–03, TR02–03 missing from the Excel file, or not tracked piece by piece? Fix the Excel TG01 code to TE01 (your workbook, I do not edit it).
2. Hours: is the 2 Nov report a copy to correct? For the 17 reports with stored hours ≠ automatic: keep stored (set to manual) or recompute?
3. Section mapping (§6.1) and the reference progress (§6.2): approve the proposal or give your rule.
4. Date model: contractual end from the schedule, planned dates from Pilotage, forecast always computed.
5. Rates for the 20 trades, currency, and a budget per project (administrator).
6. Do you want my three earlier changes (§0) kept or reverted?
7. Which module first in the new model (S5)?
