# Phase 1 — Data integrity and stabilization

Branch `feature/phase1-integrity` (worktree `Controle-Production-phase1`, from `main` 64cae3c). Nothing merged, pushed or migrated. **No production data was read for writing or changed.** The audit ran on a read-only copy of `data/annotator.db` taken on 3 Dec 2026.

> **The figures in your request (55 / 58 equipment, 3,193.7 / 3,686.4 t, 16 h / 32 h) do not exist in the database copy I had.** The copy gives PAP: Excel 50 equipment / 3,325.3 t, part-by-part 57 / 3,687.4 t. Your numbers come from a different state of the data. The root causes below are mechanisms found in the code and the data; `scripts/reconcile.mjs` reproduces the analysis on any database (use a copy), so you can run it on the state you looked at and get your exact figures explained line by line.

## 1. Root-cause analysis

### 1.1 Equipment: Excel tracking vs piece-level tracking
Two independent sources of the same tanks: the weekly Excel file (`progress:<PROJECT>:<WEEK>`, imported snapshot) and the part-by-part documents (`partprogress:<project>:<tank>`, one per tank). Nothing forces them to hold the same list. On the copy (PAP, W48) the gap is 7 equipment / 362.1 t, fully explained (exact identity in `reconcileEquipment`: only-in-parts − only-in-Excel + weight differences = gap):

| Cause | Equipment | Tonnes |
|---|---|---|
| In the part documents only, absent from the Excel file: Product Acid Pumping TE01–TE03, FSA Product Tank TH02, Defoamer TQ02–TQ03, Condensate Collection TR02–TR03 | 8 | +394.9 |
| Same tank, tag typed twice in the part documents: "Gypsum Slurry Tank 03" carries V-55TA02, "WEAK FSA Seal TANK A4" carries V-55TN05 (the Excel file has TA03 and TN04) | 2 (Excel) vs 2 (parts) | +24.8 / −24.8 |
| Excel only: "Product Acid Pumping" is coded **TG01** in the Excel file, the same code as Strong Acid Aging Tank TG01 (the part documents call it TE01) | 1 | −58.9 |
| Same tank, different weight (Wash Water TC01–03 +25.5 t, TG03 −3.0, others < 2 t each) | 13 pairs | +26.1 |

These are data discrepancies, not calculation errors. Both sides sum `kg` per line (the line weight already includes the quantity, see `PartLine.kg`), so no multiplication by quantity must be added (doing it gives 28,634 t).
**Not changed:** which list is right (the Excel file may simply not contain TE/TH/TQ/TR yet) is a business decision. The report lists every item; correcting the two duplicated tags and the TG01 code is proposed in §6 and needs your confirmation.

### 1.2 Man-hours
Every screen computes hours the same way (`dayHours` → `hoursOf` on the stored `effectif`): daily view, weekly view, Excel export, Pilotage. So 16 vs 32 cannot come from two formulas; it comes from the stored data. Mechanisms verified on the copy:

1. **Copied day counted twice.** Khalid 1 Nov (a Sunday) and 2 Nov have the identical effectif and identical activities: 200 h counted twice. `logic.ts continueReport` copies the previous day's effectif. The weekly total (sum of the 7 days) then shows double what the day you looked at shows. 6,616 h total, 6,416 h without the copy.
2. **Imported hours silently recomputed (a defect, fixed).** The Excel report import (`excelImport.ts`) writes the file's people into `effectif` but leaves `autoEffectif = true` (the default). The first edit, merge or save of that report runs `computeAutoEffectif` and replaces the imported people by the count derived from the activity lines. Example: Najib 25 Nov is stored at 472 h, the automatic rule gives 48 h; Khalid 13 Nov 82 h vs 234 h. A day can show 16 h on one screen and a different figure after a re-save. 17 of 23 reports on the copy have a stored effectif that differs from the automatic calculation (listed in the reconciliation report): **those hours will change the next time each report is edited. They are not touched by this phase.**
3. Week boundaries: ISO weeks Monday–Sunday (`isoWeekOf`); a Sunday report belongs to the previous week. The same rule is used by every screen.

**Fixed:** the import now sets `autoEffectif = false` when the file contains people, so imported hours stay as imported (the user can switch automatic calculation on). Forward-only; existing reports are not modified.
**Not changed:** the 17 stale reports (their right value is a business call), the copied Sunday day (not deleted, flagged).

