# Engineering methods

[How Crucible works](HOW-IT-WORKS.md#the-engineering-method)

How Crucible works on your project: who is responsible for what, how your rules reach the agents, and what counts as evidence.

## Ownership and review

| Responsibility | Evidence |
| --- | --- |
| Developer | Own the accepted ticket and any repair. Commit the integrated candidate and retain focused author evidence. |
| Contributor | Implement a scoped part in a separate worktree. Hand the committed result and its evidence back to the owning Developer. |
| Verifier | Review the exact candidate against acceptance and project standards. Return concrete findings with source or evidence references. |
| Runtime | Execute required project checks, retain results and confirm the update to the local target. |

For changed behavior, the Developer uses the adapted `implement` and `tdd` methods. Choose a public interface, observe the expected failure before editing when possible, and implement the smallest passing slice. Retain the command, tested revision and observed output. The Verifier reads those records. A failing run on the pre-fix commit or with only the fix reverted can establish RED after the edit. Other deliberate breaks establish that a check can detect the fault. The RED-first order comes from the role instructions and generated `AGENTS.md`. The runtime gates on independent review and required check results. Existing behavior can be verified in place. [Implementation skill](../skills/worker/implement/SKILL.md) · [TDD skill](../skills/worker/tdd/SKILL.md)

The Verifier applies the adapted `code-review` method, assessing standards and scope in the same review. The project can configure several independent first passes. The runtime combines findings and returns required repairs to the Developer. For a team, the assembled candidate gets its own review and required evidence. See [skill routing](SKILLS.md#developer-and-verifier-routing).

A project can add a review guide, a `REVIEW.md` at the repository root. The Verifier gets it as it stands at the base commit, the same for all three CLIs. It never lowers the blocking bar or the brief's acceptance.

## Architecture and invariants

An invariant is a project rule that must keep holding as the code changes. It can cover a public contract, a state transition or a guarantee shared by several modules. [Invariant or check?](RULES-AND-CHECKS.md) tells project owners when to use one instead of a check. Record it under `## Invariants` in the root `ARCHITECTURE.md` or as a named invariant in [docs/invariants/*.md](REFERENCE.md#architecture-invariants). The architecture skill asks for a real caller, a breaking example and the check and tier that would catch it, or a reason to rely on review. ADRs in `docs/adr/` explain consequential decisions. The architecture method also reads house rules from `architecture.rules` or `.factory/architecture.md`, then the owner's global house rules when present. [Architecture skill](../skills/worker/architecture/SKILL.md) · [Architecture reader](../src/checks/architecture.ts)

### From the record to the assignment

| Format | Example | How the reader uses it |
| --- | --- | --- |
| Numbered list item | `1. **Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Reads the index and invariant text from the invariants section. |
| Bold numbered paragraph | `**1. Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Normalizes the same index and title. |

The parser accepts a level-two or level-three `Invariants` heading, including a numbered heading such as `## 2. Invariants`. It can also pick up later bold-titled entries in either form when they continue the section's numbering. Use one section when writing new invariants. The assignment may warn about gaps or duplicates. A list indented under an invariant's text, such as its steps, belongs to that invariant.

Both the Developer and Verifier get an `architecture` field built from the assignment worktree. It contains the paths to `ARCHITECTURE.md` and the ADR directory when present, and an `invariants` array of `{index, rule}` entries, with `scope` on an invariant that has a `scope:` line. The Developer gets the global invariants in full and only the titles of the scoped ones, in `titles`: a line each, under the file that has the text. When it hands in its commit, Crucible gives it the text of those that its changes fall under, in the same session. When a candidate goes to review, the Verifier's list is narrowed to the global invariants and those whose scope the candidate touches; the rest are listed in `outOfScope`. See [architecture invariants](REFERENCE.md#architecture-invariants). Both roles are instructed to read the source. [Assignment prompt](../src/agents/copilot.ts)

If intake and the owner agree a new or updated architecture, the Orchestrator attaches the complete documents to the brief or foundation outcome. The runtime seeds those files before the Developer starts and passes the seeded commit and paths as `agreedDocuments`. The Developer builds from that text. The Verifier compares the candidate with the seeded commit and flags unauthorized changes to invariants, formulas or decisions. [Document seeding](../src/temporal/root-assignment.ts)

### What review and the runtime check

| Step | Responsibility |
| --- | --- |
| Intake | The planning turn gets the recorded invariants with their scopes and holds the request and every assumption against them. If the request conflicts with a recorded invariant, ask the owner whether to keep the invariant and adjust the request, or change the invariant. Only an explicit decision change goes in `changesDecision` as an invariant number. The brief also keeps the invariant names of that time, so the approval follows its invariant when the numbers shift. A plan that says in plain words that a recorded rule is changed, without `changesDecision`, is refused before a Developer starts. Acceptance calls for updating the relevant record. |
| Developer | Read the full architecture and relevant ADRs, preserve applicable invariants and their checks, and reconcile the records with any behavior change. For a new invariant check, show it fails on a deliberate break. |
| Verifier | Trace a real production caller for each supplied invariant and try another route or repeat an operation against existing state. Report `held`, `violated` or `changed` with code evidence. Another way beside the one an invariant describes is `violated`, also when its text doesn't forbid it, unless the ticket's `changesDecision` or an owner's ruling names the invariant. Flag a broken decision or a weakened or bypassed check. Assess a new check's sensitivity from retained evidence. |
| Runtime | Ask a Claude or Codex Verifier once more, in the same session, when it reports an invariant as `held` beside words that doubt it. Reject a missing invariant report or any `violated` status even if the verdict says `pass: true`. A `changed` status needs the index in `changesDecision`, or the owner's [change on the running ticket](REFERENCE.md#change-an-invariant-on-a-running-ticket), and a changed path at `ARCHITECTURE.md` or under `docs/adr/` or in `docs/invariants/*.md` in the candidate diff. The runtime uses the seeded commit as the comparison base when present. The Verifier judges the meaning of the change. When the ticket's candidate rewrites a recorded rule that nobody named, it goes to the Orchestrator before any repair, because no repair can approve it. |

Built-in invariant enforcement uses the invariants supplied in the Verifier's assignment. The runtime reads the reported statuses and checks any required record path in Git. Executable architecture checks come from the project's configured `checks`. A project can include architecture lints, invariant tests or tagged test selections in those commands. [Verdict handling](../src/checks/invariant-verdict.ts) · [Runtime assessment](../src/temporal/activities.mjs) · [Worked invariant example](SKILL-WORKFLOW.md#follow-an-invariant-from-intake-to-repair)

## Project guidance and repair history

| Artifact | How it is used |
| --- | --- |
| `CONTEXT.md` and `GLOSSARY.md` | Agents read project memory before substantial work and use the glossary's domain terms in decisions, code and tests. The Developer keeps `CONTEXT.md` current in the candidate. The Verifier checks material memory changes against the code. |
| `AGENTS.md` | `crucible init` creates it if missing. It lists the project commands, tells agents to add or update tests for changed behavior and observe a failing test before the fix, and points to `checks` for the actual project configuration. |
| Findings ledger | The runtime keeps findings and rulings in Crucible state by bound tracker URL, or by intake and outcome for local tickets. Repair prompts give the Developer and Verifier a bounded history. Triage reads the ledger. A second rejection in the same classified mechanism asks for a class-wide fix. A third can stop source repair for replanning. A Verifier can reopen a settled point by citing the acceptance line or invariant the ruling contradicts. |
| `.factory/lessons.md` | Controlled intake points to this file when present. Worker prompts include its first 40 lines. Repair guidance asks for at most two actionable one-line lessons when a pattern or ruling generalizes. The Verifier reviews lessons for accuracy and usefulness. The runtime rejects a changed lessons file over 40 lines. |

[Project memory guidance](../prompts/roles/project-memory.md) · [Init template](../src/init.ts) · [Findings ledger](../src/checks/findings-ledger.ts) · [Lessons](../src/checks/lessons.ts)

## Project quality

The captured `checks` are the project's delivery policy. Coverage, mutation testing and other measurements are configured commands; the top-level `coverage` and `mutation` settings add thresholds to theirs. The runtime reports missing required evidence as unresolved. A matching passing receipt can be reused after the runtime verifies its inputs.

Mark slower integration commands `full` and focused commands `fast`. The runtime checks the candidate and makes sure the candidate that reaches the target still has valid evidence. See [project checks](REFERENCE.md#project-checks) and [local verification](REFERENCE.md#local-verification).
