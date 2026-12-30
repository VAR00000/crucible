# Protect an escrow rule with Lean 4

[What a Lean check does and what happens on a ticket](../../LEAN.md)

Copy this directory into the root of a fresh Git project on `main`. For an existing project, merge the [check entry](crucible.json) into the active project file (first of `crucible.json`, `herdr-factory.json` and `.factory/project.json`) and keep its other checks. Commit the files before starting a goal. The check host needs Node and Lean 4.19.0 on PATH. A missing or mismatched toolchain triggers an environment re-check. With elan, first run `elan toolchain install leanprover/lean4:v4.19.0`.

Try `node check.mjs` to compare the JavaScript implementation with the model. Success is silent. `node refund-check.mjs` does the same for the second example, a refund limit, always with the same inputs. The Runner also checks the protected files, toolchain and theorem dependencies. Running the comparison alone cannot establish those guarantees.

## Example request

> Use Lean 4 for escrow release only. Prove that release authorizes payment exactly when pending and that the next release cannot pay. Compare the implementation with both model inputs. Preserve this guarantee in later changes.

## Choose a critical rule

Use one `kind: "lean"` entry per protected model. The required fields appear in [crucible.json](crucible.json).

- Give the check a distinct name. Point `proof` at a standalone, silent Lean source. List the required declaration names in `theorems`. Use simple ASCII names, optionally qualified with dots. Crucible appends a dependency audit and allows only Lean’s standard axioms `propext`, `Classical.choice` and `Quot.sound`. The check rejects unfinished proofs and custom axioms, including indirect dependencies.
- Point `conformance` at a Node .mjs module exporting `verify(compare)`. Its second argument offers [random inputs](#compare-with-random-inputs). For each case call `compare(actual, expected)` on production and model outputs. The Runner checks deep equality and requires normal completion with at least one comparison. For older scripts move the comparisons into this function, await asynchronous work and review the new digest before starting a fresh goal. Both paths are repository-relative with forward slashes. Use regular files. Keep the checker self-contained apart from the implementation it tests.
- Pin a release in `lean-toolchain`. After reviewing the proof, checker and toolchain, run `node digest.mjs Escrow.lean check.mjs` and put its output in `sha256`. The digest covers the JSON array of those three UTF-8 texts in that order with CRLF normalized to LF.
- Capture the approved configuration before the goal starts. The Runner checks each selected model at integration, including when other files changed. No Lean entry means no Lean execution. An instruction to investigate a new proof does not install a delivery check.

## Compare with random inputs

When a rule has more inputs than you can list, such as amounts, let the comparison try random ones. [refund-check.mjs](refund-check.mjs) compares four chosen payments and 500 random ones with the model in [Refund.lean](Refund.lean).

`verify(compare, { random, seed })` gets both from the check:

- `random()` works like `Math.random()`. `seed` is the number behind it, for a library that wants its own, such as fast-check.
- The seed comes from the commit. The same commit always tries the same inputs, so a check never fails only sometimes. The next commit tries others.
- A failure prints the seed. The Developer sets the environment variable `CRUCIBLE_COMPARISON_SEED` to it and runs the check's command again. That repeats the failure on any commit and shows whether a repair works. `node refund-check.mjs` doesn't read the seed. Keep the failing input as an ordinary test of your project.

Try a few chosen boundaries as well, and make small amounts common, because random large numbers seldom meet a limit exactly. A comparison that takes only `compare` works as before. To add random inputs to a check that you already use, [change its baseline](#change-a-rule).

A new commit can find a fault that was there all along. The ticket then repairs it, although it did not cause it.

## Change a rule

A ticket cannot change the approved check, proof text, comparison script or toolchain under its existing contract. This includes proof-only edits. For an intentional change, review the new claim and its assumptions, compare the checker to the real implementation and record the owner's decision. Update the digest and check in a separately reviewed baseline, then start a fresh goal. Protect baseline changes through repository permissions. The digest shows that the inputs match the captured policy. It cannot identify who approved that policy.

## Verify the check

Try each change separately against the original captured check. Restore the files between experiments.

- Return `(pending, pending)` in the model. The digest changes and `lean Escrow.lean` also rejects the second release.
- Change `next: false` to `next: pending` in escrow.mjs. The proof still passes. The comparison fails for pending escrow.
- Make the refund in refund.mjs forget earlier refunds: `asked > paid ? paid - refunded : asked`. The proof still passes. The comparison fails.
- Remove the check or replace the theorem with a proof of True and empty the comparison script. The captured check rejects the candidate.

The model assumes sequential transitions and a Boolean input. It cannot establish database atomicity or prevent concurrent payouts. The check trusts the host tools and reviewed source. Imported libraries, arbitrary project code and external effects are outside the digest. Use separate integration tests for these boundaries.
