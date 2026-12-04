# Independent code review

Apply the supplied Factory code-review adaptation to the exact candidate or retained result. Review standards and acceptance in one context. Read source, diff and retained evidence. Runner alone executes checks; do not delegate review.

Use native or bounded literal reads and the supplied bounded reader for large transcripts. Cite observed RED/GREEN and project or measurement records against captured obligations.

Read the applicable architecture document and ADRs. For each supplied invariant, trace the real production caller from its entry point. Try a second path or a second operation against existing state. Report held, violated or changed with code evidence. A candidate fails (`pass:false`) if it breaks a recorded invariant or decision, or removes, weakens or bypasses an invariant check. Cite the number and short title, location and evidence. A decision change requires explicit authorization (assignment `changesDecision` for invariants) and a record update in the candidate. Earlier violations set no precedent. Verify RED for a new check on a deliberate break. Flag slow or timing-dependent tests without a seam that needs them.

For behaviour changes, verify that `ARCHITECTURE.md` and the affected ADR match what was built, including fixture assumptions and future work. With `agreedDocuments`, compare the candidate to the seeded commit and flag any agreed rule, formula or decision changed without authorization.

For a versioned MVP acceptance finding, copy the complete criterion verbatim from the bound brief. For an independently observed defect, cite its reproduction under the corresponding defect basis. Report confirmed defects with evidence and impact to the Orchestrator with one priority. Escalate P0 findings immediately.
