# Configuration and command reference

[Back to README](../README.md#configuration)

## Project checks

Put `crucible.json` at the repository root. Discovery prefers it over `herdr-factory.json` and `.factory/project.json`, in that order. Commands that accept a project file can also take its explicit path. The [configuration table](../README.md#configuration) covers both files.

| Check field | Value and effect |
| --- | --- |
| `name` | Display name. It identifies an exclusive check within the repository. |
| `kind` | `"test"` (default) runs a command. `"affected"` selects commands from changed paths. |
| `executable` and `args` | Program and string argument array for an ordinary check. |
| `tier` | `"fast"` (default) runs at candidate verification. `"full"` runs at integration. |
| `exclusive` | Set `true` when checks need a shared port, database or device. Runs of the same named project check take turns. Configured full-tier checks and agent evidence commands for them already share this queue. |
| `timeoutMs` | Overrides `timeouts.check` in milliseconds. `0` disables the deadline. |
| `runOnContribution` | Set `false` to defer the check from internal contributions to the owning delivery. |
| `runOnIntegration` | Set `true` to require fresh integration execution when the check would otherwise be eligible for reuse. |
| `verificationClass` | `"short"` assigns an ordinary command to the Windows short-check slot. |
| `crossBaseInputs` | `{"exclude":["exact/repo-relative/path"]}` declares inputs for receipt reuse across a change of base. |

`checks` must be nonempty outside bootstrap. Declare coverage, mutation or other measurements as commands if the project requires them. The old `quality` block is rejected.

| Repository marker | Inferred checks if no project settings supply them |
| --- | --- |
| npm project with a `test` script | Available `check`, `typecheck` and `build` scripts, then `test:delivery` if declared, otherwise `test`. |
| `Cargo.toml` | `cargo test`. |
| `go.mod` | `go test ./...`. |
| SDK-style C# test project | `dotnet test`. |
| Python project with discoverable tests | pytest or unittest. Uses a recognized `.venv` or `venv` interpreter when available. |
| Makefile with a `test` target | `make test`. |

Declare commands explicitly for ambiguous projects and Node projects using a different package manager. Explicit project checks take precedence. The runtime can refresh automatically inferred npm checks when the manifest changes. See the [Python example](../examples/project.python.json) and [C# example](../examples/project.csharp.json).

## Global CLI backend selection

Use `%LOCALAPPDATA%\crucible\config.json` to set a default and per-role overrides. The CLI names are `copilot`, `codex` and `claude`. Install and sign in to each selected CLI. Use model and reasoning values supported by that CLI and account. Without backend settings Crucible uses its built-in Copilot default.

```json
{
  "version": 1,
  "default": { "cli": "codex", "model": "gpt-6-luna", "reasoning": "low" },
  "roles": {
    "rulingReview": { "cli": "claude", "model": "claude-haiku-5-5", "reasoning": "low" }
  }
}
```

| Role | Binding |
| --- | --- |
| `orchestrator` | Intake and planning. |
| `developer` | Owns implementation and repair. |
| `verifier` | Independently reviews the candidate. |
| `triage` | Triage turn for an eligible stopped ticket. Falls back to `orchestrator`. |
| `rulingReview` | Reviews a proposed ruling. Falls back to `verifier`. Autonomous ruling approval requires a different model family from the triage turn. |

### Per-project backend

Use `backend.default` and `backend.roles` in `crucible.json`. For the main roles, the order is project role, project default, global role, global default. The most specific applicable setting wins per field. Model and reasoning values carry over only from settings for the selected CLI. Supply its model and effort when changing CLI. Decision-role overrides use the project setting, then the global setting, then compatible values from the fallback role.

Run `crucible config` in the target repository to see the effective bindings and their sources. Reopen the Orchestrator after changing bindings. Cross-provider continuation can reuse retained assignment source and evidence. Native session history stays with the original provider.

### Worker permissions

Both files accept `permissions`. Project fields override global fields individually. `--yolo` and `--no-yolo` override `yolo` for a launch. Recovery retains the policy for a pending turn.

| Field | Default | Effect |
| --- | --- | --- |
| `yolo` | `true` | Unrestricted mode. Set `false` for Codex's native sandbox and prompts. Copilot and Claude workers use their unattended modes. |
| `network` | empty list | Hostnames allowed by the sandboxed Codex worker policy. |
| `approvalWaitMinutes` | `30` | Time a supported approval can wait for the owner before it is declined. |

Supported approval requests offer **Approve** and **Decline** in the dashboard. Other requests may need the worker terminal. Approvals are bound to the recorded invocation. Codex verifies its invocation guard at startup. A missing or changed guard can leave work waiting for prerequisite recovery.

### New repositories and bootstrap

Run `crucible init` at a target repository root or pass a new directory. It creates Git on `main` if needed and uses the current branch in an existing repository. It writes `crucible.json` and adds starter `AGENTS.md` if absent. It commits the setup files using your Git identity. It refuses a subdirectory of another repository and Crucible's own source.

Use one `--check "<name>=<command line>"` per explicit check. Without those flags, `init` infers checks when possible. An empty repository or one with only placeholder files can start with `"bootstrap": true` and `"checks": []`. The first delivery must commit the real checks and remove `bootstrap`. Delivery verifies against that committed policy.

`--force` rewrites existing setup and converts `herdr-factory.json` to `crucible.json`. `--github` requests creation and a push through `gh`. It defaults to private and accepts an optional owner and repository name. Without it, initialization is local.

## Repair rounds, re-checks and the findings ledger

`review.firstPassVerifiers` accepts 1 to 3 passes and defaults to 1. First-review passes use the same candidate and combine their findings. `maxRepairRounds` defaults to 5. The budget charges a Verifier rejection or a source change made in response to a failed check. Merge failures have a separate bound. A material amendment renews the allowance. The dashboard keeps lifetime counts by cause.

The Developer receives actionable findings and check failure evidence. Crucible retains findings and decisions with the ticket. The ledger gives findings stable IDs and tracks repeats and resolved findings across runs of the ticket. A Developer rebuttal can get a fresh assessment of the same candidate. Matching evidence can carry forward when the runtime verifies that it still applies.

For eligible holds, the Orchestrator can request a re-check, propose a conservative ruling, split the ticket or ask the owner. A proposed ruling goes through independent review. With automatic application enabled, `autonomy: "conservative"` allows validated conservative decisions and `autonomy: "ask"` asks the owner about proposed decisions. When the dashboard offers **Override**, it revokes the recorded decision and asks how to continue.

Set the boolean `triage.autoApply` in the global `config.json` or override it in the project `crucible.json`. It defaults to `false` because independent reviews found that a proposal could clear despite changing a requirement. [Issue 593](https://github.com/VAR00000/crucible/issues/593)

A check that ran and failed after a passed review can run once more on the same candidate and base before it goes back to the Developer. Repeated failure on unchanged source can leave the ticket held for **Re-check**. Fix the prerequisite and choose that action to rerun the necessary checks on the retained candidate. **Run again** asks the Orchestrator to start a new run of a stopped ticket. Availability depends on ticket state.

`holds.ownerTimeoutHours` defaults to 168 hours (seven days) and can be set in the global `config.json` or overridden in the project `crucible.json`. When the owner hold expires, the outcome ends Blocked with its blocker and dependent reasons preserved, and Crucible comments on the tracker ticket with instructions for starting another attempt.

## Tickets and intake route

| Project setting | Effect |
| --- | --- |
| `tracker: {"type":"github","repo":"acme/widgets"}` | Use GitHub issues via `gh`. `repo` can be inferred from GitHub `origin`. |
| `tracker: {"type":"azure-devops","organization":"https://dev.azure.com/acme","project":"Shop"}` | Use work items through `az boards`. Requires the Azure DevOps CLI extension and Azure sign-in. `workItemType` defaults to `Issue` and `closedState` to `Done`. `areaPath` is optional. |
| `tracker: {"type":"none"}` | Keep ticket bindings local. If omitted, Crucible tries to infer GitHub or Azure DevOps from `origin`. |
| `intake.workflow` | `suggest` (default) proposes one route when applicable. `skip` goes straight to scope. `auto` applies a route without asking which one to use. |
| `architecture.rules` | Repository-relative path to project house rules. Defaults to `.factory/architecture.md`. The global `%LOCALAPPDATA%\crucible\architecture.md` is also read when present. |

File intake can read GitHub issue URLs through `gh`. The plan can bind an outcome to an existing issue or create a ticket through the configured tracker. Tracker failures are reported with the binding. Local delivery can continue.

On delivery, Crucible comments and tries to close the bound issue or work item. It ticks verified checkboxes when a GitHub issue's acceptance list matches the recorded plan in order. Changed or dropped criteria stay unchecked and the delivery comment gives the reason. If the checklist cannot be matched, the comment lists the acceptance results. Blocked and Cancelled outcomes are commented and left open. See [intake methods](SKILL-WORKFLOW.md#intake-one-suggested-route-then-a-ticket).

## Commands

Run `crucible --help` for the complete syntax. The source entry point is available through `npm run factory --` followed by a command. Run `crucible` with no arguments in the target repository for interactive chat.

| Command | Details |
| --- | --- |
| `chat` and `init` | `--yolo` or `--no-yolo` applies to the launch. `init` also writes an explicit permission setting to the project file. |
| `intake` | Give it a project file and a text file. Supply the returned intake ID to reply while the conversation is unassigned. `--json` writes the reply document to stdout. |
| `delegate` | Give it the ready intake ID and its reviewed planning revision. |
| `submit` | Give it a JSON brief with an `outcome` string and an `acceptance` array of observable criteria. Temporal submission rejects legacy job dependencies. |
| `send` | Sends a message file to a Codex foreground using its intake and session IDs and a stable request UUID. |
| `status` | Read the active release and the list of goals. |
| `status --intake <intake-id> [outcome]` | Inspect a retained goal or one outcome. |
| `version [--json]` or `--version [--json]` | Print the active version, channel, commit and activation time. |
| `update [<version>] [--channel canary\|stable] [--check] [--json]` | Check or install the latest published release for the installation's channel, or select a specific version. |
| `whatsnew [--since <version>] [--json]` | Read release notes and post-update actions. |
| `doctor [--fix] [--json]` | Report installation health, dashboard autostart, release channel, update availability and checkable release actions. `--fix` makes repairs. |
| `discard <intake-id>` | Close an unanswered plan or a settled conversation before delivery starts. |
| `dismiss <intake-id>` | Remove finished work from Needs you while retaining its history. |
| `run --intake <intake-id>` | Restore the worker for the retained admission or issued planning turn. |
| `pause` or `resume` with `--intake <intake-id> <control-revision> <request-id> [outcome]` | Control the whole goal or the named outcome. Use the current control revision and a stable request ID. |
| `cancel --intake <intake-id> [outcome]` | Withdraw a goal or named outcome. |
| `recheck --intake <intake-id> [<outcome>]` | Re-check the current hold. Supply the outcome for a ticket hold. Omit it for a standalone final review hold. |
| `amend --intake <intake-id> <control-revision> <request-id> <message.txt> [outcome]` | Apply revised instructions at the current control revision. |
| `conversation [intake-id]` and `config [project.json]` | Read retained conversations or effective configuration. |
| `dashboard`, `open <intake-id>`, and `project archive\|unarchive <project-id>` | Open the dashboard, open worker views in Herdr, or hide and restore idle projects. |
| `dashboard --ensure [--json]` | Start a missing dashboard when its Temporal namespace is reachable. Print the loopback address when ready. |
| `cleanup [project.json]` and `release [project.json]` | Reclaim eligible worktrees or release a repository's state binding. |
| `promote-lesson [project.json] <line-or-text>` | Promote a recorded lesson from the project's `.factory/lessons.md` into global architecture rules. |
| `setup`, `uninstall` | Set up or remove an installation, its command links and its dashboard autostart tasks. Follow the [installation runbook](INSTALL.md). |

`status`, `version`, `whatsnew`, `update --check`, `config`, `conversation`, `doctor` without `--fix`, and the watcher commands leave the worker, dashboard and Temporal lifecycle alone. The watcher commands use their own durable queue. [Installation runbook](INSTALL.md)

A ticket that has exhausted its repair allowance waits in its goal. Its dependents stay queued. Use Re-check when review passed and the required checks failed, or use `amend` to apply an owner ruling and run another round. Use `cancel --intake <intake-id>` to withdraw the goal.

### Final review

The Factory supplies the final Verifier with the candidate, each outcome's evidence and local captures of bound tracker tickets. On Windows, the final review resolves Git and the GitHub CLI to absolute paths outside the working directory and project checkouts.

A goal with a required final review is Delivered only when the verdict passes. Missing evidence can leave the review waiting in Needs you with a reason and a condition for retrying. When that condition is met, choose Re-check to capture fresh evidence and rerun the review. The dashboard shows an unavailable review separately from a rejection with findings. Worker protocol 104 supports this flow.

If the Orchestrator left planning questions open when delivery began, answer with `crucible intake <project.json> <answers.txt> <intake-id>` or from Needs you. The reply names a linked intake that carries the planning conversation and handles the remaining scope. Use its ID for subsequent replies.

Closing a terminal leaves durable work in its existing state. Confirm a pause before touching an owned worktree. `release` frees a repository for another state. It refuses if unfinished work or another owner's binding prevents release.

### Dashboard autostart

On Windows, setup asks once whether to register autostart and defaults to yes for a fresh installation. Set `Q15: false` in a setup answers file to opt out. `setup --dry-run` previews that choice. `doctor --fix` registers a missing task on an existing installation unless setup opted out. For installs without a profile, doctor verifies both command links and the selected checkout, configuration and state before recording the task.

Windows Task Scheduler uses a task named `Crucible Dashboard-<user SID>-<state hash>`. Its action runs the installed `scripts/crucible.mjs` with absolute Node and script paths and passes `dashboard --ensure --state "<directory>"`. The task runs at logon, at system start when Windows permits boot and batch logon for the account, and every five minutes. If registration requires additional rights, the fallback runs at logon and every five minutes while the account is signed in.

`dashboard --ensure` prints the loopback URL after starting or finding a serving dashboard. It waits for the selected Temporal namespace, including when a bundled Compose deployment is still coming up. It leaves a serving dashboard, its worker and its watcher detector in place. `--json` prints one object with `state` and `status` of `started`, `running`, `waiting` or `error`. The first two supply `url`. Waiting supplies `reason` and `message`. Errors supply `message` and exit 1.

The dashboard supervises its state worker after a reboot just as it does after a crash. If recovery needs attention, use the displayed intake command after resolving the reported problem. `crucible run --intake <id> --state "<directory>"` starts the worker for the retained run.

`doctor` reports **Dashboard** and **Dashboard autostart**. `--json` reports `dashboard.status` as `serving` or `offline`, and `autostart.status` as `correct`, `missing`, `mismatch` or `unavailable`. A correct task reports whether it has a boot trigger. The installation profile records the task and its action. Update refreshes its target and uninstall removes the task.

### Dashboard sign-in

`crucible dashboard` starts the dashboard if needed and opens a sign-in link. A link works once within five minutes. The browser session lasts 30 days from last use. Direct loopback access is read-only until signed in. `crucible dashboard --revoke` ends link-based browser sessions for the selected state.

For a phone on your tailnet, start Tailscale Serve on the host. Use the dashboard's actual port if it differs from the default.

```powershell
tailscale serve --bg 8240
```

Put the HTTPS origin Tailscale shows and your Tailscale login in the global config. Merge these keys into the existing file if it already has backend settings.

```json
{
  "version": 1,
  "dashboard": {
    "origins": ["https://desk.example.com"],
    "tailscaleUsers": ["owner@example.com"]
  }
}
```

Open the origin from a device signed in with that login. The dashboard trusts the identity header from a loopback proxy on a configured origin. Local processes can supply this header, so this setup trusts the host. Without an allowed login, pass the configured origin to `crucible dashboard --origin` and open the printed link. The allow-list controls Tailscale identity access separately from browser sessions.

### Watching runs

The supervised dashboard records watcher events from its regular goal-state refresh. Subscriptions, unread events, and acknowledgements persist in `watcher/queue.sqlite` across dashboard restarts and activations. Consumed events are kept for up to seven days within the latest 256 events. Open holds and events still needed by a registration are retained. The audit log rotates at 256 KiB and keeps one previous file, `watcher.log.1`.

```text
crucible watch register --name <name> [--project <id>] [--goal <id>] [--events <a,b>]
crucible watch list
crucible watch unregister --name <name>
crucible watch wait --name <name> [--timeout <seconds>] [--no-detector-check]
crucible watch ack --name <name> <event-id-or-hold>
crucible watch list --name <name> --progress
```

Use the same `--state <directory>` as the dashboard for a custom state. A new registration receives the matching holds open in the latest confirmed snapshot, then follows new events. Project and goal filters match those IDs. Global warnings and idle events go to unscoped registrations. Acknowledging a hold skips its pending wake for that name. If multiple holds share an ID, use the event ID. The owner still answers the request through the normal dashboard or CLI action.

Every event has `id`, `time` (when the watcher detected it, in UTC), `kind`, `project`, `goal`, `ticket`, and a one-line `reason`. The project and goal fields contain IDs and the ticket field contains a label such as `#17`. An inapplicable field is `null`. Reasons use fixed wording.

| Kind | When it is queued |
| --- | --- |
| `needs-owner` | A new hold, planning question, or permission request appears in Needs you. |
| `banner` | A new dashboard warning appears, including worker, Temporal, and refresh failures. |
| `goal-ended` | The dashboard observes a terminal result, supplied in `state`. When the dashboard can no longer read the history of a previously active goal, its state is `unknown`. |
| `idle` | The dashboard confirms that no active goals remain after observing active work. |
| `progress` | A ticket is delivered. Opt in with `--events`, then drain progress as JSON lines with `watch list --name <name> --progress`. Progress never wakes a registration. |

Each registration has one wake method. The default event selection includes all four waking kinds. Use `--wake wait`, `--wake command`, or `--wake webhook` to name the method explicitly when registering.

- **Wait.** Run `crucible watch wait --name my-agent` as a background command. An unknown name registers with defaults. A queued event returns immediately as one JSON line. A failed write leaves that event available with the same ID. With an empty queue, a detector heartbeat older than 15 seconds or absent produces one stderr line and exit code 3. Use `--no-detector-check` to wait without a heartbeat. The optional timeout exits successfully with empty stdout when no event arrives.
- **Command.** Add `--command "<cmd>"` to `register` for a shell line. To launch a native executable directly, put `--command <executable> -- <arg> [args...]` last. The hook runs in the registration's working directory, receives one JSON line on stdin, and has 15 seconds to exit successfully. By default, `watcher.log` records exit code, duration, and byte counts. Add `--log-output` before any executable arguments to include a redacted first line of up to 160 characters per stream.
- **Webhook.** Add `--webhook <url> --secret-file <path>` to `register`. Crucible sends an HTTP POST with the event as the JSON body and `X-Crucible-Signature: sha256=<hex>`, an HMAC-SHA256 of the exact request body using the secret file's bytes. A 2xx response completes delivery.

Failed hooks retry every minute with the same event ID. The fifth failure is recorded as undeliverable and the registration advances. A crash between a receiver acting and the cursor advancing can repeat delivery.

Hooks run with the owner's permissions. On Windows, Crucible resolves junctions and symlinks in the selected state path. It creates `watcher/` with inheritance disabled and Full Control for the current Windows user, SYSTEM, and Administrators. The queue and its SQLite sidecar files inherit from `watcher/`. When you register a hook in an older directory that still inherits permissions, Crucible asks for confirmation (`--yes` approves) before building a new protected directory and queue that keep wait registrations, unread events, and acknowledgements. Crucible removes command and webhook registrations, reports their names so you can register them again, and reports the old directory if it had to leave it renamed aside.

The current user, SYSTEM, Administrators, and TrustedInstaller are trusted owners and grant recipients. The state directory and its ancestors can grant ordinary Modify access to other accounts. Crucible refuses grants that control a child path or the directory's permissions (`DELETE_CHILD`, `WRITE_DAC`, `WRITE_OWNER`, or `GENERIC_ALL`) and any write grant to other accounts on `watcher/` or its files.

A refused registration reports the affected path and the owner or grant that failed the check. The dashboard warns about disabled hooks while a hook is registered. Wait registrations still work.

### Temporal setup

The default worker startup manages [the Compose deployment](../deploy/temporal/compose.yaml). PostgreSQL stores Temporal history. One-shot services apply the schema and create the `default` namespace. The project name remains `herdr-factory-temporal` and task queues keep their `herdr-factory` prefix. The loopback defaults are `127.0.0.1:7233` for Temporal and `http://127.0.0.1:8233` for its UI.

For a manual start, export `HERDR_TEMPORAL_DB_PASSWORD` in your launch environment. Choose a password for a fresh deployment or reuse its existing credential. Crucible-managed deployments default to the credential in `%LOCALAPPDATA%\crucible\temporal\postgres-password`. From the Crucible checkout with Docker running:

```powershell
docker compose -f deploy/temporal/compose.yaml up -d --wait
```

Keep the same credential in the launch environment when using it for a manually started deployment. For an externally managed server, set `HERDR_TEMPORAL_ADDRESS` and, if needed, `HERDR_TEMPORAL_NAMESPACE`. `HERDR_TEMPORAL_UI` sets the dashboard's Temporal link base.

Manually resetting a goal workflow in Temporal is unsupported because slot grants are not re-acquired on replay. Cancel the goal and start a new one instead.

### Release channels

Stable uses published `v<major>.<minor>.<patch>` releases from public `main`. Canary follows prereleases tagged `v<next>-canary.<yyyymmdd>` from public `canary`. Setup selects stable without an extra question. `update --channel canary|stable` records the selected channel after activation. For specific releases, pass the version with or without the `v` prefix. A prerelease tag requires the canary channel.

`update --check` prints the installed and target versions or says the installation is current. The JSON plan includes `status`, `currentVersion`, `currentChannel`, `version`, `channel` and `tag`. An actual update prints the version transition before fetching and reports the activation, backups and release notes. The JSON result includes `backups` and `whatsNew`. [Update procedure](INSTALL.md#update)

Automatic checks are shared by doctor and the dashboard. They make at most one unauthenticated GitHub Releases request per installation per UTC day. The request names the public repository and sends no application, account, project or state data. Set `"checkForUpdates": false` in `.factory/installation.json` to switch them off. An explicit `update --check` looks up the release on demand.

`whatsnew` uses the last activation's previous version, or the installed version's section on a fresh install or after returning to an older release. `--since` selects an exclusive lower bound. JSON provides `version`, `since` and `sections`, each with `changes` and `actions`. Actions and their `doctor --json` rows share a `check` key. The dashboard keeps **What's new** available until the owner dismisses that activation's notes. [Changelog](../CHANGELOG.md)

### Activation and migration

`npm run activate -- main` activates the checked-out release from a clean Windows installation on `main`. A locally available fast-forward commit or branch can also advance `main`. Drain goals and close Orchestrators first. Use `--state <directory>` for each custom state the script needs to inspect, even when its processes are closed. `--force` leaves busy workers and open Orchestrators running. A release with an older worker protocol requires drained goals and resolved starts, including with `--force`, because versions share the state task queue. Orchestrator sessions keep their loaded code until reopened. On a failed activation the script attempts to restore the previous release and installation directories.

Activation restarts the idle workers and dashboards it stopped and starts the default dashboard. Rollback restores the previous checkout, dependencies and build, then attempts to restart the stopped workers and dashboards. If a restart fails, use the printed recovery command. Use [`crucible update`](INSTALL.md#update) for backups and restart handling when the previous release runs the activator.

Direct activation from an older release stops idle workers and restarts the default dashboard. For a custom state, its recorded task checks every five minutes, or run `crucible dashboard --ensure --state <directory>`. A failed build on the oldest predecessor can leave idle workers stopped. Use `crucible run --intake <intake-id>` to restore a worker for a retained intake.

The installation state records releases in `releases.json` after activation, with a UTC date identifier such as `2026.12.01` or `2026.12.01.2`, the full commit, activation time, previous identifier and recent changes. Published updates also record the installed version and channel.

Channel switches use the same clean-checkout, idle-state and backup checks as other updates. Each activation records schema fingerprints for the Factory database and watcher queue in each known state. Update backs up both databases wherever they exist and records the release they came from. A downgrade checks the fingerprints recorded for the target release. For a stable release without fingerprints, update requires its upgrade backup. Matching schemas keep the current databases. Restoring the backup after a schema change requires confirmation and discards database work done since the upgrade.

An interactive start can move the old state home when it is idle. The migration leaves a junction to preserve paths. `npm run migrate-state` performs the migration on demand. `npm run link-cli` replaces the old same-checkout link and verifies the current command and its deprecated alias. Keep the junction. See [cleanup](CLEANUP.md).

| Maintenance command | What it updates |
| --- | --- |
| `npm run update` | npm dependencies, Temporal images and services, Codebase Memory and the Temporal CLI for local tests. |
| `npm run update -- temporal-cli` | Only the Temporal CLI fixture under `.factory/temporal-tools/cli`. |
| `npm run update:skills` | Refresh the pinned upstream skills in a development checkout. Review the changes alongside the pinned role adaptations. |

## Local verification

The captured project contract sets the required delivery checks. The Developer supplies focused author evidence and commits a candidate. A Verifier assesses the candidate against acceptance and project rules. The runtime alone executes required delivery checks and retains the results and revision bindings.

| Stage | Runtime requirement |
| --- | --- |
| Candidate | Runs fast checks, which can overlap independent source review. |
| Integration | Reconciles the current target and verifies the resulting candidate. Runs full checks and any fast checks that need fresh execution. Matching fast-check receipts can be reused. |
| Delivery | Records the observed update to the local target. Tracked edits or file collisions in a checked-out target can block it. |

`cleanChecks` defaults to true. Required checks run in a detached checkout. Set it to false when they must use the Developer's checkout. Missing tools or failed commands leave unresolved evidence for repair or a hold. A repaired candidate or changed environment can require another run.

`timeouts` accepts `developer`, `verifier` and `check` in milliseconds. Roles default to no deadline and checks to one hour. Use `0` to remove a deadline. `checkBudget.fastSeconds` and `checkBudget.fullSeconds` default to 120 and 600. These budgets produce warnings. The dashboard can also show that a check failed and then passed on the same candidate and base.

`concurrency` is an optional positive model capacity. Interactive Orchestrator startup needs capacity for at least two. `parallelism` defaults to `"auto"` and sizes admissions from machine capacity. An object with positive `maxParallelTickets`, `maxAgentsPerTicket` or `maxLocalJobs` overrides the corresponding bounds. The scheduler can hold new starts under sustained pressure.

### Windows verification admission

Windows has one short slot and a pool of long slots. `HERDR_FACTORY_VERIFICATION_SLOTS` overrides the number of long slots with a value from 1 to 16. Set `verificationClass: "short"` for predictably short commands. For inferred npm checks, list the script names under `herdrFactoryShortChecks` in `package.json`. Queue time is recorded separately from command time.

Fast ordinary checks can declare exact repository-relative paths under `crossBaseInputs.exclude`. This declares that the command depends on neither those files nor Git revision metadata. An empty list requires equivalent trees. Reuse across a moved base still requires matching policy, command, tracked inputs and qualified environment evidence. For inferred npm checks, `herdrFactoryCrossBaseInputs` supplies the declaration by script name.

### Project-owned affected checks

Git-aware commands receive `HERDR_CHECK_BASE` and `HERDR_CHECK_CANDIDATE`. A declarative `affected` check selects `components` by their `paths` and runs each selected `executable` with its `args`. Directory paths end in `/`. File paths are exact. A rename selects both paths, a deletion its old path, and `sharedPaths` select every component. Unmapped changes run the optional `default` commands in addition to matched components. Without `default`, every component runs. Keep always-required checks as separate entries.

#### Python example

This configuration assumes the named modules and tests exist and `python.exe` is on PATH.

<!-- affected-python-project -->
```json
{
  "id": "catalog-and-billing",
  "repo": ".",
  "target": "main",
  "checks": [
    {"name": "Shared contract", "kind": "test", "executable": "python.exe", "args": ["-B", "-m", "unittest", "-v", "tests.test_contract"]},
    {
      "name": "Affected component tests",
      "kind": "affected",
      "sharedPaths": ["shared.py", "crucible.json", "tests/__init__.py", "tests/test_contract.py"],
      "components": [
        {"paths": ["billing/", "tests/test_billing.py"], "executable": "python.exe", "args": ["tests/test_billing.py"]},
        {"paths": ["catalog/", "tests/test_catalog.py"], "executable": "python.exe", "args": ["tests/test_catalog.py"]}
      ]
    }
  ]
}
```

For npm test commands, `herdrFactoryCheckInputs` in `package.json` can bind tool files by `testPathPrefix` and workspace-relative `path`, with an optional `environment` variable for an override. `delivery: true` selects an entry for `test:delivery`. `required: true` makes a selected missing file a prerequisite. Input fingerprints help determine when a check must run again.

### Runner check activity

Open a ticket to see its pipeline, check position and review evidence. Check output and results are retained with their invocation. Check times are grouped by tier where available. See [cleanup and retained work](CLEANUP.md) before removing local artifacts.
