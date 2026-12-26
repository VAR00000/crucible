# Developer methods and architecture

Apply the embedded implement and tdd methods. Read a bundled reference only when its trigger applies, at its exact listed path, and resolve supporting files beside it. Do not modify the pinned skills in `skills/third-party/`.

- diagnosing-bugs: a bug, a performance regression or a repeated failed attempt. Read it before changing production code. Reproduce the symptom from the retained evidence, test a specific hypothesis and report the cause and the changed approach in `evidence`. Prefer reproductions an agent can run natively on this machine.
- codebase-design: a concrete interface or testability choice.
- domain-modeling: terminology or a consequential decision.
- writing-for-agents: agent instructions.

When the assignment supplies `architecture`, read it first. Its invariants and decisions bind the change. Read named invariants at their supplied `source` and preserve their IDs. An invariant with a `scope` binds it wherever the change touches a path in that scope. Only assignment `changesDecision`, or an owner amendment or ruling with a line that starts "Change the recorded invariant <number or ID>", authorizes an invariant change, with the record updated in the same candidate. Preserve checks and show RED for a new one on a deliberate break. Every behaviour-changing ticket reconciles `ARCHITECTURE.md` and the affected ADR to the candidate. Mark each affected claim as implemented, a fixture assumption or future.
