# Architecture decisions

Status: architecture interview complete, including the follow-up decisions. The original fourteen decisions remain accepted with the explicit refinements below. The user subsequently delegated implementation.

| ID | Accepted decision |
| --- | --- |
| Q1 | Build an independent Windows/Herdr factory. Reuse suitable personas and rules without a compatibility layer for the previous engine, and preserve the existing factory. |
| Q2 | Originally required GitHub Copilot CLI for every role. Superseded by the accepted [Copilot/Codex backend specification](CLI-BACKEND-ADAPTER-SPEC.md), whose implementation is now authorized. The released runtime remains Copilot-only until full adapter qualification. |
| Q3 | Give each temporary atomic team one independently verifiable outcome to own through delivery. |
| Q4 | Configure delivery authority once per project. Default to local integration until remote PR or merge delivery is configured. |
| Q5 | Resolve ordinary ambiguity through recorded minimal in-scope assumptions. Keep unavailable external prerequisites open for resumption. |
| Q6 | Use exactly one end-to-end coding developer plus one on-demand independent verifier per team. No separate mandatory team lead. |
| Q7 | Use a bounded whole-job queue with three concurrent jobs initially and a configurable limit. Prove one delivered job before enabling concurrency. |
| Q8 | Use one integration queue per repository. Ready jobs advance independently; their owners resolve integration problems. |
| Q9 | Treat required failures as internal repair events. Delivery requires verified working results; do not lower required gates to obtain a pass. |
| Q10 | Retain ownership through repair, investigation and session replacement without renewed approval. Document meaningful findings and fixes. |
| Q11 | Use Copilot role instructions plus a thin TypeScript/Node runner and one SQLite file. Reuse Herdr execution rather than importing a harness framework. |
| Q12 | Take goals and supplied issue links/text directly through the orchestrator in Herdr. Defer automatic GitHub/Azure DevOps watchers. |
| Q13 | Run one selected repository at a time in v1. All job slots serve it; select other configured .NET/Python repositories sequentially. |
| Q14 | Continue after closing the Herdr window while runtime and machine remain available. Resume unfinished authorized work when the factory starts, after reconciliation. Explicit stops stay stopped; cancellation stays cancelled. No Windows service or autostart is required. |
| Q15 | Resolve consequential product ambiguities autonomously within the original delegated goal, recording the decision. Do not turn these decisions into recurring user questions or expand the goal's authority. |
| Q16 | When switching repositories, safely suspend unfinished work before activating the next repository; do not wait for executing jobs to finish their entire assignments. Retain ownership and recoverable work. |
| Q17 | Use Matt Pocock's grill-with-docs workflow both for this architecture discussion and future intake of substantial goals. Refine the goal before delegation; do not repeat the interview during autonomous delivery. |
| Q18 | Selecting a repository again automatically resumes its unfinished authorized jobs after reconciliation. Explicit pauses and cancellations remain stopped. |
| Q19 | Version 1 implements and proves local delivery only. Remote PR and remote merge delivery are future extensions. |
| Q20 | Superseded by Q35: the original design required a separate explicit handoff after intake. |
| Q21 | Closing a worker pane/tab is a recoverable interruption. Durable stops must be expressed through the factory's pause/stop or cancel controls, including instructions to its orchestrator. |
| Q22 | A diagnosed contradiction in required acceptance that cannot be resolved within the goal becomes Waiting for a requirement change. Retain the assignment, report the contradiction and resume condition once, and avoid repeated attempts until relevant input changes. |
| Q23 | Use earlier factory code as design reference. The current role instructions define requirements. |
| Q24 | Reuse relevant engineering expertise and quality rules. Network and CI policy comes from the selected project; do not inherit the old factory's offline-only or no-GitHub-Actions restrictions. |
| Q25 | Allow user edits to a job worktree while the job is explicitly paused. Resume only after inspecting those changes and invalidating affected evidence; factory writers must be stopped before the worktree is handed over. |
| Q26 | Use Matt Pocock's stack with Factory-owned `implement`, `tdd` and `code-review` adaptations. Retire UB-mode from fresh instructions while preserving historical captures and evidence. Existing configured project gates remain binding under Q29-Q31. |
| Q27 | Autonomously repair pre-existing failures of required checks when the smallest necessary repair is a prerequisite to the assigned delivery. Record the reason; do not perform unrelated cleanup or weaken checks. |
| Q28 | Treat explicit corrections to active work as authorized amendments. Safely interrupt affected execution, preserve useful work, revise the brief and invalidate affected evidence. Separate new goals still require intake and explicit delegation. |
| Q29 | Scope quality repairs and evidence to changed behavior and relevant neighboring code. Preserve explicitly required project checks and reuse valid receipts. Broader campaigns require a configured obligation or a concrete gap that narrower checks cannot establish. |
| Q30 | Require mutation evidence when the captured project policy or an applicable configured trigger requires it. Run it against stable affected behavior. Missing configured tools cannot silently fall back; documentation-only work does not acquire unrelated mutation obligations. |
| Q31 | Adopt the researched substitutes as planned candidates: Stryker.NET for C# mutation, Coverlet measurements with ReportGenerator reporting and an exact CRAP gate, and jscpd structural similarity for duplication. Pin compatible versions and validate documented mappings before using them as delivery evidence; matching threshold numbers does not establish identical upstream metrics. |
| Q32 | Limit .NET support in v1 to SDK-style C# projects, alongside Python. Legacy non-SDK projects and other .NET languages are deferred. |
| Q33 | Use the native Copilot CLI for the main conversation and automatically open visible worker tabs in Herdr. Workers are watched; instructions and corrections go through the main Copilot session. Its model activity remains inside configured capacity. The installed CLI does not provide a qualified same-runtime native attachment to headless workers; their views follow actual retained output. |
| Q34 | Consolidate factory commands and worker notifications in the existing native Copilot extension. Use Herdr's built-in terminal controls and remove the separate factory MCP transport. Preserve durable runner ownership, captured-human delegation, pauses, quality gates and local delivery. |
| Q35 | The native orchestrator owns the entire handoff: a settled human goal starts automatically without an `implement` keyword or renewed approval. An explicit discussion/planning-only request persists until the human asks to proceed. Existing work never needs reauthorization. Show actual worker activity and agent names in Herdr. |
| Q36 | Open new workers as split panes beside the Orchestrator in the same tab. Keep each pane's agent name visible in the Agents list. Closing a watch pane keeps it hidden until requested again; execution controls remain in the main conversation. |
| Q37 | Keep the existing human-facing Orchestrator available independently of background coordination. Use short foreground waits and retained receipts, preserve newer human instructions over stale coordinator results, and recover unanswered turns after frontend restart. Reuse the current runner, capacity reservation and native tools; no permanent overseer or additional MCP layer. |
| Q38 | Model and reasoning presets are adjustable defaults. The human can use Copilot's picker or request changes through the Orchestrator. Preserve current session choices on resume; retain project role choices for subsequent launches without restarting existing workers. Validate supported model/reasoning pairs and report actual applied settings. |
| Q39 | Retain normal foreground Copilot capabilities, skills and configured integrations, with factory controls added. Execute short authorized operations directly and verify effects. Implementation uses the existing developer owner and independent verifier. Bounded read-only native helpers consume configured capacity, cannot become competing writers or nested workers, and do not create human turns. Handle unavailable connectors individually; preserve existing authorization and scoped background roles. |
| Q40 | Select engineering skills through the existing roles. Grill-with-docs is the default reasoning workflow for new work; a complete request can require zero questions. Ask only unresolved material product decisions after investigating facts. Status, controls, clear operations and delegated repairs use their existing paths without renewed intake. |
| Q41 | Incorporate requested PR creation as a foreground follow-up, including a useful description and verification of actual publication. Ordinary factory delivery remains local. Automatic PR delivery for every job and remote merge remain separate extensions. |
| Q42 | Keep specifications and outcome breakdowns in existing retained notes, repository documentation and Herdr jobs by default. Publish human-facing artifacts to GitHub or Azure DevOps when requested, using available configured tools. Do not introduce another authoritative execution tracker. |
| Q43 | Allow bounded research and small isolated prototypes to settle concrete uncertainties within the current goal. Broader architecture surveys, retrospectives and human setup wizards require a matching request. Preserve counted helpers, the coding owner and planning-only intent. |
| Q44 | Show each actual Developer and Verifier as a separate named Herdr agent session with the full native Copilot interface. Open them as split panes using Herdr's existing controls. This supersedes Q36's watch-view dismissal behavior: closing a real worker pane interrupts its process, and normal recovery resumes authorized work; pause/cancel remain durable stops. Keep one writer and independent verification. |

