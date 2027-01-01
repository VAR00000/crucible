# Project-wide

What holds in every part of Crucible. `scope:` names the paths whose change can break an invariant; one without a scope concerns every change. `check:` names the test that guards it, and `review:` says what only a review can see.

## GLOBAL-001

**Temporal owns assignment execution.** Repository admission selects Temporal. Goal and assignment workflows request filesystem, Git, process and network effects through activities.
scope: src/temporal/, src/work/, src/runtime/, src/superagent/superagent-start.ts, src/project/temporal-route.ts, src/store.ts, src/cli.ts, src/state/repository-ownership.ts, src/checks/, src/contracts/, src/agents/native-model.ts
check: test/temporal-route.test.ts "a repository without a route is routed to Temporal at first startup and keeps that route"
check: test/module-invariants.test.ts "the workflow bundle imports no Node module (TEMPORAL-001)"

## GLOBAL-002

**Runtime records have storage owners.** Workflow lifecycle is retained in Temporal history. The selected installation state holds project, intake and route records in SQLite and invocation artifacts on disk.
scope: src/
review: whether a new record has one owner, and is not a second copy of one that exists, shows only in the design of the change

## GLOBAL-003

**Each source assignment has an isolated worktree.** A durable contribution starts in its own worktree at the clean revision captured from the owner.
scope: src/temporal/, src/work/, src/project/git.ts, src/state/repository-ownership.ts
check: test/temporal/root-assignment.test.mjs "root preparation captures both qualified roles and preserves the reserved Git draft"
check: test/git.test.ts "recovering a lost workspace-creation result preserves its reserved base and unfinished edits"

## GLOBAL-004

**Assignment role commands come from the backend binding.** Root and contributed assignments build role commands from the captured backend selection. A native resume ID is reusable only with its originating provider.
scope: src/agents/, src/temporal/, src/work/, src/contracts/, src/store.ts
check: test/backend-rebind.test.ts "a goal worker keeps its admitted binding even before its first process launch"
check: test/backend-rebind.test.ts "captured Codex work is rebound to the selected Claude role without changing its brief or retained manifest"
check: test/backend-rebind.test.ts "a launched invocation keeps the binding it started with and Claude resume survives within Claude"

## GLOBAL-005

**Managed invocation workers enter a job before launch.** The wrapper attaches itself using its recorded process identity before starting the child command. The job is a Windows Job Object on Windows and the Linux job helper's job on Linux.
scope: src/invocation-worker.ts, src/backend-inspection-worker.ts, src/linux-job-cli.ts, src/agents/, src/platform/, src/temporal/, scripts/windows-job.cs
check: test/native-worker-shutdown.test.ts "completed native worker stops its owned child without terminal input"
check: test/check-worker-lifetime.test.ts "an externally created worker follows normal check completion and watcher loss without retaining helpers"
check: test/herdr.test.ts "recovered marked launches stay pending until the exact wrapper has a real kernel containment receipt"

## GLOBAL-006

**Guarded worker calls use invocation policy.** Configured provider pre-tool hooks route tool decisions through the invocation guard. Reads outside the scope are recorded and admitted.
scope: src/guard/, src/agents/, src/memory/, src/mvp-hook-cli.ts, src/invocation-worker.ts, src/temporal/, src/contracts/
check: test/mvp-hook-cli.test.ts "a read outside the scope is recorded with its command and rule"
check: test/mvp-hook-cli-2.test.ts "missing and damaged input is denied rather than silently accepted"

## GLOBAL-007

**Project tracker operations use the tracker interface.** Ticket operations select a provider through `openTracker`. Bound issue and work item snapshots use the dedicated capture path.
scope: src/project/, src/work/, src/temporal/, src/checks/, src/install/, src/dashboard/, src/superagent/, src/init.ts
check: test/module-invariants.test.ts "only the project module talks to the ticket system (GLOBAL-007)"
review: whether a new ticket operation inside the project module goes through `openTracker`

## GLOBAL-008

**Managed hosted CI checks use the CI provider interface.** The check workflow requests remote operations through CI activities and retains a receipt bound to the check, candidate, base and policy.
scope: src/checks/, src/project/, src/temporal/, src/install/, scripts/cloud-ci-export.ts, src/dashboard/, src/contracts/ci.ts
check: test/module-invariants.test.ts "only the CI provider interface opens a CI service (GLOBAL-008)"
review: whether every reader of a receipt still compares the check, candidate, base and policy

## GLOBAL-009

**The Runner alone integrates and delivers to the target branch.** Assignment agents work in their assigned worktrees, and the invocation hook denies every command that it can tell pushes, publishes, moves a shared branch or changes the repository host, also behind common wrappers such as `time` and `env`, in brackets or inside `bash -c`. Temporal activities drive local fast-forward delivery and push configured hosted CI branches, including export branches.
scope: src/temporal/, src/work/, src/guard/, src/agents/, src/checks/, src/project/, prompts/roles/, src/init.ts
check: test/module-invariants.test.ts "only hosted CI, the hosted Developer and init push to a remote (PROJECT-004)"
check: test/mvp-hook-cli-2.test.ts "a worker cannot push, in any role or spelling (GLOBAL-009)"

## GLOBAL-010

**Separate setup assigns state and local ports per installation.** The installation profile sets the default state directory, and the worker opens `factory.sqlite` under its selected state. The profile records the dashboard port and Temporal endpoint and namespace. Bundled Temporal uses configured server and UI ports and the namespace `default`.
scope: src/, scripts/activate.mjs, deploy/temporal/, scripts/update.mjs, scripts/migrate-state.mjs
check: test/installer.test.ts "a second install uses separate state, configuration, command links, and ports"

