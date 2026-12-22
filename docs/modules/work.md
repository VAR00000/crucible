# Work

Planning, goals, tickets and cleanup.

## WORK-001

**One outcome has one ticket.** Interrupted or repeated claims, comments and closes converge on the same ticket and one comment.
check: test/tickets.test.ts "interrupted ticket claims and close attempts converge to one ticket and one comment over 20 runs"

## WORK-002

**A tracker failure never blocks delivery.** The reason is recorded and told once, and the brief stays local.
check: test/tickets.test.ts "an unavailable tracker never blocks delegation: the reason is recorded and told once, the brief stays local"

## WORK-003

**Cleanup removes only delivered or expired work that Crucible owns.** Worktrees with uncommitted edits, undelivered work of an active goal or an unknown owner are kept.
check: test/worktree-cleanup.test.ts "a dirty checkout is kept before entering graph retirement"
check: test/worktree-cleanup.test.ts "cleanup reclaims delivered work, retains blocked and cancelled work until due, and skips active work"

## WORK-004

**Every repair loop ends.** Rejections, check failures and merge conflicts each have their own bound, and at the bound the ticket goes to the owner or stops.
check: test/loop-controller.test.ts "only source rejections spend the budget; merges and check failures have their own bounds"
check: test/loop-controller.test.ts "an amendment restarts the merge limit and the round ceiling, not only the source budget"