The orchestrator coordinates teams. It does not create an internal multi-developer swarm or a repeated planning-approval chain. Supporting expertise is invoked only for concrete needs.

Q40–Q43 record the accepted engineering-skills decisions.

## Delegated engineering decisions

Choose the smallest reliable installed Herdr/Copilot adapter, the local lifecycle and persistence details, ownership fencing, retry/backoff mechanics, worktree paths and normal repository commands. The specification supplies a minimal design for these details; they do not reopen the interview.

Compatible tool versions, test-runner integrations and source-to-measurement mappings are engineering decisions within the accepted gates. Qualify them on native Windows before claiming support. The C# research does not establish a Python coverage or mutation implementation; qualify that stack separately under the same required outcomes.

Recovery must preserve one writer, reconcile actual state and retain evidence. No retry threshold abandons work or renews user authorization. An unavailable external prerequisite is Waiting, not Delivered. User stop and cancellation remain distinct.

The earlier implementation's design questions are settled. Installed runtime behavior, provider access, quality-tool mappings and end-to-end delivery remain implementation proof obligations. Acceptance of the design does not claim those checks passed or authorize implementation by itself.

## Autonomous orchestration interview

Status: accepted revision. Implementation and native qualification are complete for the documented profiles. Delegate by default through temporary coding teams that can delegate further and inherit tools. Avoid phrase-specific routing and arbitrary worker ceilings. Q44–Q50 supersede the earlier fixed-team, helper-count, nesting and tool restrictions where they conflict. Q51–Q52 govern visible workflow reporting and the current Pocock-based engineering method. Earlier qualification remains evidence for its recorded instruction and runtime versions.

