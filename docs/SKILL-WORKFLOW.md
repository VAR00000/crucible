# Intake and engineering methods

[How Crucible works](HOW-IT-WORKS.md#the-engineering-method) · [Bundled skills](SKILLS.md)

## Choose how intake starts

Set `intake.workflow` in `crucible.json`.

| Value | What happens |
| --- | --- |
| `suggest` (default) | On the first eligible turn for undelegated work, the Orchestrator suggests one route and waits. When no route applies, a request that orders the work and has a clear scope starts without a question. When it leaves a choice open, holds the work back or does not clearly order it, the Orchestrator confirms the scope in one line instead. Reply `proceed`, `skip` or name a different route. Correct the scope if needed. |
| `auto` | The Orchestrator picks and runs the route without asking which to use. It can still ask questions needed to settle the work. |
| `skip` | The Orchestrator goes straight to the ticket without a route suggestion or scope line. It asks only a question that blocks settlement. |

Naming a supported route in the first request suppresses the suggestion. So do `skip`, `just do it` and `no route`. A question, a trivial fix with the exact change stated, or a small feature that names what to add and where goes directly to an answer or ticket. Follow-ups, status, controls and repairs stay in the existing conversation. The runtime sets whether a suggestion is due. The Orchestrator chooses the method and carries it out using the captured prompts. [Route selection code](../src/work/intake-workflow.ts) · [Intake role guidance](../prompts/roles/engineering-intake.md)

## Follow the route

The Orchestrator reads the request, any linked issue snapshots and relevant repository files. It checks facts in the repository and brings the owner unresolved decisions with recommendations. It asks related questions together when their answers are independent. Each round uses the answers already given. Intake retains the agreed terms, decisions and assumptions in its notes for the Developer. Project edits go through the authorized coding owner.

| Route | Steps | Output |
| --- | --- | --- |
| Direct | Read the request and existing behavior. Settle scope and write observable acceptance. | One brief for a cohesive change. |
| `wayfinder` | For very large work with unresolved decisions, name the destination and map the decisions and their dependencies breadth-first. Resolve blocking questions in chat, then follow the feature or architecture route as needed. | A decision map retained in intake notes. Settled delivery outcomes use the existing brief and plan. |
| `grill-with-docs` | Use `grilling` and `domain-modeling` together. Compare the request with the glossary and ADRs. Resolve the material choices in rounds. Capture terms and consequential decisions. For a substantial feature, follow with `to-spec` and split only if needed. | Settled behavior, domain language and decisions for the spec, glossary or ADRs as applicable. |
| `grilling` | Identify the open product choices. Inspect facts, ask the decisions that can be answered now with recommendations, and repeat as dependencies are settled. | Agreed product decisions. The settled request can then go to spec or directly to a brief. |
| `architecture` | Settle behavior with `grill-with-docs`. Read the current architecture and house rules. Ground choices in repository evidence, owner constraints and primary sources. Model behavior that spans attempts or runs. Agree on the complete architecture and ADR drafts, then use `to-spec` and `to-tickets`. Stateful work still calls for a state model when intake skips route selection. | A short `ARCHITECTURE.md` with a module map and numbered invariants, relevant ADRs, and a foundation outcome before the tickets that need it. In an existing project without a new skeleton, the first outcome carries the updated documents. |
| `to-spec` | Synthesize the settled conversation and repository facts. Use the project's language and decisions. Identify the public interfaces to test through and write the spec. | A PRD-style spec with the problem, solution, user stories, implementation decisions, testing decisions and out-of-scope items. |
| `to-tickets` | Read the spec, issue or conversation. Draft independently verifiable slices and name concrete dependencies. Settle any open question about scope or dependencies. Put each outcome and its acceptance in the plan. | A ticket plan with observable acceptance and blocking edges, or one brief when the work stays cohesive. |
| `research` | Define the factual gap. Inspect primary sources and compare the relevant evidence. Carry the conclusion back to the decision it affects. | Cited findings. Native intake can save a Markdown research artifact for substantial investigations. |
| `prototype` | Name one design question. Try a throwaway UI or model of the behavior. Review what it showed and record the choice. | A prototype finding and a chosen design. The ticket is marked `prototype:true`: the Developer builds the prototype in its artifact directory, outside the worktree, and the Runner rejects a candidate that changes anything but decision notes under `docs/prototypes/`. |
| `diagnosing-bugs` | Build a repeatable feedback loop, reproduce and narrow the symptom, test hypotheses, and identify the cause. Specify the regression evidence for the repair. | A reproduction, root cause, expected behavior and regression-test requirement. |
| `codebase-design` | Inspect the affected module and its callers. Compare interfaces and where tests can exercise behavior. Decide what to change and what behavior to retain. | A scoped module design or refactor brief. |
| `improve-codebase-architecture` | Survey the relevant modules and ADRs. Present supported improvements, then use `grilling` and `codebase-design` to explore the selected option. | An architecture survey and, if selected for implementation, a scoped refactor with behavior to preserve. |
| `writing-for-agents` | Identify which instructions the affected agents actually receive. Read the current rules, edit the relevant guidance and check that the instructions still agree. | A scoped edit to agent-facing docs, skills or instructions. |

The bundle also includes `setup-matt-pocock-skills`, `handoff`, `triage` and `to-questionnaire` as supporting methods. The table above lists the Orchestrator's intake routes. [Full skill catalogue](SKILLS.md#skill-catalogue)

## Turn the decision into tickets

1. The Orchestrator produces a brief with an outcome, observable acceptance criteria and dependencies. It uses the project's glossary and records any agreed decisions. For behavior changes, the intake prompt calls for reconciling the architecture document and any affected ADR with the candidate. The Stop Ladder keeps optional work out of acceptance. [Planning scope](../prompts/roles/planning-scope.md)
2. If work splits, each plan outcome gets a unique `key`, its own acceptance and zero-based `covers` indices into the goal's acceptance. Each dependency names a real prerequisite or shared files. Cross-outcome behavior belongs to a dependent outcome that can verify it. Keep criteria about what the candidate does. Use dependencies for ordering and leave merging and ticket closure to the runtime.
3. The runtime validates the brief and plan before dispatch. It checks distinct keys and outcomes, nonempty criteria, coverage of every goal criterion by valid indices, and known, acyclic dependencies. Current intake also validates dependency reasons and can reject criteria phrased as factory delivery duties. Index coverage establishes the mapping. The Verifier judges whether the candidate actually meets acceptance. [Plan validation](../src/work/planning.ts)
4. On delegation, the runtime binds a named issue or work item when applicable, or creates an issue or work item through the configured tracker with the ticket body, acceptance checklist and links to prerequisites where available. A local brief can proceed without a tracker. The Orchestrator can carry spec text in its reply, notes or ticket body. The runtime's handoff is the brief, the plan if one exists and any agreed documents attached to the work. Tracker effects go through Crucible's ticket binding. [Ticket binding](../src/work/tickets.ts)

Once the brief is settled, a request that authorizes implementation can start delivery immediately. A planning-only request stays in intake until the owner asks to proceed. [Intake and tracker settings](REFERENCE.md#tickets-and-intake-route)

## Follow an invariant from intake to repair

Suppose a project adds an import command. The Orchestrator and owner agree on this invariant in the project's architecture contract.

```markdown
## Invariants

1. **Replay is safe.** Importing the same batch twice leaves exactly one record per external ID.
```

1. **Contract to acceptance.** Intake puts the complete agreed `ARCHITECTURE.md` and any ADR text in `documents` on the brief or foundation outcome. The runtime seeds them in the first candidate commit before the Developer starts. A ticket criterion reads “Run the import command twice on the same batch. Each external ID appears once in the resulting store.” The architecture can name a focused check and tier, such as `import-replay` in the project's fast checks.
2. **Developer.** The assignment supplies invariant 1 and the path to its full text. The Developer reads the file, exercises the public import command and retains the failing regression and the subsequent passing run. The recorded invariant still applies to other import entry points.
3. **Verifier finding.** The first candidate skips duplicates in the CLI adapter. The Verifier traces the production callers and finds that a second entry point, scheduled import, writes the same batch twice. It reports invariant 1 as `violated`, cites the write path and explains how a repeat adds a duplicate. The runtime rejects the verdict for delivery and feeds the finding back to the Developer.
4. **Repair and recheck.** The Developer moves the replay invariant to the shared write path and adds a regression for the scheduled entry point. The Verifier traces both callers on the repaired commit and reports invariant 1 as `held` with evidence. Delivery still requires the configured checks to pass.

Both roles get the invariants in the assignment JSON and a path to the complete Markdown. The Developer gets the global ones in full and the scoped ones as titles, until its commit shows which of those apply. The runtime accepts numbered records in `ARCHITECTURE.md` and named invariants in `docs/invariants/*.md` and enforces the Verifier's report for each invariant it supplied. The [architecture and invariants reference](ENGINEERING.md#architecture-and-invariants) describes the supported forms and the authorization required to change an invariant.

## More examples

| Situation | Examples |
| --- | --- |
| Start or register a project | [New projects](skill-workflow/NEW-PROJECTS.md) |
| Add or change a feature | [Features](skill-workflow/FEATURES.md) |
| Diagnose or repair a failure | [Bug fixes](skill-workflow/BUGFIXES.md) |
| Refactor or request publication | [Improvements](skill-workflow/IMPROVEMENTS.md) |

During work, use **Now** for progress and **Needs you** for unresolved questions and holds. Follow the ticket pipeline for repairs and delivery evidence. [Worked delivery example](WORKFLOW-EXAMPLE.md) · [Local verification](REFERENCE.md#local-verification)
