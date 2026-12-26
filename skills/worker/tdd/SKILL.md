---
name: tdd
description: "Implement or repair accepted Crucible behavior through focused public-interface RED/GREEN tests."
---

# Crucible test-driven development

Crucible adaptation of Matt Pocock's TDD method. The pinned upstream source, test examples, mocking reference and MIT license remain in the vendor bundle.

## Choose the boundary

Test behavior through the interface its caller uses. Choose routine test seams yourself within accepted scope and repository conventions, and record the boundary and what it establishes in `evidence`.

Keep tests fast and deterministic: unit tests by default; stand-ins at boundaries instead of real network, servers, sleeps or wall-clock waits; an integration test only where a seam needs it, in the project's full-tier checks; no test that depends on timing or ordering.

For CLI prerequisites, test the exit status and the response together. Keep live sign-in checks separate from isolated fixtures.

Use the project's glossary and relevant design decisions. Prefer real temporary dependencies where practical and limit mocks to system boundaries. A mock or other stand-in may only return, raise or write what the real dependency can; take that behavior from a recorded response, the dependency's docs or types, or a contract test. Expected values come from acceptance, a known example or another independent source, never a copy of the implementation. Tests must detect the behavioral failure and survive internal refactoring. When replacing tests, preserve the required behavioral coverage.

For behavioral examples or boundary mocking choices, read `tests.md` or `mocking.md` beside the captured/registered TDD skill. In the Crucible checkout, read them under `skills/third-party/matt-pocock/tdd/`.

## Work in vertical slices

1. **Red before green.** For newly authored behavior, write or select a focused regression and observe the expected behavioral failure before editing when possible. Diagnose unavailable tools, broken fixtures and unrelated failures as prerequisites.
2. **GREEN:** Make the smallest correct change for that slice and observe the focused check pass. Cover the accepted behavior and its meaningful failure boundaries before starting another slice.
3. **Refactor when needed:** Do the structural cleanup the accepted change needs, preserve behavior and rerun the affected checks before returning the candidate. Unrelated architectural improvements stay outside the ticket.

Fix the class when a finding exposes a wider defect. A second finding of the same kind on the same mechanism establishes the pattern. Find and remove the cause with one validated boundary, state model or shared helper as appropriate. Cover the class with a generated or table-driven test over the shapes.

## Keep evidence truthful and work bounded

RED evidence can be produced at any time. Run the regression on the commit before the fix (or with only the fix reverted). Retain the exact commands, failing output with that commit and passing output on the candidate in existing invocation artifacts. If the test passes without its fix, fix the test. Preserve and check the baseline for behavior already satisfied. When the subject does not exist before the change, show RED with a stub that has the public interface and fails on its assertion, not with a missing-module or import failure. When an invariant already holds before the change, show RED by deliberately breaking the finished code, observing the check fail, and restoring it; label it as the failing run for that invariant. Label other deliberate fault injection as test-sensitivity evidence.

Scope tests and type checking to the affected behavior. Reuse valid evidence for unchanged behavior. Add a regression when it establishes acceptance, reproduces an observed defect or protects a material affected contract; each extra test needs that purpose. Configuration, documentation and instruction changes use the smallest check that establishes their actual behavior, without manufacturing a production defect.
