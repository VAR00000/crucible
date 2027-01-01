# Components in detail

[Architecture](../../ARCHITECTURE.md)

What each component does today and the files that do it.

## Runner

**Runner** schedules captured project checks and reconciles candidate and target effects through the [assignment runtime](../../src/temporal/invocation-workflow.ts) and its [activities](../../src/temporal/activities.mjs).

## Temporal workflows and activities

**Temporal workflows and activities** manage goal, assignment and invocation lifecycles in [workflows.ts](../../src/temporal/workflows.ts) and execute host-side effects through the [worker host](../../src/temporal/worker-host.mjs).

Status reports one `controlRevision` for the selected goal or outcome. Goal pause and resume and outcome amend, pause and resume use that revision. Stale requests fail with `stale revision: current is N` and leave control state unchanged. Temporal retains pending controls and passes the revision, amendments and explicit pause state into the child at dispatch. Later controls bind to that child run. A cancelled pending outcome never dispatches, and independent siblings can proceed while its ticket check stops. The watcher emits one owner event for each dependent held by a cancelled prerequisite. [ADR 0006](../adr/0006-use-temporal-for-durable-execution.md).

## Store

**Store** provides SQLite persistence for installation records through [FactoryStore](../../src/store.ts).

## Dashboard

**Dashboard** serves read-only status from [dashboard.ts](../../src/dashboard.ts) and builds views from store, workflow and artifact data in [dashboard-data.ts](../../src/dashboard/dashboard-data.ts).

Implemented refresh keeps the three-second watcher, stall detection and worker recovery cycle independent of browser demand. Authorized snapshot polls keep detail refresh active for ten seconds. A returning poll refreshes the API view from current local state and the latest Temporal observations. Historical facts and assembled snapshots are cached in process. Ticket ledger changes invalidate the affected goals, and an oldest-first pass revisits historical data in bounded batches. The API reports the last successful detail refresh alongside the snapshot and retains both when refresh fails. [ADR 0006](../adr/0006-use-temporal-for-durable-execution.md).

The shared ticket timeline reads the Orchestrator triage turn's completion and reply from retained invocation artifacts. A proposed split or narrowing shows the acceptance it would keep, including a recorded switch default for narrowing. The timeline lists recorded check executions with their results and available durations under Candidate and Integration, using the phase of each execution even when names repeat. [dashboard-model.ts](../../src/dashboard/dashboard-model.ts), [desktop.js](../../tools/dashboard/desktop.js).

The shared ticket timeline highlights each running step in its existing row position and shows its pulsing marker, status label and elapsed time when a start is recorded. A row title that already gives the status serves as its label. The timeline keeps a single current-step indicator and its existing owner-wait presentation. [view.js](../../tools/dashboard/view.js), [desktop.js](../../tools/dashboard/desktop.js), [desktop.css](../../tools/dashboard/desktop.css).

Planning displays the current goal's bound ticket labels and titles as soon as the bindings exist. The goal title identifies the request before binding. Planned CI steps remain visible through ticket creation. The captured project contract supplies the planned checks after capture, and the registered project supplies them before capture. The dashboard updates one row per check from provider observations and receipts scoped to the current attempt, including a Re-check of the same commit. Lists, tiles, details and graphs classify delivery from the Runner's observed target and its required checks. When workflow history is unavailable, the dashboard reads the reconciled scope from the delivery's bound review and checks the delivered commit's ancestry on the captured target. Joint delivery uses CI for the shared merge commit, base and effective policy. [dashboard-data.ts](../../src/dashboard/dashboard-data.ts), [dashboard-model.ts](../../src/dashboard/dashboard-model.ts), [view.js](../../tools/dashboard/view.js).

The watcher emits a terminal event with result `completed` when a goal ends with a report or with delivery still unconfirmed. Ticket delivery keeps its required check and target evidence boundary. [dashboard-model.ts](../../src/dashboard/dashboard-model.ts), [watch-events.ts](../../src/superagent/watch-events.ts).

Implemented stall reporting reads current workflow, provider and worker evidence. The dashboard reads pending satisfaction and joint-integration children from the exact parent run. Each shared check is observed under the joint integration's lead ticket. The watcher uses a complete provider listing to confirm the absence of an active CI run. A read of native verification Job Objects identifies slot occupants. The watcher retains one open `stalled` episode per affected step or attempt, including across restart and incomplete observations. Confirmed progress or settlement closes the episode and clears its banner and Needs you card. Stall events share owner notification and superagent deferral with owner holds. Temporal and the Runner keep their execution and delivery authority. [dashboard-stall-data.ts](../../src/dashboard/dashboard-stall-data.ts), [watch-queue.ts](../../src/superagent/watch-queue.ts), [ADR 0006](../adr/0006-use-temporal-for-durable-execution.md), [ADR 0009](../adr/0009-bind-delivery-to-project-policy-and-target.md).

The CI activities record the provider's status and conclusion in the matching CI invocation directory. The public export timeline displays the current attempt's provider observation, including provider-confirmed cancellation. The Runner's retained verdict supplies delivery evidence independently. When an automatic export retry starts, its own invocation supplies the current observation for the same row. Earlier run links appear under Earlier CI attempts. When the bounded workflow window loses the Re-check boundary, the current local checks establish the earliest launch for its retained CI timeline evidence. [ci-activities.mjs](../../src/temporal/ci-activities.mjs), [dashboard-data.ts](../../src/dashboard/dashboard-data.ts).

