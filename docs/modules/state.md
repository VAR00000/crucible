# State

The store: projects, intakes, jobs and the runner lock.

## STATE-001

**A stale writer never overwrites a newer revision.** An intake or job write names the revision it read and fails when the record moved on, or compares and writes in one transaction.
check: test/store.test.ts "a stale session cannot overwrite a newer persisted job revision"

## STATE-002

**One live runner owns a store.** Another can claim it only after the owner released it or its process identity is gone.
check: test/store.test.ts "only one runner can own the store until its live owner releases it"

## STATE-003

**A plan is stored whole or not at all.** It covers every acceptance criterion of the goal, and an invalid plan leaves no partly delegated work.
check: test/outcome-plan.test.ts "invalid plans cannot lose acceptance or create partially delegated work"
