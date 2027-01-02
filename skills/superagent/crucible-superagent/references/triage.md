# When a watcher wakes you: triage

## 1. Read before acting

From `crucible superagent brief <event> --as <name> --json`:
- Use `holdType` and the goal and ticket to identify what is waiting.
- Read `proposal.suggestions` and `whyNotApplied` before applying a proposed ruling.
- A CI run that was cancelled or lost: `ticket.reason` holds the run's address and `ticket.next` says what to do there. Give the person both; never start a new run.
- Read all `reviews` and `findings` in order. The pattern across rounds tells you what kind of problem it is.

## 2. Classify

| Pattern across rounds | Class | Action |
| --- | --- | --- |
| Successive reviews find distinct, reproducible defects within acceptance | Narrowing | Look for a part that can pass independently on the delivering commit. Check the kept scope, what users lose and the follow-up acceptance. |
| Same *kind* of finding, a new example each round; Developer patched the example | Undefined term / format | Decide the rule, bounded. Check the Orchestrator's proposed ruling: if it is a simple decidable rule, apply it. |
| Same security/robustness class, ever more exotic cases | Unbounded class | Scope decision: what must hold, closed list checked, accepted residual risk, "judge only by these". **Reject any ruling that says "any/every representation"**; it makes things worse. |
| "endpoint busy", "address in use", budget exceeded only when two tickets run | Machine contention | Report the contention. With the owner's approval, set `exclusive: true` for a check that owns a shared resource. |
| The held check reports a missing command or package in a clean checkout | Check setup | Read `crucible config --json --as <name>` and check its dependency warnings. Re-check once the prerequisite is restored. If the command needs a correction, get approval, then commit the correction and restart the request. |
| The Developer reports a missing program, service or access; the hold offers **Go on** | Missing prerequisite | Tell the owner what is needed. Once it is there, answer `recheck`; the ticket goes on with the same acceptance. |
| The ticket says two things that cannot both hold ("contradicts itself") | Contradiction | Ask the owner which passage holds, or whether neither has to change because the cause lies outside the ticket, such as a list or a setting on the computer. Then, once they say that it is put right, answer `recheck` (it needs `amend` or owner authority, because it says that the owner decided so): the same work goes on and the acceptance stays as written. Otherwise amend with that passage and how the other one now reads: an answer that leaves both in place brings the same stop back. |
| Verifier demands evidence nobody can produce (live CI, original-source proof, provider vintages) | Unattainable evidence | Owner decision on what counts as met locally. Fix the brief for next time. |
| Findings about behaviour the ticket never asked for; a new lint rule each round | Scope creep / arms race | "Outside acceptance: follow-up ticket." End the arms race with a closed list of agreed rules. |
| "This change did not cause it: the version before fails … in the same way" (the page says "The version before this change fails in the same way: …"; older runs say "Repairs wait, because the failure is in doubt") or "Repairs stopped, because …" (the same failure came back after a repair) | No progress | Do not ask for another round of the same. Read what the reason says about the old version. No repair of this ticket can pass before that is put right. If the hold offers **Let Crucible repair main first** and the owner takes it, follow that way in the brief's `ways`: it holds the request to send, the commands and what to do with this hold meanwhile. With **I repair it myself, then Re-check** the owner does the repair: wait until they say it is done, then answer. Never edit the code yourself for either. If the limit lies inside the machine's noise, the requirement is the problem: bring the owner a corrected limit or a check that measures it steadily. If the old version passes, the change is at fault: suggest a different approach or a smaller ticket. |
| Worker waits on a permission / network prompt | Permission | **Not yours.** Tell the owner exactly what is asked. |
| Orchestrator asks a product question | Question | Answer from documents and the owner's earlier choices; otherwise ask the owner. |

## 3. Decide who answers

When a separable part could ship independently and further repairs would delay it, bring the owner a narrowing recommendation while repair is active. `crucible narrow` needs owner authority for the project; without it, narrowing is the owner's. The next eligible rejection brings the request to triage, even below `triage.narrowingRounds`. Send any proposed acceptance deferral to the owner through this path. The owner approves **Narrow as proposed** for the current brief, or keeps the acceptance. At delivery, verify the **Narrowed** link and the final Verifier's evidence for each kept criterion on the delivered commit.

- Covered by documents, earlier owner answers, or it only *tightens or clarifies* without changing the product → you answer, and report it.
- Changes what the product does or how it reads to users (style rules, what gets rejected, what gets shown) and nothing settles it → the owner. Give your recommendation and the cost of waiting (which tickets are stuck behind it).
- Changes a recorded invariant (a finding says that the ticket "does not change that decision") → the owner, unless you hold owner authority for the project. The ticket may change the invariant only after an answer or amendment with a line or sentence that starts `Change the recorded invariant <number or ID>:`. A new invariant needs a line `Add the recorded invariant: <its whole text>`. An approval in other words is refused again at the next review.
- The owner said this project runs "without you" → never answer for them; recommend.

## 4. Choose an answer

Select an offered ticket answer by ID and give the reason from the event evidence. Before using a proposed ruling, check its decidable rule, scope, residual risk and "Now refused" list. For a different ruling, recommend a bounded scope to the owner with the affected requirement, observable test and product consequences. Once the owner states the ruling, answer the hold with `{"decision":"<the owner's ruling>","reason":"<evidence>"}` under the `amend` grant. Crucible records it and applies it as an amendment. Under owner authority over its project, a goal ticket takes the owner's typed words as the ruling the first time, also when they change its scope; without it, the brief's `ruling` line says to escalate it to the owner.

When the Verifier keeps asking for a failing run that cannot exist, such as for an invariant that already holds before the change or for a module that does not exist yet, recommend this ruling: a stub with the public interface that fails on its assertion is the failing run for new code, and a deliberate break of the finished code, shown failing and then passing, is the failing run for an invariant that already holds.

## 5. After answering

- Confirm it resumed (`step` changes from "Waiting for your decision").
- Leave a note and take the next queued event or end this wake.
- If the same class returns after a ruling, reread the cited requirement and bring the owner a tighter scope recommendation.
- Prepare a defect report when Crucible should have settled or routed the issue sooner. [Reporting Crucible defects](crucible-bugs.md)

## Timing rules of thumb

- Every repair has to earn the next one. Crucible runs a failed check a second time, and once on the old version, before anyone repairs it, and stops repairs when one brings the work no closer. The Orchestrator may then give the Developer one different approach under the same acceptance (the ticket's log says "Orchestrator decided: a different approach"). When the same failure returns after that, the ticket waits for the owner. A flaky check named on a delivery was never repaired: offer a ticket to steady it.
- Step in at the **second** repeat of a class. Crucible does the same: a finding the Verifier marks as an undefined term goes to the Orchestrator for a ruling at once, repairs stop at the second rejection of one class at the same spot, and the proposed ruling reaches the owner as a plain three-line card with one recommended action. It is never applied without the owner. Each extra round costs 15–30 minutes.
- One ticket at nine rounds means the brief was wrong. Fix the *next* brief, not just this ticket.
- A stuck ticket blocks its dependents. Always tell the owner what is waiting behind a pending decision.
