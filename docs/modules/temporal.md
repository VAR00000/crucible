# Temporal

Workflows, activities and delivery.

## TEMPORAL-001

**Workflow code loads no Node module.** Everything `workflows.ts` imports at run time, in any module, runs in the Temporal sandbox. File, process and network work belongs in activities.
check: test/module-invariants.test.ts "the workflow bundle imports no Node module (TEMPORAL-001)"

## TEMPORAL-002

**A recorded history replays on new code.** An added, changed, removed or reordered activity call needs `patched()`. Otherwise a running goal whose history passed that point cannot continue after the update.
check: test/temporal/goal-history-replay.test.mjs "the current goal workflow replays a recorded child cancellation from main"
check: test/temporal/goal-history-replay.test.mjs "Temporal replays current goals while waiting for admission and after completion"

## TEMPORAL-003

**A worker never waits for the repository lock synchronously.** The holder can be in the same process, and a blocking wait then freezes it and always fails. Use `retryLocked` or `retryPublicationLock`.
check: test/dispatch-slots.test.ts "a dispatch waiting for the repository lock lets its holder in the same process finish"
