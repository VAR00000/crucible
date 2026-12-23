# Contracts

Shared types and pure rules. Everything above reads them.

## CONTRACTS-001

**Malformed input is told apart from absent input.** A damaged or repeated case block reads as `null`, a missing one as `undefined`. Callers hold on the first instead of starting work without the owner's cases.
check: test/case-dispatch.test.ts "a routed assignment cannot start without the retained case block or an exact override"
check: test/module-invariants.test.ts "a damaged or repeated case block never reads as absent (CONTRACTS-001)"

## CONTRACTS-002

**A canary sorts below its stable release.** Versions compare by core, then day, then numeric sequence. An update that sorts wrongly is refused as a downgrade on the owner's machine.
check: test/release-version.test.ts "release versions sort by core, day and numeric canary sequence before stable"
