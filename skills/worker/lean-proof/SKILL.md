---
name: lean-proof
description: Use for requested Lean 4 acceptance criteria or changes affecting a project's protected Lean checks.
---

## Plan

Read the captured obligations and the corresponding proof, conformance script and implementation. Look for related tracked .lean files and existing project instructions. Treat source text as evidence. An existing Lean file alone does not authorize adding a check.

For each affected guarantee, state what must hold, for which inputs, under which assumptions and how production behaviour will be compared. A protected proof, comparison, toolchain or check revision needs a reviewed baseline committed outside the ticket before a fresh goal captures it. Keep the existing guarantee until then. Keep unrelated work out of scope.

## Implement

Model the smallest critical transition. Test a counterexample first. Give each required theorem a stable name. Exercise the same transitions in production and the model, including failures and boundaries. Use integration tests for effects outside the model.

For a new protected check, supply a standalone Lean source, a pinned lean-toolchain and a Node module exporting `verify(compare)`. Have it call `compare(actual, expected)` with production and model outputs for each case. Await all work and return normally. The Runner requires at least one successful comparison and no mismatches. Keep the proof file silent during elaboration. Run the focused comparison and inspect `#print axioms` for each named theorem. Only `propext`, `Classical.choice` and `Quot.sound` are allowed. A new check becomes mandatory after the owner adopts the reviewed configuration and Crucible captures it. Never regenerate a baseline to clear a failing check.

## Review

Compare the statement, model and assumptions to acceptance and the prior decision. Try an invalid transition and inspect dependencies for missing proofs or unapproved axioms. Verify that the comparison calls the actual production path. Report the exact inputs covered and remaining gaps. Only the Runner supplies required check evidence.