### 1.3 Dates
Dates live in separate stores: `planning` (kv, entered in Pilotage settings: `projects[p].start/end/hoursBudget`, `tanks[id]`) and, on the feature branch, the detailed schedule (`schedule:<project>`: contract date, forecast). The Pilotage dashboard reads **only** `planning`; on the copy it is empty (`{"tanks":{},"projects":{}}`), so PAP, PAT and SMP show no dates there, whereas screens that read the schedule or the follow-up files show contractual and forecast dates. There is no rule saying which store wins.
**Proposed date model (needs your validation, not applied):** contractual end = `schedule` contract date, else `planning.end`; planned start/end = `planning` for the dashboard's planned-progress line; forecast end = computed from the delivery pace (`forecast()`), never stored. `dateAudit()` already reports for each project which store has dates and the gap in days between the two ends.

### 1.4 Costs
`costSettings` is `{currency:"", rates:{}, budgets:{}}`: no rate, no budget, no currency. Hours without rate on the copy: 20 trades (you mention 16: different state of the data) (6,616 h, 100 %), 8 projects without budget. The core already excluded unpriced hours and the page showed one banner, but the project card printed **"0 / pas de budget"** with a bar, which reads as "free". **Fixed in `PerformancePage.tsx`:** a project with hours but no rate now shows "no hourly rate: cost not calculable (N h without rate)", a partly priced one shows "Partial: N h of M h without rate", and the estimate at completion is hidden while any hour is unpriced.

## 2. Database relationships
Storage is SQLite with a `kv` table holding JSON documents; relations are by key convention, not foreign keys.

```mermaid
erDiagram
  PROJECT ||--o{ EXCEL_SNAPSHOT : "progress:P:WEEK"
  PROJECT ||--o{ TANK_PARTS_DOC : "partprogress:p:tank (one per tank)"
  PROJECT ||--|| STAGE_WEIGHTS : "partweights:p"
  TANK_PARTS_DOC ||--|{ PART_LINE : "parts[] (rep, section, qty, kg, stages, delivered)"
  TANK_PARTS_DOC ||--o{ PART_SITE : "partsite:p:tank"
  EXCEL_SNAPSHOT ||--|{ EXCEL_TANK : "tanks[] (code, weight, stages, delivered)"
  EXCEL_TANK }o--o{ TANK_PARTS_DOC : "tank_links + partlink (matched by code/tag)"
  SPACE ||--|| REPORT_SETTINGS : "reportSettings:space"
  SPACE ||--o{ DAILY_REPORT : "report:space:date"
  DAILY_REPORT ||--|{ ACTIVITY : "activities[] (projet, equipement, nbr, moList)"
  DAILY_REPORT ||--|| EFFECTIF : "effectif[trade][project]=[am,pm]"
  ACTIVITY }o--o| TANK : "tank_links (kind,key -> tank_id)"
  PROJECT ||--o| PLAN : "planning.projects[p] (start,end,hoursBudget)"
  PROJECT ||--o| COST_BUDGET : "costSettings.budgets[p]"
  TRADE ||--o| RATE : "costSettings.rates[trade]"
```
Other tables: `projects` (photo annotator), `accounts`, `sessions`, `blobs`, `kv_history` (previous version of each key), `audit_log`.

## 3. Sources of truth

| Item | Source of truth | Others (derived or competing) |
|---|---|---|
| Project | names in `effectifProjects` / `progress:*` code / `partprogress.project` | no master table: three lists that must be kept in step |
| Equipment / tank | one tank identity in `core/tanks.ts` (`listTanks`), from Excel snapshot + part docs + links | Excel code vs part `clientTag` (last 4 characters used to pair, see §1.1) |
| Component / piece (repère) | `PartLine` in the part document (key = section + rep) | Excel tank sheets (read once at import) |
| Weight | `PartLine.kg` (kg, quantity included); Excel `tanks[].weight` in tonnes | the two differ for 13 tanks (§1.1) |
| Production operation | `PartLine.stages` per piece (7 stages, 0..1) and weights `partweights:p` | Excel stage percentages (snapshot) |
| Man-hours | `DailyReport.effectif` × slot hours of `effectifProjects` | `computeAutoEffectif` (derived, may disagree, §1.2) |
| Project dates | `planning` (kv) / `schedule:*` | no precedence rule (§1.3) |
| Budget | `costSettings.budgets` (money), `planning.projects[p].hoursBudget` (hours) | empty on the copy |