The shared ticket queue of History and Drafts keeps search, project and (History only) status filters in the desktop toolbar and sorts by column. Below 1024 px, a collapsed search button reveals the same fields and a sort selector. While collapsed, chips show active search, project and status values above the project groups. [desktop.js](../../tools/dashboard/desktop.js), [desktop.css](../../tools/dashboard/desktop.css).

The shared phone and desktop Now page has one table per section: Needs you, Work in progress (one row per running goal), Up next and Delivered in the last 24 hours, with the Since you last looked feed after Needs you. [desktop.js](../../tools/dashboard/desktop.js), [view.js](../../tools/dashboard/view.js).

The project graph reads the selected project's open issues through its registered tracker. It joins them to retained work by canonical issue identity, displays execution from the newest retained goal, and moves a delivered issue back to the queue when the tracker lists it again. Uncovered issues link to the tracker and follow retained work in one line, listed in priority order with their declared dependencies, including cycles. A failed read leaves the local graph available with a note. [dashboard-tracker.ts](../../src/dashboard/dashboard-tracker.ts), [view.js](../../tools/dashboard/view.js), [project-graph.js](../../tools/dashboard/project-graph.js), [ADR 0008](../adr/0008-keep-tracker-records-outside-execution-state.md).

Up next uses the same canonical tracker identity as the project graph.

The Now tiles count the rows of their section that match the project, status and search filters, and jump to that section. Each listed ticket uses its latest retained outcome and appears in one section. Worker recovery that requires the owner moves affected running and paused tickets to Needs you. The separate Needs you navigation counts owner-action cases. [dashboard-model.ts](../../src/dashboard/dashboard-model.ts), [desktop.js](../../tools/dashboard/desktop.js), [view.js](../../tools/dashboard/view.js).

## Guard

**Guard** applies invocation-scoped policy to provider hook calls in [mvp-hook.ts](../../src/guard/mvp-hook.ts).

A ticket's detail shows its guard observations. Actionable warnings use the dashboard's top alert area. [Crucible doctor](../../src/install/installer.ts) reports the per-release guard history.

## Experimental Council

**Experimental Council** in [council.ts](../../src/superagent/council.ts) binds a discussion to one connected Claude Code host process. A revision reserves one guest turn before inference and rejects late completions. Guest data returns through a foreground command, outside the event wake channel. Codex and Copilot are guest-only while host support is pending.

## Backends

**Backends** resolve role settings for the Copilot, Claude and Codex CLIs, which are equal first-class backends ([GLOBAL-012](../invariants/global.md#global-012)), and build provider launch commands in [backend-config.ts](../../src/agents/backend-config.ts) and [backend-command.ts](../../src/agents/backend-command.ts).

## Tracker

**Tracker** exposes project ticket operations and GitHub and Azure DevOps adapters in [tracker.ts](../../src/project/tracker.ts).

## CI

**CI** binds configured remote checks to candidate evidence through [ci-check.ts](../../src/checks/ci-check.ts) and [remote-ci.ts](../../src/checks/remote-ci.ts). The implemented export check records failed jobs and steps with bounded, redacted log tails. It retains complete lines from an interrupted log read within that bound and reports where the read stopped. Before requesting logs, the [GitHub Actions](../../src/checks/github-actions-ci.ts) or [Azure Pipelines](../../src/checks/azure-pipelines-ci.ts) provider, chosen by [hosted-ci.ts](../../src/checks/hosted-ci.ts), uses run, job and step metadata and the workflow in the export commit to classify each failed job by its first failing or interrupted step. Within the wait window, Temporal retains the first result and schedules one same-candidate retry when every failed job other than the aggregate `ci` job has an environmental failure. This applies to failures and timeouts, including cancelled runs with a timed-out job or step. Other cancelled runs retain their cancellation and evidence for the owner.

## Ticket probes

**Ticket probes** prepare bounded, ticket-directed evidence from the pinned target in the planning and dispatch activity. The activity checks path hints against the pinned tree for file reads and checks missing paths in the pinned target's recent history. Quoted literals can also match in named oversized files. The activity keeps the best fitting match whole and includes exact symbol evidence within the same source budget. An ambiguous bare filename or backticked identifier counts as a file hint when the pinned tree or bounded path history confirms it. With no file hints, the implemented activity looks for candidate locations in the enabled project index and checks them against the pinned tree. If the index is off or unavailable, one bounded search looks for matching file and exported symbol names, including generator declarations and aliases, in that tree. It can retain the matching export as an excerpt for an oversized file. Empty discovery reports `no files named or located` before starting a turn. A read-only turn reports its decision or the reason scope could not be established. Inconclusive probes leave delivery available. [goal-preparation.ts](../../src/temporal/goal-preparation.ts), [ticket-need-evidence.ts](../../src/temporal/ticket-need-evidence.ts), [ticket-need-workflow.ts](../../src/temporal/ticket-need-workflow.ts).

## Installer/publisher

**Installer/publisher** prepare the host and export release trees through [installer-system.ts](../../src/install/installer-system.ts) and [publish-public.mjs](../../scripts/publish-public.mjs).