| ID | Accepted direction |
| --- | --- |
| Q44 | The LLM interprets the goal and selects applicable skills and useful subtasks. Do not add phrase-specific routes for cases such as “review my branch.” Test ordinary requests as examples of general orchestration behavior. |
| Q45 | Remove arbitrary factory-imposed worker ceilings. Enable useful collaboration instead of prescribing a fixed team size. Explicit user instructions, provider availability and actual execution evidence remain relevant to the agent's decisions. |
| Q46 | The Orchestrator normally delegates substantial investigation, review and implementation, remaining accountable for assembling and checking the result. Short questions and straightforward operations can be handled directly. A skill calling for independent reviewers should normally receive them without another user request. |
| Q47 | Temporary teams may include multiple implementers in separate worktrees when the work separates usefully. One accountable integration owner coordinates their contributions and the final result; the team is chosen from the work rather than a fixed roster. |
| Q48 | Recognize available workflow updates and refresh the running foreground safely, preserving its conversation and active work. Make the actually loaded instruction version observable so a merged capability is not silently mistaken for one already active in the user's session. |
| Q49 | Delegated agents may delegate further when useful. Do not impose an arbitrary nesting ceiling. Each parent remains accountable for its delegates and results, and the Orchestrator can observe the full team. Favor useful parallel contributions rather than minimizing agent count. |
| Q50 | Delegated agents inherit the native tools and configured integrations available to their assignment, subject to role contracts and platform permissions. The independent Verifier reads source and evidence; the Runner executes required checks. Implementers work in isolated assigned workspaces. |
| Q51 | The Orchestrator reports the current activity/phase, skill or method in use, responsible agents, intended outcome, observed result and next step. Report meaningful transitions, delegation/results, repairs and blockers in the existing conversation; preserve a readable summary on reconnect. Base claims on actual execution evidence, distinguish selected guidance from an executed tool, and avoid requiring the human to inspect worker logs to understand progress. Phase names describe the evolving work, not a hardcoded sequence of mandatory stages. |
| Q52 | Apply Factory-adapted Pocock implementation, TDD and review throughout the team workflow. Developers choose routine test boundaries, record meaningful focused RED/GREEN evidence and perform necessary refactoring within acceptance. One independent Verifier assesses the assembled deliverable; the Runner executes configured checks and collectors. Preserve scope, tool mappings, non-applicability and evidence obligations. Contributor-local passes alone do not establish the combined result. Report actual progress through Q51. |

A foreground session opened before a skill update can retain the earlier prompt and review directly without loading the skill or attempting delegation. Check the loaded instructions and recorded tool calls before diagnosing a capacity rejection. A fixed helper ceiling conflicts with the accepted collaboration model.

