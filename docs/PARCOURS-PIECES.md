# Parcours des pièces (part journey)

Branch `feature/part-journey`. Backup before any change: `Sauvegardes/annotator-avant-parcours-pieces.db`.

## Rules (decided with the user)
- Operations are a **catalogue per project**, editable (add / rename / re-weight). Defaults in `src/core/journey.ts`.
- Each **part has its own route**: an ordered list of operations from the catalogue (skip bending, add sub-assembly, go straight to NDT…).
- Work is **recorded by a person in the daily report**, partially: 5 pieces on one day, 2 on the next. Entries are events; the state is derived.
- A piece cannot enter an operation before leaving the previous one: `maxRecordable` is the "remaining" shown in the picker.
- Next day, pieces ready for an operation appear as one question: which operation was applied, or "nothing" (hold). Waiting time keeps counting.
- Time is tracked per piece (first in, first out) up to delivery, site and installation.
- Wrong entries are **voided, never deleted**.
- Existing data is not migrated: the new records are additive (`journey*` keys), so the old follow-up stays readable until the user decides to retire it.

## Done
- Core: `src/core/journey.ts` + `tests/journey.test.ts` (21 tests, Excel round trip included).
- Storage (generic kv, one small document per record, no server change): `journeycat:<P>`, `journeypart:<P>:<id>`, `journeyev:<P>:<id>`.
- Screen **Parcours** (parts, route editor, operations catalogue, quick entry, per-part journey with waiting time).
- Daily report block **Parcours des pièces**: day questions (done today / nothing → hold) and quick entry bounded by the quantity left.
- Checked in the browser on an empty scratch database (never on live data).

- Site accounts: read of `journeycat/journeypart/journeyev`, write of `journeyev` only (they record steps, never change parts or the catalogue); live events included. Tested through the real server. The Chantier screen shows the journey block under the site table.
- Excel export (Synthèse per equipment, Pièces x opérations, Historique with cancelled entries marked) and import of a parts list (Excel, or the tanks already loaded: unit weight = line weight / quantity). A part already present is never overwritten.
- Roll-up (`journeyRollup`, pure): per equipment and per project; progress weighted by kg only when every part has a weight, otherwise by pieces; shown on the Parcours page and in Pilotage.

## Not done / next
- Roll-up inside the Réservoirs screen; retiring the old binary part follow-up (only with the user's go-ahead, backup first).
- Required fields / completeness strip on the daily report.
- Not merged into main and not deployed: the live server still runs the old build.