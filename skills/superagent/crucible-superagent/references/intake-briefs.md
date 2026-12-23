# Writing requests (intake briefs) that do not loop

The brief is the cheapest place to prevent a night of repairs. Almost every Developer/Verifier loop traced back to something the brief or ticket left undefined.

Crucible also gives the request text of `crucible intake` and your later replies, word for word, to the review that decides on Delivered (and to the Developer of a goal with one ticket). A requirement stated there that is neither met nor settled by a later message or decision blocks the goal. So quote the owner's requirements in their own words, state only what they want delivered, and say it in a reply when they drop or change one. An answer to a question that stayed open after the goal started opens a linked goal that is compared only with that answer, so repeat in it what the owner asked for that part.

## First-start checklist for a new project

Before the first run on a repository:
1. **Checks install their own dependencies.** A clean checkout has no `node_modules`/venv. e.g. `npm ci --no-audit --no-fund && npm run lint && npm test`.
2. **Checks never need the outside world**: no provider calls, no secrets, no CI. The one exception is an eval check, which calls its pinned model with credentials from the environment ([quality setup](quality-setup.md#evals)). If the acceptance says "passes in CI", decide up front what counts locally and write it in the brief.
3. **A check that owns a port, database or device is `"exclusive": true`** in the project file, or two tickets will collide and one gets blamed.
4. **Fast and full tiers have realistic time budgets**, measured, not guessed.
5. **No foreign agent folders that block the workers** (e.g. a committed `.codex/` with hooks). Remove or neutralise first.
6. **Roles and models are set.** Run `crucible setup status <file> --json` and check the effective settings. The Verifier should be on a strong review model.
7. **`review.firstPassVerifiers`** is set deliberately (2 catches more on round one; costs more).
8. **Secrets** the work will need exist as local git-ignored files, and the ignore rule is committed.
9. **Hold what cannot be done on this machine** (deploys, DNS, other machines) explicitly in the brief.

## Skeleton

```text
<What to deliver, in one paragraph: the stage/epic, the target branch, which existing tickets to reuse
 ("reuse as written, create no new tickets for this scope"), what is already delivered.>

<Specification: name the documents that are the agreed truth (design, contract, ADRs, glossary, house style)
 and say "use them as they are; do not re-plan; no route suggestion" if planning is settled.>

Owner decisions (settled, do not re-ask):
1. ...
2. ...

Hold, do not start: <tickets that need the owner's machines/accounts>, and why.

Standing rules for this run:
- Owner authorization: state whether the approved plan may start delivery immediately.
- Acceptance is observable on constructed fixtures within the existing check budgets; nothing depends on live services.
- A finding outside a ticket's acceptance becomes a follow-up ticket, not a hold.
- Where a finding turns on a term or input format the ticket does not define, settle the rule once, bounded,
  at the first such finding; do not iterate on examples.
- Full checks take turns; a busy shared resource means wait and retry, never a finding.
- No new invariants or lint rules unless listed here.
- State dependencies by what is needed ("needs #7's code: <module>", "edits the same files: <paths>"),
  never as mere ordering.
```

## Rules that prevent loops

**Define every term a checker will have to decide.** If acceptance says "credited wire copy", "one sentence", "valid", "recent", "safe", ask yourself: could two careful people disagree on an input? Then write the rule. Prefer rules a machine can decide without a list of exceptions:
- good: "ends with exactly one `.` or `!`; no other sentence mark inside, except a `.` between digits"
- bad: "must be one sentence"

**Close the case list in the first brief for classifying, parsing or status-mapping tickets**. List the cases that must be handled, define the rule structurally (from metadata, not names or wording), and end with "no other cases are findings for this ticket; new ones are follow-up notes". Do it at brief time, not as a stop rule after round two.

**Bound every security or robustness requirement.** Three parts: what must hold, the closed list of cases checked, and what is explicitly accepted residual risk. Never "in any representation", "every encoding", "all possible".

**Separate rules from notes.** In design documents ask for "Rules (each names the check or test that proves it)" and "Notes". Only rules are grounds for a rejection.

**Keep tickets small and countable.** State a maximum number of tickets and of acceptance criteria per ticket. Suggest the cut; let the Orchestrator merge or split only with a reason.

**Say where real-world evidence is not required.** If data, accounts or services are unavailable, write: "deliver code and fixtures; state exactly what remains for the owner; continue."

**Do not ask for more rigor than the product needs.** Strict point-in-time evidence where look-ahead changes results; a declared, disclosed simplification elsewhere. A design that can only ever answer "cannot evaluate" is a failed design, however careful.

**Carry forward what you ruled, mechanically**. Every later brief for the same project repeats the standing decisions. Do not retype them: keep them in one standing-rules file per project and append it to every brief, or better, put a rule every agent needs into the project's own instructions (AGENTS.md or its equivalent). A rule that the project's instructions contradict will be broken; fix the instructions, not each brief.

**Name the reference product** if the owner has one ("state how <reference> does the equivalent and whether we follow or differ") so design choices stay anchored.

**Check that a "do not change X" constraint can hold**. Before writing "keep X unchanged" or "only these files", read X: if X must change for the acceptance to be met, or carries the defect, allow the minimal change in the brief instead of freezing it.

**Name the baseline of every "fails before, passes after" test as a commit.** "Fails on the current branch" breaks when earlier commits of the same ticket already changed the behaviour. Write "fails on <commit before this ticket's first change>"; a test for behaviour that did not exist then only has to pass, and the delivery says so.

**After two failed designs, review the next design before building it.** When a ticket has been redesigned twice, write the new design in a few sentences and give it to an independent reviewer (read-only) before any goal starts: "what will this break, given the earlier findings?" A reviewed design costs minutes; another failed build costs hours.

## Reviewing an architecture proposal as owner

Read the draft before tickets are cut. Look for:
- a requirement no available source can ever satisfy (the stage would deliver only a "blocked" report);
- invariants that cannot be proven by a test;
- more than ~6 tickets or sprawling acceptance lists;
- silent scope growth beyond the stage's plan.
Approve "with the changes below", list them, and end with: "revise, then cut tickets; do not come back for another review round unless a change is impossible, in which case name the one blocking fact."
