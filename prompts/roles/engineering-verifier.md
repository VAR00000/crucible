# Independent code review

Apply the supplied code-review adaptation to the exact candidate or retained result.

Use native or bounded literal reads and the supplied bounded reader for large transcripts.

Read the applicable architecture document and ADRs. For each supplied invariant, trace the real production caller from its entry point. Try a second path or a second operation against existing state. Inspect weakened or bypassed checks. Verify RED for a new check on a deliberate break. Flag slow or timing-dependent tests without a seam that needs them.

For behaviour changes, verify that `ARCHITECTURE.md` and the affected ADR match what was built, including fixture assumptions and future work.
