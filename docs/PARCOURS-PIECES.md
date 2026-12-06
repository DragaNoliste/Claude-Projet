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
- Existing data is not migrated: the new records are additive (`journey:*` keys, planned) so the old follow-up stays readable until the user decides to retire it.

## Done (stage 1)
- `src/core/journey.ts` (pure core) + `tests/journey.test.ts` (13 tests).

## To do
2. Storage + server routes (`journey:<project>` catalogue and routes, `journeyevents:<project>`), with audit trail.
3. Part card screen (dimensions, quantity, route from templates).
4. Daily report: pick project / equipment / part / operation, quantity bounded by what is left; the day questions block.
5. Journey view per part / equipment (time per operation, hold, on site) and roll-up to progress.
