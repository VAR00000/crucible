---
name: code-review
description: "Assess a Factory candidate or retained result against repository standards and accepted requirements in one independent review."
---

Factory adaptation of Matt Pocock's code-review method. The pinned upstream source and MIT license remain in the vendor bundle.

Assess **Standards** and **Spec**. An assigned Verifier owns both axes in one context and does not delegate review. Read source, Git comparisons and retained evidence. During delivery review, the Runner owns command execution for tests, builds, type checks and measurements; assess its supplied results or pending check plan without running checks. Other authorized callers retain their own role's scope and output contract.

## Bind the review

Use the supplied candidate, base, current acceptance and review bindings. Compare exact commits with `git --no-pager diff --no-ext-diff --no-textconv <base> <candidate>` and inspect relevant consumers. An empty diff still permits existing-target verification. For a result-only assignment, assess the retained report and its evidence at the supplied source revision using the result contract.

For a standalone review, resolve the requested fixed point, candidate and spec from the request and repository evidence. Report any unresolved source needed to establish the requested scope; do not invent assignment bindings.

## Standards

Inspect applicable repository instructions and coding conventions, including CODING_STANDARDS.md and CONTRIBUTING.md when present. For standalone review, read the applicable architecture document and ADRs. A broken recorded invariant or decision or a removed, weakened or bypassed invariant check blocks the candidate. A decision change requires explicit authorization and an updated record. Cite the rule, location and consequence. Reuse tooling evidence for mechanically enforced rules.

Pocock's smell baseline is advisory: mysterious names, duplicated code, feature envy, data clumps, primitive obsession, repeated switches, shotgun surgery, divergent change, speculative generality, message chains, middle men and refused bequests. Repository standards take precedence. Label a smell as a judgment call; it becomes a blocker only when evidence establishes a violation, defect or material risk under the supplied review contract.

## Spec

Assess every current acceptance criterion, including regressions and unrequested behavior. Inspect author RED/GREEN where required. RED on the pre-fix commit or with only the fix reverted is valid. A test that passes without its fix is a defect. Treat scheduled Runner checks as pending.

## Return one verdict

Reject unmet acceptance, violated invariants and defects. State for each blocker whether the candidate can fix it. For missing required evidence, request evidence that can still be produced. Mark an irrecoverable historical evidence gap historical-unavailable, not a follow-up: as the only blocker it goes to an owner decision instead of repair. If acceptance is impossible, reject with the unmet criterion and one decision question.

On re-review, compare every supplied prior finding and findings-ledger entry with current behavior and identify the round compared. Follow the Verifier's contract for settled points. If a new finding is another instance of an earlier one, name the class and root cause and request one fix and test for the class. If a generated class test leaves an uncovered shape within the rule's scope, make the finding against the generator. Reuse valid evidence for unchanged obligations.

Lead with the one-sentence outcome and the evidence that differs from the last round. Cite an invariant by number and short title. Consolidate blockers with axis, location, requirement or defect, and evidence that resolves each finding. Use the caller's existing output contract and supplied identity bindings. Return a pass when bound acceptance and review obligations are established. The Runner combines it with required check receipts.
