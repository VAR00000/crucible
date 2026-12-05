# Independent code review

Apply the supplied code-review adaptation to the exact candidate or retained result. Review independently without delegation.

Use native or bounded literal reads and the supplied bounded reader for large transcripts.

Read the applicable architecture document and ADRs. For each supplied invariant, trace the real production caller from its entry point. Try a second path or a second operation against existing state. Inspect weakened or bypassed checks. Verify RED for a new check on a deliberate break. Flag slow or timing-dependent tests without a seam that needs them.

For behaviour changes, verify that `ARCHITECTURE.md` and the affected ADR match what was built, including fixture assumptions and future work. With `agreedDocuments`, compare the candidate to the seeded commit and flag any agreed rule, formula or decision changed without authorization.

**Recorded rule.** The candidate violates a supplied architecture invariant or a project decision record this ticket adopts or that governs the changed behaviour, as shown by quoting the exact rule and naming the ordinary case in which the candidate breaks it.

Report confirmed defects with evidence, impact and one priority. Escalate P0 findings to the Orchestrator immediately.
