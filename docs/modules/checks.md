# Checks

The Runner's evidence: checks, verdicts, budgets and remote CI.

## CHECKS-001

**The Runner judges a verdict, not the Verifier's `pass`.** A missing, violated or unauthorized invariant report rejects the candidate whatever `pass` says.
check: test/invariant-verdict.test.ts "a verdict is rejected for a violated, unflagged, unrecorded or missing invariant whatever pass says"

## CHECKS-002

**A candidate never lowers its own bar.** Coverage baselines come from the target branch. A public CI export also takes its workflow files from there, and the candidate may add publication exclusions but not remove one.
check: test/coverage-check.test.ts "the ratchet reads its baseline from the target branch, so a candidate cannot lower it"
check: test/remote-ci.test.ts "candidate additions, changes and deletions under .github are dropped from the pushed tree"
check: test/remote-ci.test.ts "a candidate can add exclusions but cannot remove a trusted base exclusion"

## CHECKS-003

**Nothing is exported to public CI before the public scan passes.** A refusal reports a count, never the matched text.
check: test/remote-ci.test.ts "a public scan refusal fails with a count only and publishes nothing"

## CHECKS-004

**Remote CI touches only temporary branches under its own prefix.** In the project's own remote, a branch that someone else moved stays as it is; a public export clears every old branch under its prefix.
check: test/remote-ci.test.ts "only the exact temporary ref is pushed and cleanup preserves a ref moved by someone else"

## CHECKS-005

**Unknown spend is shown as unknown.** Usage a provider did not report or that has no price is never counted as free.
check: test/cost-budget.test.ts "a run that ends without reported usage counts as usage unknown, apart from runs still in flight (#795)"
check: test/cost-budget.test.ts "a dollar limit warns once a day about usage it cannot price instead of treating it as free"

## CHECKS-006

**An approved rule change belongs to the rule, not to its number.** Numbers shift when rules are added or removed. The approval follows the rule's name, and it ends when the rule is gone.
check: test/invariant-verdict.test.ts "an approved rule change follows its rule when the numbers shift, and never passes to another rule (#1048)"
