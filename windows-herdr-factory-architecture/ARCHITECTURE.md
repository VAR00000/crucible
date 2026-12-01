# Windows Herdr Software Factory

The [local delivery contract](../docs/REFERENCE.md#local-verification)
governs review and check execution. The independent Verifier assesses source,
requirements and retained evidence in one context. Runner and Temporal own
execution and combine that verdict with the selected project checks. Earlier
qualification describes the policies and runtime revisions that were exercised.

Status: accepted architecture; original and follow-up design questions are settled. Decisions are recorded in DECISIONS.md. V1 implementation is complete for the documented qualified profiles. This specification alone does not establish runtime validation.

[Q44–Q50](DECISIONS.md#autonomous-orchestration-interview) replace the earlier fixed-team, worker-count, nesting and blanket tool restrictions with model-directed temporary teams and an accountable integration owner. Native team, recovery and reporting qualification is complete for the documented profiles.

Q51–Q52 govern visible activity/skill/outcome reporting and the shared engineering workflow. Current guidance uses Factory-adapted Pocock implementation, TDD and review methods. Preserve configured quality measurements, scoped applicability and independent evidence across contributors and the assembled candidate.

## Purpose and scope

Explicitly configured project checks
also support repositories without a built-in language metric collector. Node
startup detects package scripts before auxiliary C# projects. This project-checks
policy requires clean committed source, Git sanity, all configured commands and
independent review of unavailable advanced metrics. Existing collectors retain
their gates; missing tools cannot trigger fallback. This extends project scope
without claiming new language collectors or full provider parity.

Deliver working .NET and Python changes on native Windows through Herdr App/Core and GitHub Copilot CLI. Use Pocock engineering methods and concurrent delivery within the accepted scope, without preparation bureaucracy or repeated approvals.

Build this factory independently of the previous orchestration engine. Reuse portable roles, rules and logic while keeping the two implementations separate.

The factory accepts goals or explicitly supplied issue links/text through the orchestrator in Herdr and serves one selected repository at a time. Supported project scope is SDK-style C# and Python, configured per repository and selected sequentially. Legacy non-SDK .NET projects, other .NET languages, automatic issue watchers and cross-repository programs are deferred.

Read this specification first. [DECISIONS.md](DECISIONS.md) records the accepted boundaries; [GLOSSARY.md](GLOSSARY.md) defines the language.

## Operating rules

- The orchestrator assigns independently verifiable outcomes to atomic teams.
- The Orchestrator chooses temporary teams with one accountable integration owner and independent verification. There is no permanent team roster.
- Contributors own their assigned investigation, implementation, tests and repairs. Concurrent writers use separate workspaces; the integration owner assembles and verifies their contributions.
- Delegation authorizes routine decisions and actions within the configured delivery target. Reviews and tool decisions stay inside the factory; they do not become user approval requests.
- Failed checks and reviews trigger internal repair. Only verified work that reaches its target is delivered.
- Ownership survives session replacement and restart. Explicit user stops remain stopped; cancellation withdraws the assignment.

## Roles and persona reuse

| Role | Responsibility | Expertise to reuse |
| --- | --- | --- |
| Orchestrator | Interpret the goal, split only useful independent outcomes, assign capacity, coordinate dependencies and substantive replans | Dev Lead coordination and scoping |
| Developer owner | Investigate, implement, test, repair, document decisions and complete integration | The suitable developer persona, with .NET or Python expertise |
| Independent verifier | Review the committed candidate, requirements and retained results, then return concrete findings | Standards and requirements review in one context |
| Architect expertise | Resolve a concrete design uncertainty when needed | Relevant Architect guidance, without a standing role or mandatory handoff |

Personas are instructions and expertise, not a required sequence of agents. Load only what the assignment needs. Preserve useful reasoning and quality rules while removing Lead/Reviewer/QA permission chains and preparation-only exchanges.

Use the repository-owned Pocock adaptations for implementation, TDD and review. Reuse relevant expertise selectively; historical persona and UB research does not supply active instructions. Required measurements come from the captured project contract.

Do not import unrelated operating restrictions from the previous factory. Network access and CI choices follow the selected project's requirements; the old offline-only and no-GitHub-Actions policies are not factory-wide rules here.

The orchestrator coordinates teams, not coding steps inside teams. It does not approve every plan, test command or fix. The runner advances ordinary lifecycle transitions without requesting another model conversation.

The Verifier uses a context separate from the author and inspects the identified candidate. It reads source, requirements and retained evidence. Findings go directly to the owning Developer. A replacement Developer session inherits the same responsibility after the previous writer is stopped or fenced.

## Intake and project configuration

Use Matt Pocock's grill-with-docs workflow to refine substantial goals with the user and record settled language and decisions. Once a native human goal is settled, the orchestrator starts delivery automatically. An explicit discussion-only request holds execution until the human asks to proceed. The factory then acts autonomously inside the goal without repeating the intake interview or seeking stage approvals.

The engineering-skills integration extends this approach within the existing roles. A complete new-work request can settle intake without questions; information, controls, clear operations and delegated repairs do not restart grilling. The developer receives applicable implementation, TDD, diagnosis and design guidance. The independent verifier applies distinct Standards and Spec review alongside its existing behavioral and quality checks. Skill text supplies technique within the accepted authority and cannot introduce additional owners, approval stages or weaker evidence.

Specifications and useful outcome breakdowns stay in the existing notes, project docs and jobs by default. Explicit requests can publish artifacts through the selected project's available GitHub/Azure DevOps tools. Requested PR creation is a foreground operation whose actual head, base and resulting PR are verified; it does not redefine local delivery. Bounded research and isolated prototypes can resolve named uncertainties. Architecture surveys, retrospectives and human setup wizards require a matching request.

Configure the selected repository, delivery target, normal build/test commands and applicable quality requirements once per project. Keep configuration small and versioned where appropriate. Agent roles use the configured Copilot access. Use supported noninteractive tool controls for already authorized work, without per-command consent dialogues.

Automatic setup retains the selected local branch as its delivery target and records its configured upstream for requested publication. Worker isolation uses temporary worktrees; it does not require a separate integration branch named `delivery`. Explicit target settings take precedence. Automatic identities distinguish branches within the same Git repository, sharing state discovery and reusable settings while keeping conversations and assignment destinations separate. Earlier assignments retain their recorded targets, pauses and evidence. Detached startup requires a selected branch or explicit target. An absent remote branch does not make an otherwise configured upstream ambiguous; an authorized push can create it.

An assignment needs a compact brief: outcome and scope, observable acceptance, and any dependencies. The delivery target and ordinary checks are inherited from project configuration. The orchestrator reads an explicitly supplied issue when access exists, or uses pasted text. It chooses and records the smallest reasonable in-scope assumption for ordinary ambiguity. Consequential product ambiguities are also resolved autonomously within the original goal; the decision does not authorize expanded scope or lowered acceptance.

An explicit user correction to active work amends its authorization. Safely interrupt affected execution, preserve useful work, revise the brief and re-evaluate dependent jobs and affected acceptance evidence. Verification of a superseded requirement cannot authorize delivery. A separate new goal receives its own intake and settled brief before automatic execution.

Do not split work merely to create more agents. Keep a cohesive change under one developer when its parts cannot be verified independently. Record real prerequisites between jobs; serialize overlapping work when separate worktrees alone would not prevent conflicting designs.

| Configured target | Delivery condition |
| --- | --- |
| Local integration, the default | Verified change integrated into the configured local target branch, with required integration checks passing |
| Remote PR | Verified change published as a PR against the configured repository/base, with the checks required for that target passing |
| Remote merge | Verified change merged into the configured remote target, with required checks passing |

Version 1 implements local integration only. Remote PR and remote merge describe future target semantics, not supported v1 modes. When those extensions are implemented, remote operations are included only when configured. Use a target whose requirements the factory can satisfy with its available access. An unavailable credential, provider capability or enforced remote prerequisite is recorded as a waiting dependency. It does not turn into a recurring approval request or a false delivery.

The native Orchestrator can perform a separately requested repository operation, such as pushing a locally delivered commit, through its command tool. It verifies the actual effect and retains the result or concrete blocker in the conversation. This follow-up does not change the runner's local delivery target or permit bypassing coding ownership and verification.

The foreground and background roles inherit the native Copilot capability surface and configured integrations, with assignment instructions defining scope. Short operations and questions can run directly. An unavailable integration is handled specifically. At the user's request, fresh and resumed foreground sessions launch with `--yolo` to approve tools, paths and URLs. Organizational policy and explicit deny rules remain authoritative.

Native delegates can investigate in independent contexts, use available tools, receive follow-ups and delegate further. Existing intake metadata retains task-call identity, agent, parent, assignment, lifecycle, actual returned findings and separate messaging/launch receipts. Frontend ownership fences stale callbacks. Child prompts and stop events are not human turns. Native context forks share the foreground lifetime; substantive durable assignments use the existing Runner/Herdr boundary. D2 qualifies that boundary for advisory work and temporary teams rather than assuming native context forks survive closure.

## Components and execution

Use Copilot role instructions plus a thin TypeScript/Node runner and one local SQLite file. Target projects keep their normal .NET and Python tooling.

The interactive entry point is the native Copilot CLI custom-agent UI. One local extension registers factory commands directly with the existing foreground session and posts worker reports in its timeline; Herdr's own commands control terminals. No factory MCP server is needed. The UI presents model selection, conversation and tool activity directly. Explicit project dispatch budgets account for the foreground and observed delegates; there is no implicit three-slot ceiling. A single-slot configuration uses the earlier controlled console so its source worker can run. Native UI readiness never grants implementation authority: delegation is checked against captured human input.

The native orchestrator starts a settled human goal automatically. No confirmation keyword or renewed approval is needed. Explicit discussion-only intent remains retained until the human asks to proceed; explicit pauses and cancellations stay authoritative. Bootstrap alone cannot create a new goal.

Native answers are consumed independently of the selected execution project. Informational answers preserve selection; new delegation and executable resume/amendment select the assignment's project through ordinary safe reconciliation. Before a new automatic assignment is committed, resolve the current checkout branch again and bind the conversation and jobs together. Existing assignments and explicit configured targets retain their original target. An older response cannot consume a newer human turn or erase its saved answer.

Each Developer and Verifier invocation runs in its own named Herdr terminal with the full native Copilot interface. Herdr's `terminal.keep` opens that actual session as a split beside the Orchestrator, and its reported activity makes it visible in Agents. There is no automatic log-viewer process or role-switching pane. Each native session reads a retained assignment file, and its journal supplies the existing structured result checks. The wrapper distinguishes intermediate tool turns from a final answer, closes the session, and retains completion only after its process exits. Closing an active pane is a recoverable interruption; explicit pause/cancel remain durable controls. Both prompt hooks and Copilot's session journal retain actual foreground human input; the runner observes steering messages before publishing. Starting a separate conversation retains earlier assignments and explicit pauses.

| Component | Minimum responsibility |
| --- | --- |
| Role instructions | Orchestration, end-to-end development, adapted Pocock methods and independent verification |
| Runner | Intake, bounded dispatch, state transitions, process observation, recovery and integration ordering |
| SQLite store | Durable jobs, ownership, meaningful decisions, attempts and evidence references |
| Herdr adapter | Launch and observe Copilot/project commands, retain output, reconcile sessions and stop the correct process tree |
| Delivery adapter | Isolated Git workspaces, candidate identity and serialized local target updates; remote actions are deferred beyond v1 |

These are boundaries inside a small local program, not separate services or plugin frameworks. Use Herdr for execution and Copilot for models. There is no new terminal manager, dashboard, model router, distributed queue, recursive coding swarm or separate watchdog service.

The human-facing conversation and background coordination have independent completion. A status answer must not wait for, stop or consume a coordinator invocation. Capture background control revisions when work is requested and launched; a newer human instruction supersedes stale decisions. Retain a completed background result while a newer human turn is unanswered, including after the frontend closes. Reopening the frontend requires capacity, not completion of its earlier coordinator. Foreground answer submission has a bounded receipt wait and distinguishes saved from applied; actual job state remains authoritative. Initial intake still resolves required sources before settling its brief. Reuse the existing runner and native extension rather than introducing a permanent overseer.

The orchestrator runs for intake, dependency decisions and substantive recovery. The runner handles routine dispatch, completion and check results. Store useful context once and pass the job brief, relevant changes and findings to subsequent sessions. Do not repeat discovery or ask personas to restate an already settled plan.

Model presets are adjustable defaults. The native model picker or a human request through the Orchestrator can change a conversation's model and reasoning together. Resuming preserves that session's selection. Project role preferences apply to subsequent launches and survive startup; changing them does not restart existing workers or alter job acceptance. Validate choices against the connected runtime and verify actual session changes. See the [model controls reference](../docs/REFERENCE.md).

## Delivery cycle

An owner can return scoped `assignments` at a clean committed source revision. The runner atomically retains parent responsibility and child jobs, gives each child an isolated workspace at that captured parent base, and releases the waiting parent's execution slot. Nested contributors use the same boundary. Source children run applicable project/quality checks and independent verification before returning Contributed commits; result children return Completed reports. Only the integration owner assembles and submits the combined outcome for final checks, independent verification and shared-target publication. Its unpublished draft remains the children's source base; the published project target must not replace it during child verification or recovery.

Tree membership supplements dependency edges when validating cycles. It supplies descendant context to human controls and contributor coordination while top-level goal coverage/counts remain unchanged. Parent pause/cancel stops unfinished descendants; resume releases only inherited pauses. Independent child stops and amendments remain retained. Native child messages are evidence for their parent and cannot stand in for its structured result. An interrupted report verifier retries assessment of the retained report when the source still matches.

A cancelled direct contribution wakes its waiting owner for reassessment and is atomically removed from the current collection list, with its history retained. Cancellation does not satisfy dependencies or authorize recreating the withdrawn scope. An owner may add independent authorized contributions while others continue, and can yield with `collect: true`. Outstanding contributions prevent final submission. Reports capture their author's feedback in the fingerprint; current verifier-retry directions remain separate from those historical author obligations.

An assignment's permitted effect distinguishes source changes (the default) from an evidenced result. A result assignment uses the same owner, isolated workspace, invocation recovery and independent verifier. Its owner returns a report bound to the captured source and current brief; the verifier identifies that exact report and assesses its evidence and applicable method. Required findings return to owned repair. A passing report enters Ready until pending human steering is reconciled and source/acceptance evidence is checked again, then becomes Completed without source publication. Coding checks are not imposed on an unchanged assessment. Reports and artifacts remain accessible to explicit dependent jobs, including those from another intake; aggregate goal verification includes the returned reports. Full temporary-team recovery remains D2 work beyond this result lifecycle.

1. Persist the brief and ownership before launching work. Create an isolated branch/worktree using normal Git operations.
2. The developer investigates, implements and runs the required checks, then identifies a committed candidate and its evidence.
3. The verifier independently reviews that candidate and exercises required behavior. A pass requires evidence; an author saying done is insufficient.
4. Required findings return to the same owner for repair. Recheck affected behavior without restarting unrelated planning or persona exchanges.
5. Passing work enters the repository integration queue. Only one job updates the shared target at a time.
6. Reconcile the actual target and run necessary integration checks. Record delivery only when the configured target and required evidence are satisfied.

```mermaid
flowchart TD
  W["Developer implements and checks"] --> V["Independent verification"]
  V -->|Required findings| W
  V -->|Pass| Q["Ready for integration"]
  Q --> I["Serialized target update"]
  I -->|Conflict or failed check| W
  I -->|Target and checks satisfied| D["Delivered"]
```

The integration queue orders shared writes; it adds no approval role. Its owner resolves conflicts and integration failures. A conflicted job retains ownership but releases the integration turn while repairing, so unrelated ready jobs can advance. A genuine prerequisite may still block dependent work.

Bind evidence to the candidate revision, relevant base and commands that produced it. After rebasing or conflict resolution, rerun affected checks and independent verification of changed behavior. Reuse evidence only where its assumptions remain valid. Repository-mandated full checks still run when required.

## Job lifecycle and persistence

The following lifecycle is an implementation decision within the accepted architecture. It is not another approval workflow.

| State | Meaning and next action |
| --- | --- |
| Queued | Accepted work waiting for capacity or a recorded internal prerequisite |
| Working | Its developer investigates, implements or repairs |
| Verifying | The independent verifier checks a fixed candidate |
| Ready | Passing source candidate waits for integration, or a verified result awaits its final source/steering check |
| Integrating | The owner updates and verifies the configured target |
| Waiting | An external prerequisite is unavailable, or diagnosed contradictory requirements need revision; retain the reason and resume condition |
| Paused | The user explicitly stopped work; resume only on a user resume instruction |
| Delivered | Required evidence and the configured target are recorded and satisfied |
| Completed | A source-preserving result and its independent evidence satisfy the current assignment |
| Contributed | A verified source candidate is retained for its owning assignment to assemble; the shared target is unchanged |
| Cancelled | The user withdrew the assignment; do not revive it automatically |

Verification or integration findings return to Working. Command errors, timeouts and unsuccessful attempts are events, not terminal job states. There is no terminal Failed state and no retry count that silently abandons an assignment.

Start with a jobs table and a compact append-only event log; referenced command output can live in local files. Persist the brief, project/target, phase, developer ownership generation, workspace and candidate identity, current invocation identity, dependencies and evidence needed to resume. Exact columns are delegated implementation details. Avoid a large contract that must be filled before coding can begin.

Commit state changes before dispatch. Associate results with the job, invocation and ownership generation so late output from a replaced session cannot advance current work. A single runner owns the selected repository, enforced by a local process lock. Transactional state updates prevent two integration turns or duplicate dispatch.

For an interrupted Git or remote operation, inspect actual repository/provider state before repeating it. Do not infer completion solely from the last stored state or an agent message. Delivery records include the resulting commit or PR identity and the evidence that supports it.

## Concurrency and integration

Choose useful parallelism from the goal and available provider/machine evidence. There is no implicit factory worker or nesting ceiling. An explicitly configured project concurrency budget governs runner dispatch, accounting for active foreground/native contexts. Each assignment retains one source writer at a time; parallel source contributors use separate workspaces. Reviewers and contributors can enlist further expertise and remain accountable for the returned evidence.

Queued, Ready and Waiting jobs need not retain a live agent. The integration turn uses an available job slot. Preserve a path for ready work to integrate instead of continually filling every slot with new development. Pause or reduce dispatch when provider or machine capacity requires it, without discarding ownership.

Use separate Git worktrees and isolated per-job generated output. Select short native Windows paths. Protect the user's existing dirty working tree. Prepare and check integration in an isolated workspace before updating the shared target from its known base. Shared target updates are serialized, including their necessary checks; an interrupted or unsuccessful update is reconciled before the next turn uses that target.

Dispatch does not wait for a first delivery before allowing concurrent assignments. Provider failures and resource pressure remain actual execution evidence, rather than a fixed factory team-size rule.

Only the selected repository runs. Switching projects safely suspends unfinished work before activating the next repository, rather than waiting for entire assignments to finish. Preserve ownership and recoverable state, and reconcile any in-flight target update before handing over execution. Project suspension does not cancel jobs or turn them into explicit user pauses. Selecting the repository again automatically resumes unfinished authorized work after reconciliation; explicit pauses and cancellations remain stopped, and waiting prerequisites must still be satisfied. Concurrent cross-project coordination is outside v1.

## Autonomous decisions and recovery

Delegated scope and the configured target supply authority. The developer makes implementation decisions; the verifier judges evidence; the orchestrator resolves cross-job dependencies and meaningful replans. None introduces a human sign-off between ordinary stages.

Failed commands, tests and reviews remain internal repair events. Diagnose and repair them, change an ineffective approach or replace the executing session while retaining the assignment and recoverable work. Do not lower acceptance, disable required checks, fabricate results or relabel unfinished work as delivered.

This authority includes the smallest necessary repair of a pre-existing failure in a required project check when that failure blocks the assigned delivery. Record the prerequisite and its repair evidence. It does not authorize unrelated cleanup, expanded product goals or relaxing the check.

Detect repeated errors and lack of progress. Use bounded command invocations and backoff rather than infinite tight retry loops. A repeated failure triggers a different diagnosis, focused help or session replacement; a retry threshold never becomes a terminal failed delivery or a request to renew authority.

Before replacing a writer, stop or fence the previous process and reconcile the repository. A timeout or missing heartbeat alone does not prove the old process is gone. Validate process identity before stopping it. Reject stale results and prevent simultaneous writes to the same job branch.

When the required external service, credential, tool definition or machine is unavailable, retain a truthful Waiting record and its resumption condition. Release active capacity and retry appropriately. The factory keeps ownership without pretending it can execute through an unavailable prerequisite.

When diagnosis establishes mutually contradictory required outcomes that cannot be satisfied within the goal, retain the assignment as Waiting for a requirement change. Record the conflicting requirements and report the resume condition once. This is not an ordinary failed attempt: do not repeatedly retry unchanged contradictory requirements or weaken acceptance to produce delivery.

Record meaningful assumptions, approaches tried, findings, fixes and final evidence. Keep this a short job history, not transcripts of repeated approval conversations. Progress reporting is informational and does not require a reply to continue.

## Runtime lifetime

Run locally and on demand. Version 1 needs no Windows service, scheduled startup task or machine autostart.

Closing the Herdr application window does not stop authorized work while Core, the runner and the machine remain available. Launch the runner and supervised jobs with appropriate documented lifetimes. Do not assume that closing an individual terminal pane or killing Core has the same effect as closing the window.

When the factory starts again, reconcile unfinished work in the selected repository before resuming it. Attach to a still-valid invocation where supported, or stop/fence it before replacement. Recover durable context, inspect Git and remote state, and continue from verified facts. A reboot restores processes only through this startup recovery, not through an assumed surviving agent session.

An explicit user stop is persisted as Paused and remains paused across restart. Cancellation is terminal unless the user assigns new work. Closing the window, a crash and loss of power are not user cancellation. A sleeping or powered-off machine does not execute work.

Closing a worker pane/tab is also a recoverable interruption, even though Herdr ends the terminal. The factory reconciles the invocation and resumes authorized work. Users express durable stop or cancellation through factory controls or their orchestrator conversation; disappearance of a terminal alone is not such an instruction.

The user may edit a job's worktree while that job is explicitly paused. Confirm that its factory writer has stopped before handing over the worktree. On an explicit resume, inspect user changes, preserve them as input to the resumed assignment and invalidate affected candidate/check/verification evidence before continuing. A paused worktree is not concurrently writable by a factory worker.

## Engineering methods and project quality

Use the Factory adaptations of Pocock's `implement`, `tdd` and `code-review`. The Developer chooses routine public test boundaries within acceptance, records meaningful RED/GREEN evidence, and performs necessary structural cleanup under affected checks. One independent Verifier assesses source, standards, acceptance and retained evidence. The Runner owns required delivery checks and measurements. See [engineering methods](../docs/ENGINEERING.md) for the role boundaries and [the quality contract](../roles/engineering-quality.md) for evidence handling.

The captured project policy determines whether advanced measurements apply. Preserve configured requirements for affected-function CRAP strictly below 10, scoped structural duplication, mutation dispositions and project-specific coverage. Language detection or skill selection alone does not enable these gates. Explicit `project-checks` mode instead combines configured commands, Git sanity and independent assessment of unavailable metrics; it cannot waive a configured collector.

Required measurements retain their exact tool mappings and source scope. Existing collectors use coverage.py/Radon/Cosmic Ray for Python, Coverlet or AltCover with Stryker.NET for supported C#, and jscpd for structural duplication. An installed tool or successful exit alone does not establish the required measurement. Missing or inconclusive evidence needs owned diagnosis; non-applicability and equivalent-mutant dispositions need independent supporting evidence.

Keep repairs and checks proportional to affected behavior and relevant neighbors. Required project checks remain binding. Reuse valid results for unchanged behavior and refresh affected evidence after repair or integration. Documentation and advisory requests receive appropriate checks without artificial production changes. Source findings return to the Developer in one consolidated review; optional cleanup stays outside acceptance.

Retain actual commands, outcomes and candidate/base/policy identities. The Runner integrates verified source; publication follows the target's authorization. Job ownership, explicit pauses, active worktrees and uncommitted work survive instruction updates and recovery.

## Runtime proof and evidence limits

Herdr documents native Windows execution, background programs and explicit parent lifetimes. Copilot documents noninteractive prompts and JSONL output. Use the smallest installed combination that provides reliable launch, completion, retained output and recovery; ACP is optional, not a v1 prerequisite.

Herdr status depends on program-reported signals. Copilot's OSC 7501 support request remained open when inspected. Terminal silence or a UI label therefore cannot establish completion. A small wrapper may persist invocation results when the installed interfaces require it. Do not invent unsupported Herdr/Copilot flags or resume APIs.

The first implementation must prove real native Windows development, independent verification and local delivery, then concurrency and recovery. Installed API behavior, enterprise policy, authentication and performance remain proof obligations, not settled test results.

Prior orchestration designs informed the ownership, scheduling and persistence patterns. Qualify this Windows and Copilot implementation with runtime evidence. The acceptance plan makes that boundary measurable without another design-approval round.
