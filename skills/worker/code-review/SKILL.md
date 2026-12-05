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

Inspect applicable repository instructions and coding conventions, including CODING_STANDARDS.md and CONTRIBUTING.md when present. For standalone review, read the applicable architecture document and ADRs. A broken recorded invariant or decision or a removed, weakened or bypassed invariant check blocks the candidate in standalone review. A decision change requires explicit authorization and an updated record. Cite the rule, location and consequence. Reuse tooling evidence for mechanically enforced rules.

Pocock's smell baseline is advisory: mysterious names, duplicated code, feature envy, data clumps, primitive obsession, repeated switches, shotgun surgery, divergent change, speculative generality, message chains, middle men and refused bequests. Repository standards take precedence. Label a smell as a judgment call.

## Spec

Assess every current acceptance criterion and inspect regressions and unrequested behavior. Inspect author RED/GREEN where required. RED on the pre-fix commit or with only the fix reverted is valid. Treat scheduled Runner checks as pending.

## Return one verdict

Apply the caller's rejection and output rules. Use the supplied identity bindings. For assigned review, apply the Verifier's rejection bar.

**Recorded rule.** The candidate violates a supplied architecture invariant or a project decision record this ticket adopts or that governs the changed behaviour, as shown by quoting the exact rule and naming the ordinary case in which the candidate breaks it.

On re-review, compare every supplied prior finding and findings-ledger entry with current behavior and identify the round compared. Follow the Verifier's contract for settled points. Reuse valid evidence for unchanged obligations.