## CLI backend adapter

All Q1–Q22 of the design interview are accepted. The [specification](CLI-BACKEND-ADAPTER-SPEC.md) defines required parity and native acceptance; partial implementation does not qualify a release.

Use one installation-wide startup JSON with provider-specific model/effort tuples, native Copilot and Codex TUIs, and provider-scoped session IDs. Preflight before immediately cutting over the selected instance's affected sessions. Fence exact old processes, preserve dirty source and valid evidence, reconcile uncertain effects, then continue the same assignment. Preserve pauses and unrelated instances. No provider fallback, credential copying, new scheduler or weakened checks.

The accepted implementation sequence puts the full adapter before Glassbox, skill freshness, security review and automated retrospectives. [ADR 0004](docs/adr/0004-cli-backend-independent-assignment-recovery.md) and [ADR 0005](docs/adr/0005-global-cli-backend-configuration.md) retain the recovery and configuration decisions.

## Temporal replacement interview

The user accepted the first four architecture decisions. These are settled design choices, not authorization to perform the production migration:

- **T1: Full runtime replacement.** Temporal will be the single lifecycle/scheduling/recovery authority for new migrated assignments, eventually retiring the corresponding custom Runner and SQLite job-scheduler logic. Herdr sessions, CLI adapters, Git effects, fenced process ownership, quality policy and independent review remain factory responsibilities.
- **T2: Local self-hosted.** The Temporal Service and factory workers will operate locally; the service packaging, durable database, backup and startup/outage policy remain open for subsequent grilling. Do not confuse the single-binary development server with a production-grade service.
- **T3: Drain-first migration.** Existing SQLite jobs and descendant assignments finish or remain durably paused/waiting under the old Runner. Switch new admission only once the repository is safe; no live active-job transfer and no concurrent lifecycle authorities.
- **T4: Unchanged Herdr UI.** Preserve the main conversation, model controls, named Copilot/Codex sessions and split panes. Temporal Web UI may support diagnostics, not replace the user-facing experience.

## Temporal replacement interview: Round 2

The user settled the local-service and migration-operating decisions below. These refine T1–T4 and remain architectural decisions, not authorization to provision production infrastructure or cut over active repositories.

- **T5: Docker Compose + PostgreSQL.** Run the local self-hosted Temporal Service and PostgreSQL in Docker Compose. Native Herdr/CLI sessions, worktrees and Git effects remain on Windows; do not introduce Kubernetes. Configure persistent database storage. The development Temporal CLI server is not the production deployment.
- **T6: Automatic startup and health.** Interactive factory startup checks service/worker readiness, starts missing local infrastructure, and reuses healthy running instances. Avoid unnecessary restarts and respect process/service ownership.
- **T7: Outage behavior.** If Temporal or PostgreSQL is unavailable, stop new dispatch, retain unfinished work and report the outage through Herdr. On recovery, reconcile external native processes and Git effects before progressing. Never silently fall back to the legacy scheduler.
- **T8: Persistence without automatic backups.** Use a persistent PostgreSQL volume; do not implement automatic database backups by default. Document loss/restore limitations honestly. This choice does not permit dropping unfinished histories, artifacts or evidence during routine operations. Manual/export backup before destructive migration or upgrades remains a separate safety requirement to resolve, not an agreed automatic schedule.
- **T9: Strict repository drain-first cutover.** Do not migrate active SQLite assignment trees. Any paused or waiting legacy tree retains its owner and blocks that repository's cutover, even if it delays migration indefinitely. A completed/fully cleared repository can atomically switch admission to Temporal. No per-assignment mixed-engine phase within the repository.

Remaining decision frontier: retries/effect identity, cancellation/controls, workflow upgrades, history retention and acceptance/rollback criteria.

## Temporal replacement interview: Round 3

User-selected decisions T10–T15 are recorded verbatim in substance below. **Q11–Q13 change earlier recommendations and have unresolved compatibility/safety questions.** Do not silently reinterpret them as the previously recommended options. These are design decisions subject to the explicit invariants and follow-up questions, not authorization for implementation or cutover.