## GLOBAL-011

**Windows and Linux are both supported platforms.** They have the same features and the same level of testing, apart from the Linux limits that the installation guide lists. Platform code sits side by side, selected by platform; neither path is removed, weakened or degraded for the other. Every change passes the Windows and the Linux CI before it merges. Linux means glibc on x64 or arm64, with a systemd user session for start at boot; macOS is not supported.
check: test/ci-linux-install.test.ts "a merge waits for the full tests on Windows and on Linux (GLOBAL-011)"
review: no test sees that a path of one platform was weakened for the other

## GLOBAL-012

**Copilot, Claude and Codex are equal first-class backends.** Every capability is built to work the same for all three CLIs: roles, setup recommendations, superagent install, waking and chat connection, hosted Developers, guard hooks and isolation, usage and cost estimates, and the dashboard. CLI-specific behavior sits behind the backend binding, with an equivalent path for each CLI. A capability that one CLI lacks is a tracked defect, and its documentation names the CLIs it supports. Current gaps include Council hosting (Claude Code only during the experiment) and the native sandbox and `network` allow-list (Codex only).
check: test/installer-questions.test.ts "setup recommends every role on every CLI by one rule, and every recommended model has a bundled price (#781, #784)"
check: test/superagent-start.test.ts "a project start grant binds the qualified native permission settings for every backend"
check: test/superagent-skills.test.ts "Codex and Copilot get the same standing instructions as Claude Code, and an old Claude block is refreshed (#780)"
review: no test sees a new capability that one CLI lacks

## GLOBAL-013

**Every behavior change reaches the prose in the same change.** A change that adds or alters a feature or behavior updates, in the same pull request, the instructions that use it (role prompts, worker skills, superagent skills and references) and the owner documentation (README and its pictures, `docs/REFERENCE.md`, a changelog fragment in `docs/changes/`). The superagent and the owner learn what Crucible does only from that text. So the superagent's skills and references name every command, option and setting and say what it is for; for a command it can run with `--as` they also say who may run it and its side effects. `docs/REFERENCE.md` alone does not satisfy this. Tests name whatever the skills leave out. Review rejects a behavior change whose prose is missing or stale.
check: test/superagent-knowledge.test.ts "the superagent skills name every command and every option (GLOBAL-013)"
check: test/superagent-knowledge.test.ts "the superagent skills and the owner docs name every setting (GLOBAL-013)"
review: no test sees whether the text is right

## GLOBAL-014

**A superagent with owner authority has the owner's parity.** Owner authority is the owner's one opt-in. An identity holding it runs every command the owner can run, with `--as` wherever the command acts as the owner: goals, holds, worker prompts, grants, owner authority, scopes, identities, listeners, schedules, project removal and the installation-wide pause. One authority model ([superagent-authority.ts](../../src/superagent/superagent-authority.ts)) maps each grant to the commands it permits; authorization, refusals and the superagent's command table come from it. Owner authority for named projects covers those projects; commands that act across projects need owner authority for all projects. Owner authority is separate from the listening scope: the identity widens and narrows its own owner authority itself without changing what it listens to, and never removes its last owner authority without `--confirm`. Every such command is logged under the identity, and each change to who may do what raises an owner notice: a record, not a gate. A new owner command gets its superagent route in the same change. Two exceptions. One: an owner round (a grilling, grill-with-docs, to-questionnaire or wayfinder round) takes the owner's own decision for each question; owner authority lets the identity relay those decisions, never make them. The other: only the owner runs the check of an environment they marked ask-first, in their own terminal.
scope: src/superagent/, src/install/, src/work/, src/project/, src/dashboard/, src/cli.ts, src/init.ts, src/dashboard-action-cli.ts, skills/superagent/, src/dashboard.ts, tools/dashboard/
check: test/superagent-authority.test.ts "every command a superagent can run with --as, and every dashboard action, has an entry in the authority model (#84)"
check: test/superagent-authority.test.ts "authorization reads its permission, project-owner, self and notice rules from the model (#84)"
check: test/superagent-owner-parity.test.ts "with owner authority for all projects a superagent changes other identities, grants owner authority and removes identities (#929)"

## GLOBAL-015

**GitHub and Azure DevOps are equal repository hosts.** Every capability that touches the owner's host works the same with both: tickets and their intake, assignment, checklists and closing, the queue, hosted CI and its public export, repository creation, setup, screenshots in pull requests, dashboard links, secret masking and hosted Developers. What Crucible writes looks the same to a person on both: formatted text, its own markers out of sight, one acceptance list, and links to the tickets and commits it names. Where a host organises tickets differently (Azure DevOps tags, areas, parents, states and link types), Crucible uses the host's own form. Host-specific code sits side by side behind one interface, and a change that adds or alters a capability for one host does so for the other in the same change, with tests and documentation for both. What one host cannot do is a tracked defect, except where the limit is outside Crucible: Claude cloud, Codex cloud and Copilot open only GitHub repositories, so a project in Azure Repos exchanges hosted work through a private GitHub repository (`remoteWriters.repository`). Crucible's own releases and issue reports stay on GitHub.
check: test/host-parity.test.ts "both trackers have the same operations (GLOBAL-015)"
check: test/host-parity.test.ts "both CI services stand behind the one interface, from the check to the origin (GLOBAL-015)"
check: test/host-parity.test.ts "setup, init and the origin address know both hosts (GLOBAL-015)"
check: test/host-parity.test.ts "a guide or superagent skill that names one host names the other (GLOBAL-015)"
