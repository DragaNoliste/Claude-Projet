# Parcours des piÃ¨ces (part journey)

Branch `feature/part-journey`. Backup before any change: `Sauvegardes/annotator-avant-parcours-pieces.db`.

## Rules (decided with the user)
- Operations are a **catalogue per project**, editable (add / rename / re-weight). Defaults in `src/core/journey.ts`.
- Each **part has its own route**: an ordered list of operations from the catalogue (skip bending, add sub-assembly, go straight to NDTâ€¦).
- Work is **recorded by a person in the daily report**, partially: 5 pieces on one day, 2 on the next. Entries are events; the state is derived.
- A piece cannot enter an operation before leaving the previous one: `maxRecordable` is the "remaining" shown in the picker.
- Next day, pieces ready for an operation appear as one question: which operation was applied, or "nothing" (hold). Waiting time keeps counting.
- Time is tracked per piece (first in, first out) up to delivery, site and installation.
- Wrong entries are **voided, never deleted**.
- Existing data is not migrated: the new records are additive (`journey:*` keys, planned) so the old follow-up stays readable until the user decides to retire it.

## Done
- Core: `src/core/journey.ts` + `tests/journey.test.ts`.
- Storage (generic kv, one small document per record, no server change): `journeycat:<P>`, `journeypart:<P>:<id>`, `journeyev:<P>:<id>`.
- Screen **Parcours** (parts, route editor, operations catalogue, quick entry, per-part journey with waiting time).
- Daily report block **Parcours des pièces**: day questions (done today / nothing → hold) and quick entry bounded by the quantity left.
- Checked in the browser on an empty scratch database (never on live data).

## Not done / next
- Site accounts (read of `journey*` keys), Excel export of the journey, roll-up into Pilotage and Réservoirs, import of parts lists as part cards.
- Not merged into main and not deployed: the live server still runs the old build.

