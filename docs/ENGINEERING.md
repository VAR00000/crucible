# Engineering methods

[How Crucible works](HOW-IT-WORKS.md#the-engineering-method)

## Ownership and review

| Responsibility | Evidence |
| --- | --- |
| Developer | Own the accepted ticket and any repair. Commit the integrated candidate and retain focused author evidence. |
| Contributor | Implement a scoped part in a separate worktree. Hand the committed result and its evidence back to the owning Developer. |
| Verifier | Review the exact candidate against acceptance and project standards. Return concrete findings with source or evidence references. |
| Runtime | Execute required project checks, retain results and confirm the update to the local target. |

For changed behavior, the Developer uses the adapted `implement` and `tdd` methods. Choose a public interface, observe the expected failure before editing when possible, and implement the smallest passing slice. Retain the command, tested revision and observed output. The Verifier reads those records. A failing run on the pre-fix commit or with only the fix reverted can establish RED after the edit. Other deliberate breaks establish that a check can detect the fault. The RED-first order comes from the role instructions and generated `AGENTS.md`. The runtime gates on independent review and required check results. Existing behavior can be verified in place. [Implementation skill](../skills/worker/implement/SKILL.md) · [TDD skill](../skills/worker/tdd/SKILL.md)

The Verifier applies the adapted `code-review` method, assessing standards and scope in the same review. The project can configure several independent first passes. The runtime combines findings and returns required repairs to the Developer. For a team, the assembled candidate gets its own review and required evidence. See [skill routing](SKILLS.md#developer-and-verifier-routing).

A project can add a review guide, a `REVIEW.md` at the repository root. The workflow records that the file exists when it prepares the review, and `prepareSourceVerification` reads it at the base commit and adds it to the Verifier's input, the same for all three CLIs. It is input, not prompt text, because `prompts/roles/verifier.md` is at its character budget, and it never lowers the blocking bar or the brief's acceptance. Crucible's own [REVIEW.md](../REVIEW.md) is the guide for reviewing its pull requests.

## Architecture and invariants

An invariant is a project rule that must keep holding as the code changes. It can cover a public contract, a state transition or a guarantee shared by several modules. [Rule or check?](RULES-AND-CHECKS.md) tells project owners when to use one instead of a check. Record it under `## Invariants` in the root `ARCHITECTURE.md` or as a named rule in [docs/invariants/*.md](REFERENCE.md#architecture-invariants). The architecture skill asks for a real caller, a breaking example and the check and tier that would catch it, or a reason to rely on review. ADRs in `docs/adr/` explain consequential decisions. The architecture method also reads house rules from `architecture.rules` or `.factory/architecture.md`, then the owner's global architecture rules when present. [Architecture skill](../skills/worker/architecture/SKILL.md) · [Architecture reader](../src/checks/architecture.ts)

### From the record to the assignment

| Format | Example | How the reader uses it |
| --- | --- | --- |
| Numbered list item | `1. **Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Reads the index and rule text from the invariants section. |
| Bold numbered paragraph | `**1. Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Normalizes the same index and title. |

The parser accepts a level-two or level-three `Invariants` heading, including a numbered heading such as `## 2. Invariants`. It can also pick up later bold-titled entries in either form when they continue the section's numbering. Use one section when writing new rules. The assignment may warn about gaps or duplicates.

Both the Developer and Verifier get an `architecture` field built from the assignment worktree. It contains the paths to `ARCHITECTURE.md` and the ADR directory when present, and an `invariants` array of `{index, rule}` entries, with `scope` on a rule that has a `scope:` line. Short rules are inlined in full. Longer entries keep their number and title, plus a pointer to the complete Markdown. The Developer gets every rule. When a candidate goes to review, the Verifier's list is narrowed to the global rules and those whose scope the candidate touches; the rest are listed in `outOfScope`. See [architecture invariants](REFERENCE.md#architecture-invariants). Both roles are instructed to read the source. [Assignment prompt](../src/agents/copilot.ts)

If intake and the owner agree a new or updated architecture, the Orchestrator attaches the complete documents to the brief or foundation outcome. The runtime seeds those files before the Developer starts and passes the seeded commit and paths as `agreedDocuments`. The Developer builds from that text. The Verifier compares the candidate with the seeded commit and flags unauthorized changes to rules, formulas or decisions. [Document seeding](../src/temporal/root-assignment.ts)

### What review and the runtime check

| Step | Responsibility |
| --- | --- |
| Intake | If the request conflicts with a recorded invariant, ask the owner whether to keep the rule and adjust the request, or change the rule. Only an explicit decision change goes in `changesDecision` as an invariant number. The brief also keeps the rule names of that time, so the approval follows its rule when the numbers shift. Acceptance calls for updating the relevant record. |
| Developer | Read the full architecture and relevant ADRs, preserve applicable invariants and their checks, and reconcile the records with any behavior change. For a new invariant check, show it fails on a deliberate break. |
| Verifier | Trace a real production caller for each supplied rule and try another route or repeat an operation against existing state. Report `held`, `violated` or `changed` with code evidence. Flag a broken decision or a weakened or bypassed check. Assess a new check's sensitivity from retained evidence. |
| Runtime | Reject a missing invariant report or any `violated` status even if the verdict says `pass: true`. A `changed` status needs the index in `changesDecision` and a changed path at `ARCHITECTURE.md` or under `docs/adr/` or in `docs/invariants/*.md` in the candidate diff. The runtime uses the seeded commit as the comparison base when present. The Verifier judges the meaning of the change. |

Built-in invariant enforcement uses the rules supplied in the Verifier's assignment. The runtime reads the reported statuses and checks any required record path in Git. Executable architecture checks come from the project's configured `checks`. A project can include architecture lints, invariant tests or tagged test selections in those commands. [Verdict handling](../src/checks/invariant-verdict.ts) · [Runtime assessment](../src/temporal/activities.mjs) · [Worked invariant example](SKILL-WORKFLOW.md#follow-an-invariant-from-intake-to-repair)

## Project guidance and repair history

| Artifact | How it is used |
| --- | --- |
| `CONTEXT.md` and `GLOSSARY.md` | Agents read project memory before substantial work and use the glossary's domain terms in decisions, code and tests. The Developer keeps `CONTEXT.md` current in the candidate. The Verifier checks material memory changes against the code. |
| `AGENTS.md` | `crucible init` creates it if missing. It lists the project commands, tells agents to add or update tests for changed behavior and observe a failing test before the fix, and points to `checks` for the actual project configuration. |
| Findings ledger | The runtime keeps findings and rulings in Factory state by bound tracker URL, or by intake and outcome for local tickets. Repair prompts give the Developer and Verifier a bounded history. Triage reads the ledger. A second rejection in the same classified mechanism asks for a class-wide fix. A third can stop source repair for replanning. A Verifier can reopen a settled point by citing the acceptance line or invariant the ruling contradicts. |
| `.factory/lessons.md` | Controlled intake points to this file when present. Worker prompts include its first 40 lines. Repair guidance asks for at most two actionable one-line lessons when a pattern or ruling generalizes. The Verifier reviews lessons for accuracy and usefulness. The runtime rejects a changed lessons file over 40 lines. |

[Project memory guidance](../prompts/roles/project-memory.md) · [Init template](../src/init.ts) · [Findings ledger](../src/checks/findings-ledger.ts) · [Lessons](../src/checks/lessons.ts)

## Project quality

The captured `checks` are the project's delivery policy. Coverage, mutation testing and other measurements are configured commands; the top-level `coverage` and `mutation` settings add thresholds to theirs. The runtime reports missing required evidence as unresolved. A matching passing receipt can be reused after the runtime verifies its inputs.

Mark slower integration commands `full` and focused commands `fast`. The runtime checks the candidate and makes sure the candidate that reaches the target still has valid evidence. See [project checks](REFERENCE.md#project-checks) and [local verification](REFERENCE.md#local-verification).

Export a Temporal history with `temporal workflow show --workflow-id <id> --output json` and save it outside the repository.
Run `node scripts/replay-history.mjs <history.json> [...]` with the worker version that recorded the histories to check determinism.
Each file reports its workflow type, event count and replay result. Any failure sets a nonzero exit code.

`patched()` answers false in every activation the SDK flags as replaying. A query activation (the dashboard's constant reads) appears to leave that flag set while a continuation after a child's completion runs, so a patch evaluated late, after an await on a child, may take the old path in a live task for good (#920). This is our reading of the SDK, not a reproduced failure: the tests prove the recorded decisions replay and write no marker, not the original symptom. Decide such a patch where the history can carry the answer: the preparing Activity records its id in the Review input (`livePatches` in [live-patches.ts](../src/temporal/live-patches.ts)) and the workflow reads that through `decidedPatch`; only a Review prepared without it falls back to the marker. Every producer of a Review stamps it: the goal's ticket (`prepareGoalOutcome`), the joint integration (`prepareGoalIntegration`), contributions (`prepareAssignments`), the routed assignment start, and the final goal review (`prepareAggregateGoalReview`). A new late patch on these paths joins `livePatchIds`. Never evaluate a patch at workflow start to avoid this, because that writes a marker into every fresh history (`test/temporal/goal-history-stages.test.mjs` asserts none). `retiredPatch` always keeps the new path, so new runs no longer hit this; a history in which a late patch took the old path live fails replay once the marker is retired, and the update replay check names that goal.

## Workflow layout and versioning

`src/temporal/invocation-workflow.ts` only sequences activities, signals, children and timers for a ticket. Decisions that use no Temporal API live in [ticket-decisions.ts](../src/temporal/ticket-decisions.ts) and are unit-tested without a server; the types are in `invocation-types.ts`, the activity proxies and signal definitions in `invocation-activities.ts`, and the step groups in `ticket-run-steps.ts`, `owner-holds.ts`, `ticket-checks.ts`, `ticket-triage.ts` and `final-goal-review.ts` (#971). Moving code between these modules changes no history; changing what a workflow schedules, or in which order, still does.

A running ticket's status (state, step words, since, who it waits on, its hold) is computed by the workflow itself with `ticketStatus` in [ticket-status.ts](../src/work/ticket-status.ts) and served as `status` in the `workflowReports` query (#972). The portal shows that step for running tickets, so the watcher, which reads the portal's view, sees the same words; it rebuilds a step from lifecycle events only when a report carries no status. A query adds nothing to history, so running goals of any age answer with it once their worker is updated. That event fallback stays for the reports that still lack a record: a worker build from before PR 988 still serving the task queue during an update, a finished ticket read from its result instead of a query, and retained snapshots. The stall checks read the record to skip a ticket that waits on its owner or a pause, and keep the report's own `paused`, `pausing` and `needs` fields for the same reports. A native check's start is observed outside the workflow, so the reader moves the record's step from queued to running when it sees the start (#972).

A change to what a workflow schedules goes behind `patched('<id>')`, so a running goal's history replays on the old path. Markers are retired in two releases, never in one (#990):

1. **Release N** keeps only the new path and calls `retiredPatch('<id>')` ([retired-patches.ts](../src/temporal/retired-patches.ts), Temporal's `deprecatePatch`) exactly where `patched('<id>')` was evaluated, under the same conditions, so histories that recorded the marker meet it at the same point. A `patched()` that only a replay ever evaluated (guarded by `isReplaying`) answered false for every history a live run made, so the path that live runs took is kept and only the replay-only part goes. A goal started before the marker existed no longer replays; the update replay check names it as a blocker, and the release notes say so. So retire only markers that the latest stable release already carries; a newer one stays `patched()` until a later round.
2. **Release N+1**, once no goal started before release N can be open, deletes the `retiredPatch` calls, the code that only served older histories and the fixtures that test them.

Worker Versioning (GA in Temporal) could replace new `patched()` markers: a Pinned workflow finishes on the worker build that started it. For Crucible that means keeping every older worker build running beside the new one until its goals finish (goals and owner holds can last days), registering a deployment version with each `crucible update`, and a Temporal server with versioning enabled for the bundled service. That is more moving parts than a marker for a single-user local install, so patch markers stay; reconsider in a follow-up ticket if markers keep growing or Crucible gains a hosted worker fleet.

## Module boundaries

`scripts/module-map.json` puts every file under `src/` in a module and gives each module a level. A file imports only modules at its own level or below, type imports included. The check sees literal relative imports; an `import()` of a computed URL is left to review.

| Level | Modules |
| --- | --- |
| 1 | `platform` (operating system, paths, processes), `contracts` (shared types and pure rules) |
| 2 | `state` (the store) |
| 3 | `agents`, `guard`, `memory`, `checks`, `project` |
| 4 | `work` (planning, goals, tickets), `runtime` (workers, leases) |
| 5 | `temporal` |
| 6 | `frontend` (the Orchestrator chat bridges and their tools), `superagent`, `dashboard` |
| 7 | `install` |
| 8 | `entry` (command line, bridges and processes started by path) |

A module's files sit in `src/<module>/`, so a new file needs no entry in the map. Only the files other versions reach by path and the entry points stay at the root of `src/`; the map lists those. `src/temporal/` is its own module. `scripts/module-exceptions.json` lists the wrong-way imports that predate the map, and it only shrinks: move the shared type or function down instead of adding a line. Only re-placing files in the map may add one, when the total still falls. When a change removes one, `node scripts/module-boundaries.mjs --prune` drops its line. `npm run check` and `test/module-boundaries.test.ts` enforce this.

The update package leaves out `dist/src/temporal/`, so the check also fails when the installer's static imports reach into it.

A path built from `import.meta.url` depends on its file's folder, and the built package sits one level deeper than the source. The same check resolves the literal ones, and compares a source and built pair from both layouts. The map's `fixed` list names files that another installed version or saved state reaches by path; they never move. `byHand` names files whose paths the check cannot follow: whoever moves one checks it and updates the line.

### Module invariants

Each module has a file in `docs/modules/` with the few rules that cost the owner most when they break: lost work, wrong authority, a stuck goal or a broken update. A rule is worth recording when a plausible change could break it unnoticed; what the types, the linter or the module map already refuse needs no rule. Rules that span modules stay in `ARCHITECTURE.md`. The module rules are not in `docs/invariants/` on purpose: Crucible supplies that folder in every prompt within one character budget, and fifty more rules would cut the project-wide ones down to their titles.

A rule has a `check:` line for each test that guards it: `check: test/<file> "<test title>"`. Before adding one, break the code on purpose and see that test fail. `test/module-invariants.test.ts` fails when a module has no rule file or a named test was renamed or removed. It also holds the tests that read the source tree: no Node module in the workflow bundle, no I/O in the dashboard's view models, a hidden console for every child process and no Git push outside the remote CI and remote writer (`crucible init --github` aside).

## Manual suite gates

When maintaining Crucible by hand, `npm run test:fast` gates every change. It runs the tests that need no Temporal server.

Run the complete `npm test` before merging to `main` when the change touches workflow or runtime paths (`deploy/temporal/`, `src/` other than `src/dashboard*.ts`, `scripts/`, `package.json`). Run the complete suite at least once before an activation that follows several merged changes. A docs-, dashboard- or prompt-only change (`docs/`, `prompts/roles/`, `tools/dashboard/`, `src/dashboard*.ts`, Markdown) may be activated on `test:fast` plus its own focused or browser tests.

The suites run files in bounded parallel pools. Files that hold a machine-wide resource run alone. Run one test command at a time. Require passing `npm run check` and `npx tsc -p src/temporal/tsconfig.json --noEmit`.

For dashboard or watcher changes, run `npm run bench:dashboard` on a quiet machine. It runs the idle and one-client CPU checks sequentially on an isolated fixture. Each observes 90 seconds after warmup. Both the full window and its last 30 seconds must average under 2% of a core idle or 5% with one client. Each 500 ms idle sample must stay at or below 20%. Keep the dashboard launch options in sync with process inventory and test cleanup so rollback can identify its listener. The profiler uses the selected checkout’s dashboard runtime options and reports them in `nodeOptions`. `peakAtMs` marks the end of the highest CPU sample, measured from the end of warmup.

For a local workload, run `node scripts/profile-dashboard.mjs idle --state="<offline state directory>"`, then repeat with `client`. Use a consistent offline snapshot. The script copies the database, WAL, retained reports, artifacts, ledgers and worker logs into scratch. It leaves out watcher registrations and disables worker recovery and live Temporal reads. Never put output inside the input. Add `--profile` for inclusive timings and a V8 profile. Diagnostic profiles allow short windows and never certify a budget.

### Lint and coverage

`npm run check` includes `biome lint`. The rule set in `biome.json` targets bugs, not formatting: floating and misused promises, unused variables and imports, unreachable code, `==`, undeclared names, `switch` cases that fall through, comparisons with a constant result and errors that are created but not thrown. It covers `tools/` as well, so the dashboard's browser code is linted too. Biome infers types itself, so the promise rules work with TypeScript 7, which typescript-eslint does not support. Test a promise that may be absent with `!== undefined`, not truthiness; the promise rule reports `if (promise)`. Suppress a false report with `// biome-ignore lint/<group>/<rule>: <reason>` on the line before.

Every Windows CI suite shard records V8 coverage of all Node processes it starts (`NODE_V8_COVERAGE`) and compacts it to the `src/` scripts. After every job passes, the `ci` gate job merges the shards, uploads the `coverage-report` artifact (lcov and HTML) and fails when line or branch coverage falls more than 0.5 points below `coverage-baseline.json`. The baseline is the Windows CI measurement, set a little under the lowest recent run (Windows runs of the same tree vary by about 0.3 points); raise it in a deliberate commit when coverage grows. Without `coverage-baseline.json` the job reports the totals in a warning and passes. Workflow code runs in Temporal's bundled sandbox and code the tests reach through `dist/` is not mapped back to `src/`, so neither counts. `npm run coverage` measures locally, for example `npm run coverage -- test/dashboard.test.ts`; Linux skips Windows-only tests, so its totals are lower than the Windows baseline.

### Development on Windows and Linux

Develop and test Crucible on either platform; both are supported alike ([invariant 11](../ARCHITECTURE.md#invariants)). Put platform behavior side by side, selected by platform. A test skips on one platform only for something that cannot exist there, and says why.

Linux prerequisites (x64 or arm64): Node 24.12 or later, Git 2.44 or later (Crucible passes `--no-lazy-fetch`), a C compiler (`cc`, for test fixtures), `tar`, Herdr Core at `~/.local/bin/herdr-core` (`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`) and the Playwright browsers (`npx playwright install`). Run `npm run update -- temporal-cli` once to fetch the Linux Temporal CLI the pin file names. Tests that need a missing tool skip and name it. Instead of a Herdr Core install, `npm run update -- herdr-core` fetches the pinned version that CI uses; hosted CI (or `CRUCIBLE_REQUIRE_HERDR_CORE=1`) installs it automatically and fails rather than skip the Herdr Core tests. In a fresh container, such as a Claude Code cloud session, `sh scripts/cloud-dev-setup.sh` installs all of these into `~/.cache/crucible`, runs `npm ci` and prints the `PATH` to use. On Git older than 2.44 it adds a shim that drops `--no-lazy-fetch`, so the one test of that flag fails there.

Startup discovery tests use stand-ins for Core and Claude metadata and repeat against installed tools when available. They submit no model turns. On Linux, a sandbox that denies Unix sockets can still run the invocation worker directly. The harness reports the missing socket capability on Core tests. Hosted CI and `CRUCIBLE_REQUIRE_HERDR_CORE=1` still fail if Core cannot run. When a check cannot read its declared Temporal CLI, restore read access at the path in the diagnostic before retrying.

On Linux, `src/platform/linux-job.ts` and `src/linux-job-cli.ts` do the work of the native Windows helper (`windows-job.exe`). A job is a registry file plus a detached keeper that follows the root's process tree through `/proc` and kills every member when the root exits. Process identity is a prefix from the kernel's `boot_id` plus the `/proc` start time, so a stepped clock does not change it. Named locks and job records appear complete (written to a staging file, then linked into place), and an abandoned lock is taken over by one waiter at a time. Job records, locks, check owner records and the shared-check overlap database live in the private job directory (`<data root>/crucible-jobs/<machine id>`, or `CRUCIBLE_LINUX_JOB_DIRECTORY`), not in `/tmp` or `$TMPDIR`; the worker removes job records whose processes have all ended, and the test harness uses `/tmp/crucible-test-jobs-<uid>`. Windows keeps `%TEMP%\herdr-factory-checks`. Per-user data (global config, the default state home, Codebase Memory) lives under `$XDG_DATA_HOME`, or `~/.local/share`, which the entry points expose as `LOCALAPPDATA`.

Neither platform's suite result replaces the other. Every change passes the full Windows and Linux CI before it merges to `main`.

### Public CI from a development container

`node scripts/cloud-ci-export.ts <commit>` runs the public CI (Windows and Linux jobs) for a private commit from a container without a Runner, through the same scan and export as the Runner's CI check. The public repository's account runs at most 20 GitHub Actions jobs at once and one `ci.yml` run has 26 (16 Windows suite shards, 6 Linux ones, `check`, `upgrade`, `linux-install` and the `ci` gate), so some of its own jobs wait and parallel exports queue behind each other. Keep each run's job count low: add a step to an existing job rather than a new job.

For a fix the owner needs released urgently, export with `--hotfix`. It first cancels every other active container export run (`crucible/ci/cloud-*`; a Runner's CI check runs are left alone) so the hotfix gets the runners at once. A normal export whose run was cancelled that way, and that has no failed or timed-out job, waits until no hotfix run is active, reruns only its cancelled jobs (finished shards keep their results) and reports that result, so its thread does nothing. A run with a failed job reports that failure as usual. Every job still has to pass; the lane changes only the order.

Changelog entries go in `changes/` fragments (see [publishing releases](#publishing-releases)), so merging `main` into a branch whose CI passed does not conflict on `CHANGELOG.md` and needs no second export.

## Developer context budget

A one-file goal's Developer runs many turns, and every turn re-reads the fixed context, so a larger prefix multiplies into cached-read spend. `node scripts/developer-context-size.mjs` builds the real Developer launch input for a throwaway one-file project through the Factory's own assembler (`copilotCommand`) and prints characters and estimated tokens (characters / 4) per part: role contract, embedded methods, reference catalog, delegation text, each assignment field, the worker plugin's skill listing, the hook note and any project `AGENTS.md`/`CLAUDE.md`. `--workspace <dir>` measures a real project; `--json` prints machine output.

`test/developer-context-budget.test.ts` fails when that fixed context exceeds 27,000 characters (about 6,800 tokens; the measured size is about 24,800, the margin covers longer Windows temp paths). Raise the ceiling only with a measured reason, and cut before raising. The Developer lists only its profile's skills plus the code graph skill, never the whole catalog. The harness system prompt, built-in tool definitions and Codebase Memory tool schemas are outside the measurement; a live run supplies the per-goal Developer token count to compare against.

## Role prompt budgets and audit

The Verifier contract (`prompts/roles/verifier.md`), the planning contract (`prompts/roles/planning.md`) and the assembled native Orchestrator prompt are read in full on every turn, so each has a character cap in `src/install/prompt-budgets.ts`, enforced by `test/engineering-skills.test.ts` and `test/intake-workflow.test.ts`. `npm run prompt:budget` prints each prompt's size, cap and room (`--json` for machine output). A new rule shortens other wording first. Raise a cap only with a measured reason, after an audit found nothing left to cut.

Audit the role prompts (`prompts/roles/`) and worker skills (`skills/worker/`) whenever the default worker model changes, and when a cap leaves too little room for a needed rule. For each instruction, decide:

- **Keep** it, with its reason, when no code, check or tool description says it and the model would not do it unprompted.
- **Move** a procedure to a skill or reference the role reads when it applies, and a tool's usage rule to that tool's description, which every backend shows.
- **Replace** a hard rule the Runner can enforce with a check, hook or Runner rule. Never cut a rule that guards an invariant without that replacement.
- **Cut** text that repeats another supplied file or tool description, fixed an older model's habit, or describes a field or path no production code sets.

Keep each cut equal across Claude, Codex and Copilot ([backend parity](#backend-parity)). Run the role and prompt tests (`npm run test:changed`), record the room freed in the pull request, and let the live day-in-the-life run of the next canary candidate show no lost behaviour.

## Production scenarios

`test/temporal/prod-scenarios.test.mjs` and its continuation files (`prod-scenarios-2.test.mjs`, ...; a file is closed before it nears the 15-minute per-file limit) replay the flows the owner and a connected superagent run, end to end: the real CLI (owner and `--as` superagent), a real Temporal service and worker, the planning-turn reader, delivery admission, the dashboard snapshot (`DashboardData`) and the watcher events the superagent reads (`watchObservation`). Only the model replies are scripted, and delivery roles wait instead of launching a CLI. The worker runs with the scenario's state in `HERDR_TEMPORAL_FACTORY_STATE`, as its launcher sets it, and goal admission reads a fixed machine sample with headroom: a busy shared test host would otherwise hold every goal after the first. Unit tests that stub one side of a join, such as planning in the superagent tests or the superagent in the dashboard tests, cannot see a flow that breaks between them (public #34, #37, #38).

A fix for a bug the owner reported, such as a public issue, adds a scenario there that follows the reported steps and asserts what the owner sees: the dashboard state, the superagent's events and briefs, and the CLI result. Show it failing before the fix. Add focused unit tests as usual; the scenario does not replace them. Where a scenario cannot run, for example a third-party CLI's own behavior, say so in the pull request.

## Day in the life

The production scenarios replay reported bugs, each from fresh state. Most public bugs came instead from state that an earlier day, a restart or an update left behind, and from holds that no actor could leave: 15 of the first 38 public reports were stuck states (#907). Three checks look forward:

- **Stuck-state oracle** (`test/temporal/stuck-state-oracle.mjs`, unit tests in `test/stuck-state-oracle.test.ts`). These properties hold after any sequence of actions: a goal under Needs you has an open question, every open need offers a way out that is not Dismiss or Discard, no approved start stalls or waits on a goal that already ended, no request shows planning without a planning turn, no open event or escalation is about a delivered goal, no escalation returns to the superagent that raised it, no plans wait on one another in a loop, no goal ends Blocked by an interrupted role with no hold, no goal stays at Pausing with no way out for 3 checkpoints and 60 s, and no need returns unchanged after its own way out was taken.
- **Day-in-the-life test** (`test/temporal/day-in-the-life.test.mjs`). It keeps one install across three simulated days on the prod-scenario harness (`test/temporal/prod-harness.mjs`), with the oracle after every step. The worker runs the production startup recovery and observation loop. Goals deliver while others wait on them, the machine is off overnight, an update replaces the worker mid-goal, a delivery changes the checks under a start grant, a final review is held and re-checked, and the Factory is paused and resumed. A seeded random walk takes the same actions in random order with fixed seeds in CI, among them a final reviewer that omits its evidence arrays (the owner's `superagent answer` and a superagent holding owner authority both take Integrate on the reviewer pass), a superagent that repeats one answer until it must escalate and the owner who then answers, a start that waits on a goal and then ends (restarted with `crucible run --intake` or a start answer) or is cancelled (refused to the superagent), a power-off that kills a running Developer (once, or three times so it holds) or a Verifier (twice, so it holds) with the owner or a superagent answering the offered "Run … again", `crucible send` by goal, the owner's commands from a terminal on a coin of their own (#76: `notify handled` on a notice or escalation, `superagent claim` and `complete` on an escalation, `schedule pause|resume`, `continue-dependants` and `revoke --intake` of a decision recorded on a running ticket, by the owner or by the superagent under owner authority granted for it and revoked after), and the owner removing a project whose goals are all finished (`crucible project remove`, then the next request registers the same ID again; the oracle checks that no event, warning, dashboard goal or consistency-audit finding names it afterwards); Signing in from the dashboard page (#903) is not in the walk: it is authentication (a loopback peer, its operating-system user and a single-use nonce), not a Factory action, and the walk drives actions through the CLI, not HTTP. `test/dashboard-auth.test.ts`, `test/dashboard-peer.test.ts` and `test/dashboard-browser-signin.test.ts` cover it. `DAY_IN_THE_LIFE_SEEDS=<count>` explores new seeds, and a failure prints its seed and steps. Simulated hours reach only the watcher queue's clock, at the next dashboard tick.
- **Owner-attention oracle** (`test/temporal/owner-attention-oracle.mjs`, unit tests in `test/owner-attention-oracle.test.ts`). The owner follows Crucible on the dashboard and wants every status at a glance with as few interruptions as possible. After every dashboard poll of the day-in-the-life test it checks the dashboard (every goal has status text and one status, and a goal waiting on the owner is under Needs you) and the pushes a subscribed phone receives through the dashboard's own notification store with a recording sender (a push about a goal not under Needs you, the same hold pushed again, a warning that clears by itself within 2 minutes of its push, two pushes for one thing in one poll, and one push per goal that ended in the same poll). Gaps with an open ticket are listed in `knownAttentionGaps` and reported in the test's diagnostics with the push count; remove an entry with its fix.
- **Live run** (`scripts/day-in-the-life/live.mjs`). It plays two days on real Crucible with real models, on Windows or in a Linux development container: the real dashboard and worker, a power-off and a worker crash, a check change that makes the start grant stale, and the oracle on the real state. Run it with `claude-haiku-5-5` at low effort under its `--max-tokens` budget. Its report lists the tokens per goal.

  `--comprehensive` plays the larger storyline instead, on Linux only: three days with two power-offs, two projects each with its own superagent, a request that contradicts a test, a review guide, a named rule and an eval check, a goal that holds on its cost budget, and the owner cancelling, sending to a goal, pausing one, marking notices handled and removing and re-adding a project. `--size full` adds a two-ticket plan, a dependent goal, a worker crash and further goals. Its other options:

  - `--previous-checkout <path>`: day 1 runs on a copy of that older checkout, and day 2 replaces the copy's files (`<root>-installation`, which stays afterwards) with `--checkout` while goals are in flight. The Windows installer's own update and Factory-wide pause stay with the Windows CI leg and its tests.
  - `--chat`: a real Claude Code chat in a Herdr Core terminal (`hc` on `PATH`) connects as superagent `scout` and answers its holds; an event it leaves open for `--chat-minutes` is a finding. The run signs it and Crucible's chat sender in through its own Claude `settings.json` and removes the token when it ends or is interrupted (not when it is killed with SIGKILL).
  - `--window` (with `--chat`): the chat runs in a tab of the real Herdr window (`herdr-app` on `PATH`, `DISPLAY` set), as the owner has it. Each power-off takes both, and the chat must come back by itself once the window opens (#1063). Day 3 also checks that a renamed chat knows its identity, that renamed project folders keep their project, and that a superagent without a chat is woken.
  - `--days 4|5|6`: goes on after day 3 with `scripts/day-in-the-life/week.mjs`. Day 4 is busy: about twenty requests close together in four projects, among them a Go service and a Python tool that are each one big split, and several requests for the same file. Day 5 goes wrong: somebody else commits, uncommitted edits lie in the folder, a check fails every second time, a check's program is missing, Claude cannot be reached, an agent is killed, Temporal and the worker crash, and the daily budget is used up. On day 6 the owner changes their mind: an amended request, a plan that is only started later, one that is thrown away, a prototype, another delivery branch, one ticket of a split cancelled, the whole Factory paused overnight, and a cancelled request that is run again.
  - `--capture <directory>`: writes the owner's view at each checkpoint, for the portal walk's `--live`.
  - `--resume day-2|update|day-3|day-4|day-5|day-6`: goes on with a stopped or finished run's `--root` from there, with that run's options. `--update-first` puts `--checkout` into the installation before day 4 or later begins.

  Every delivery is checked for what it promised: the run calls it in a fresh clone of its branch, and for the two big splits it starts the real server and the real command with inputs that no agent was shown.

  The first three days cost about 12 million Haiku tokens at full size, a quarter of them the chat's; the later days cost several times that. So run it on the owner's request, not for every canary.

A new owner or superagent action, hold kind or way out joins the random walk's actions, and a new stuck state the owner reports becomes an oracle rule. Before a canary, the live run on the candidate must end with no findings. It runs once per canary candidate, not for every change, so it stays the smallest live scenario that closes that gap.

## Portal walk

The day-in-the-life checks read Crucible's state; the portal walk (#974, `scripts/portal-walk/walk.mjs`) checks that the owner can read it from the dashboard. It runs the scripted day-in-the-life test once, which writes the owner's view (DashboardData and the superagent records) at every checkpoint when `PORTAL_WALK_CAPTURE` names a directory. At six of them (morning, a question waiting, parallel work, after the update, a held ticket, evening) the real dashboard page serves that view (`src/dashboard.ts --fixture`, times moved to now) in a headless Chromium, and `claude -p` on `claude-haiku-5-5` at low effort, with only the Playwright MCP server (`npx -y @playwright/mcp@0.0.88`, pinned, not a project dependency) as tools, answers the owner's questions in JSON: projects and their counts, work in progress per goal, goals waiting on other goals, what needs the owner and where to answer, the superagent's state, and where to act (the superagent chat). Desktop at every checkpoint, a 390x844 phone at two.

The script grades without a model, by goal title and field against the captured view. The page is read-only (#976): a request that is not GET or HEAD during the walk, a state-changing control in the accessibility tree, a console error or a failed request fails the checkpoint. The agent's confusions are notes.

```sh
node scripts/portal-walk/walk.mjs --out <directory> [--max-tokens 600000] [--captures <directory>] [--dry-run]
```

It is development tooling for Linux and macOS: its browser fallback (`/opt/pw-browsers/chromium`) is a Linux path and it starts `claude` without a shell, so not `claude.cmd`. Run it from a plain terminal with `CRUCIBLE_TRIAL_OAUTH_TOKEN` (or `CLAUDE_CODE_OAUTH_TOKEN`) set, not under Claude Code: the storyline's owner commands refuse a Claude Code ancestor. It takes about 15 minutes (7 for the storyline) and about 400,000 Haiku tokens, mostly cached page reads; `--max-tokens` is checked between checkpoints, so one checkpoint can go past it; once used, the walk stops before the next one. `--captures` reuses an earlier run's views, and `--dry-run` runs everything but the model. It writes `report.json`, `report.md` (a screenshot per wrong answer, the tokens used) and screenshots to `--out`, and exits 1 on a wrong answer, a failed checkpoint, the token cap reached, or a run that errored (including `claude -p` output that does not parse, whose tokens are not counted). The thread that runs it files the issues; a real bug's fix adds a scripted test in `test/dashboard-browser.test.ts`, so its question moves left into CI.

Run it with each canary candidate's live day-in-the-life run, or on request; never in CI or per ticket. It is not a gate: triage every wrong answer. A dashboard bug gets a ticket and a scripted test; a bug in a question or its grading is fixed in the script. With `--live --captures <directory>` it walks the views a comprehensive live run captured, every one of them, instead of the six scripted checkpoints; a full run has about 13, so raise `--max-tokens` to 1,000,000.

## Superagent parity

A superagent with owner authority can do anything the owner can ([invariant 14](../ARCHITECTURE.md#invariants)). A new owner command therefore gets, in the same change, its route under `--as <name>`: authorized in `authorizeSuperagent` (`src/superagent/superagent-cli.ts`), with owner authority for the project it acts on or for all projects when it acts across projects, logged under the identity with `authority: "owner"`, and added to `noticedOwnerCommands` when it changes who may do what. A refusal outside the identity's owner authority names the commands the identity runs to widen it, never a step only the owner can take. Test it in `test/superagent-owner-parity.test.ts`.

## Prose with every change

The superagent and the owner know what Crucible does only from its prose ([invariant 13](../ARCHITECTURE.md#invariants)). A change that adds or alters a feature or behavior updates in the same pull request:

- the role prompts (`prompts/roles/`) and worker skills (`skills/worker/`) whose agents use or check it;
- the superagent skills and references (`skills/superagent/`) that set it up, explain it or act on it. A command a superagent can run with `--as` gets an entry in `src/superagent/superagent-authority.ts` (what it does, who may run it, side effects, the skill that covers it); run `npm run authority:table` to regenerate the [authority reference](../skills/superagent/crucible-superagent/references/authority.md). `test/superagent-authority.test.ts` fails when a command has no entry or no skill names it;
- the superagent [quality setup guide](../skills/superagent/crucible-superagent/references/quality-setup.md) for a new or changed check kind, measurement, review obligation or invariant feature;
- the superagent [glossary](../skills/superagent/crucible-superagent/references/glossary.md) for every new or changed dashboard label, goal state or result, `crucible status` value, event kind or superagent permission;
- the owner documentation: `README.md` where it changes how Crucible is used (a new feature gets its line under Features), `docs/REFERENCE.md` for settings, syntax and behavior, and a changelog fragment in `changes/`;
- the README's pictures, when a dashboard page changes. `HF_README_PICTURES=1 npm test -- test/dashboard-browser-pictures.test.ts` takes them all again from demo data. Look at them, and correct what the README says about them. Without the variable that test fails while a page's headings, columns, buttons, filters or status words differ from those in its picture; it does not see a change of layout or colour alone.

Search the prose for the feature's terms before opening the pull request, and fix every place that is now wrong or silent. Keep prompt budgets: shorten other wording rather than drop the update. Review checks this list and rejects a behavior change whose prose is missing or stale.

## Backend parity

Copilot, Claude and Codex are equal first-class backends ([invariant 12](../ARCHITECTURE.md#invariants)). Every capability works the same for all three CLIs. When a change adds or alters a capability that depends on the CLI:

- Implement it behind the backend binding with an equivalent path for each CLI. Selecting a CLI never removes a feature, a guard or a dashboard view.
- Cover each CLI's path with model-free tests. Live runs use the pinned test models in `AGENTS.md`.
- Give each CLI a setup recommendation per role and a bundled price for each recommended model.
- Name all three CLIs, or none, in docs, skills and examples, and alternate the CLI that examples use.
- When a CLI cannot support the capability yet, file a ticket for the gap and state it where the capability is documented. Review rejects a change that adds a new one-CLI capability without that ticket.

Crucible's own development workers may use one CLI; that choice does not change product parity.

## Continuous integration

Use `npm run test:changed -- --dry-run` to preview the affected test files or see which paths require the complete suite. The output records the merge base with `main` and the candidate `HEAD`, and flags local changes when present. Explicit paths use the current worktree with `HEAD` as both revisions. Keep the output with focused verification evidence.

A dry run over the 30 most recent first-parent merges on `main` at `1d862a5c` compared each merge with its first parent and read files from that merge's tree. The complete suite was selected for 8 of 30 ranges (26.7%). The median was 301 files among narrowed selections and 324 across all ranges when fallbacks counted the full suite at that revision. Some sampled trees predate the Temporal test move. The dry run used the current selector and counted the historical test locations for full-suite fallbacks.

GitHub Actions runs on public pull requests and pushes to `main`, `canary` and `next`. On Windows with Node 24, it runs the public scan, both type checks, 16 full-suite shards, setup and upgrade checks (the upgrade job also updates with a goal in flight and runs the owner CLI smoke through the npm shims under pwsh 7 and Windows PowerShell 5.1). The full suite includes every fast test and uses the checksum-verified Temporal CLI that `upstream.json` pins. Manual dispatch also runs the fast suite with one to five repetitions. The aggregate `ci` check requires check, audit, suite, coverage, install, upgrade, linux and linux-install to succeed. The `linux` job runs the full suite, including the Herdr Core tests, in 6 shards on `ubuntu-latest`. The `linux-install` job (`test/fixtures/ci-linux-install.mjs`, under 25 minutes, no secrets) installs and starts the pinned Codebase Memory, then installs Crucible on `ubuntu-24.04`, the oldest supported system, with bundled Temporal on Docker: setup preview, setup and `doctor`, the update to the candidate, the owner CLI smoke through the npm command links in `sh` and `bash`, the return to the previous release, an update with a goal in flight, the rollback of a release whose build fails, `uninstall --stop-only`, `resume` and `uninstall`, after which no process, command link or systemd unit is left. The upgrade starts from the published stable release once its installer accepts Linux, and until then from a release staged from the candidate. The agent CLI and the workers' models are stand-ins. It also checks the start-at-boot timer after setup, `uninstall --stop-only`, `resume` and `uninstall`, and starts the dashboard through it. The job refuses any host that is not a disposable Linux Actions runner. Failed tests and upgrades upload their logs.

### Dependency audit and code scanning

The `audit` job runs `node scripts/audit-dependencies.mjs --on-outage=warn` (locally: `npm run audit:deps`). It fails on any high or critical advisory in production dependencies and reports development-only and lower-severity advisories as warnings. When the registry stays unreachable after one retry, CI only warns; the weekly `Security` workflow runs the audit without `--on-outage=warn`, so an outage fails there.

To accept an advisory that does not affect Crucible, add it to `audit-allowlist.json`:

```json
[{"id": "GHSA-xxxx-xxxx-xxxx", "reason": "Only reached from the build-time bundler, never with untrusted input.", "expires": "2027-03-31"}]
```

Each entry needs a GitHub advisory ID, a reason and an expiry date at most a year ahead. An expired entry fails the audit until someone rechecks the advisory, and an entry npm no longer reports gives a warning to remove it.

The `Security` workflow also runs CodeQL `security-extended` queries for JavaScript and TypeScript on pull requests, pushes and weekly. Only its `codeql` job has `security-events: write`. `.github/codeql/codeql-config.yml` leaves out `test/`, the vendored `skills/third-party/` skills, the file-system race query and the file-data-to-request query, with the reasons. Fix real alerts. A false positive that a whole query produces for Crucible's single-owner design goes into that file with its reason, because cloud sessions cannot dismiss alerts in the public code scanning view; dismiss a one-off false positive there with a one-line reason.

Dependabot opens weekly grouped npm and GitHub Actions update pull requests in the private development repository only; its configuration stays out of the public export. Merge one like any change, after the public CI export of its head.

### CI flakes

Hosted CI runs each failed file once more, alone, after the shard's other files. If the retry passes, the job summary and `test-flakes-*` artifact record the file, failing tests, first error and both attempt durations. A second failure fails the shard. To opt in locally, add `--retry-failed` to `node test/run-tests.ts`.

From the repository root, an authenticated maintainer runs `node scripts/refresh-ci-flakes.mjs` to read public CI artifacts with `gh`, print the ranked list, and update `test/ci-flakes.json` for review and commit. It counts each file and test once per workflow run, including across job reruns, in the seven days since run creation. Refresh the ledger before relying on its counts.

The aggregate `ci` job fails when the committed ledger records a file in three or more distinct runs in the past seven days. The file is exempt for a change that touches it or its source. Use exact repository-relative source paths in the ledger's `sources` map when coverage does not follow the default `test/<stem>.test.*` to `src/<stem>.{ts,mjs}` convention. Fix the file while keeping it in the suite.

### Shard timing

`test/ci-test-durations.json` records per-file seconds from hosted CI. The harness assigns files timed at 180 seconds or longer their own shard while slots are available. When a green run finishes, download its `suite-timings-*` artifacts into one directory and refresh the table. The script requires exactly one timing for each full-suite file.

```powershell
gh run download <run-id> --repo VAR00000/crucible --pattern 'suite-timings-*' --dir <report-directory>
node scripts/refresh-ci-test-durations.mjs <report-directory>
```

Configure the public `main` and `canary` rulesets to require the GitHub Actions check named `ci`. Keep the owner's approval required on `main`. Require passing public CI before promotion and local verification before activation.

The `upgrade` job tests the real upgrade path from published releases (#875), in two scenarios that share one runner. Each serves its releases from a runner-local Git mirror (the canary scenario serves every public tag) and tags the candidate as the next canary the publisher would tag, above every existing tag. Setup uses fixture readiness for Herdr, Temporal and signed-in agents; the real dashboard is started and checked for listener readiness by setup and every activation.

- Stable: install the latest stable tag, reusing its bootstrap dependency install. The installed updater switches to the candidate at the exact CI commit and back to stable, approving a verified SQLite backup restore if needed, and the final database fingerprints must match the initial installation. Then the candidate's updater, run through `npm exec` from its Git tag as the docs tell an owner, drives the installed stable activator to the candidate.
- Canary: install the latest canary as an owner does, a fresh clone from its tag that records the canary channel and the published version, not package.json's core (#871). The candidate is staged on that canary like the publisher stages it. The canary's own `crucible update` runs `--dry-run` and then the update.

Each stage checks `version`, `doctor` and the dashboard's health, and the dashboard must restart on the candidate. The job also runs the release-sequence check on the real tag list and warns when `test/fixtures/predecessor-latest` is older than the newest published release; refresh it with `node scripts/refresh-predecessor.mjs <tag>`, and `test/activate.test.ts` runs that activator under this installer. Its log includes timings for npm, setup, dashboard readiness, each activation and each scenario.

Two more steps of the `upgrade` job (not new jobs: the account's 20-job cap leaves no slot) cover what the scenarios above miss on Windows. Both call Node files, so a reviewer can read them and the shared helpers in `test/fixtures/ci-windows-legs.mjs` run on Linux in `test/ci-windows-legs.test.ts`. Each has an id, its own `Tee-Object` log and a `timeout-minutes`, and is `continue-on-error`, so a failed leg leaves `ci` green. Three things keep that from hiding it: a final `always()` step (`test/fixtures/ci-legs-report.mjs`) writes a `::warning::` and a step-summary line per failed leg and uploads the `windows-legs-failed-<run attempt>` artifact; `npm run publish-public` refuses to promote a CI run that has that artifact for its current attempt unless the owner passes `--override-legs "<one-line reason>"`; and the condition for removing `continue-on-error` is three consecutive green runs of the `upgrade` job on `next` with no failed-leg warning. Remove the line from both steps then, so the legs gate `ci`, and drop the artifact check.

- **Update with a goal in flight** (#909, `test/fixtures/ci-update-in-flight.mjs`). It starts a Temporal dev server first, because setup records its address as the install's Q3 answer and the installed CLI applies that record over the environment. It then resolves the newest published release (stable or canary) from the public GitHub releases with the job's `GITHUB_TOKEN`, installs it with its own setup, starts a worker with scripted models (`test/fixtures/ci-scripted-worker.mjs`) and starts a goal through that release's own CLI (`intake`, then `delegate`). While the Developer works it runs the previous release's `update` to the candidate. The updater itself finds and stops the previous worker and must print "Running goals continue on"; only its worker restart is stubbed (CI has no Herdr), by starting the candidate's scripted worker. The leg requires the goal to keep its workflow id and run id, to still be running, then (the scripted Developer and Verifier finish on a signal) to deliver, with every finishing role logged by the candidate's worker. The stuck-state oracle reads the install's dashboard snapshot and store after every step, in a child process so the updated code answers; a finding counts only when it outlasts a 30-second grace. It runs with `events: []`, so the rules that read the watcher event log are not covered. A candidate that changes `TEMPORAL_WORKER_PROTOCOL` makes `update` refuse to carry goals by design, so the leg prints `SKIP` with that reason.
- **Owner CLI smoke through the npm shims** (#910, `test/fixtures/ci-shim-shells.mjs`). It installs the candidate once with its own setup (on the same Temporal service and a dashboard port of its own), runs `npm install --global` for that checkout to write the real `crucible.cmd` and `crucible.ps1` shims, and runs the smoke as `& '<shim>' <arguments>` in each shell it starts itself, `pwsh` 7 then `powershell` 5.1, each through both shims, after proving that shell's major version. The commands are `version`, `doctor`, `setup status`, `intake` (a path with spaces), `superagent install --tool claude` (it needs no `claude` binary; the profile is a scratch directory), `superagent permissions`, `superagent list`, a schedule added, listed (the note must arrive whole), paused, resumed and removed, `dashboard --ensure`, `notify test` (no device is subscribed, so it must report zero counts and exit 0) and `superagent remove`. The comma lists (`--events needs-owner,stalled`, `--grant recheck,answer`) are typed bare, as an owner types them, which Windows PowerShell 5.1 hands to Node as one space-joined argument. The note holds spaces, a single quote, `$`, `;`, commas and parentheses. It holds no double quote, `&`, `%`, trailing backslash or non-ASCII text, because 5.1 argument passing and the `.cmd` shim mangle those before Node starts, which no CLI can undo. A failing shell does not stop the other; the step fails at the end.
- Because the CI export uses public `main`'s `.github`, these steps run only after the next publication. Tests that read `ci.yml` skip the checks of these steps until the workflow has them.

## Upstream pins

`upstream.json` at the repository root is the one place that names the upstream tools Crucible is tested with: Herdr Core, the Temporal CLI, Codebase Memory, and the Temporal server, admin-tools, UI and PostgreSQL images. Every version is exact (`major.minor.patch`; images also `@sha256:` digest). Nothing resolves a moving tag or a latest release: `ci.yml`, `npm run update`, the Codebase Memory installer (setup and update) and the Herdr Core fixture read the file, and `deploy/temporal/compose.yaml` carries the same image references literally, because Compose cannot read JSON.

Schema: `schema` is 1. `herdrCore` holds `version` and a `sha256` map of archive checksums by target (`windows-x86_64`, `linux-x86_64`, `linux-aarch64`). `temporalCli` and `codebaseMemory` hold `version` and a `sha256` map from release archive name (as the installers download it, e.g. `codebase-memory-mcp-linux-amd64-portable.tar.gz`) to its SHA-256; an entry must match the download, and a missing entry means the download is checked only against its release's published `checksums.txt`, which the installers always do. `npm run upstream:check` lists missing entries. `images` holds `temporalServer`, `adminTools`, `ui` and `postgres`, each with `repository`, `tag` and `digest` (`sha256:` plus 64 hex characters, or `null` when none was fetched). PostgreSQL stays on major 16 until the data migration for a newer major is done by hand.

To bump a pin, edit `upstream.json`, run `npm run upstream:sync` (rewrites the compose image lines; `test/upstream-pins.test.ts` fails while they differ), then run the focused tests and the full CI export. `npm run upstream:check` only reports pins with a newer upstream version (Docker Hub tags, `releases.herdr.dev`, GitHub releases) and changes nothing. Doctor and setup never warn about version drift; the pins are bumped on purpose, weekly (see AGENTS.md), and the bump reaches users with the next canary through `npm run update`, which installs the pinned Temporal images and Codebase Memory. Dependabot covers npm, GitHub Actions and the compose images; it does not read the pin file.

Each release's notes end with a **Tested with** section built by the publisher from the pin file at the released commit. When the Windows CI run behind the release uploaded its `tested-with` artifact (written by `node scripts/upstream.mjs record`, run by shard 1), the section adds the Node, Herdr Core and Claude, Codex and Copilot CLI versions that runner had. `ci.yml` changes take effect only after publication, so an export of an older `main` records nothing and the section lists the pins alone. Tests that read `ci.yml` accept that older layout.

## Publishing releases

Publish snapshots from private `main` to a separate public repository. Keep private terms in `CRUCIBLE_PUBLIC_DENYLIST` or `~/.crucible/public-denylist.txt`. Both channels apply `.publish-exclude` and scan their trees, history fixtures and release notes. Keep reports from canary machines redacted when filing public issues.

Use a clean clone of the public repository named in `package.json` with a local Git name and email. Each pull request adds its changelog entries as `- ` items in its own `changes/<issue>-<short-name>.md`, so parallel branches never conflict on `CHANGELOG.md`. Fragments belong to the `## <version>` section for the version in `package.json`; the publisher refuses a `CHANGELOG.md` with entries under `## Unreleased`, because release notes never include them. The first canary of a version lists the fragments and the version's `CHANGELOG.md` section under `## Changelog`. A later canary lists only the entries that its previous canary (the staged commit's parent on `canary`) did not have, under `## Changes since the previous canary`, and folds the version's full list into a `<details>` block below. Stable refuses while fragments remain: run `npm run changelog:fold`, which moves them to the top of that section (under `### What changed` once it exists), deletes them and puts the version in the setup command of `README.md` and `docs/INSTALL.md` (stable refuses another version there), then commit and stage that revision.

### Pull request publication

Use this flow for stable and for canaries whose revision has not been staged.

1. Select the authorized revision from private `main` and apply the channel gates below. Switch the public clone to current `canary` for a canary or current `main` for stable. Start the first canary on current public `main` and pass `--first-publication` to start a branch's `PUBLISHED` history.
2. Run `npm run publish-public -- <revision> --public <clone> --channel <stable-or-canary> --dry-run` from the working repository. Review the export, then run the same command without `--dry-run` to open the public pull request. `PUBLISHED` records the source revision and the assigned UTC date.
3. Wait for the PR's `ci` check, obtain the owner's approval on `main`, and squash-merge the PR. Then wait for the `CI` push run on the merged commit on `canary` or `main` to succeed.
4. Run the publication command for the same revision and channel with `--tag` to create the tag and release. `--tag --json` reports the public commit, tag and CI run. A missing or non-green push run blocks tagging. The publisher identifies the commit and any matching run so you can resolve it and retry `--tag`.

A stable release whose `package.json` lists `stable-release-request` in `crucibleReleaseCapabilities` and that carries `.github/workflows/canary-release.yml` is tagged through a release request, like a staged canary below, so stable publication needs only branch push and REST pull request rights. After `--merge` or `--tag` verifies the merged commit's push run on `main`, the publisher pushes `release-request/v<version>` on that commit and waits until the Release request workflow has pushed the tag and created the Latest release. The workflow requires the commit on `main` and a successful `ci.yml` push run on `main` for it. `--merge` merges the release pull request through the REST API. If `main`'s review rule refuses that merge, the owner approves the pull request on GitHub, from any browser, and you rerun with `--merge`. A fault in the workflow itself needs a new merged commit, so a new patch version.

The publisher talks to GitHub only through the REST API (`gh api` and `gh run`), so it also works where GitHub's GraphQL API is unavailable. `--merge` waits up to two minutes for GitHub to report the check runs of the PR's head commit, polls them every 15 seconds for up to three hours, stops at the first failed check, and submits the squash merge once every check passes or is skipped and `ci` passed. If the push run still needs to finish, resume with `--tag` once it succeeds. After pushing a tag, the publisher waits up to two minutes for GitHub to report it before creating the release. A failure after any push prints the exact command that resumes from that point.

Each run reports the tag it published and the current stable and canary tags on origin.

### Canary without unfinished work on main

Use this route for a small urgent change, such as a new model, while `main` holds work that is not ready to release. It releases the last canary plus that change.

1. Find the source revision of the last canary: the private commit in `PUBLISHED` on public `canary`. Branch `hotfix-<version>-<name>` from it and commit only the change with its tests and `changes/` fragment.
2. Run the CI export with that revision as the base, so staging can reuse the run: `node scripts/cloud-ci-export.ts <hotfix-commit> <last-canary-revision>`. Add `--hotfix` when the owner needs it urgently.
3. Bring the change to `main` in a pull request that contains the hotfix commit: merge the hotfix branch into a work branch from `main`, resolve moved files there, and run its own CI export. Merge that pull request with a merge commit, never a squash (`gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=merge`). The publisher only accepts commits reachable from `main`, and the next canary from `main` must descend from this one.
4. Stage and publish the hotfix commit as below. The live run follows the normal canary rule unless the owner skips it.

A new Claude model needs its ID in `src/agents/claude-catalog.ts` (with the Claude Code version that added it), its prices in `src/checks/cost-budget.ts` and, when setup should recommend it, `src/install/installer-questions.ts`.

### Stage a candidate and publish a canary

On the selected revision, run `npm run test:fast` and `npm run check` and compare the dashboard at desktop and phone widths on a read-only copy of real state.

1. Right after activating an authorized candidate, preview the export with `npm run publish-public -- <revision> --public <clone> --stage --dry-run`. Review it for private information, then rerun without `--dry-run` to push to public `next` and print the public commit. Add `--first-publication` if the base has no `PUBLISHED` history. Staging records the source revision and staging date in `PUBLISHED`. Staging the same revision again returns the existing commit.
2. Run the release smoke from the clean source revision. When the smoke and hosted CI pass, run `npm run publish-public -- <revision> --public <clone> --channel canary`. The publisher verifies the tree, CI and release notes, then requests the canary for that same public commit. Use `--wait` to watch a pending run and the release workflow. When no `ci.yml` run on the staged commit has passed yet, the publisher accepts the newest passed `ci.yml` push run whose commit holds the staged tree without the `PUBLISHED` marker, such as the cloud CI export of the same private commit (`node scripts/cloud-ci-export.ts <commit>` on the exact commit you stage). Same bytes and the same workflow files ran, so the canary need not wait for a second run on `next`. The export takes `.github/` and the publish exclusions from its private base, so the trees match only when the staged commit's own `.github/` and `.publish-exclude` equal the base's (export the private `main` commit you stage); otherwise wait for CI on `next`. Stable promotion and stable releases never reuse a run. The release notes end with a `CI:` line naming the reused run, and the release request records its id as `ciRun`. If the workflow fails, fix the cause and rerun the command, adding `--tag` once the tag is on origin.

A staged commit that contains `.github/workflows/canary-release.yml` (the Release request workflow) is published through a release request, so the publisher needs only branch push rights. It pushes `release-request/<tag>`: one commit on the staged commit that adds `RELEASE-REQUEST.json` with the tag, staged commit, title and scanned notes. GitHub runs the Release request workflow from that pushed commit, so the workflow works before it reaches public `main`. `scripts/canary-release.mjs` checks that the request adds only that file, names its parent, which must be on `next`, matches the `package.json` version and the branch name, and that a `ci.yml` push or dispatch run on the staged commit succeeded, or, when the request names `ciRun`, that this run is a passed `ci.yml` push run whose commit tree equals the staged tree without `PUBLISHED`. It then fast-forwards `canary` and pushes the annotated tag atomically, creates the prerelease with the repository's `GITHUB_TOKEN`, and deletes the request branch. Each step is skipped when already done, and every request is a new commit, so rerunning the publisher resumes it. The publisher refuses to replace a pending request for another staged commit. `--wait` prints the workflow run, fails as soon as it fails, and gives up after 30 minutes. The workflow and script run from the staged commit, so a fault in them needs a new staged commit. Pushes made with `GITHUB_TOKEN` start no other workflows, so `canary` gets no CI push run; the CI run on the staged commit, or the reused same-tree run named in the notes, is the release's evidence. A staged commit without the workflow is tagged and released directly by the publisher.

The first canary on a UTC day uses `v<version>-canary.<yyyymmdd>`. Further canaries use the next sequence automatically, starting at `.2`. A same-day sequence never sorts below an existing canary of the version, so a canary tagged on a later UTC day sets the date. A canary must be newer than the latest stable release: after a stable, bump the patch version and add its `CHANGELOG.md` section. Canary releases are excluded from Latest. Before staging and before tagging, the publisher checks the release sequence on the real tag list (`src/install/release-sequence.ts`): every install set up from a published tag on the same channel, or from a stable for a canary, must see the new tag as an upgrade. A tag that sorts at or below a published release on its path is refused. Releases before `v1.4.1-canary.20261212.2` recorded package.json's core at setup (#871), so their own update refuses a later canary of that core; the publisher prints which releases need the one-time `npx` update. The optional `--canary-sequence "<one-line reason>"` and `--urgent-canary "<one-line reason>"` flags add context to the release notes.

### Stable promotion

Select a staged revision from `next` or any published canary of the selected version. Run the complete suite and verify a recorded smoke delivery for the selected private commit. Without a Windows Runner, only the owner can authorize skipping the smoke with `--override-smoke "<one-line reason>"` on every stable publication command, as for a canary; the release notes show the reason. The publisher scans the release and checks hosted CI on the exact staged or canary commit. Follow the pull request flow to land on public `main` and publish `v<version>` as Latest. A CI run whose informational Windows legs failed (it carries the `windows-legs-failed-<run attempt>` artifact) is refused by every promotion command unless the owner passes `--override-legs "<one-line reason>"`. Include both headings in the version's `CHANGELOG.md` section.

If the stable tag already exists, run `npm version patch --no-git-tag-version` in the private checkout, update `CHANGELOG.md`, run `npm run changelog:fold`, and commit and stage the bumped revision.

### Release smoke and guard replay

Run the smoke before publishing from the root of a clean candidate checkout on Windows, with the checkout's dependencies installed and the agent CLIs selected by the profile installed and signed in.

1. If `.factory/temporal-tools/cli/temporal.exe` is missing, install the repository's Windows Temporal CLI from PowerShell.

   ```powershell
   npm run update -- temporal-cli
   ```

2. Choose two distinct free ports, one for Temporal RPC and one for the UI. Exclude `7233` and `8233`. If `7234` and `8234` are free, run this command in the foreground and leave its terminal open.

   ```powershell
   & .\.factory\temporal-tools\cli\temporal.exe server start-dev --ip 127.0.0.1 --port 7234 --ui-port 8234
   ```

3. Save a separate guarded smoke profile as JSON. This example uses Codex for all five roles and sets guarded worker permissions with `yolo` set to `false` and an empty network allowlist. Use `gpt-6.2-sol` with Codex or Copilot and `claude-haiku-5-5` with Claude for smoke and live acceptance. Set reasoning effort to `low` for every role and descendant. When a test model changes, update `src/install/test-model.ts`, the documents that name it, including this example, and your saved smoke profile before the next smoke. The smoke names any role whose model or effort differs and the profile file to fix.

   ```json
   {
     "version": 1,
     "roles": {
       "orchestrator": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
       "developer": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
       "verifier": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
       "triage": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" }
     },
     "permissions": { "yolo": false, "network": [] }
   }
   ```

   Once Temporal is ready, open a second PowerShell terminal at the candidate checkout root. Replace the profile placeholder with the absolute path to the saved JSON and use the RPC port from `--port` in `HERDR_TEMPORAL_ADDRESS`.

   ```powershell
   $env:CRUCIBLE_CONFIG = '<absolute path to the smoke profile>'
   $env:HERDR_TEMPORAL_ADDRESS = '127.0.0.1:7234'
   node scripts/release-smoke.mjs
   ```

4. After the smoke exits, whether it succeeds or fails, return to the Temporal terminal and press Ctrl+C to stop that instance.

The smoke submits one small local goal on a throwaway repository and checks the Runner's delivery receipt, exact target commit and native hook evidence. It budgets five minutes for the goal and retains diagnostics in Temp. The selected state records the commit, agent settings, duration and result in `release-smoke.jsonl`. Use the same `CRUCIBLE_STATE` for the smoke and publisher if you select a custom state.

Activation prints whether the selected commit has a recorded delivery. Staging on `next` can happen while smoke is pending. Canary publication and stable promotion require the record. For canaries and stable releases, an owner-authorized `--override-smoke "<one-line reason>"` is recorded in the ledger and included in release notes. Public CI still applies.

Run `node scripts/extract-guard-commands.mjs <run-artifacts> <private-corpus.json>` to merge supported Git shell shapes from retained hook records. Store the corpus outside all Git checkouts. The extractor preserves supported tools, policy modes, quoting, flags and command chains and replaces operands with fixture literals. Set `CRUCIBLE_GUARD_CORPUS` to its path when running `node test/run-tests.ts test/mvp-hook-cli.test.ts`; public CI replays the generic seed corpus.

Ship new read restrictions in observe mode for a full canary cycle. Review the Doctor counts and replay the retained corpus before using `CRUCIBLE_READ_GUARD=enforce` in the worker environment.

Use `--hotfix install|data-loss|security` for an authorized stable patch that fixes an installation or upgrade failure, possible data loss or a security defect. Keep the changelog and required checks for hotfixes.
