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

## WORK-005

**The review that decides on Delivered reads the owner's own messages.** Planning can lose a requirement, and acceptance, cases and notes are all planning's words, so without the messages nobody can notice (#1076). Exceptions: a split goal left with one ticket has no final review, and a linked goal is compared only with the messages from the answer that opened it.
check: test/final-review.test.ts "the owner's own messages reach the review that decides on Delivered"
check: test/plain-verdict.test.ts "a finding that quotes the owner's request is never turned into a note"

## WORK-006

**Work on a teammate's ticket starts only after the owner has seen their name.** Crucible assigns each ticket of a plan to the signed-in account at the start, before the Worker gets the plan. A superagent relays the owner's word; an automatic start or retry never counts as one. Exceptions: a tracker that does not answer (WORK-002), and two starts of one Azure DevOps work item in the same second, since it keeps only the last assignee (#1113).
check: test/dashboard.test.ts "a plan whose ticket a teammate has returns to its owner and starts only on their word (#1113)"
check: test/tickets.test.ts "two people who start one GitHub issue in the same moment do not both get it (#1113)"
