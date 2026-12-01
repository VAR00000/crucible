---
name: tdd
description: "Implement or repair accepted Factory behavior through focused public-interface RED/GREEN tests."
---

# Factory test-driven development

Factory adaptation of Matt Pocock's TDD method. The pinned upstream source, test examples, mocking reference and MIT license remain in the vendor bundle.

## Choose the boundary

Test behavior through the interface its caller uses. Choose routine test seams autonomously within accepted scope, repository conventions and explicit controls; record the boundary and what it establishes in existing evidence. Reuse settled decisions. Only consequential unresolved requirements or authority need the existing clarification or coordination path.

Keep tests fast and deterministic: unit tests by default; stand-ins at boundaries instead of real network, servers, sleeps or wall-clock waits; an integration test only where a seam needs it, in the project's full-tier checks; no test that depends on timing or ordering.

Use the project's glossary and relevant design decisions. Read the supplied codebase-design reference for a concrete interface or testability question. Prefer real temporary dependencies where practical; limit mocks to system boundaries. Expected values come from acceptance, a known example or another independent source, never a copy of the implementation. Tests must detect the behavioral failure and survive internal refactoring.

For behavioral examples or boundary mocking choices, read `tests.md` or `mocking.md` beside the captured/registered TDD skill. In the source tree, read them under `vendor/matt-pocock/.github/skills/tdd/` in the supplied Factory bundle root.

## Work in vertical slices

1. **Red before green.** For newly authored behavior, write or select a focused regression and observe the expected behavioral failure before editing when possible. Diagnose unavailable tools, broken fixtures and unrelated failures as prerequisites.
2. **GREEN:** Make the smallest correct change for that slice and observe the focused check pass. Cover the accepted behavior and its meaningful failure boundaries before starting another slice.
3. **Refactor when needed:** The Developer owns necessary structural cleanup within the accepted change. Preserve behavior and rerun affected checks after the cleanup. Complete it before submitting the candidate for independent review; unrelated architectural improvements stay outside the assignment.

Fix the class when a finding exposes a wider defect. A second finding of the same kind on the same mechanism establishes the pattern. Find and remove the cause with one validated boundary, state model or shared helper as appropriate. Cover the class with a generated or table-driven test over the shapes.

Choose the next slice from the observed result. Consult diagnosing-bugs for bugs or repeated failures and retain the actual cause and changed approach.

## Keep evidence truthful and work bounded

RED evidence can be produced at any time. Run the regression on the commit before the fix (or with only the fix reverted). Retain the exact commands, failing output with that commit and passing output on the candidate in existing invocation artifacts. If the test passes without its fix, fix the test. Preserve and check the baseline for behavior already satisfied. Label other deliberate fault injection as test-sensitivity evidence.

Scope tests and type checking to affected behavior and explicit author obligations. Reuse valid evidence for unchanged behavior. Add a regression when it establishes acceptance, reproduces an observed defect or protects a material affected contract; each extra test needs that purpose. Configuration, documentation and instruction changes use the smallest check that establishes their actual behavior, without manufacturing a production defect.

Stop implementation when acceptance and focused author obligations are satisfied. Return the committed candidate and evidence through implement. One independent Verifier reviews source, standards, acceptance and retained evidence; it does not edit or execute tests. The Runner owns required delivery checks and configured measurements. Pending Runner checks remain pending. Repair consolidated concrete findings and rerun only affected author checks; broader runs require an explicit project obligation or a concrete gap that narrower checks cannot establish.
