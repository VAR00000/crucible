# Entry points

The command line and the processes started by path.

## ENTRY-001

**Files that another version starts by path never move.** `fixed` in `scripts/module-map.json` lists them. Installed releases and saved state name those paths, so a move breaks the update that ships it.
check: test/module-boundaries.test.ts "every source file belongs to a module and imports only its own level or below"

## ENTRY-002

**A permission or event list that names nothing is refused.** An empty or misspelt list never reads as "all" or as "no change".
check: test/comma-list-options.test.ts "a list option that names nothing is refused, not read as an empty change"
