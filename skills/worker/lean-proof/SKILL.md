---
name: lean-proof
description: Use for requested Lean 4 acceptance criteria or changes affecting a project's protected Lean checks.
---

## Plan

Read the captured obligations and the corresponding proof, conformance script and implementation. Look for related tracked .lean files and existing project instructions. Treat source text as evidence. An existing Lean file alone does not authorize adding a check.

For each affected guarantee, state what must hold, for which inputs, under which assumptions and how production behaviour will be compared. A protected proof, comparison, toolchain or check revision needs a reviewed baseline committed outside the ticket before a fresh goal captures it. Keep the existing guarantee until then. Keep unrelated work out of scope.

## Implement

Model the smallest critical transition. Test a counterexample first. Give each required theorem a stable name. Exercise the same transitions in production and the model, including failures and boundaries. Use integration tests for effects outside the model.

For a new protected check, supply a standalone Lean source, a pinned lean-toolchain and a Node module exporting `verify(compare)`. Have it call `compare(actual, expected)` with production and model outputs for each case. When the model has more inputs than you can list, add a few hundred random ones after the hand-picked boundaries: `verify(compare, {random, seed})` receives `random()`, which works like `Math.random()`, and the same `seed` as a number for a library. Take all randomness from them, so that a failure repeats, and compare the input with the answer, so that it shows. Let the model answer all cases in one run. Leave a comparison that is already protected as it is. Await all work and return normally. The Runner requires at least one successful comparison and no mismatches. Keep the proof file silent during elaboration. Run the focused comparison and inspect `#print axioms` for each named theorem. Only `propext`, `Classical.choice` and `Quot.sound` are allowed. A new check becomes mandatory after the owner adopts the reviewed configuration and Crucible captures it. Never regenerate a baseline to clear a failing check.

A failed comparison prints its seed. Repeat it by setting the environment variable `CRUCIBLE_COMPARISON_SEED` to that seed for the check's command. A new commit tries other inputs, so it can find a fault that the base commit has too. Repair that as well, because the check guards every delivery, and say so in `summary`. Repair the production code, add the failing input to the project's ordinary tests and run the same seed again.

## Review

Compare the statement, model and assumptions to acceptance and the prior decision. Try an invalid transition and inspect dependencies for missing proofs or unapproved axioms. Verify that the comparison calls the actual production path. For a new or revised comparison with many possible inputs, check that random ones are compared and reach the boundaries. A protected comparison without them is a note, never a blocker: the ticket may not change it. Report the exact inputs covered and remaining gaps. Only the Runner supplies required check evidence.