## 4. Calculation formulas and where they live
- Piece fabrication = Σ stage share × stage weight / 100 (`partFabrication`, weights default 10/5/5/25/45/5/5 for cutting, bevelling, bending, assembly, welding, NDT, painting).
- Tank / section / project progress = Σ(piece value × kg) / Σ kg (`figuresOf`). Quantity progress is not computed anywhere: `qty` is already inside `kg`.
- Delivered share = Σ(delivered share × kg) / Σ kg. Weighted stage over tanks = Σ(weight × value) / Σ weight over tanks where the stage is known, `null` if those tanks are under 50 % of the weight (`weightedStage`).
- Tank status: delivered ≥ 0.995 = finished; > 0 = in delivery; any stage > 0 = in fabrication; else not started (`computeStatus`).
- Hours of a project on a day = (people AM × AM hours + people PM × PM hours), per trade summed (`hoursOf`); day = sum of the projects of the space (`dayHours`); week/month = sum of the days of the ISO week(s) (`monthOverview`, `WeekViews`). Automatic people per trade = number of activity lines naming the trade; chef / foreman = 1 when the project has a line (`computeAutoEffectif`).
- Cost = hours × rate of the trade; hours of a trade with no rate (or rate 0) are counted in `hoursWithoutRate` and never priced (`costs.ts`). Estimate at completion = cost to date / delivered share (`estimateAtCompletion`).
- Planned progress = straight line start→end (`plannedAt`); forecast = least squares on the last 4 weekly points, projected to 100 % (`forecast`).

## 5. Files and functions changed or added
- **Added** `src/core/reconcile.ts`: `reconcileEquipment`, `equipmentKey`, `reconcileHours`, `costReadiness`, `dateAudit` (pure, read-only), exported from `src/core/index.ts`.
- **Added** `scripts/reconcile.mjs`: read-only report on any database file (`--json` available).
- **Added** `tests/reconcile.test.ts` (19 tests).
- **Changed** `src/features/reports/excelImport.ts` (`run`): `autoEffectif = false` when the imported file carries people.
- **Changed** `src/features/performance/PerformancePage.tsx`: project cost block no longer shows "0" for unpriced hours; hides the estimate at completion when incomplete.
- **Not changed:** no table, no stored record, no business rule, no calculation in `core`.

## 6. Decisions waiting for you (not applied)
1. PAP part documents: change the client tag of "Gypsum Slurry Tank 03" to TA03 and "WEAK FSA Seal TANK A4" to TN04 (both tags are used twice; the Excel file has TA03 and TN04).
2. Excel file: "Product Acid Pumping" coded TG01 collides with Strong Acid Aging Tank TG01; the part documents use TE01–TE03. Fix in the source workbook.
3. TE, TH02, TQ02–03, TR02–03: are they missing from the Excel file, or should they not be tracked piece by piece?
4. 1 and 2 Nov: is the 2 Nov report a copy to correct or delete (200 h counted twice)?
5. The 17 reports whose stored effectif differs from their activities: keep stored, or recompute?
6. Date model of §1.3, and one place to enter contractual dates.
7. Hourly rates for the 20 trades and a budget per project (`costSettings`, administrator).

## 7. Migration and rollback
- **Migration:** none. No schema change, no data change. The two code changes only affect future imports and what is displayed.
- **Rollback:** `git checkout main` in the main folder (the worktree is separate); to undo a single change, revert the commit. Before anything touches real data in later steps, take the existing backup (`Sauvegardes/`) first.
- **Running the report on real data safely:** copy `data/annotator.db*` (three files) elsewhere and pass the copy; the script opens it read-only anyway.

## 8. Before / after
`docs/PHASE1-RECONCILIATION-AVANT-APRES.md` is the report produced by the script. Since no data was changed, the figures are identical before and after; what changes after is the display (cost "not calculable" instead of 0) and import behaviour (hours kept). The two should be re-run after you decide the items of §6.

## 9. Verification
`npm run typecheck` OK, `npm run build` OK, `npm test` 226 tests (19 new): one run showed 3 failing tests, the next run 0 failed; the earlier known failures compare the app with the W48 Excel workbook, which changed on 3 Dec, so they depend on the machine state. I did not re-run the Pilotage page in the browser after the cost-display change.

## 10. Applied after your go-ahead (decision 1, 3 Dec 2026)
The client tags of two PAP part documents were corrected in the live database: "Gypsum Slurry Tank  03" V-55TA02 → V-55TA03 and "WEAK FSA Seal TANK A4" V-55TN05 → V-55TN04. Backup first: `Sauvegardes/annotator-avant-phase1-tags.db` (full copy). The previous version of each document is in `kv_history` and the change is in the audit log (\Claude (phase 1)\), so it can be restored from the history screen. After: duplicated tags 3 → 1 (only the Excel TG01 left), unmatched equipment 15 → 9, the tonnes gap is unchanged (362.1 t) because those two tanks cancelled out.
