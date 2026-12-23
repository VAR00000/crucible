# Frontend

The bridges between Crucible and the owner's Orchestrator chat.

## FRONTEND-001

**Only captured human input, or a superagent the owner granted that right, authorizes work.** A model's claim of approval, machine output and replayed messages carry none.
check: test/native-frontend.test.ts "native tools require captured human delegation, retain the settled brief and reject fabricated approval"
check: test/codex-goal-input.test.ts "machine output and partial records neither stale a reviewed answer nor lose a later goal"

## FRONTEND-002

**A human turn is never lost.** An unanswered one survives a restart and is resumed, not replaced.
check: test/native-frontend.test.ts "native startup resumes an unanswered retained human turn instead of replacing it with bootstrap"
