# When a watcher wakes you: triage

## 1. Read before acting

From `crucible superagent brief <event> --as <name> --json`:
- Use `holdType` and the goal and ticket to identify what is waiting.
- Read `proposal.suggestions` and `whyNotApplied` before applying a proposed ruling.
- Read all `reviews` and `findings` in order. The pattern across rounds tells you what kind of problem it is.

## 2. Classify

| Pattern across rounds | Class | Action |
| --- | --- | --- |
| Different real defects, each with a concrete failing case inside the acceptance | Legitimate rigor | Leave it. Two or three rounds are normal for a hard ticket. |
| Same *kind* of finding, a new example each round; Developer patched the example | Undefined term / format | Decide the rule, bounded. Check the Orchestrator's proposed ruling: if it is a simple decidable rule, apply it. |
| Same security/robustness class, ever more exotic cases | Unbounded class | Scope decision: what must hold, closed list checked, accepted residual risk, "judge only by these". **Reject any ruling that says "any/every representation"**; it makes things worse. |
| "endpoint busy", "address in use", budget exceeded only when two tickets run | Machine contention | Report the contention. Ask the owner to set `exclusive: true` for a check that owns a shared resource. |
| The held check reports a missing command or package in a clean checkout | Check setup | Have the owner check `crucible config --json` for dependency warnings. Re-check the recorded command once the prerequisite is restored. If the command needs editing, ask the owner to commit the correction and restart the request. |
| Verifier demands evidence nobody can produce (live CI, original-source proof, provider vintages) | Unattainable evidence | Owner decision on what counts as met locally. Fix the brief for next time. |
| Findings about behaviour the ticket never asked for; a new lint rule each round | Scope creep / arms race | "Outside acceptance: follow-up ticket." End the arms race with a closed list of agreed rules. |
| Worker waits on a permission / network prompt | Permission | **Not yours.** Tell the human exactly what is asked. |
| Orchestrator asks a product question | Question | Answer from documents and the owner's earlier choices; otherwise ask the human. |

## 3. Decide who answers

- Covered by documents, earlier owner answers, or it only *tightens or clarifies* without changing the product → you answer, and report it.
- Changes what the product does or how it reads to users (style rules, what gets rejected, what gets shown) and nothing settles it → the human. Give your recommendation and the cost of waiting (which tickets are stuck behind it).
- The owner said this project runs "without you" → never answer for them; recommend.

## 4. Write the answer

A scoped ruling is the `decision` text in the JSON file sent through `crucible superagent answer <event> decision.json --as <name>`. Use `reason` for the evidence and read the event's brief before writing. Structure the ruling as follows.

```text
Owner <scope decision | ruling> for #<n> (outcome "<key>").

<Two sentences: what happened across the rounds and why it is not converging.>

The requirement, as the owner means it:
A. ...
B. ...
C. ... (closed list)

Out of scope by owner decision, not findings now or later in this stage: ...
<If relevant: the residual risk that is accepted, in one sentence, and where to note it (ADR "Notes").>

For the candidate: keep what is already implemented and tested; do not add further ...; make sure A-C hold with
one generated test each through the real entry point; both checks pass within budget.

For the Verifier: judge this class only by A-C. A case outside them is not a finding and not a follow-up.
All other acceptance criteria of #<n> are unchanged and reviewed normally.
```

Rules for rulings:
- **Bounded.** A closed list or a decidable rule. If you cannot state the boundary, you are not ready to rule.
- **Never weaken silently.** If the decision relaxes something the owner asked for, say so in the first line and take it to the human unless documents cover it.
- **Keep finished work.** Do not order rework of what passed.
- **One decision, one class.** Do not bundle unrelated changes; add at most a one-line reminder of a standing rule.
- **Before applying an Orchestrator's proposed ruling, read its "Now refused" list.** That is the real effect on the product. Tell the human about side effects in plain words ("'U.S.' and 'Dr.' would be rejected").

## 5. After answering

- Confirm it resumed (`step` changes from "Waiting for your decision").
- Leave a note and take the next queued event or end this wake.
- If the same class comes back **once** after your ruling, your ruling was not bounded enough. Do not wait for round three: replace it with a tighter scope decision and say in your report that the first ruling was your mistake.
- Prepare a defect report when Crucible should have settled or routed the issue sooner. [Reporting Crucible defects](crucible-bugs.md)

## Timing rules of thumb

- Step in at the **second** repeat of a class. Crucible does the same: a finding the Verifier marks as an undefined term goes to the Orchestrator for a ruling at once, repairs stop at the second rejection of one class at the same spot, and the proposed ruling reaches the owner as a plain three-line card with one recommended action. It is not applied without the owner unless `triage.autoApply` is on. Each extra round costs 15–30 minutes.
- A proposed ruling is not automatically a good one. Before applying it, check that it is **bounded** (closed list or decidable rule, explicit out-of-scope line) and read its "Now refused" list; replace it with your own scope decision when it keeps the class open.
- One ticket at nine rounds means the brief was wrong. Fix the *next* brief, not just this ticket.
- A stuck ticket blocks its dependents. Always tell the human what is waiting behind a pending decision.