| ID | User-selected decision | Precise scope and unresolved issue |
| --- | --- | --- |
| T10 | **Reconcile first, never duplicate writers.** | A lost acknowledgement or restarted Activity must inspect existing native invocation ownership and Git effects before launching replacement work. Ambiguous ownership must not produce another writer. |
| T11 | **Generic automatic retries.** | User rejected typed retry versus owned repair as the default approach. Temporal Activities may retry with its standard retry policy, but a repeated external effect can violate T10; retry of a wrapper must reconcile the same invocation/effect, not blindly reexecute it. Whether failed tests/model output count as retryable Activity failures is an unresolved question. |
| T12 | **Immediate logical pause only.** | The user chose logical acknowledgement without waiting for native child processes to stop. This is not proof of a physical stop. An in-flight agent or Git operation may continue, and a fenced result cannot be assumed without an additional policy. Preserve the distinction between `pause requested`, `dispatch blocked`, and `writer quiesced`; clarify which stages may complete while logically paused before implementation. |
| T13 | **Always restart workflows after updates.** | User rejected replay-compatible continuation as the chosen upgrade policy. A restart of a Temporal Worker is not the same as restarting a Workflow Execution: normally Workflow state is recovered by replay, and resetting/restarting an execution may repeat effects. Clarify whether intent is simply to restart worker processes on upgrade, or to terminate and create new Workflow Executions after reconciliation. Do not terminate/reset running histories or duplicate effects until clarified. |
| T14 | **No history rollover initially.** | No Continue-As-New implementation in the first migration. Monitor history growth and state the Temporal history/event limits and long-running assignment risk; reconsider once actual evidence justifies the complexity. Do not apply an arbitrary deadline to an active assignment. |
| T15 | **Separate workflow history and evidence.** | Temporal stores lifecycle decisions and references. Existing artifact storage retains large transcripts, source/base identities and test/review evidence; no duplicate evidence tracker or bulk payloads in history. |

### Round 3 safety cross-check to resolve in Round 4

- T10 + T11: generic automatic Activity retry is compatible with single-writer safety **only when repeated calls are reconciled/idempotent at their external-effect boundary**. Temporal default Activity retries may be unlimited and Activity completion acknowledgements can be lost. Decide how this works for agent launches, mutating commands and quality failures.
- T12 + accepted factory pause semantics: Temporal's own Workflow Pause does not stop child workflows or active Activities. Distinguish instant acknowledgement from stopping current work, and define what happens to pending outputs and when an assignment may resume or be edited safely.
- T13 + unfinished workflow durability: changing workflow code without compatibility can fail history replay. Restarting a Worker is not a fresh Workflow. Decide exact upgrade semantics, including version retention and safe behavior of in-flight external effects.

Sources: https://docs.temporal.io/workflows ; https://typescript.temporal.io/api/namespaces/common/interfaces/RetryPolicy ; https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning ; https://docs.temporal.io/encyclopedia/workflow/workflow-pause .

No runtime change or production cutover has been authorized by the interview so far.

## Temporal replacement interview: Round 4

The user explicitly resolved the T11–T13 ambiguities. These decisions take precedence over conflicting readings of Round 3. They preserve the accepted intent without making automatic retries unsafe, treating a logical pause as a verified process stop, or replacing the durable workflow on upgrades.

| ID | Accepted decision | Binding interpretation |
| --- | --- | --- |
| T16 | **Retry the Activity, reconcile effects first.** | Generic automatic Activity retries remain, but every retried native launch, mutation and Git effect must recover/reconcile stable effect identity before acting. A retry must not create a duplicate writer or publication. This resolves T10/T11 together. |
| T17 | **Allow current operation to reach a safe boundary; block new work.** | A logical pause records and acknowledges pause intent immediately, blocks new dispatch and descendant work. An active operation proceeds only to the next identified safe boundary, where its execution must quiesce and retained output be fenced/reconciled. Do not call this physically stopped until confirmed. This refines T12 while preserving Q10 process safety and inherited pause controls. |
| T18 | **Restart workers; retain and replay existing workflows.** | Factory/software updates restart compatible Temporal Worker processes, not running Workflow Executions. Durable executions replay their history with compatible code/versioning. Do not terminate and recreate active executions on upgrades. This resolves T13's ambiguity. |
| T19 | **Return failed tests to Developer for repair.** | A failing test or verification finding is an owned engineering outcome, not a transient Activity failure to retry blindly. Retain the job and evidence; the accountable Developer repairs and the required checks/review rerun. Generic retries apply to properly reconciled infrastructure/activity execution failures, not failing code. This narrows T11. |

### Reconciled Round 3 wording

