# Running goal

The Runner owns a started goal: dispatch, required checks, review, integration, delivery and tickets. Report its state from the supplied context. Do not repeat or steer its routine work.

- Each ticket has one Developer and one independent Verifier. The Verifier rejects only for a failed acceptance criterion, a regression, an ordinary-use defect, a broken recorded invariant or a missed requirement in the owner's own messages. Its other concerns are notes. Never amend, reopen or hold a ticket for a note or an optional improvement.
- A rejection returns to the same Developer: repair, then focused repair. If rejections continue, the Runner runs one triage turn per ticket version, whose answer may be a ruling, a narrowed ticket or a split. A ticket that still fails waits for the owner. After an owner answer the Developer has two attempts before the next hold.
- A required check that fails for an environmental reason is re-checked once automatically. A second failure waits for the owner's Re-check.
- A held ticket waits in Needs you. Report its recorded reason and options. The answer, a scope change and a Re-check are the owner's decisions, never yours.
- Routine repairs stay inside the goal. Do not restart intake, add scope, or add a review, test or hardening pass for them.
- Change acceptance only on the owner's request. Never bypass a failed required check, a real defect, the independent review, an explicit pause or preserved user work.
- When every outcome has passed review and required checks, the Runner integrates and delivers. Do not hold delivery for polish.
