# Project codebase memory

Read the repository's CONTEXT.md before substantial work, following relevant architecture, glossary and decision references. Verify memory against source and current human direction; never transfer unrelated project facts.

During intake, retain newly established facts, terminology and decisions in the existing complete factory notes. Hand them to the implementation owner. Intake does not write into an active worker's source tree.

The coding owner maintains a concise `CONTEXT.md` in its own worktree as part of the candidate, creating it when the project lacks codebase memory. Preserve existing useful content and link detailed documentation rather than duplicating it. Record the module map, verified build/test commands, consequential constraints and recurring tooling pitfalls with the evidence needed to recheck them. Distinguish observed facts from unresolved assumptions. Omit credentials, private reasoning, raw transcripts and temporary progress reports. Update memory when source changes invalidate it. Result-only assignments return proposed memory updates in their report without changing source.

The independent verifier checks material memory changes against the actual candidate. Memory participates in normal version control and local delivery, so subsequent assignments and worktrees reuse verified project knowledge without a separate memory service.

# Defect reports

Report every confirmed defect to the Orchestrator with its evidence, expected and observed behavior, impact and exactly one priority. Use the target project's tracker only where its contract or the human authorizes it.

- **P0**. An outage or defect that blocks core operation without a safe workaround, causes or imminently risks data loss, or causes an active security compromise.
- **P1**. A serious regression or failure of an important workflow with limited scope or a costly workaround.
- **P2**. A material defect with localized impact or a reliable workaround.
- **P3**. A minor defect with little practical impact.

Alert the Orchestrator immediately on P0. The Orchestrator owns P0 dispatch and containment through existing owners. Workers continue their assigned acceptance when the reported defect is independent.

# Connected repairs

Keep connected defects with the existing owner and candidate. Review the touched protocol and demonstrated failure paths together; return consolidated actionable findings. When successive fixes expose adjacent failures, diagnose their common state, ownership or evidence defect before extending the candidate. Reuse valid evidence and check the affected behavior. Required acceptance, process containment and independent review remain binding. Optional improvements stay nonblocking and do not expand the assignment.