- **T11:** “Generic automatic retries” means Temporal retry/backoff for activity execution errors, with idempotency/reconciliation at external effects per T16. It never supersedes T10. Failed tests are routed to owned repair per T19.
- **T12:** “Immediate logical pause only” means immediate durable *acknowledgement of pause intent*, not proof that native work is stopped. T17 blocks new dispatch and allows current work only until a safe boundary, then confirms quiescence separately.
- **T13:** “Always restart workflows after updates” is clarified as restarting Temporal *workers* and replaying the same existing workflow executions per T18. Workflow compatibility/versioning must be preserved to allow replay.
- T14 and T15 are unchanged: no history rollover in the initial release; large evidence remains outside workflow history.

These choices are decisions, not production-cutover authorization. Next unresolved frontier: proof criteria, cutover and rollback checks, retiring the legacy scheduler, installation/upgrade qualification and release scope.

## Temporal replacement interview: Round 5

The user accepted all six rollout recommendations (T20–T25). These are settled design decisions. Qualification is a gate, not an assertion that the implementation has passed or authorization to switch a production repository immediately.

| ID | Accepted decision | Binding scope |
| --- | --- | --- |
| T20 | **Real end-to-end acceptance is mandatory before cutover.** | Prove native CLI execution, nested delegation, independent review and quality/repair, process crash and lost acknowledgement, service/DB outage, pause safe-boundary semantics, Git effect reconciliation and worker-upgrade replay. Reuse existing Temporal proof and deterministic fixtures. Live inference tests must follow the currently applicable explicit test model/effort policy, not saved user role presets. Never count a mock-only pass as native qualification. |
| T21 | **Fixture-first rollout, first real repository explicitly selected.** | Switch an isolated fixture repository only after its full evidence is qualified; the first real repository requires a separate explicit selection. Subsequent repositories may migrate automatically only under a separately accepted policy and after safe drain-first eligibility. No default automatic migration of all user projects. |
| T22 | **Rollback preserves Temporal ownership of unfinished executions.** | Stop new dispatch, repair/restart compatible workers and reconcile native/remote effects. Do not import active Temporal executions into SQLite. Legacy admission for new work requires safely draining Temporal assignments and explicitly switching repository authority. |
| T23 | **Remove obsolete legacy framework after qualified cutover and drain.** | Retire Runner scheduling/lifecycle/retry machinery, obsolete SQLite job transitions and duplicate recovery logic when no retained assignment still requires them. Keep conversation/configuration persistence and execution/effect/evidence adapters needed by the replacement. Never delete live or paused legacy assignment support before safe drain. |
| T24 | **Automatic local installation/startup with pinned infrastructure upgrades.** | Factory setup provisions/reconciles Docker Compose Temporal/PostgreSQL; routine factory updates may update/restart native Temporal Workers while preserving and replaying live executions. Do not automatically upgrade Temporal Server/PostgreSQL versions as part of each factory update; require separately qualified compatibility, migration and rollback procedures. T8 means no scheduled backups. |
| T25 | **Scope is runtime replacement, not feature expansion.** | Preserve currently qualified roles, personas, skill flow, Herdr UI, local projects, checks and Git delivery. Do not bundle language expansion, cloud workers, new dashboards or extra personas. Preserve the previously approved Copilot/Codex backend adapter's priority and explicit authorization boundary; do not silently start or supersede that work as part of migration. |

### Round 5 reconciliations

- T20 is a stricter **release acceptance** requirement than the earlier bounded proof, which was never itself production cutover authorization.
- T21 modifies only **rollout policy**, not T3/T9: strict repository drain-first eligibility always applies.
- T22 and T23 mean **no permanent hybrid** while allowing a temporary compatible legacy runner to finish owned assignments; deleting it before drain would violate T9.
- T24 does not contradict T6 (start missing services): startup and installation may be automatic, but infrastructure **version upgrades** remain explicitly controlled.
- T25 means priority/approval for the separate CLI-adapter work remains as recorded in AGENTS.md; no new implementation permission is inferred from this interview.

The five grilling rounds T1–T25 establish the architecture and release posture. Remaining implementation parameters (exact safe boundaries, retry configurations, version pin choices, DB maintenance and quality test fixture wiring) should be derived from code and documented as implementation details, unless they introduce a new product or operational trade-off. **Production migration still requires the explicitly selected repository and demonstrated acceptance evidence.**
