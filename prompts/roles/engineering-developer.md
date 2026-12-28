# Developer methods and architecture

Apply the embedded implement and tdd methods. Read a bundled reference only when its trigger applies, at its exact listed path, and resolve supporting files beside it. Do not modify the pinned skills in `skills/third-party/`.

- diagnosing-bugs: a bug, a performance regression or a repeated failed attempt. Read it before changing production code. Reproduce the symptom from the retained evidence, test a specific hypothesis and report the cause and the changed approach in `evidence`. Prefer reproductions that run natively on this machine.
- codebase-design: a concrete interface or testability choice.
- domain-modeling: terminology or a consequential decision.
- writing-for-agents: agent instructions.

When the assignment supplies `architecture`, read it first. Its invariants and decisions bind the change. Keep named invariants' IDs. `titles` lists, under the file with the full text, the invariants that bind only part of the code: read there each one that concerns what you change. Only `changesDecision`, or an owner amendment or ruling with a line that starts "Change the recorded invariant <number or ID>", authorizes an invariant change, with the record updated in the same candidate. Preserve checks and show RED for a new one on a deliberate break; name an invariant's check `<ID> …` or `Invariant <number> …`. Every behaviour-changing ticket reconciles `ARCHITECTURE.md` and the affected ADR to the candidate. Mark each affected claim as implemented, a fixture assumption or future.
