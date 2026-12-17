# Configuration and command reference

[Back to README](../README.md#configuration)

## Project checks

Put `crucible.json` at the repository root. Discovery prefers it over `herdr-factory.json` and `.factory/project.json`, in that order. Commands that accept a project file can also take its explicit path. The [configuration table](../README.md#configuration) covers both files.

| Check field | Value and effect |
| --- | --- |
| `name` | Display name. It identifies an exclusive check within the repository. |
| `kind` | `"test"` (default) runs a command. `"affected"` selects commands from changed paths. `"ci"` requires a [remote pipeline result](#remote-ci-checks). |
| `executable` and `args` | Program and string argument array for an ordinary check. |
| `tier` | `"fast"` (default) runs at candidate verification. `"full"` runs at integration. |
| `exclusive` | Set `true` when checks need a shared port, database or device. Runs of the same named project check take turns. Configured full-tier checks and agent evidence commands for them already share this queue. |
| `timeoutMs` | Overrides `timeouts.check` in milliseconds. `0` disables the deadline. |
| `runOnContribution` | Set `false` to defer the check from internal contributions to the owning delivery. |
| `runOnIntegration` | Set `true` to require fresh integration execution when the check would otherwise be eligible for reuse. |
| `verificationClass` | `"short"` assigns an ordinary command to the Windows short-check slot. |
| `crossBaseInputs` | `{"exclude":["exact/repo-relative/path"]}` declares inputs for receipt reuse across a change of base. |

An empty or omitted `checks` array starts a goal with a setup ticket. Configure a linter as an ordinary check, and coverage with the top-level `coverage` object below.

Set the optional top-level `mutation` object with `executable`, `args`, and optionally `timeoutMs` and `maxSurvivors` (default 0). The command receives the committed repository-relative changed paths as a JSON array in `HERDR_MUTATION_FILES`, including both paths for a rename. During `crucible setup status --verify-checks` it receives `HERDR_MUTATION_FILES=[]`, because no candidate exists: the check is verified with no changed files, and the result's `note` and the status text say so. That run is not a full mutation run. Its stdout is validated as in a delivery, so a report that is not one JSON array of strings, is over 64 KiB or has more survivors than `maxSurvivors` fails verification. An `affected` check verified there receives `HERDR_CHECK_BASE` and `HERDR_CHECK_CANDIDATE` set to the checked-out commit, so it selects nothing. Exit zero and write one JSON array of surviving mutant descriptions to stdout (up to 64 KiB). Write other diagnostics to stderr. Crucible rejects malformed reports, failed commands and counts above the threshold. The ticket shows `mutation: not configured` when the check is absent.

Set the optional top-level `coverage` object to run a coverage command as a check named `coverage`:

| Coverage field | Value and effect |
| --- | --- |
| `executable` and `args` | The command that runs the tests and writes the report. |
| `report` | Repository-relative report path, ignored in Git: LCOV (`lcov.info`), Cobertura XML (including coverlet's `branch="True"`; the flag is read in any case, attributes in single or double quotes and any order, and a UTF-8 byte order mark is ignored) or a Go cover profile, detected from the content. A `*` or `**` segment matches directories; the newest match wins. A report older than the run fails the check. |
| `minLines`, `minBranches` | Optional minimum total percentages. A report without branch data fails a `minBranches`. A Cobertura report whose summary declares `branches-valid` above zero but whose lines yield no branches fails with that mismatch named, not as missing branch data. Go reports statements, counted as lines. |
| `baseline` | Optional repository-relative JSON file such as `{"lines": 81.2, "branches": 70.4}`. During delivery Crucible reads it from the target branch, so a candidate cannot lower it, and fails a total more than 0.5 points below it. Raise it in a deliberate commit. Without the file on the target branch the check passes and the `note` in `coverage.json` says what to commit. |
| `timeoutMs` | Overrides `timeouts.check`. |

The check fails when the command fails, the report is missing or unreadable, or a minimum or the baseline is not met. Crucible writes `coverage.json` beside the check's logs with the totals and the coverage of the candidate's changed files, and the Verifier reads it as evidence. The ticket shows `coverage: not configured` when the check is absent. `crucible setup coverage --report <path> [--min-lines <percent>] [--min-branches <percent>] [--baseline <file>] -- <command> [args...]` saves the object.

Setup offers lint and coverage for the detected stack in `crucible init` messages, `init --json`, and `crucible setup status` under `checks.suggestions`. They are suggestions only. Nothing is added to a project without the owner's yes. A suggestion marked `installed: false` names a tool the repository does not declare yet. Its `install` text says what a ticket must add before the check can run.

| Stack | Lint | Coverage |
| --- | --- | --- |
| npm | `npm run lint`, else Biome or ESLint when configured, else Biome (to install) | c8 or nyc around the test script, an existing `coverage` script writing `coverage/lcov.info`, else c8 (to install) |
| Python | Ruff or flake8 when configured, else Ruff (to install) | pytest-cov writing `coverage.xml` (to install when absent) |
| .NET | `dotnet format --verify-no-changes` for the single solution or project | coverlet.collector for the single test project (to install when absent) |
| Go | `go vet ./...` | `go test -coverprofile=coverage.out ./...` |
| Rust | `cargo clippy --all-targets -- -D warnings` | none |

Checks do not install dependencies automatically. With `cleanChecks` enabled, declare installation in `checks` or use a command that prepares its own environment each time it runs. `crucible init` and `crucible config` warn when they see a Node or Python project with no recognizable install step. Both accept `--json` and report this under `warnings`.

| Repository marker | Inferred checks if no project settings supply them |
| --- | --- |
| npm project with a `test` script | Available `check`, `typecheck` and `build` scripts, then `test:delivery` if declared, otherwise `test`. |
| `Cargo.toml` | `cargo test`. |
| `go.mod` | `go test ./...`. |
| SDK-style C# test project | `dotnet test`. |
| Python project with discoverable tests | pytest or unittest. Uses a recognized `.venv` or `venv` interpreter when available. |
| Makefile with a `test` target | `make test`. |

Declare commands explicitly for ambiguous projects and Node projects using a different package manager. Explicit project checks take precedence. The runtime can refresh automatically inferred npm checks when the manifest changes. See the [Node example](../examples/project.node.json), [Python example](../examples/project.python.json) and [C# example](../examples/project.csharp.json), which also configure lint and coverage.

### Project contracts

`crucible contract check [project] [--json]` reads `.factory/contract.yaml`. Run it from the repository, or supply a registered project ID, repository directory, or project config path.

Each of the three YAML lists may be empty. Every entry includes `stage` and `ticket` to identify where it was introduced. Use a string for the stage and a string or positive integer for the ticket.

| List | Entry fields |
| --- | --- |
| `api` | `name`, `kind`, and a one-line `signature` |
| `invariants` | `id` such as `INV-1`, `text`, and `kind`. Use `method` for `checkable` entries (`code-inspection`, `grep`, `file-structure`, `lint-rule`, or `import-contract`) and `test_tag` for `testable` entries. |
| `ambiguities` | `question`, `decision`, `confidence` (`low`, `medium`, or `high`), and a list of strings under `alternatives`. An open ambiguity has no `decision` or `confidence`, and needs `about` (`input-format` or `state-model`). Its `ticket` names the plan key or tracker reference it holds back from dispatch. |

`crucible architecture check [directory] [--words <n>]` counts the prose words of `ARCHITECTURE.md`. It skips fenced code such as a Mermaid diagram, HTML comments and link targets. The command fails when the file is missing or over its budget. The budget comes from `--words`, then `architecture.words` in the project configuration, and defaults to 500. It reads only the repository, so a project can configure it as a `fast` check.

Coverage uses the latest goal in the selected Factory state. Name a configured check after its invariant ID to match its retained receipt. For tagged tests, the command reads a `test-results.json` array in the goal's retained artifact directory. Each record has a `tags` string array and a `status` of `not-run`, `passed`, or `failed`. A configured check or recorded test tag without a pass is pending. An invariant without its corresponding check or test tag evidence is missing.

### Remote CI checks

Add a `ci` entry alongside at least one local command in the project's `checks` array. The entry authorizes Crucible to use the named Git remote and branch prefix for CI. For GitHub Actions, configure the workflow to run on `push` to that prefix, for example `crucible/ci/**`. Use the workflow's filename under `.github/workflows` or its numeric ID as a string.

```json
{
  "checks": [
    { "name": "Unit tests", "executable": "node", "args": ["--test"] },
    {
      "kind": "ci",
      "name": "GitHub build",
      "provider": "github-actions",
      "remote": "origin",
      "branchPrefix": "crucible/ci",
      "workflow": "build.yml",
      "timeoutMs": 1800000
    }
  ]
}
```

The named remote must have one GitHub push URL. Give the worker Git credentials that can create and delete temporary branches and whose pushes trigger workflows. For private repositories, supply `GH_TOKEN` or `GITHUB_TOKEN` with Actions read access in the worker environment. Keep credentials out of the config and remote URL.

Goal admission requires a current Temporal worker for projects with CI checks. After the local candidate checks pass, a named-remote check pushes the exact candidate to `<branchPrefix>/<unique ID>` and waits durably for its matching push run. Each configured check gets one temporary branch per attempt. A source repair with a new commit needs its own passing run. The Verifier receives the passing CI results. Internal contributions skip CI.

**Waiting for CI** links to the run when available. `timeoutMs` is a positive wait in milliseconds, up to 24 hours, with a default of one hour. For named remotes, the polling window starts after the candidate push succeeds. The configured owner timeout bounds publication and polling together. Crucible retries an unavailable service within the polling window. If the run is still queued at the deadline, Crucible waits for Re-check on the same candidate. A failed run or a pipeline that started and exceeded the deadline sends evidence to the Developer for repair.

Crucible retains the conclusion, run URL, failed jobs and bounded, redacted log tails. It retries failed tracker comments with that evidence. Crucible records unconfirmed branch removals and retries them on a later CI attempt only when the Git remote name, push URL and branch prefix match the saved values. Entries with changed settings stay pending. `crucible doctor --offline` lists the saved remote, repository and branch name for manual removal by the repository owner. The repository owner controls remote merges and auto-merge settings.

#### CI on a scrubbed public copy

Use `export` in a CI check when the source repository and its public copy are separate. The Runner omits the committed `.publish-exclude` and applies its exclusions outside `.github/`. Keep the required private deny-list outside every repository at `~/.crucible/public-denylist.txt` or the worker's `CRUCIBLE_PUBLIC_DENYLIST` path.

```json
{
  "kind": "ci",
  "name": "Public GitHub build",
  "provider": "github-actions",
  "branchPrefix": "crucible/ci",
  "workflow": "ci.yml",
  "export": {
    "repository": "VAR00000/crucible",
    "base": "main",
    "author": "Crucible CI <ci@example.invalid>"
  }
}
```

The Runner copies `.github/` from the locally verified base and scans the resulting tree. The CI receipt reports dropped candidate changes under `.github/`. The Runner creates one scrubbed commit on the public base tip, pushes it using the machine's Git credentials, matches the Actions run to that commit, and deletes the temporary branch afterwards. One worker at a time holds the destination lock through that sequence.

Reserve the configured branch prefix for temporary exports. The Runner sweeps those branches at worker startup, before a push, and when an attempt finishes. `crucible doctor` lists leftover branches under configured prefixes, and `crucible doctor --fix` sweeps them under the same lock. Export mode uses the public repository directly. A builder's configured `selfTarget` requires export mode for CI.

### Environment profiles

Declare the project's real environments (a test tenant, staging, a read replica) once under `environments` in the project config, so every agent and session reaches them the same way. Crucible stores only how to connect and relies on each tool's own signed-in session. It refuses a profile that carries a password, token, key, connection string or a URL with a password.

```json
{
  "environments": [{
    "name": "test",
    "purpose": "Shared test tenant the integration runs against",
    "level": "unattended",
    "signIn": { "tool": "az", "account": "test-subscription" },
    "tools": [
      { "name": "azure-mcp", "kind": "mcp", "access": "read" },
      { "name": "deploy.ps1", "kind": "cli", "access": "write", "note": "owner only" }
    ],
    "probe": { "executable": "az", "args": ["account", "show"], "timeoutMs": 30000 }
  }]
}
```

| Field | Meaning |
| --- | --- |
| `name` | 1 to 40 letters, digits, `-` or `_`; unique in the project, case-insensitively. |
| `purpose` | One line on what the environment is for. |
| `level` | `unattended`: agents read and run checks without asking. `ask-first`: every run needs the owner's go. `read-only`: agents only read; the profile lists no `write` tool. Crucible enforces the level for probes and checks; agents follow it for the tools they call. |
| `signIn` | Optional. The tool that holds the signed-in session and the account label to use. |
| `tools` | The MCP servers, connectors (`mcp`, `connector`) and command-line tools (`cli`) that reach it, each with `access` `read` or `write`. |
| `probe` | A cheap read that proves the connection works, run from the repository root without a shell (on Windows, run a PowerShell script as `pwsh` with `-File`). `timeoutMs` defaults to 30 seconds, at most 5 minutes; a timeout stops the probe's whole process tree. |

`crucible env list [project] [--json]` describes the profiles; JSON adds `agentsMayProbe`. `crucible env check <name> [project] [--json]` runs the probe once in the caller's environment and names what failed, such as the sign-in tool and account to check. An `ask-first` profile needs `--yes`, the owner's go for that run, which only the owner gives from their own terminal: a superagent identity (`--as`) and a connected superagent chat are refused, and JSON output marks the refusal `needsOwnerGo`. A registered project's profiles come from its registered project file, and an identity reads registered projects only. `crucible doctor` has a row per profile: it probes `unattended` and `read-only` profiles, and only describes `ask-first` profiles and every profile with `--offline`. A failed probe is a warning.

#### Environment checks

A check in `checks` can name a profile with `environment`. The Runner runs it after the local checks pass, against that environment, like a remote CI check: it first runs the profile's probe (up to three tries, ten seconds apart), then the check's own command, both from the candidate checkout. The command comes from the candidate, so it runs code the Developer wrote, with the Runner's sign-ins.

```json
{ "name": "Smoke on test", "environment": "test", "executable": "node", "args": ["scripts/smoke.mjs"] }
```

- It defaults to the `full` tier and `exclusive: true`: checks against the same profile run one at a time within the project. It skips internal contributions, and setup status never runs it. `tier`, `exclusive`, `timeoutMs` and `runOnIntegration` work as for other checks; `crossBaseInputs` and `verificationClass` do not apply.
- A failing command is an ordinary finding: the Developer gets its log and repairs under the same repair cap.
- An unreachable environment (the probe keeps failing) or a command missing on the Runner is an infrastructure failure. The wrapper exits 75 with the last line `Crucible environment unavailable: <name>`, and the Runner re-checks the same candidate once without using a repair round, and then holds the ticket for the owner's Re-check.
- The receipt is delivery evidence recorded with the outcome; full-tier checks run after the source review, so the Verifier does not ask for environment evidence itself. Developers see environment checks by name only and never run them.
- Only `unattended` and `read-only` profiles can have environment checks; an `ask-first` profile is refused, because every run would need the owner's go. A check against a `read-only` profile must only read.
- The project needs at least one local check.

#### Investigation route

For a defect that shows in a declared environment, name the `investigation` route in the request. The planning turn's `environments` line lists each profile's level and `read` tools. The Orchestrator reads the environment through those tools and `crucible env check <name>` only, never a `write` tool, a data change or a deployment, and never an `ask-first` environment: for one, it asks the owner to check it in their own terminal and share what they see. It replies with what it observed, with evidence, what it ruled out and a proposed brief, usually a diagnosing-bugs ticket plus an environment check that reproduces the defect. No new role runs. MCP servers and connectors named in a profile are reachable only when the Orchestrator's own session already has them; Crucible does not add them.

Changing data in a shared environment and deploying to it stay with the owner or a supervised agent.

## Global CLI backend selection

Use `%LOCALAPPDATA%\crucible\config.json` to set a default and per-role overrides. The CLI names are `copilot`, `codex` and `claude`. Install and sign in to each selected CLI. For Claude, `claude auth status --json` must exit successfully and report `loggedIn: true`. A signed-out response calls for `claude auth login`. If status fails, resolve that error first. Use model and reasoning values supported by that CLI and account. Without backend settings Crucible uses its built-in Copilot default.

Setup recommends models by one rule for every CLI: the Orchestrator, triage and Developer get the CLI's general coding model (`gpt-6.2-sol` in Codex and Copilot, Claude Sonnet 5.5 in Claude Code), and the Verifier and ruling review get its strongest review model (`gpt-6.3-astra`, else `gpt-6.2-astra` in Codex; `gpt-6.2-astra`, else Claude Opus 5.5 in Copilot, which does not offer GPT-6.3 Astra; Claude Opus 5.5 in Claude Code). Effort follows the model, not the CLI: Claude models start at `medium`, and other models start at `high` in the Verifier and ruling-review roles and at `medium` elsewhere, so Claude Opus reviews at `medium` in Claude Code and in Copilot alike. Every model setup prefers has a bundled price. These are setup recommendations; a Copilot project with no saved configuration still runs the built-in presets (`gpt-6.1-sol` Orchestrator, `gpt-6.2-sol` Developer and `gpt-6.2-astra` Verifier, all at `medium`), which existing projects rely on. Explicit settings take precedence. Model-backed tests and live acceptance use the [release smoke model and effort](ENGINEERING.md#release-smoke-and-guard-replay).

```json
{
  "version": 1,
  "default": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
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

The read guard observes by default. It records would-be refusals for native file tools, shell commands and Codebase Memory in each invocation's guard events and lets the calls proceed. Ticket details show observations. The dashboard and `crucible doctor` show retained observations and denials by release. A stopped delivery with verified guard evidence shows a Crucible fault with the denied command and rule. Write restrictions and approval requirements still apply.

To try experimental enforcement, set `$env:CRUCIBLE_READ_GUARD = 'enforce'` in the environment that launches Crucible and its worker. Unset it or use `observe` to restore observation. Enforcement rejects reads of regular files with multiple hard links and gives the same denial for an outside path whether it exists or is missing. Git history reads require a captured branch and use the assigned checkout and object store. Commits must be reachable from the assigned branch or its reserved base, or from the project target during intake.

| Read grant | Purpose |
| --- | --- |
| Assigned worktree | Developers and Verifiers inspect the assigned source. Triage and ruling review inspect the same checkout read-only. |
| Project checkout | Background intake, coordination, triage and ruling review inspect the project read-only. |
| Captured instruction bundle | Each guarded turn reads the role guidance and skills it received. |
| Invocation directory, installed runtime, role prompts, skills and bound executables | Each guarded turn can inspect its transcript and installed resources and run the supplied read helpers. |
| Retained issue files and house rules supplied to intake | The Orchestrator can resolve requirements from the named sources. |
| Listed job worktrees and the retained coordination directory | The Orchestrator can inspect the assignments and evidence for the coordination request. |
| Ticket owner's invocation directory | Triage and ruling review can inspect the retained evidence for that ticket. |
| Assigned retained evidence | Developers and Verifiers can retrieve it through the bounded evidence reader. |

The provider opens the path after the hook checks it. Project checks execute code that can read anything the worker's Windows identity can read. The Developer write-scope guard protects against accidental out-of-worktree writes in shell commands, and admitted project tests run with the worker's host permissions. The separate restricted Windows worker identity ticket tracks OS-level isolation. [Security notes](SECURITY.md#worker-read-guard)

`git add -A` stages worktree changes, including hard-linked files. `git stash list` and `git branch -vv` can show names from sibling worktrees of the same repository.

For recursive searches, use a source directory as the root. `rg --no-ignore` can search a whole checkout while excluding hidden Git metadata when used without `--hidden` or glob filters.

| Field | Default | Effect |
| --- | --- | --- |
| `yolo` | `true` | Unrestricted native provider mode. Set `false` for Codex's native sandbox and prompts. Copilot and Claude workers use their unattended modes. |
| `network` | empty list | Hostnames allowed by the sandboxed Codex worker policy. Claude and Copilot workers have no host allow-list yet (a tracked parity gap). |
| `approvalWaitMinutes` | `30` | Time a supported approval can wait for the owner before it is declined. |

Supported approval requests offer **Approve** and **Decline** in the dashboard. Other requests may need the worker terminal. Approvals are bound to the recorded invocation. Codex verifies its invocation guard at startup. A missing or changed guard can leave work waiting for prerequisite recovery.

### New repositories and bootstrap

Run `crucible init` at a target repository root or pass a new directory. It creates Git on `main` if needed and uses the current branch in an existing repository. It writes `crucible.json` and adds starter `AGENTS.md` if absent. It commits the setup files using your Git identity. It refuses a subdirectory of another repository.

Crucible refuses Factory clones by default. A separate builder installation can set `selfTarget` to one absolute clone path in its global `config.json` (`CRUCIBLE_CONFIG` when set). `crucible config` shows the configured path. The builder's running checkout and its linked worktrees are always ineligible as project roots. An eligible Factory clone and its Git metadata must be outside the builder's checkout and state directory. Crucible uses its own ticket worktrees for assignments bound to the named clone.

The guard prevents accidental targeting of the live installation, with deeper deliberate constructions inside the clone's Git metadata and malicious workers outside its threat model.

Use one `--check "<name>=<command line>"` per explicit check. Without those flags, `init` infers checks when possible. An empty repository or one with only placeholder files can start with `"bootstrap": true` and `"checks": []`. The setup ticket commits the real checks and removes `bootstrap`. Feature tickets wait for setup delivery and use the checks from its delivered commit, and so does the goal's final review: its assignment lists those checks, with the target as its base.

`--force` rewrites existing setup and converts `herdr-factory.json` to `crucible.json`. `--github` requests creation and a push through `gh`. It defaults to private and accepts an optional owner and repository name. Without it, initialization is local.

## Repair rounds, re-checks and the findings ledger

`review.firstPassVerifiers` accepts 1 to 3 passes and defaults to 1. First-review passes use the same candidate and combine their findings. A failed extra pass gets one retry. A first review requires every configured pass to complete unless `review.allowPartialVerifiers` is set to `true`. `maxRepairRounds` sets the shared candidate gate and Verifier rejection limit (N, default 5). A failing required check always gets at least one Developer repair. If the ladder reaches the owner without a triage, the Orchestrator triages the check stop once (a missing tool as a setup problem) before the owner gets Re-check.

| Rung | When it applies |
|---|---|
| Repair | The first rejection sends findings to the Developer. |
| Focused repair | From the second rejection, or earlier when recurring findings, a rebuttal, or check evidence supplies focused guidance. |
| Triage | At rejection N−2, or earlier for repeated findings, a rejection after a ruling, an undefined term, a Developer ruling request, or new in-scope defects. One Orchestrator turn per rejection and brief revision considers all applicable signals. It can answer with a split or narrowing, using any narrowing evidence from the ledger. An applied ruling preserves the remaining rounds. A required check can be triaged once per candidate. |
| Environmental re-check | After source review, the first environmental check failure on a candidate retries automatically using the retained Developer result. Retrying locally after a busy peer clears uses that allowance. A changed candidate starts a new allowance. |
| Environmental owner hold | After source review, a second environmental failure on the same candidate opens a Re-check hold with the required check and its observed evidence. Neither failure consumes a Developer repair round. An explicit Re-check grants a fresh attempt. |
| Owner hold | At rejection N, when triage needs the owner or cannot proceed, or when the evidence requires a direct owner decision. If narrowing qualifies after the triage turn is used, the hold shows the option and its findings. An approved scope change applies before the next Developer attempt. Other owner answers allow two Developer attempts before the next hold. |
| End | The owner deadline expires or the rounds run out without an eligible owner. A contribution sends its hold to the parent. |

Before any review or check, the Runner sends a submission it cannot take straight back to the Developer: work left uncommitted or untracked, a candidate missing its assignment base, a report that breaks the assignment contract, or a check-policy change that needs repair. No Verifier runs for it, because the Verifier only reviews a committed candidate. The repair counts against `maxRepairRounds` but is no Verifier rejection.

An accepted split or narrowing starts a new brief and resets the ladder. The dashboard keeps lifetime repair counts by cause: rejected by Verifier, check failed, merge, and sent back before review.

The Developer receives actionable findings and check failure evidence. Crucible retains findings and decisions with the ticket. The ledger gives findings stable IDs and tracks repeats and resolved findings across runs of the ticket. A Developer rebuttal can get a fresh assessment of the same candidate. Matching evidence can carry forward when the runtime verifies that it still applies.

For eligible holds, the Orchestrator can request a re-check, propose a conservative ruling, split or narrow the ticket, or ask the owner. Rulings, splits and narrowing proposals go through independent review. With automatic application enabled, `autonomy: "conservative"` allows validated conservative decisions and `autonomy: "ask"` asks the owner about proposed decisions. When the dashboard offers **Override**, it revokes the recorded decision and asks how to continue; that question stays open across a pause and resume until the owner answers or amends the ticket. A revoked ruling leaves the ticket's brief, the input of every contribution it reached and the ticket's recorded outcome, which lists only the amendments that still govern the delivery.

For a tracker-bound ticket, `triage.narrowingRounds` sets how many successive reviews must find distinct defects within current acceptance before triage considers narrowing. It defaults to 2. Set a positive integer in global `config.json` or override it in the project's `crucible.json`. Narrowing uses inline findings with a named mechanism and a verbatim acceptance citation. Repeated mechanisms and undefined terms go through ruling triage. The owner can request early consideration with `crucible narrow --intake <intake-id> <outcome>` while the ticket is running. It takes effect on the next eligible rejection.

Triage treats any deferral of current acceptance as narrowing. A proposal states what ships, what the request gives up and the follow-up's acceptance. An optional switch adds an off-by-default delivery criterion. The independent reviewer must clear the proposal before **Narrow as proposed** is offered. If review is unavailable or objects, the owner sees why and can continue repairs under the current acceptance.

Unless `triage.autoApply` is enabled, the owner approves the proposal for the current run and brief revision. A rerun starts from its own brief. Crucible files the tracker follow-up with the open findings before applying the cut. Filing retries look up the exact decision marker and reuse the follow-up. Delivery requires a final Verifier pass on the delivered commit with evidence for each remaining criterion. The original issue and goal receipt link the follow-up. The dashboard shows **Narrowed**, the follow-up link and completed Verifier review rounds.

**Known limits.** Two overlapping split retries, a change of the filing account, or a badly skewed worker clock can still produce a second remainder ticket. The owner can close the duplicate.

Set the boolean `triage.autoApply` in the global `config.json` or override it in the project `crucible.json`. It defaults to `false` because independent reviews found that a proposal could clear despite changing a requirement. [Issue 593](https://github.com/VAR00000/crucible/issues/593)

While `triage.autoApply` is off, Crucible runs a dry run: each rule, split or narrowing it brings to the owner records whether it would have applied the proposal on its own, next to the answer the owner actually gave. `crucible triage report [--json]` shows the counts and the **false-clear rate**: how often a proposal that would have applied was refused by the owner (another answer or the owner's own amendment). Each false clear is listed with its goal, ticket and answer. Answers from a superagent are counted separately and left out of the rate. The records are in `triage-dry-run.jsonl` beside `factory.sqlite`. Keep `triage.autoApply` off until the report covers enough real holds with a false-clear rate of zero. The threat model behind these checks is in [the triage threat model](TRIAGE-THREAT-MODEL.md).

A proposal is refused before review when its text claims who settled it (for example "Settled by the owner" or "Owner:"), when it contains invisible or bidirectional formatting characters the requirements don't use, or when `amendsAcceptance` holds anything but acceptance line numbers. A reviewer answer clears only when every entry of its `conflicts`, `overrules`, `cases` and `citations` lists can be read.

When a timed-out check returns the same candidate after repair, the Runner watches for changed inputs for up to one more check timeout. If inputs stay unchanged it asks for Re-check and yields ticket capacity. Project limits apply across linked worktrees. When several projects share one repository, the tightest of their caps applies. A busy repository reservation queues new starts until admission succeeds.

Historical CI uses the policy recorded for that delivery where available. Fresh check reuse still requires the current policy. A legacy delivery without a candidate shows as Delivered (not verified) on both the ticket and its goal.

A missing prerequisite in a candidate check goes back to the Developer even if it is restored during the wait. The wait uses the check's configured timeout, or the default check timeout when the command has no deadline. A check that ran and failed after a passed review can run once more on the same candidate and base before it goes back to the Developer. Repeated failure on unchanged source can leave the ticket held for **Re-check**. Restore the prerequisite, then choose **Re-check** to rerun the recorded command on the retained candidate. **Run again** starts a new request for a ticket whose run has stopped.

`holds.ownerTimeoutHours` defaults to 168 hours (seven days) and can be set in the global `config.json` or overridden in the project `crucible.json`. When the owner hold expires, the outcome ends Blocked with its blocker and dependent reasons preserved, and Crucible comments on the tracker ticket with instructions for starting another attempt.

## Overlapping tickets

A goal can run several joint integrations as tickets become ready. Each group uses verified candidates from the same Git base, overlapping changed paths, and one captured check policy. Collection waits up to 15 seconds for active siblings. Known overlaps in the plan use ticket dependencies, and the dashboard names the shared files while those tickets wait.

One Developer resolves a prepared merge in an isolated worktree using each ticket’s patch, brief, acceptance and tests. A Verifier reviews the resolutions against those tickets. The Runner executes their shared captured check policy on the merged candidate. It publishes the verified merge once and records the same delivered commit with each ticket’s own verdict and acceptance. The dashboard shows the group and any conflicted files on each ticket.

Pausing, cancelling or withdrawing a ticket before publication removes its offer. The remaining tickets can form a group or continue individually. A resumed ticket can offer its verified candidate again and gets a group decision or clearance to proceed alone.

Each group has up to 30 minutes for preparation, review, checks and publication. After an interruption or a delayed reply, the Runner checks the target branch before releasing tickets for individual delivery. If the merge or a commit containing every member candidate is on the target, each ticket settles once with that shared commit. Tickets wait for the result if settlement needs a retry. The dashboard shows the wait deadline and any fallback reason.

## Tickets and intake route

| Project setting | Effect |
| --- | --- |
| `tracker: {"type":"github","repo":"acme/widgets"}` | Use GitHub issues via `gh`. `repo` can be inferred from GitHub `origin`. |
| `tracker: {"type":"azure-devops","organization":"https://dev.azure.com/acme","project":"Shop"}` | Use work items through `az boards`. Requires the Azure DevOps CLI extension and Azure sign-in. `workItemType` defaults to `Issue` and `closedState` to `Done`. `areaPath` is optional. |
| `tracker: {"type":"none"}` | Keep ticket bindings local. If omitted, Crucible tries to infer GitHub or Azure DevOps from `origin`. When `origin` has a tracker, setup status and the intake reply say the request is not linked and how to configure it. |
| `intake.workflow` | `suggest` (default) proposes one route when applicable. `skip` settles the brief directly without a suggestion or scope line. `auto` applies a route without asking which one to use. |
| `architecture.rules` | Repository-relative path to project house rules. Defaults to `.factory/architecture.md`. The global `%LOCALAPPDATA%\crucible\architecture.md` is also read when present. |
| `architecture.words` | Word budget of `ARCHITECTURE.md` for `crucible architecture check`. Defaults to 500. |

Before delegation, the owner's latest message can select `skip` for that turn. Use a separate clause such as “start the work without further questions,” “proceed without confirmation,” “go ahead without asking for confirmation,” “no need to confirm,” “no need to ask for confirmation,” or “no confirmation needed.” The Orchestrator then starts with stated assumptions and asks only when it cannot write an outcome at all.

`crucible intake <project.json> <message.txt> --issue <id or URL>` and `crucible submit <project.json> <brief.json> --issue <id or URL>` name an existing issue or work item on a fresh request, as does the Existing work item field of Start work. Crucible adds the item's link to the request text for the Orchestrator. With a tracker, the item must belong to the project's repository or Azure DevOps organization; a goal with one outcome binds it, a plan with several binds it to the outcome the Orchestrator names, and otherwise the goal shows it as a link only. The dashboard shows its link. With `tracker: none`, give the item's full https URL: Crucible stores it on the goal and shows it as a link, and never comments on or changes the item; a bare id is refused because there is no tracker to resolve it. Start work refuses such a value before it sends the request. Replies and retries keep the goal's link. The command also accepts `--as`.

File intake can read GitHub issue URLs through `gh`. The plan can bind an outcome to an existing issue or create a ticket through the configured tracker. Tracker failures are reported with the binding. Local delivery can continue.

When delegation retries a pending ticket filing, Crucible looks for its exact marker in the tracker before creating a ticket. Checking goal status retries pending settlements. For finished goals, it also retries failed tracker closes. A settlement retry looks for the original comment before posting.

By default, each ticket needs a closed case list in its local brief before dispatch. Set `planning.requireCaseBlock` to `false` in the project configuration to make case lists optional. The Orchestrator derives it from the request and acceptance, including for tracker issues bound to the goal. The block stays in the local brief. Use a fenced block with the info string `crucible-cases` and JSON with a nonempty `cases` array. Each case has a unique whitespace-free ID and single-line observable acceptance text.

```crucible-cases
{"cases":[{"id":"empty","text":"An empty export contains only its header."}]}
```

If scope needs clarification, the Orchestrator asks one question for the ticket under **Needs you**. Answer there or use `crucible intake <project.json> <answers.txt> <intake-id>`. The Orchestrator uses the answer to write the cases and start requested work. If it still cannot write a valid case list, the ticket returns to **Needs you** for a decision: answer again (a new planning turn with your answer, from the dashboard, `crucible intake`, or a superagent's `crucible superagent answer` with the planning hold), dispatch or discard. To approve dispatch without cases, choose **Dispatch as is** on the question or use `crucible delegate <intake-id> <revision> --dispatch-as-is`. The ticket timeline records the owner's override.

A ticket also cannot dispatch while the project contract has an open ambiguity naming it, whether or not case lists are required. The Orchestrator settles the input format or state model of each ticket that reads `inputs` or keeps state in the contract, or records it there as an open ambiguity. The contract is the `.factory/contract.yaml` the plan agrees in `documents`, otherwise the repository's own. The Orchestrator settles the ambiguity in the contract with a decision, confidence and alternatives, or asks the owner one question for that ticket under **Needs you**. If it is still open after the answer, the ticket waits for a dispatch or discard decision. **Dispatch as is** releases it like a missing case list.

### Security review

Each settled brief can carry the planning security pass as `brief.security`:

```json
{"signals":[{"kind":"untrusted-input","where":"issue text reaches the shell"}],"deployment":"public","review":"required","reason":"untrusted text reaches a shell in a public service"}
```

Signal kinds are `untrusted-input` (untrusted external input reaching a model or shell), `secrets` (secrets and tokens), `outbound-network` (outbound network to arbitrary hosts) and `outside-writes` (file writes outside the workspace). `deployment` is `public`, `private` or `local`. With `review:"required"`, each ticket's Verifier pass and the goal's final review must include a `security` section with evidence for every recorded signal kind. A pass without it is not a usable verdict, so the review runs again. Developers and Verifiers receive the pass in their assignment as `securityReview`.

### Stage conformance review

The final review of a planned goal closes a stage, so it is also its conformance review. The independent Verifier compares the delivered code with `ARCHITECTURE.md`, the decision records and `.factory/contract.yaml`. It reports drift, vacuous checks and scaling risks in `conformance`, which a passing final review must include, even as `[]`. These are not blocking findings. When the stage passes, Crucible files each one as a follow-up ticket in the project's tracker, at most five, with an acceptance criterion and a marker so a repeated read finds the same ticket. Without a tracker they stay local. The final review's follow-ups on the dashboard list them as `Conformance (<kind>)`, each with its ticket link, a note that it stayed local, or why filing failed. A scaling risk also covers a cost that outgrows a growth estimate in `ARCHITECTURE.md`. A passing final review without its `conformance` list, or without a required security section, does not count as a verdict, and the owner sees which part was missing.

**Still needed?** is the first step of an existing tracker ticket's pipeline. The Orchestrator checks at planning and again before dispatch, ahead of the Developer slot. It reads Git objects at the pinned target commit from a temporary detached worktree with no files checked out. It also reads earlier delivery evidence and links from the ticket description.

Each probe and ruling review turn has a hard 60-second deadline. The Runner enforces the 32,000-token cap on input and output usage as the provider reports it, so a probe can overshoot by one delayed report. Missing usage evidence leaves the check inconclusive.

- **Still needed** dispatches the original acceptance. A failed, timed-out, or unrecorded check appears as inconclusive and also dispatches the original acceptance.
- **Already satisfied** requires the independent Verifier to cite observed content for every acceptance item and the project's required checks to pass on that commit. For an existing ticket, Crucible comments with the evidence and asks the owner whether to close it or run it anyway. Crucible re-reads the target immediately before closing. A target move, missing evidence, failed check, or expired answer window sends the ticket to normal dispatch.
- **Partly done** sends the covered criteria and their evidence through independent ruling review. With conservative automatic rulings enabled, the Developer receives the remaining criteria. The delivery review still checks the original acceptance. The pipeline records which criteria were covered and why.
- **Superseded** links to the replacing ticket and asks the owner whether to close this ticket or run its original scope. Crucible needs the owner's answer before closing it. An expired question returns the ticket to dispatch.

On delivery, Crucible comments and tries to close the bound issue or work item. It only ticks criteria verified by the final passing review for that delivery. The comment says when that review lacks per-criterion results or when criteria were changed, dropped, or repeated. Crucible edits only a GitHub body or Azure DevOps Acceptance Criteria field it wrote at planning and can still match to its original content, ignoring checkbox states. For an owner-written or edited checklist, the delivery comment records the review results. A GitHub binding must match the configured repository. Blocked and Cancelled outcomes are commented and left open. See [intake methods](SKILL-WORKFLOW.md#choose-how-intake-starts).

GitHub has a known race between Crucible's final read and write. Crucible compares the issue body and update timestamp immediately before editing, but a change made after that read can still be overwritten. Azure DevOps tests the work item revision in the same JSON Patch as the acceptance update. [Azure DevOps work item update API](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1)

Run `crucible backfill-acceptance` to preview checkbox updates on previously delivered and closed tickets in open projects. Backfill needs the exact retained verdict identified by a delivery receipt. Add `--apply` to check the boxes or post the results on a conflict. Crucible rechecks that the project is open before writing and records at most one conflict comment attempt per issue.

## Feature branch delivery

Keep `target` set to the integration branch, for example `dev`. Add `"deliveryBranches": ["feature/*", "VR/*"]` to the project file to allow those local branch prefixes. An empty or omitted list allows only the configured target. Changing the list changes the worker policy, so the owner re-grants `start` once. Each prefix is one directory name followed by `/*`. The names `refs`, `factory`, `crucible` and `HEAD` are reserved.

```powershell
crucible intake .\crucible.json .\request.txt --delivery-branch feature/json --as lookout --json
crucible submit .\crucible.json .\follow-up.json --delivery-branch feature/json --as lookout
```

Both commands accept the same option with or without `--as`. Use it on a fresh request. Replies and retries retain the captured branch. Repeat the branch name on the next fresh request for the same pull request. The local branch starts at the integration tip if absent. An existing branch may be behind the integration tip: Crucible then captures the commit where it forked, as long as the integration branch changed none of the policy files below since then; otherwise it asks you to merge the integration branch into the feature branch. This holds for Run again and for the next request on the same pull request too. A refused request removes a branch it just created. Crucible rejects symbolic refs, case aliases and rewrites that remove the captured starting commit. Finish bootstrap on the integration target first.

Affected checks, coverage and invariant scopes include the full branch since the captured integration commit. Crucible compares the project file, architecture rules, `ARCHITECTURE.md` and configured coverage baselines in the repository with that same commit. Change these on the integration branch. Delivery fast-forwards only the selected local branch. The dashboard keeps the delivery confirmed after you merge the branch into the integration branch and delete it. A redirected or rewritten branch stops the ticket for you; a changed policy file goes back to the Developer. This option leaves the current checkout on its branch and grants no remote publication rights.

## Commands

Run `crucible --help` for the complete syntax. The source entry point is available through `npm run factory --` followed by a command. Run `crucible` with no arguments in the target repository for interactive chat.

| Command | Details |
| --- | --- |
| `chat` and `init` | `--yolo` or `--no-yolo` applies to the launch. `init` also writes an explicit permission setting to the project file. |
| `intake` | Give it a project file and a text file. Supply the returned intake ID to reply while the conversation is unassigned. `--as <name>` opens a fresh intake with a project `start` grant. `--json` writes the reply document to stdout. |
| `delegate` | Give it the ready intake ID and its reviewed planning revision. |
| `submit` | Give it a JSON brief with an `outcome` string and an `acceptance` array of observable criteria. `--as <name>` requires a project `start` grant. Temporal submission rejects legacy job dependencies. |
| `send` | Sends a message file to the Orchestrator foreground of an intake, in Codex, Copilot CLI or Claude Code: `send <goal> <message.txt>` picks the goal's one live session (exit 3 with the choices when several are live, or with `unavailable` and the route that works when none is), and `send <intake-id> <session-id> <request-uuid> <message.txt>` names the session and a stable request UUID. The UUID binds one message: repeating it reports that send's receipt and never sends again. Codex queues it in the foreground's thread and confirms it from the rollout. Copilot CLI takes it through the foreground's own extension and confirms it from the session's `user.message`. Claude Code receives it as a cross-session `SendMessage` (see the chat sender below). Exits 0 when accepted, 2 when pending (the reason says why; a refused or untaken message frees its UUID) and 3 when the receipt is still unconfirmed. |
| `status` | Read the active release and the list of goals. |
| `status --intake <intake-id> [outcome]` | Inspect a retained goal or one outcome. Both forms of `status` carry `orchestrator`: the goal's Orchestrator session IDs, whether each is `live`, and where Ask the Orchestrator goes. |
| `version [--json]` or `--version [--json]` | Print the active version, channel, commit and activation time. |
| `update [<version>] [--channel canary\|stable] [--check] [--json]` | Check or install the latest published release for the installation's channel, or select a specific version. |
| `whatsnew [--since <version>] [--json]` | Read release notes and post-update actions. |
| `doctor [--fix] [--json]` | Report installation health, dashboard autostart, owner notifications, release channel, update availability and checkable release actions. `--fix` makes repairs. |
| `env list [project] [--json]` and `env check <name> [project] [--yes] [--json]` | Describe the project's [environment profiles](#environment-profiles) or run one profile's probe. `--yes` is the owner's go for an `ask-first` profile. |
| `superagent install\|list\|remove\|permissions` | Manage local superagent identities, registrations, credentials and grants. See [Operating Crucible](#operating-crucible). |
| `superagent refresh-skill --tool <tool>` | Replace the tool's installed skill with the current bundle and keep a sibling backup. |
| `superagent claim\|brief\|answer\|recheck\|release\|complete` | Handle one watcher event by ID. |
| `superagent heartbeat\|note\|log` | Report listening, retain a handover note, or read the action log. |
| `superagent limits\|reset-session` | Read or change automatic wake limits and reset the standing session. |
| `superagent scope <name> [--project <id>\|--all-projects] [--goal <id>\|--any-goal] [--events <a,b>]` | Change where an installed identity listens, in place. Owner only. |
| `superagent resume --as <name> [--json]` | Print the catch-up digest after a restart or reconnect (any connected identity; it also clears the pending catch-up). |
| `superagent pause\|resume <name> [--as <name>]` | Pause or resume a superagent's listener, as the dashboard button does. The owner, or an identity holding `manage`, runs it. |
| `schedule add\|list\|remove` | Manage timed reminders for local watcher registrations. |
| `discard <intake-id>` | Close an unanswered plan or a settled conversation before delivery starts. |
| `dismiss <intake-id>` | Remove finished work from Needs you while retaining its history. |
| `run --intake <intake-id>` | Restore the worker for the retained admission or issued planning turn. For a settled plan whose delivery start was never issued or ended (`Delivery admission stalled`), issue the start again from the same plan, as `delegate` does; only the owner (or an identity with owner authority for the project) does, and a superagent only restores the worker. A start the owner cancelled stays cancelled. |
| `lease acquire\|release\|run\|list` | Coordinate heavy work with [experimental machine leases](#machine-leases). |
| `pause` or `resume` with `--intake <intake-id> <control-revision> <request-id> [outcome]` | Control the whole goal or the named outcome. Use the current control revision and a stable request ID. |
| `cancel --intake <intake-id> [outcome]` | Withdraw a goal or named outcome. |
| `recheck --intake <intake-id> [<outcome>]` | Re-check the current hold. Supply the outcome for a ticket hold. Omit it for a standalone final review hold. |
| `land <goal> <base>..<tip> [--outcome <key>]` | Record a hand landing already on main or the project's target branch, for a tracker ticket or a local one whose brief stayed local, also when its tickets row is already settled as delivered without a tracker ticket. An outcome whose ticket binding is still pending is refused until it settles. Use `--outcome` when the goal has more than one ticket; for a delivered conversation assignment (which has no outcome key) it takes the assignment's job ID, as `crucible doctor` prints it. Use `--in-progress` in place of the range to mark external work in Up next. The owner or a scoped superagent with the `answer` permission can record either. |
| `narrow --intake <intake-id> <outcome>` | Ask the Orchestrator to consider narrowing at the next eligible Verifier rejection. |
| `amend --intake <intake-id> <control-revision> <request-id> <message.txt> [outcome]` | Apply revised instructions at the current control revision. |
| `conversation [intake-id]` and `config [project.json]` | Read retained conversations or effective configuration. |
| `project remove <project-id> [--dry-run] [--json] [--confirm <project-id>] [--remove-identity <name>[,<name>]] [--discard-unlanded]` | Remove a project completely, an archived one too. `--dry-run` lists what goes and what stays, with counts and disk space, and changes nothing. It removes the registration, goals, tickets, holds, queued events, retained evidence, Crucible's own worktrees and local `factory/*` branches, and the superagent grants, owner authority, reminders and scopes that name the project. A superagent identity scoped only to the project stays unless `--remove-identity` names it. The repository folder and files (including `crucible.json`), its other branches, remote, pull requests, tracker items and anything another project uses, also one on the same repository, are never touched. It is refused while a goal is planning, running, waiting or held, and the refusal names each goal with the command that ends it (`crucible cancel --intake <goal>` or `crucible discard <goal>`). Commits that exist only on a branch to be removed are listed in the preview and need `--discard-unlanded`. A Crucible worktree with uncommitted changes to tracked files is listed too, and removal refuses before it backs up or removes anything unless `--discard-unlanded` is passed, which discards those changes. Untracked and ignored files in a worktree (a leftover `dist/`, `bin/`, `obj/` or an untracked source file; `node_modules`, `.venv`, caches, `.runtime` and `.tools` do not count) are listed and refused the same way, and `--discard-unlanded` deletes them too. Both are discarded only after Git confirms the folder is still that repository's own linked worktree, under the removal lock. A registered worktree whose `.git` file is gone is reported as no longer a Crucible worktree and removal is refused whatever the flags, without reading anything in it (Git would otherwise read an enclosing repository); delete the folder yourself, run `git worktree prune`, and remove again. Worktrees and branches are removed in the repository each goal's own record names, which can differ from the project's. Reminders and superagent notes are removed only when they belong to the project (a schedule or note of an identity scoped to it or to one of its goals); one of another scope that merely mentions the project ID stays and is listed in the preview. The command needs `--confirm <project-id>` with the project ID repeated, saves a database backup first (the path is printed, under `backups` in the state), and can be run again after an interruption. The ID can then be registered again as a new project. The dashboard's **Remove project** beside **Archive project** shows the same preview and asks for the typed project ID. |
| `dashboard`, `open <intake-id>`, and `project archive\|unarchive <project-id>` | Open the dashboard, open worker views in Herdr, or hide and restore idle projects. |
| `dashboard --ensure [--json]` | Start a missing dashboard when its Temporal namespace is reachable. Print the loopback address when ready. |
| `notify test [--state <directory>] [--json]` | Send a test notification to each subscribed device. |
| `notify escalate <event-id> [--state <directory>] [--json]` | Send a manual escalation as owner, even while the dashboard is down. A superagent can queue a claimed hold's escalation with `--as <name> --reason <text>`. |
| `cleanup [project.json]` and `release [project.json]` | Reclaim eligible worktrees or release a repository's state binding. |
| `architecture check [directory] [--words <n>]` | Fail when `ARCHITECTURE.md` is missing or over its word budget. Use it as a `fast` project check. |
| `promote-lesson [project.json] <line-or-text>` | Promote a recorded lesson from the project's `.factory/lessons.md` into global architecture rules. |
| `pause [--timeout <seconds>]`, `resume` | Owner only (a superagent cannot run them, even with `pause` and `resume` on every project, because stopping the dashboard also stops its channel). Without `--intake` they act on the whole installation. `pause` pauses every running goal through its control signal and records which goals it paused, waits up to `--timeout` (default 300 s) for once-only steps (delivery, merge, final review) and names each, pauses schedules and superagent listeners, disables (never deletes) the autostart task, and stops the worker, dashboard and Herdr worker terminal. Temporal and all state stay untouched, and `<state>/factory-pause.json` (`since`, `by`, `phase`, `goals`) records the pause in every `--state` you name, and `pause` stops each named state's dashboard. The record reads `pausing` until everything is stopped and `paused` after; only `paused` counts as downtime for deadline clocks and doctor, so a pause that failed leaves deadlines running and `resume` (or a second `pause`) finishes it. A connected superagent chat is refused for `pause`, `resume` and `uninstall --stop-only`, as for other owner commands. `resume` re-enables autostart, starts the worker and dashboard, resumes only the goals, schedules and listeners that `pause` paused (goals you paused yourself stay paused), then removes the file from every named state. Both are idempotent and safe after a crash. After a power-off without `pause`, `resume` starts the Factory and changes no goal. `doctor` shows `Factory paused since <time> by <actor>` instead of worker, dashboard and listener failures. `update` leaves autostart disabled while paused. |
| `setup`, `uninstall` | Set up or remove an installation, its command links and its dashboard autostart tasks. Follow the [installation runbook](INSTALL.md). |

`status`, `version`, `whatsnew`, `update --check`, `config`, `conversation`, `doctor` without `--fix`, and the watcher commands leave the worker, dashboard and Temporal lifecycle alone. The watcher commands use their own durable queue. [Installation runbook](INSTALL.md)

A ticket that has exhausted its repair allowance waits in its goal. Its dependents stay queued. A required check that repeatedly fails on the same candidate is triaged with its name, exit code and last output line. **Re-check** or `crucible recheck --intake <intake-id> <outcome>` reruns the recorded check commands on the retained candidate. Restore any missing tools or dependencies before rechecking. If a command is wrong, fix `crucible.json` in the project, commit it, then cancel and start the request again. Once the held ticket delivers, its dependents can proceed. If the original goal has already closed, wait for the rerun to deliver, then use **Start work** to request delivery of the dependent tickets by their tracker links. Use `amend` to apply an owner ruling and run another round. Use `cancel --intake <intake-id>` to withdraw the goal.

### Final review

The Factory supplies the final Verifier with the candidate, each outcome's evidence and local captures of bound tracker tickets. On Windows, the final review resolves Git and the GitHub CLI to absolute paths outside the working directory and project checkouts.

The dashboard confirms a delivery on the target branch (or the installation's `main`) in three ways: the delivered commit is on it, each delivered commit was cherry-picked or rebased onto it (**Delivered (landed by hand)**), or a single commit squashed the delivered range (**Delivered to <target> (squash-merged)**). A squash commit counts when merging the delivered commit into it changes nothing, so one commit that squashed several goals' ranges confirms each of them, and later edits to the same lines keep the confirmation. When goals were stacked (a later goal's candidate descends from an earlier one's) and the later goal rewrote the earlier goal's lines, the earlier goal counts as delivered once a delivered later goal whose candidate descends from it is held by a commit on the target, as above. Crucible tries the target head, then at most 25 target commits since the delivered commit that touch the delivered paths. The trial merge ignores `.gitattributes` merge drivers and never writes to the repository. Otherwise the ticket shows **Delivery not confirmed**; record a landing made some other way with `crucible land`. `crucible doctor` applies the same check: its consistency audit never reports a delivery as missing that the dashboard confirms, and a delivery that neither confirms is reported as unconfirmed, possibly squash-merged together with other changes, with the command `crucible land <goal> <base>..<tip> --outcome <key>` to record it. A goal recorded that way is no longer reported by doctor or the dashboard.

A goal with a required final review is Delivered only when the verdict passes. Missing evidence can leave the review waiting in Needs you with a reason and a condition for retrying. When that condition is met, choose Re-check to capture fresh evidence and rerun the review. If another goal delivered to the target while the last ticket's final review waited, Re-check integrates the candidate onto the current target first: the Runner merges it, the required checks run again on the integrated result, and the final review runs once on that. This needs no owner action. Only a merge conflict that needs a decision becomes a hold, which names the conflict and offers the Developer repair route instead of a plain Re-check. When the reviewer's verdict is refused only for its own fields (a missing `evidence`, `goalEvidence` or `conformance` array, a missing security section, an unnamed candidate), Crucible asks the same reviewer once to resubmit the whole verdict, naming exactly what is wrong; the reviewer continues its own session where the backend can bind it (Claude, Codex and Copilot alike) and otherwise gets its input again with the correction. A ticket Verifier's verdict refused for its own fields gets the same single correction turn. If the verdict is still refused, the hold names the missing fields, the reviewer run and the folder of its verdict. When the reviewer passed with no findings and omitted only the evidence arrays, and the ticket's source review passed with recorded evidence, the hold also offers **Integrate on the reviewer pass and the recorded evidence**: the pass stands on the Verifier's observed evidence and the candidate is delivered with no new review. It is the owner's answer and is not recommended: choose it on the dashboard, or with `crucible superagent answer` from the owner's terminal or an identity the owner delegated owner authority over the project to; a default superagent is not offered it and its `answer` is refused. A multi-outcome goal's whole-goal final review offers it too, resting on each delivered outcome's recorded evidence, and the accepted evidence is recorded as "Accepted by owner on Verifier evidence of <ticket>". If the accepted pass no longer reads as passed when it is read again, the next hold says why. A Re-check that fails again for the same reason changes nothing, so the hold then says so, points at that answer when it is offered and otherwise says what must change first. The dashboard shows an unavailable review separately from a rejection with findings. When a verdict is unusable, the hold names the missing part, such as the candidate, the evidence or the conformance list. A goal ticket takes a free-form ruling only from the owner, or from a superagent identity with owner authority over its project, so a ruling cannot cut scope past the reviewed narrowing path; a scoped superagent chooses an offered answer or Re-check and escalates the ruling. The superagent brief offers a ruling only where the hold accepts one. Worker protocol 104 supports this flow.

If the Orchestrator left planning questions open when delivery began, answer with `crucible intake <project.json> <answers.txt> <intake-id>` or from Needs you. The reply names a linked intake that carries the planning conversation and handles the remaining scope. Use its ID for subsequent replies.

Closing a terminal leaves durable work in its existing state. Confirm a pause before touching an owned worktree. `release` frees a repository for another state. It refuses if unfinished work or another owner's binding prevents release.

### Dashboard autostart

On Windows, setup asks once whether to register autostart and defaults to yes for a fresh installation. Set `Q15: false` in a setup answers file to opt out. `setup --dry-run` previews that choice. `doctor --fix` registers a missing task on an existing installation unless setup opted out. For installs without a profile, doctor verifies both command links and the selected checkout, configuration and state before recording the task.

Windows Task Scheduler uses a task named `Crucible Dashboard-<user SID>-<state hash>`. Its action runs the installed `scripts/crucible.mjs` with absolute Node and script paths and passes `dashboard --ensure --state "<directory>"`. The task runs at logon, at system start when Windows permits boot and batch logon for the account, and every five minutes. If registration requires additional rights, the fallback runs at logon and every five minutes while the account is signed in.

`dashboard --ensure` prints the loopback URL after starting or finding a serving dashboard. It waits for the selected Temporal namespace, including when a bundled Compose deployment is still coming up: while Temporal is unreachable it retries with a backoff of 2 s up to 30 s for about 90 seconds, inside the task's two-minute limit, and the next five-minute run starts over. Each retry is appended to `<state>/dashboard/autostart.log`. It leaves a serving dashboard, its worker and its watcher detector in place. `--json` prints one object with `state` and `status` of `started`, `running`, `waiting` or `error`. The first two supply `url`. Waiting supplies `reason` and `message`. Errors supply `message` and exit 1.

The dashboard supervises its state worker after a reboot just as it does after a crash. If recovery needs attention, use the displayed intake command after resolving the reported problem. `crucible run --intake <id> --state "<directory>"` starts the worker for the retained run.

A power-off or a stop that kills the worker also kills the role it was running. After the restart the worker finds that role's process gone and its result missing. A Developer that ended this way runs again in its retained worktree under a new invocation (the old one is fenced), told to inspect and keep the existing work, for Claude, Codex and Copilot alike; each continues its stopped native session where one was recorded. The third such run in a row holds for you with the offer **Run the Developer again**; any run that ends with a result starts the count again. A Verifier that ended this way runs again once, as a new run, on every backend; a Copilot Verifier first resumes its native session in place once per run (a pause or a worker restart around it changes nothing), and if it vanishes again the ticket runs the review once more, which resumes in place once as well. If it is gone after that, the ticket holds for you with the offer **Run the review again**, which runs only the review on the same candidate (the Developer does not run again), with or without a goal route. A Copilot Verifier that ended with a recorded failure, such as its deadline, or that was stopped keeps resuming its native session; a resume that finds a launch that never began has nothing to restore. The goal does not end Blocked while a retry or a hold remains. The final goal review already retries and then holds. A required check whose process vanished the same way (no result recorded) is not a failed check: it runs again as a new invocation of the same candidate, at most twice more, before it counts as unavailable. At each worker start the worker removes the owner records of serialized and exclusive checks (`<temp>/herdr-factory-checks` on Windows, `<job directory>/checks` on Linux) whose owner process and job are gone; a process that took the owner's PID after the reboot is not the owner (the recorded creation identity differs), and a record a power-off left empty is removed too. The stuck-state oracle reports a goal that stays at "Checks starting" for more than ten minutes.

Two launches of the same state's dashboard at once (`crucible dashboard` and a `crucible intake` that announces it) start one dashboard: the second waits for the first and finds it.

`doctor` reports **Dashboard** and **Dashboard autostart**. `--json` reports `dashboard.status` as `serving` or `offline`, and `autostart.status` as `correct`, `missing`, `mismatch` or `unavailable`. A correct task reports whether it has a boot trigger, and a missing task names the exact `doctor --fix --install "<checkout>"` command for this installation. With bundled Temporal on Docker Desktop, the **Docker start at boot** warning says that Docker Desktop starts only at sign-in, so nothing comes back after an unattended reboot. Run Docker Engine as a service that starts at boot, or run the local Temporal binary (`temporal server start-dev`) as a service and choose it as an existing Temporal server in Q3. The installation profile records the task and its action. Update refreshes its target and uninstall removes the task.

### Dashboard sign-in

`crucible dashboard` starts the dashboard if needed and opens a sign-in link. A link works once within five minutes. The browser session lasts 30 days from last use. Each install has one owner address, `http://hf-<id>.localhost:<port>`, and the owner session belongs to it. Everything Crucible prints for people (`doctor`, `setup status`, `dashboard --ensure`, update and setup output) uses that address. A page opened at `http://127.0.0.1:<port>` or `http://localhost:<port>` moves to it, keeping its path and query; scripts that read `/api/*` on 127.0.0.1 are not moved. A browser without an owner session says so at the top of the page and its owner buttons stay off until you run `crucible dashboard` (no `--origin`) and open the link. Direct loopback access is read-only until signed in. `--origin` is only for the origins listed under `dashboard.origins`; the page shows the right command for the origin you are on. `crucible dashboard --revoke` ends link-based browser sessions for the selected state.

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

### Owner notifications

Open the dashboard at its configured HTTPS address and install it as a web app. On iOS and iPadOS 16.4 or later, use **Add to Home Screen** and open the app from its icon. Sign in there, open **Notifications**, and choose **Enable on this device** to grant permission. The panel lets you switch needs-you, warnings, goal-ended, idle, and superagent escalations on or off for each device, or remove a device. [WebKit’s Home Screen requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

Crucible sends encrypted Web Push directly to the browser’s push service using VAPID keys generated in the dashboard’s private credential directory. The payload is a fixed sentence and a link to the dashboard. Wakes start arriving after device enrollment. Each device gets queued holds and escalations ahead of routine wakes, with newer events first within each priority. Queued wakes expire after five minutes. Accepted wakes are deduplicated for seven days, and failed sends can be retried with the same event ID. The dashboard spaces send attempts ten seconds apart. Removing a device deletes its subscription and queued wakes. The browser’s push service can expire subscriptions, which Crucible removes after HTTP 404 or 410.

Run `crucible notify test` to try every device regardless of its event switches. Tests have a separate ten-second cooldown. `crucible doctor --json` includes `notifications.devices`, `notifications.lastDelivery`, and the cumulative number of expired wakes in `notifications.dropped`. An `accepted` result means the browser’s push service accepted the request. `expired`, `failed`, and `unconfirmed` describe expired endpoints, delivery errors, and attempts without an observed result.

When a superagent is listening for a new hold in its scope, the hold appears under **Needs you** and skips the initial device wake. A live claim shows **Superagent handling**. A hold a superagent deferred shows **Deferred: <reason>** and does not escalate (see `superagent defer` below). The dashboard sends an escalation to subscribed devices if a pick-up or handling deadline is missed, or if the claimant runs `crucible notify escalate <event-id> --as <name> --reason <text>`.

The owner can send a manual escalation with `crucible notify escalate <event-id>`, including while the dashboard is down. Reuse the watcher event ID to deduplicate against automatic delivery. For an occurrence without a watcher event, provide a stable ID using letters, digits, dots, underscores, colons, or hyphens. Rate-limited wakes enter the dashboard queue. `notify` uses the repository’s state binding when run inside a registered project. Pass `--state` to select a state explicitly. Owner `notify` commands report subscribed devices, sent, failed, queued, skipped, and dropped wakes. `--json` returns those counts or an error with `status` and `message`. A failed send exits 1.

### Watching runs

The dashboard checks live work, holds and stalls every three seconds, including while nobody is watching. To limit CPU spikes, the dashboard favors a smaller heap and collects garbage on allocation pressure. It can retain unused memory longer between polls. Other processes keep their usual settings. The dashboard shows your goals while it checks Orchestrator prerequisites. Opening a new Orchestrator waits for the result. After ten seconds without a browser poll, it defers routine history checks until the next viewer returns. File changes and unconfirmed deliveries still trigger checks. The supervised dashboard records watcher events from its regular goal-state refresh. Subscriptions, unread events, and acknowledgements persist in `watcher/queue.sqlite` across dashboard restarts and activations. Consumed events are kept for up to seven days within the latest 256 events. Open holds and events still needed by a registration are retained. The audit log rotates at 256 KiB and keeps one previous file, `watcher.log.1`.

```text
crucible watch register --name <name> [--project <id>] [--goal <id>] [--events <a,b>]
crucible watch list
crucible watch unregister --name <name>
crucible watch wait --name <name> [--timeout <seconds>] [--no-detector-check]
crucible watch ack --name <name> <event-id-or-hold>
crucible watch ack <warning-event-id>
crucible watch ack --name <name> <escalation-event-id> --as <name>
crucible watch list --name <name> --progress
```

Every list option (`--events` here, `--grant` and `--revoke` of `superagent permissions`, `superagent install --events`) takes commas, whitespace or both: `--events needs-owner,stalled`, `--events "needs-owner stalled"` and `--events needs-owner stalled` register the same events. This keeps an unquoted `a,b,c` working in PowerShell, which passes it to Node as one space-joined argument or as separate arguments. A word after the option is part of the list only when every item in it names a valid value, so a following name, path or flag is never absorbed. An invalid item is named in the error, for example `Unknown watcher event "bogus"`.

Use the same `--state <directory>` as the dashboard for a custom state. A new registration receives the matching holds open in the latest confirmed snapshot, then follows new events. Project and goal filters match those IDs. Global warnings and idle events go to unscoped registrations. Acknowledging a hold skips its pending wake for that name. If multiple holds share an ID, use the event ID. The owner still answers the request through the normal dashboard or CLI action.

The owner can select **Mark handled** on a warning or run `crucible watch ack <warning-event-id>`. This closes the warning and its escalation for every watcher and records who closed it and when. A related request in Needs you keeps its own response. A superagent acknowledges an `escalation` in its registration's scope with `--name <name> --as <name>`. That acknowledges it for that registration and its chat only: the owner's escalation and the hold it names stay open until the owner marks it handled or the hold closes.

Every event has `id`, `time` (when the watcher detected it, in UTC), `kind`, `project`, `goal`, `ticket`, and a one-line `reason`. The project and goal fields contain IDs and the ticket field contains a label such as `#17`. An inapplicable field is `null`. Reasons use fixed wording. A dashboard `banner` also carries `warningKey`, which identifies the warning on the dashboard. A warning without its own fixed reason also carries `detail`, the dashboard's warning text on one line (up to 1,000 characters). Worker and Temporal warnings keep only their reason, because their text can quote worker output.

| Kind | When it is queued |
| --- | --- |
| `needs-owner` | A new hold, planning question, or permission request appears in Needs you. |
| `banner` | A new dashboard warning appears, including worker, Temporal, and refresh failures. |
| `goal-ended` | The dashboard observes a terminal result, supplied in `state`. A run that completed with a report or with unconfirmed delivery has state `completed`. When the dashboard can no longer read the history of a previously active goal, its state is `unknown`. |
| `idle` | The dashboard confirms that no active goals remain after observing active work. |
| `escalation` | The superagent records an event that needs the owner's attention. |
| `progress` | A ticket is delivered. Opt in with `--events`, then drain progress as JSON lines with `watch list --name <name> --progress`. Progress never wakes a registration. |
| `scheduled` | The supervised dashboard fires a reminder for its named registration. The event also carries `schedule`, `scheduledAt` and an optional `note`. |
| `escalation` | A superagent misses an event deadline or reaches a wake limit. The event carries `superagent` and `relatedEvent` so the owner can inspect the original event. |

Each registration has one wake method. Ordinary watcher registrations default to all event kinds except `progress`. Use `--wake wait`, `--wake command`, or `--wake webhook` to name the method explicitly when registering.

- **Wait.** Run `crucible watch wait --name my-agent` as a background command. An unknown name registers with defaults. A queued event returns immediately as one JSON line. A failed write leaves that event available with the same ID. With an empty queue, a detector heartbeat older than 15 seconds or absent produces one stderr line and exit code 3. Use `--no-detector-check` to wait without a heartbeat. The optional timeout exits successfully with empty stdout when no event arrives.
- **Command.** Add `--command "<cmd>"` to `register` for a shell line. To launch a native executable directly, put `--command <executable> -- <arg> [args...]` last. The hook runs in the registration's working directory, receives one JSON line on stdin, and has 15 seconds to exit successfully. By default, `watcher.log` records exit code, duration, and byte counts. Add `--log-output` before any executable arguments to include a redacted first line of up to 160 characters per stream.
- **Webhook.** Add `--webhook <url> --secret-file <path>` to `register`. Crucible sends an HTTP POST with the event as the JSON body and `X-Crucible-Signature: sha256=<hex>`, an HMAC-SHA256 of the exact request body using the secret file's bytes. A 2xx response completes delivery.

Failed hooks retry every minute with the same event ID. The fifth failure is recorded as undeliverable and the registration advances. A crash between a receiver acting and the cursor advancing can repeat delivery.

Hooks run with the owner's permissions. On Windows, Crucible resolves junctions and symlinks in the selected state path. It creates `watcher/` with inheritance disabled and Full Control for the current Windows user, SYSTEM, and Administrators. The queue and its SQLite sidecar files inherit from `watcher/`. When you register a hook in an older directory that still inherits permissions, Crucible asks for confirmation (`--yes` approves) before building a new protected directory and queue that keep wait registrations, unread events, and acknowledgements. Crucible removes command and webhook registrations, reports their names so you can register them again, and reports the old directory if it had to leave it renamed aside.

The current user, SYSTEM, Administrators, and TrustedInstaller are trusted owners and grant recipients. The state directory and its ancestors can grant ordinary Modify access to other accounts. Crucible refuses grants that control a child path or the directory's permissions (`DELETE_CHILD`, `WRITE_DAC`, `WRITE_OWNER`, or `GENERIC_ALL`) and any write grant to other accounts on `watcher/` or its files.

A refused registration reports the affected path and the owner or grant that failed the check. The dashboard warns about disabled hooks while a hook is registered. Wait registrations still work.

### Operating Crucible

Run `crucible superagent install <name> --tool codex --project '<project id>'` as the owner. Choose the tool and scope for the listener. Setup installs `superagent` by default and adopts a registration already using that name. The existing `watch wait` command works without credentials. Install prints the skill location and the path to the owner-only token file outside the repository.

Setup and `superagent install` record the bundled file hash in the installed copy. `superagent install` accepts a copy that matches the bundle or the last installed hash. Use `--keep-skill` to register the superagent and leave its skills folder untouched. Install and refresh keep a sibling backup when replacing a copy and print its path. `crucible update`, activation and `crucible doctor --fix` refresh older copies whose files still match the recorded hash. Doctor names copies with local edits or no recorded hash. To replace one explicitly, run `crucible superagent refresh-skill --tool <tool>` from the owner terminal.

`superagent scope <name>` narrows or widens where an installed identity listens without reinstalling it: `--project <id>` or `--all-projects`, `--goal <id>` or `--any-goal`, and `--events <a,b>`. The token, permissions, connected chat, delivery position and history stay. Narrowing drops the identity's queued and offered events outside the new scope and releases its claims on them, so another identity can answer them; widening offers every open hold the change brings into scope, also one it read past before. It refuses while owner or start authority remains outside the new scope; revoke that first with `superagent permissions`. The owner runs it in their own terminal or through the dashboard's authenticated action route (`superagent-scope`). An identity with owner authority runs it with `--as <name>`: on its own registration with owner authority for any project, on another's with owner authority for all projects ([parity](#parity-under-owner-authority)); a connected chat without `--as` cannot. `watch unregister` and `watch register` on an identity's registration refuse and name this command. The action log records the change.

`superagent remove <name>` revokes the token, removes the notebook, releases claims and cleans up the unchanged skill copy if it has no other users. It removes registrations and schedules created with a new identity. An adopted registration keeps its scope, delivery position, acknowledgements and schedules. The action history remains available to the owner.

For manual listening, set `CRUCIBLE_SUPERAGENT_TOKEN` to the contents of the token file. A manual listener outside a chat gives its session one `CRUCIBLE_SUPERAGENT_RUN` UUID and reuses it across its commands. A connected chat never sets it: Crucible derives the run from the chat's session ID, so every shell of that chat shares its claim and another chat stays fenced. Inside a chat, an explicit run that differs from the session's is refused at `claim` with a message naming the variable. A refused `claim`, `answer`, `release` or `complete` exits non-zero and prints `Refused, nothing changed: <reason>`; with `--json` it prints `{"status":"refused","reason":...}`. An `answer` that fails after its decision was recorded prints `Failed while applying the decision, so it may be partly applied` instead (`"status":"failed"`): read a fresh brief. An event addressed to one identity (a start request or reminder) cannot be briefed, claimed or completed by another. Automatic wakes receive the run, and `CRUCIBLE_SUPERAGENT_WAKE`, in their environment. Superagent commands use `--as <name>`. Crucible refuses owner commands when it finds a wake environment marker or Windows wake membership evidence. Choose `--project`, `--goal` and `--events` at install to narrow the registration. Select the same state for the listener, its schedules and its commands.

The initial grants are `status`, `reports` (including `conversation` and `superagent brief`), `watch`, `answer`, `recheck`, `restart` and `note`. The watcher grant covers reading the superagent's own registration, managing its claims and completing reminders. `restart` uses `run --intake` to restore the Factory worker. The owner can inspect permissions with `crucible superagent permissions <name>` and change them with `--grant <comma-list>` or `--revoke <comma-list>`. Optional grants cover `cancel`, `discard`, `dismiss`, `pause`, `resume`, `manage`, `schedule` and `start`. `pause` and `resume` control goals; `manage` pauses and resumes superagent listeners. Delegating a retained draft, publication, other identities, worker prompts, splits that file a remainder, narrowing approval and decision revocation require the owner. A refusal names the missing grant and shows the grant command when it applies.

Grant `start` from the owner terminal with `crucible superagent permissions <name> --grant start --project '<project id>'`. Choose a registered project with configured checks that the listener can see. The grant records SHA-256 hashes of the check configuration and worker policy. The policy includes effective permissions and qualified backend commands, including Codex's native sandbox settings, plus the ticket destination, architecture house rules and effective triage auto-apply setting. Without a Codex role, granting only locates each CLI: it needs no sign-in, which is checked when work starts. The grant pins the project's repository and target too. When the target, checks or worker policy move after the grant, `setup status` and `superagent list` report the grant as stale with each changed field (for example `target main -> dev`, `checks`, `worker permissions`) and the owner's fix, and intake refusals name the same fields. The grant also stores the approved check commands and settings, so a stale grant names each difference (`checks (lint added (npm run lint); test command npm test -> npm run test:fast; coverage removed; timeout 600 -> 900)`) in `setup status` (`checkChanges` in the JSON), `superagent list` and the intake refusal. A grant from an older release has no copy: Crucible looks for the approved version in the last 50 commits of the project file on the target branch, and otherwise lists the current checks and says the approved commands were not recorded. When a delivered goal's commit changes the project file's checks so that a grant becomes stale, Crucible queues one escalation at that delivery to the superagent holding the grant and to the owner's dashboard. It names the goal, what changed and the dashboard or `superagent permissions` re-approval. The delivery is never blocked, and re-approval stays the owner's: a superagent cannot loosen its own checks. Checks the Runner passed in a Delivered goal (same command and budget) count as run for `setup status`; a check without such a run is listed as having no passing run with its current command, and `setup status --verify-checks` in the owner context runs it once. A Codex worker policy is compared only once its backend is qualified; until then the grant shows as not verified. The stale `fix` and the intake refusals point to the dashboard Superagent page first, then to the CLI command. One change does not make a grant stale: a grant approved while the project was a bootstrap repository (no `checks` yet, `bootstrap` set) carries over, once, to the checks declared by the project's own delivered setup ticket (the Crucible-assigned `gateSetup` ticket of one of its goals) when the repository, target, worker policy and the check settings besides the commands (clean checks, timeout, budget) are unchanged and the project file is exactly the file that ticket's delivery committed. The next request from that identity stores the new checks hash and logs `carry start grant`. Any other checks change, including any edit to the project file after that delivery, or a setup ticket that was not delivered, still makes the grant stale.

To move a project to a new target branch, change `target` in its `crucible.json` on that branch and switch the registered checkout to it. The project keeps its id and goals: re-running the owner's `start` grant moves the registered project to the new target and pins it, and new requests go there. Goals admitted before the move keep delivering to the target they were approved for, also after a restart, and the dashboard, ticket comments, spend and worktree cleanup keep showing and handling them on that target. A plan approved before the move but not started is refused at Start with "The project moved to <target> after this plan was approved": start work again so it is planned on the new target. A console chat draft records no target, so it follows the project to the new one. Run again and Continue dependent tickets on a goal from before the move say the project moved; open a fresh request instead. Setup status names the stale grant of the asking chat's own identity first. A legacy Runner project with assignments cannot move. If several registered projects claim the same `crucible.json`, `intake` and `submit` pick the one whose id the file names.

Pass the registered project file path to `submit --as <name>` or fresh `intake --as <name>`. Crucible reads the registered configuration at admission and retains the matched policy with the request. Permission flags, intake replies and other retries require the owner, or owner authority the owner delegated to the identity. The superagent can retry its own retained intake while its first planning turn never started a run, for example after the worker failed to launch: run `crucible intake <project file> <original request file> <intake id> --as <name>` with the original request text after the first command has exited. The retry needs the current start grant and the same checks and worker permissions that were approved when the request was admitted. The action log records it as `retried`. If checks or policy changed, review the changes and run the printed re-approval command. Use `--revoke start --project '<project id>'` to revoke the grant for that project.

The owner can delegate owner authority over goals to a named identity: `crucible superagent permissions <name> --grant owner --project '<project id>'` for one project from the owner's own terminal, or `--grant owner` without `--project` for every project. In the dashboard, the permission editor's Owner authority list offers each registered project and all projects (a project-scoped listener only its own project), and saving grants or revokes exactly the ticked ones. It is off by default. With it, goal and hold control the identity's other permissions do not cover runs under `--as <name>` as the owner would: `intake` and `submit` (fresh, continued or retried requests, with permission flags), `delegate`, `send`, `amend`, `pause`, `resume`, `cancel`, `retry`, `narrow`, `recheck`, `run`, `discard`, `dismiss`, `land` and `project archive`/`unarchive`. Its planning replies through `superagent answer` count like the owner's, so they also start a settled plan, as the owner's own `crucible superagent answer` without `--as` does. Under one project's delegation, a command must name that project through its registered project file (whose id, repository and target still match the registration), `--intake`, goal or project id. Delegated `intake` and `submit` take checks and worker permissions from the registered project file as it is on disk, as the owner's commands do, not from the hashes a start grant approved. Every file a delegated command reads, including a `--retry-report`, must be a regular file without credentials; JSON files are also checked after decoding escapes. Commands that act across projects (other identities, owner grants, scopes, watchers, schedules, the dashboard, the whole-Factory pause) need owner authority for all projects; see [parity under owner authority](#parity-under-owner-authority). The action log records each delegated command under the identity's name with the decision `As owner` and its project; the holds it settles and the claims it overrides are attributed to the identity too, marked `authority: "owner"` in `superagent log --json` and `as owner` in the text log, never to the owner. The queue log records `grant owner` and `revoke owner`. `--revoke owner --project '<project id>'` removes one project and `--revoke owner` removes all of them; `superagent list` shows what remains. A project-scoped listener can hold owner authority only for its own project; an identity widens its own scope first (`superagent scope <name> --all-projects --as <name>`). Without delegation, a connected chat still cannot act as owner. Because a connected chat without owner authority cannot grant it to itself, setup asks for it before any chat connects: install question Q16 (`all` grants it for every project) and the `superagent.owner` stage of `crucible setup status`, which is done once an identity holds it for the project, declined after `crucible setup decline owner`, and otherwise names the grant command for the owner.

#### Self-approval under owner authority

Owner authority for a project is also the identity's right to settle its own grants for that project; there is no separate permission. From its connected chat, with `--as <name>`, an identity holding owner authority for project P can run `crucible superagent permissions <name> --grant start --project '<P>' --as <name>` to re-approve its own stale start grant, and `--grant <a,b> --revoke <c> --project '<P>' --as <name>` to change its own permissions. `--reason '<why>'` is optional (the log then reads `no reason given`). Permissions that act across identities or projects (`manage`, which pauses any superagent) are never self-granted under owner authority for named projects; only owner authority for all projects covers them, and the refusal says so. Nothing about the change is refused: removed or weakened checks, changed commands, lowered coverage or mutation limits, a grant with no recorded check commands, and a changed repository, target or worker permissions are all re-approved. It is refused for a project outside the identity's owner authority and without `--as`. It also grants its first start grant for such a project (logged as `First start grant` with the checks it approved). Granting or revoking `owner` and another identity's permissions go through the owner's own path, below.

Permissions are global, so a project-scoped owner authority must not let an identity change them for other projects. An identity changes its permissions other than `start` only when its owner authority covers its whole scope: owner authority for all projects (`--grant owner` without `--project`), or a registration scoped to exactly that project with owner authority for that project only. Otherwise the command is refused with a message that says how the owner can widen it, with `--grant owner` for all projects, or by scoping the identity to the project. Changing `start` for the project needs only owner authority for it.

Each use is recorded in `superagent log` as `self-approve start` or `self-change permissions` under the identity with its reason, the old and new permissions, and for a re-approval the check commands before and after, the changes, and any removed or weakened checks (`Weakened:` line). The dashboard shows a notice for each until the owner marks it handled; it is a record, not a gate. `superagent list`, `setup status`, the resume digest and the stale-grant notice name this route when the identity holds owner authority for the project, and otherwise say the owner can grant it (`--grant owner --project <id>`).

#### Parity under owner authority

Owner authority is the owner's opt-in for parity: an identity holding it does, with `--as <name>`, anything the owner can do from a terminal, so a change the owner asks for in the chat never comes back as "only you can make this change" (ARCHITECTURE.md invariant 14).

- **Its own reach.** With owner authority for any project, an identity widens or narrows its own scope (`superagent scope <name> ... --as <name>`) and grants or revokes its own owner authority (`superagent permissions <name> --grant owner [--project <id>] --as <name>`), within the rule that owner authority stays inside the scope. A command outside its owner authority is refused with exactly these two commands.
- **Its projects.** Goal and hold control, its own `start` grant and permissions (above), `project remove`, worker prompts (`superagent answer <event> {"answer":"approve"|"decline"} --as <name>`, as the dashboard's Approve or Decline) and tickets already satisfied or superseded on the tracker (`{"answer":"close"|"dispatch"}`).
- **All projects** (`ownerProjects` holds `*`): every owner command as the owner's, including another identity's permissions and owner authority, `superagent scope|limits|remove|reset-session`, `superagent pause|resume` (lifting a wake safety stop), `watch register|unregister` and schedules for any registration, `project remove --remove-identity`, and installation-wide `pause`, `resume` and `uninstall --stop-only`.

`setup`, `update`, `doctor` and `install` already run from a connected chat without `--as`, as onboarding needs, except that setup cannot grant owner authority there. The installation-wide `pause`, `resume` and `uninstall --stop-only` act on every Factory state of the installation, so the identity needs owner authority for all projects in each of them.

Each such command is logged under the identity with `authority: "owner"`. A successful one that changes who may do what (permissions, owner authority, scopes, limits, removed identities or projects, watcher registrations, the whole-Factory pause) also records `act as owner` with the command line, and the dashboard shows a notice for it until the owner marks it handled: a record, not a gate. Setup (`crucible setup`, Q16) still cannot grant owner authority from a connected chat, because setup runs without an identity.

Before planning launches, Crucible checks the available architecture house-rule files and their SHA-256 hashes against the start snapshot. If a file was added, removed or changed, planning refuses to start and names the affected paths. Restore the approved files to retry the retained intake, or review the changes and re-approve a new request.

Crucible resolves the legacy Copilot model and reasoning effort when preparing the invocation and reads the global owner-response timeout when preparing an outcome that inherits it. These settings are resolved at run time and fall outside the start snapshot.

The permission listing and the **Superagent** page show approved projects. `crucible superagent list --json` includes their snapshots. The action log records grants, revocations, admissions and refusals.

Superagent intake and submission refuse text containing the token of any registered superagent or an owner credential from the selected state before retaining the request or filing a ticket. Conversation reports redact recognized credentials from displayed text. Other pasted secrets may appear in conversation reports.

#### Connect the owner's chat

The owner's Claude Code, Codex or Copilot CLI chat can receive holds and events. The identity's `--tool` selects the chat's CLI. Each CLI exposes the chat's stable session ID to its shell commands (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, `COPILOT_AGENT_SESSION_ID`), so connect from the chat itself:

- **Claude Code** chats are addressed by their current name, which Crucible looks up by session ID before each send, because Claude Code renames sessions. Each attempt reads `claude agents --json` again and addresses the name the recorded session ID has now. If Claude Code still refuses a name as not found, Crucible reads the listing once more and retries once under another name the session answers to, then stores the name that worked as the connection's session. A session the listing no longer knows, or a listing that cannot be read, is never retried by its old name: the chat counts as unreachable, the Superagent page shows **Chat unreachable** with the failure after the first failed send, and one `banner` event per superagent (warning key `chat-unreachable:<name>`) carries the failure and the command `crucible superagent connect --session "<current name>" --as <name>`. While the chat is unreachable its events do not escalate for a missed pick-up, unless another superagent that received the same event missed its own window; the pick-up window restarts once the chat connects again or a send reaches it again. Connecting again drops any replacement notice owed to a chat that is the connected one or no longer exists.
- **Codex** chats are addressed by thread ID. Crucible runs `codex queue --thread <id> --message <text>`, which puts the message in the thread's queue; the open chat starts it when its current turn ends, and a closed chat finds it when resumed.
- **Copilot CLI** has no command that writes into another session, so connect installs a user-level extension at `$COPILOT_HOME\extensions\crucible-chat\extension.mjs` (default `%USERPROFILE%\.copilot`). Extensions load only in experimental mode and after the owner approves the launch, so resume the chat with `copilot --experimental --resume <session ID>`, approve **Launch extension "crucible-chat"** (always allow it in any folder) and connect again; connect says so when the extension is not running in the chat. Every Copilot CLI session in experimental mode loads the extension, but it stays idle until connect marks its session as the connected chat. It then takes messages from `$COPILOT_HOME\crucible-chat\inbox\<session ID>` and sends them with an automation source, so they start work like a user message but carry no human authority. Without experimental mode, use automatic waking instead (`--launcher`).

Name the running session and select the watcher state. Run `crucible superagent connect --session "<session name>" --as <superagent>` from the chat, in the owner context to use the installed credential, or from the scoped context with its session credential. Each identity has one connected chat. Connecting a different session sends a replacement notice to the previous chat. Holds and events reach only that chat. When both chats' session IDs are known, `crucible setup status` run from another chat reports the chat stage as missing and explains how to reconnect. Dashboard actions remain the owner's even when the connected chat started the dashboard (for example `crucible dashboard --ensure` during onboarding): the dashboard's owner key authorizes them, and the commands it runs drop the chat CLI and superagent markers.

A connected chat cannot act as owner without its identity. Goal and hold control, hold answers and permission changes without `--as` are refused from it, even after the person approves in the chat, and each refusal is logged in `superagent log`; the chat uses `--as` with the permissions or owner authority the owner granted. Crucible recognizes the chat three ways: by the chat CLIs' markers (`CLAUDECODE` and `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, `COPILOT_CLI` and `COPILOT_AGENT_SESSION_ID`), by the chat's own CLI process, which `superagent connect` records, and by any live chat CLI process above the command (`claude.exe`, `codex.exe` or `copilot.exe`, or Node running `@anthropic-ai/claude-code`, `@openai/codex` or `@github/copilot`). So a command below the chat's process is refused even with the markers unset or changed, and any command below a chat CLI process without a session ID is refused while a chat is connected. Another chat with its own session ID, a terminal and the dashboard still act as owner. Connecting records every chat CLI process above the chat and keeps them while they live, so a session that started the chat, and a previous chat after the owner connects a new one, are refused too until they exit. A process detached from the chat, or a chat restarted since it connected, is recognized only by its markers; the boundary against the owner's own OS user is not a security boundary.

After `/clear` in Claude Code the window gets a new session ID but stays the same process, so it is still the connected chat: a cleared conversation cannot be told from a chat that changed its own session ID, and the guard does not accept it. `setup status` and the guard share one match rule (`chatMatch`), so `setup status` reports `chatHere: true` with `chatMatch` (`process`, `session`, `unrecorded` or `unidentified`) for the same window, and a refusal names the identity and the match, for example "this window counts as the connected chat of superagent: it runs in the same process as that chat (process ancestry)". The owner then continues on the dashboard Superagent page, which needs no command: it grants a per-project `start` (Grant start for a project), re-approves a stale one (Re-approve start for a project, which captures the project's checks and worker policy as they are now, as `crucible superagent permissions <name> --grant start --project <id>` does) and sets the other permissions and owner authority.

Crucible sends the registration's events into the connected chat as peer messages. Each starts with `Crucible:` and includes `event <id>`, the event kind, project, goal, ticket, reason, and the `superagent claim` and `superagent answer` commands. A warning also shows its warning key and, when it has one, its dashboard text. Replacement notices also carry an ID. Delivery is at-least-once. If the worker exits after sending and before recording confirmation in the watcher queue, it can send the same message again. The chat can recognize duplicates by their event IDs. A hold resolved by another listener before delivery is skipped. Claim the event by its existing pick-up deadline to avoid an owner phone escalation. Events that carry content the chat needs (writer requests, start requests, resolved holds) still arrive one by one, and so do escalations, warnings, scheduled reminders and progress, which a summary would hide. An ending of a delivered goal needs no pick-up: when the Factory observed the goal as delivered (the ending's own state; Crucible does not re-check a commit), it settles the event as handled (`auto: delivered, commit <commit>` when the event carries one), does not send it to the chat, and never escalates it; the resume digest adds the commit the store holds; an escalation whose event was handled or whose goal ended closes on its own. An event in a registration's project and kinds is enrolled for that identity at its next heartbeat or command even if it was raised while the identity was not listening, and a project the identity holds owner authority over (`ownerProjects`) is always in scope for its registered kinds, so `claim`, `brief` and `answer` succeed on it. Crucible sends no chat message for an event that `claim` by that chat would refuse. An escalation raised by superagent S (`notify escalate --as S`) is never delivered to S as an event and never enters S's queue. When the owner has no subscribed device, the connected chat receives it once as a plain `Crucible: needs you` message without `claim` or `answer` commands, and `notify escalate` and `doctor` warn about it. `watch ack` prints `acknowledged <event>`, with `; owner copy kept open` for an escalation. `watch ack` and `superagent` commands apply one scope rule to an escalation: it matches the identity's events, project and goal whatever its age, and a refusal names the excluded part, such as `its project is other, not sample`. A goal's ending is reported once. `crucible update` and a restarted detector report it again only when the goal's final state changes, for example Stopped to Delivered. Downtime is not lateness: Crucible records when the Factory was off (the dashboard detector stopped reporting for more than three minutes) and while `<state>/factory-pause.json` says `paused` (the installation-wide pause), and pick-up and handling deadlines do not count that time. After a boot or a resume they also wait a 15-minute grace period, so no escalation fires for time the machine was off. A superagent whose chat has three or more queued ownership, stalled or ending events gets one `Crucible: resume` message for them in place of one message each; after a real absence (recorded Factory downtime, a chat that could not be reached, or a chat that connects after more than 15 minutes of silence) any number of them go as that one message. Silence between a chat's own commands is not an absence. The message lists only events the digest covers, so every other event still arrives by itself. `superagent resume --as <name>` clears the pending catch-up. `crucible superagent resume --as <name> [--json]` prints the same digest on demand and clears the pending catch-up, changing nothing else: Factory downtime and worker exits since the identity was last away, goals that ended while away with their verified commit, holds that need a decision oldest first with the claim command, holds waiting on another goal or a time, owner-only blockers (stale start grants with the one-click dashboard link), and the next recommended action. `crucible superagent resume <name>` with a name still resumes a paused listener. `superagent connect` with an existing session name is idempotent.

For Claude Code, the default sender runs a short headless `claude -p --allowedTools SendMessage` call. Claude Code holds a peer message for manual approval when the sender's permission-mode class (bypassing or prompting) differs from the chat's, so `superagent connect --accept-messages` sets `"crossSessionInbound": "accept"` in the chat's Claude Code user settings (`CLAUDE_CONFIG_DIR`, else `%USERPROFILE%\.claude\settings.json`) before its connection test, keeping every other key. The setting covers all of the owner's Claude Code sessions, not only Crucible's messages, so pass the flag only after the owner agrees. Only user, managed or `--settings` values can accept messages; project settings cannot. Connect never replaces an existing `hold` or `refuse` and never rewrites unreadable settings. Without the flag, or when it cannot apply it, connect reports the step in `warning`, and `crucible setup status` run from that chat shows `superagent.chat.inboundWarning` (it reads user settings only). To accept by hand, run `/config` in the chat and set **Messages from your other sessions** to accept. Accepted messages still cannot answer permission prompts or run slash commands. If a send fails or is held, the **Superagent** page shows `chat unreachable: <reason>`. Crucible retries with increasing delays and the existing listener paths remain available.

To override the Claude Code sender, set `"superagentChatCommand": {"executable": "<native executable>", "args": []}` in the global `config.json` or the file selected by `CRUCIBLE_CONFIG`. Crucible appends the session name and full message as two arguments. The command must exit zero and emit Claude Code stream JSON showing exactly one `SendMessage` call with the session name in `to` and the full message in `message`, followed by its successful tool result and a final result with `is_error: false` and `result: "CRUCIBLE_MESSAGE_DELIVERED"`.

#### Start work through a superagent

When a project has a connected superagent (chat connected, listener not paused) that holds its `start` grant, **Start work**, **Ask the Orchestrator**, **Re-plan** and the other compose suggestions send to it. The composer's primary button reads **Send to <superagent>**; **Send to the Orchestrator directly** creates an owner intake as before. Sending queues a `start-request` event for that superagent only, carrying the project, the text, the goal or ticket the suggestion came from and the Start work form's Existing work item, and delivers it to the chat like other events. The superagent claims it, runs `crucible intake <project.json> <message.txt> --as <name>` (with `--issue <URL>` when the request names an existing work item; the dashboard resolves the item against the project's tracker as the direct route does and refuses one that route would refuse) or asks the owner a question, and completes it with `--intake <id>`; the Superagent page and the goal then link the request to the goal it started. Crucible accepts only an intake that identity started in the request's project (under its start grant, or as owner where the owner delegated owner authority for the project), so a request never claims the owner's or another superagent's goal. A request whose text holds a superagent token or an owner credential is refused before it reaches the chat. Without a connected superagent, with a paused or unreachable one, or when its grant is stale, the composer says why and sends to the Orchestrator directly. If the superagent misses its pick-up deadline, the dashboard warning offers **Send to the Orchestrator directly** with the same text. Sending it directly, or **Mark handled**, closes the request, so a late pick-up cannot start the same work twice.

The goal's **Superagent decision** link opens `/superagent?decision=<key>` with that decision first, scrolled into view and focused, its Action log entry open and highlighted, and links to its event and goal. The key is the event ID and action, so it stays valid as the log grows; a plain log ID still opens. A decision that has left the recent log shows `Decision <id> is not in the recent action log`. The `decision` and `event` parameters survive sign-in: a sign-in link works on any dashboard page and keeps its path and query, and a signed-out browser returns to the page it was sent to after signing in on the same device.

#### Handle events

1. Use the event ID from a connected chat or an automatic wake, or take an event from `crucible watch wait --name <name> --as <name>`. Claim it with `crucible superagent claim <event> --as <name>`, then read `crucible superagent brief <event> --as <name> --json`. The brief gives the goal, ticket and its reviews in order, findings, proposal, cause of the hold, waiting tickets, earlier owner decisions in the same project and finding class, steering paths, available commands and recent personal notes.
2. Use `crucible superagent answer <event> <decision.json> --as <name>` with `{"answer":"<offered ID>","reason":"<evidence>"}` for a ticket hold. Crucible checks the offered text against the live ticket. Use `{"decision":"<full text>","reason":"<evidence>"}` for a planning reply; planning questions offer no answer IDs. A planning question that stays unsettled after three identical answers in a row, however the Orchestrator words it, is no longer offered to a superagent (its brief names `crucible notify escalate`, and `answer` is refused): the person answers it from the dashboard or the terminal without `--as`, and a different answer starts the count again. When the superagent's own start grant admitted the request and still holds with the admitted checks and worker permissions, its planning replies count like the owner's: `proceed` on a route question starts a settled brief, and `start` on a settled plan starts it, and on a settled plan whose delivery start ended it issues the start again from the same plan. The answer itself admits the delivery workflow, after checking the grant again. When the settled plan depends on another goal of the project that has not landed, the answer is a success, not an error: it exits 0, records the decision as handled and prints `<event> waiting on goal <id>` (`--json`: `status` `waiting`, `goal`, `title`, `message`). The plan starts by itself once that goal is delivered and returns to the owner if that goal ends without landing; `crucible delegate`, `crucible run --intake` and `crucible intake` report the same wait as `{"status":"waiting","goal":...}` and exit 0. If that admission fails, the answer reports the error; retrying the same answer while the grant holds admits it. Otherwise a reply that settles the brief leaves the draft for the owner to start. The start counts only while the identity keeps the credential it had at admission, the grant's checks and worker permissions are unchanged, and the listener is not scoped to another project or to one goal; the brief offers the start only then, or under owner authority for the project. Delegated owner decisions also show on the dashboard as answered by the identity as owner, and the dashboard's Action log marks them `(as owner)`. An answer to a planning conversation the owner dismissed is refused with `The owner dismissed this planning conversation`. When the owner starts a plan that waits for the go (**Start** in **Needs you**, `crucible delegate`, chat `/implement`, or a go-ahead reply such as `start`), the start answers its question: the goal leaves **Needs you**, the planning hold and the events raised for it close, the owner's answer is recorded, and a superagent holding the claim gets `hold-resolved`. A refused start leaves the hold and its claim as they were. A question the Orchestrator leaves open while it starts work on its own stays answerable, also after **Retry** of a failed start. The owner also takes questions that need their terminal. For evidence now available on the same candidate, use `crucible superagent recheck <event> --reason <text> --as <name>`. Retry the decision shown in a fresh brief's `pendingDecision` using the same inputs. Expiry abandons the claimant's saved intent in the audit and lets the owner or a new claimant choose an answer for a hold that remains open.
3. Use `crucible superagent complete <event> --reason <text> --as <name>` for processed reminders, warnings and run notices. For a `start-request`, add `--intake <id>` with the intake you started for it (Crucible refuses another identity's or the owner's intake); the dashboard then links the request to the goal. Use `crucible superagent release <event> [--as <name>]` to hand back a claim; the hold keeps its handling deadline. Use `crucible superagent defer <event> --as <name> --reason <text> (--until-goal <goal-id> | --until <time>)` on a claimed owner hold to park it on purpose. `--until-goal` takes a goal the watcher shows as running, other than the hold's own; a mistyped or ended goal is refused. `--until` takes a date and time with its zone, such as `2026-01-31T09:00:00Z`. The deferred hold does not escalate, the dashboard shows `Deferred: <reason>` (a settled plan moves from Needs you to drafts as `waiting on goal <id>`), the owner can always answer it, and it returns as a normal event with fresh pick-up deadlines when the goal ends (whatever its result) or the time passes. The identity needs the same `watch` permission and scope as for a claim, and a new claim ends the deferral. The owner can replace a claimant's answer while the hold is open. The action log records the override, and a retry of the same ruling uses the same update ID after a crash. `watch ack` acknowledges watcher receipt and the Superagent page tracks completion. A settled plan whose brief lists another goal of the project as a dependency waits for it without any defer (the planning turn lists the project's other open and recent goals with their status, so "once X is delivered" names that goal's ID without asking the owner for it): starting it (an `answer`, the dashboard Start, `delegate`) is refused with the goal's ID and title, the request shows `Plan settled; waiting on goal <id> to land` (`status --intake` reports `WAITING_ON_GOAL`) instead of planning, the start is retried by itself when that goal is delivered (the store's delivered ticket settlement decides first, the watcher's record is the fallback), and the request returns as a hold when that goal is cancelled, fails or never starts. A reply to the waiting plan ends the wait and re-plans it, so it never starts unapproved. A plan a superagent admitted is returned to the owner as a hold instead of started when that identity's start grant no longer holds by then. An unstarted plan with such a dependency is listed as waiting on the goal, not under Needs you, and raises its event when the goal ends.
4. `crucible superagent note <text> --as <name>` appends a private superagent notebook entry. Each brief includes the latest 32 entries, newest first. `crucible superagent log [--as <name>] [--json]` shows the most recent 256 actions within a 512 KiB budget, with actor, time, event, action, result, full decision and stated reason. A superagent sees its own entries. The owner sees all entries and can open a ticket's **Superagent decision** directly from the dashboard.

Any authenticated command refreshes liveness. A wake reports liveness when the agent opens its session. `watch wait --as <name>` refreshes while waiting and at event delivery. `crucible superagent heartbeat --as <name> --json` prints the name, last heartbeat and listening status. Heartbeats from the claimant session renew a live lease and move its handling deadline forward. Defaults are ten minutes for pick-up, sixty minutes for handling and two minutes each for the lease and listening window. Set them at install with `--pickup-seconds`, `--handling-seconds`, `--lease-seconds` and `--listening-seconds`. When a deadline passes, the dashboard marks the event **Unhandled** and records an `escalation`. Registrations that receive `needs-owner` get escalations in the same scope. The hold keeps its own owner response deadline. Use `crucible watch register --name owner-alerts --events escalation` for a dedicated escalation registration.

A held ticket needs no enrolled event for a superagent to act on it. `crucible recheck --intake <goal> <outcome> --reason <text> --as <name>` (final review: omit the outcome) re-checks it when the identity holds `recheck` and the goal is in its scope, or holds owner authority for the project; the action log records the identity, goal, ticket and reason. When the hold has an open event, the command enrols and claims it for the caller and settles it like `superagent recheck <event>`: another identity's live claim or a pending decision refuses it, naming the claimant. With owner authority for the goal's project, `crucible send <goal> <message.txt> --reason <text> --as <name>` is **Ask the Orchestrator**, logged as an owner-authority action. It picks the goal's one live Orchestrator session (`crucible status --intake <goal>` lists them under `orchestrator`, each with its session ID and `live`) and names the choices when several are live; the request ID is derived from the goal, session, message text and the number of sends the session has already taken, so re-running the same `send` after a pending answer (exit 2) never sends twice, while a later message repeating earlier text ("continue") is a new request; the long form `send <goal> <session-id> <request-uuid> <message.txt>` and `--request <uuid>` set the ID yourself. `send` reaches only a goal's live interactive Orchestrator foreground. A goal on the Temporal route with none (the usual case) has no session to message: `send` exits 3 with `status: unavailable` and the route that works, `crucible intake <project.json> <message.txt> --as <name>`, which is what the dashboard's Ask the Orchestrator sends (write the goal, ticket and question into the message). A hold brief for an owner-authority holder lists the ready `send` or `intake` line in `commands`. An identity releases a claim it made under an earlier run with `crucible superagent release <event> --as <name>`; another identity's claim stays fenced. Permissions, start-grant re-approval, identities, the dashboard owner key and setup stay owner-only: a refusal names the missing permission or scope and the owner command or dashboard Superagent page that grants it, and a start grant that changed is re-approved with one click there.

The **Superagent** page uses the same queue as the CLI. Both layouts show the detector heartbeat, listeners and scope, latest wake result, standing session, limits, permissions, deadlines, schedules, claims and activity. Sign in as owner to pause or resume a listener or schedule, release a claim, change permissions or limits, reset a standing session, or remove a superagent. `doctor --json` reports `superagents.configured`, `superagents.listening`, `superagents.reachable` and `superagents.activeGoals`. A superagent is reachable as the page decides it, by one shared function: its chat is connected and has reported no failed delivery (**Chat connected**; a chat sends no heartbeat), it has a listening session, or it wakes automatically. The **Superagent listeners** row says how each is reached, such as `1 of 1 reachable (chat connected)`. It fails when goals are running and every configured superagent is paused, has an unreachable chat, has paused waking, or has neither chat nor listener; the row names the fix for each (resume it, reconnect the chat, or connect a chat or run `watch wait`). A failed delivery to a chat also stops it from deferring the owner's escalation, so the owner is reached at the pick-up deadline. It names each paused listener with who paused it and when (`paused` in JSON), and the page shows **Paused by** the owner or the identity.

The owner can also pause and resume a listener from the terminal with `crucible superagent pause <name>` and `crucible superagent resume <name>`. A superagent identity runs the same commands with `--as <identity>` when it holds `manage` (off by default; grant it with `crucible superagent permissions <identity> --grant manage`). It may pause or resume any listener, its own included, and resume itself while paused. Its resume does not lift a wake safety stop (a run beyond its maximum duration or repeated launcher failures); only the owner's resume does, or one run by an identity with owner authority for all projects, which acts as the owner. Without `manage` the command is refused with the grant command, and the listener stays as it was. A connected chat cannot run them without `--as`. Each pause and resume, from the terminal, an identity or the dashboard, adds `pause watcher` or `resume watcher` to `superagent log` under the name of whoever did it (`owner` or the identity). `--json` returns `name`, `paused`, `changed` and, while paused, `pausedBy` and `pausedAt`; a listener already in that state is reported unchanged.

Superagent and schedule commands accept `--json`. Install returns the identity and paths, list commands return arrays, permissions returns the grants, and mutations return a receipt. Superagent credentials are separate from dashboard sign-in.

#### Automatic superagent waking

```powershell
crucible superagent install lookout --tool codex --project '<project id>' --launcher auto --launcher-cwd '<directory>' --daily-check -- --skip-git-repo-check
crucible superagent limits lookout --min-interval-seconds 60 --runs-per-hour 6 --runs-per-day 24 --max-run-seconds 900
crucible superagent reset-session lookout
```

`superagent install` also adds a short standing-instructions block (load the crucible router, route changes through intake, never edit product code) to the tool's user instructions: `CLAUDE.md` in the Claude Code config directory, `AGENTS.md` in `CODEX_HOME` (default `~/.codex`) and `copilot-instructions.md` in `COPILOT_HOME` (default `~/.copilot`). Personal text in those files stays; `superagent remove` takes the block out again once no identity uses that skill. Crucible's own sessions on the same CLI read the file too, so the block applies only when the owner talks to the agent or it handles a superagent watcher event. A Codex home inside a Git repository is skipped, and Codex's `AGENTS.override.md` there takes precedence over the block. Updating Crucible refreshes an older Claude Code block to this wording.

For Codex, Claude Code and Copilot, `--launcher auto` resolves the native executable during install. The Copilot launcher uses the flags Crucible's Copilot workers use: `copilot --no-ask-user --experimental --session-id <uuid> --prompt <text>` opens or resumes the standing session. A wake counts only when the session's `session-state/<uuid>/events.jsonl` (under `COPILOT_HOME`) starts with that session and records this wake's prompt after the run began; a standing session whose journal is gone is replaced. Pass Copilot's tool permissions (for example `--allow-all-tools`) after `--`, as for the other CLIs. `--launcher auto` finds `copilot.exe`; for an npm install, pass the executable path. An absolute local executable path also works. The installation records that executable, the working directory, and any fixed arguments after `--`. Choose a working directory and harness permissions appropriate to the owner's approved commands. For Claude Code, omit the Codex-specific argument shown above. The dashboard uses the protected watcher hook path and a small environment with Windows and tool paths, the selected state, and the superagent identity. It sends fixed prompt text and the event ID on stdin.

The dashboard starts at most one run per superagent. An active run can take more events with an authenticated `watch wait --timeout 0`. Pending events wait durably for the next run. The defaults are a 60-second minimum interval, six runs per rolling hour, 24 per rolling day, and 15 minutes per run. Set them at install or use `superagent limits` or the Superagent page. The minimum interval pauses waking until it elapses. An hourly or daily cap, a run beyond its maximum duration or three consecutive launcher failures pause waking until the owner resumes it. The original event stays available and the dashboard queues an escalation. The Superagent page shows a superagent with automatic waking as **Wakes automatically** (**Awake** during a run) even without a listening session; one whose automatic waking is paused, or that the owner paused, shows in red (**Cannot be woken** or **Paused**).

The Superagent page keeps its right column short. **Events** lists open, claimed and escalated events first, expanded; with none open it says so in one line. Handled events collapse into **Handled (n)**, closed by default; opened, each is one line (kind, project, result, time) that expands to its full card. **Clear handled** hides the events handled so far from this page and **Show cleared** brings them back; it deletes nothing from the audit history and never hides an open, claimed or escalated event. The **Action log** is collapsed by default with its entry count and the time of the latest entry in its heading. Opened, it shows the latest 20 entries grouped by day, then **Show 20 more**. Consecutive identical entries (same identity, action, result and content) fold into one row such as `watch list × 14`. The filter **Decisions and changes** (the default) hides read-only actions (list, heartbeat, status, watch list); **Everything** shows them, and refusals are always shown. Open sections, the filter, the cleared events and the scroll position are kept in this browser across live refreshes and reloads, and a link to an event or a decision opens the section holding it. The page shows what the superagents did and decided; it is not where work is started or steered.

Crucible resumes the recorded session. A launcher that confirms the session is unavailable gets one fresh attempt within the same wake budget. Resetting the session clears the saved ID for the next wake. Other launch failures retain the prior ID and retry within the limits.

An owner-provided launcher for another compatible harness uses `--launcher <absolute executable> --launcher-protocol`. It reads the prompt on stdin and resumes the UUID in `CRUCIBLE_SUPERAGENT_SESSION` when present. On opening a session it writes a JSON line of the form `{"session":"<uuid>"}` to stdout. Exit 75 before reporting a session signals that the requested session is unavailable. Exit 0 after reporting the session signals success. Other output stays out of the watcher and action logs.

#### Schedules

```powershell
crucible schedule add daily-health --name lookout --cron '0 9 * * *' --note 'Review Factory health.'
crucible schedule add check-results --name lookout --at '2027-01-15T16:30:00Z' --note 'Review the latest outcome.'
crucible schedule list --json
crucible schedule remove check-results
```

The schedule name is distinct from the watcher name. Use five numeric cron fields in UTC, allowing wildcards, lists, ranges and steps, or an ISO 8601 timestamp with a UTC offset. The supervised dashboard emits one event per due entry. After downtime it emits one catch-up reminder and advances recurring schedules to the next future time. Once-only entries remain listed with a last run time until removed. Pausing an entry holds its next due time. Install with `--daily-check` to add a 09:00 UTC reminder. A superagent can list its own schedules and can add or remove them with the `schedule` grant. Entries name a local wait or superagent registration and can carry a plain-text note.

### Temporal setup

The default worker startup manages [the Compose deployment](../deploy/temporal/compose.yaml). PostgreSQL stores Temporal history. One-shot services apply the schema and create the `default` namespace. The project name remains `herdr-factory-temporal` and task queues keep their `herdr-factory` prefix. The loopback defaults are `127.0.0.1:7233` for Temporal and `http://127.0.0.1:8233` for its UI.

For a manual start, export `HERDR_TEMPORAL_DB_PASSWORD` in your launch environment. Choose a password for a fresh deployment or reuse its existing credential. Crucible-managed deployments default to the credential in `%LOCALAPPDATA%\crucible\temporal\postgres-password`. From the Crucible checkout with Docker running:

```powershell
docker compose -f deploy/temporal/compose.yaml up -d --wait
```

Keep the same credential in the launch environment when using it for a manually started deployment. For an externally managed server, set `HERDR_TEMPORAL_ADDRESS` and, if needed, `HERDR_TEMPORAL_NAMESPACE`. `HERDR_TEMPORAL_UI` sets the dashboard's Temporal link base.

Manually resetting a goal workflow in Temporal is unsupported because slot grants are not re-acquired on replay. Cancel the goal and start a new one instead.

### Release channels

Stable uses published `v<major>.<minor>.<patch>` releases from public `main`. Canary follows prereleases from public `canary` in core version, UTC date and sequence order. A daily tag such as `v1.4.0-canary.20261204` has sequence 1. Further canaries on the same UTC day receive the next sequence automatically, such as `v1.4.0-canary.20261204.2`. Setup selects stable without an extra question. `update --channel canary|stable` records the selected channel after activation. For specific releases, pass the version with or without the `v` prefix. A prerelease tag requires the canary channel.

`update --check` prints the installed and target versions or says the installation is current. The JSON plan includes `status`, `currentVersion`, `currentChannel`, `version`, `channel` and `tag`. An actual update prints the version transition before fetching and reports the activation, a one-line summary of the changed files (`--verbose` lists every file), the release notes and, last, one outcome line: the versions, the database backups and what restarted. A long step, such as preparing the target's workflow code to check running goals, prints `Still <step> (<elapsed> elapsed).` about every 15 seconds in `--dry-run` and in the real update (on stderr with `--json`), so a caller with a command timeout can tell progress from a hang; a release before this one prints them only from the next update on. The worker the update stops is recorded as an expected restart (`stopped by crucible update to <version>`), so doctor does not report its exit as unknown. The JSON result includes `backups`, `restarted`, `outcome` and `whatsNew`. [Update procedure](INSTALL.md#update)

Automatic checks are shared by doctor and the dashboard. They make at most one unauthenticated GitHub Releases request per installation per UTC day. The request names the public repository and sends no application, account, project or state data. Set `"checkForUpdates": false` in `.factory/installation.json` to switch them off. An explicit `update --check` looks up the release on demand.

`whatsnew` uses the last activation's previous version, or the installed version's section on a fresh install or after returning to an older release. `--since` selects an exclusive lower bound. Canaries of one version share a changelog section, so for them it lists the `changes/` entries added between the two activated commits. When nothing is listed, it names the release page of the tag. JSON provides `version`, `since` and `sections`, each with `changes` and `actions`. Actions and their `doctor --json` rows share a `check` key. The dashboard keeps **What's new** available until the owner dismisses that activation's notes. [Changelog](../CHANGELOG.md)

### Activation and migration

`npm run activate -- main` activates the checked-out release from a clean Windows installation on `main`. A locally available fast-forward commit or branch can also advance `main`. Finish or cancel all goals and resolve unconfirmed starts first; `crucible update` can instead carry running goals over to a release whose workflow code replays their histories ([Update](INSTALL.md#update)). Use `--state <directory>` for each custom state the script needs to inspect, even when its processes are closed. Close Orchestrators before activation, or use `--force` to leave them open during a fast-forward to a release with a compatible worker protocol. Orchestrator sessions keep their loaded code until reopened. On a failed activation the script attempts to restore the previous release and installation directories.

Activation records its worker stop as `activation` with the target version, restarts the idle workers and dashboards it stopped and starts the default dashboard. Rollback restores the previous checkout, dependencies and build, then attempts to restart the stopped workers and dashboards. If a restart fails, use the printed recovery command. Use [`crucible update`](INSTALL.md#update) for backups and restart handling when the previous release runs the activator.

Direct activation from an older release stops idle workers and restarts the default dashboard. For a custom state, its recorded task checks every five minutes, or run `crucible dashboard --ensure --state <directory>`. A failed build on the oldest predecessor can leave idle workers stopped. Use `crucible run --intake <intake-id>` to restore a worker for a retained intake.

The installation state records releases in `releases.json` after activation, with a UTC date identifier such as `2026.12.01` or `2026.12.01.2`, the full commit, activation time, previous identifier and recent changes. Published updates also record the installed version and channel.

Activation reports the target commit's recorded smoke delivery. See the [release smoke and guard replay procedure](ENGINEERING.md#release-smoke-and-guard-replay).

Channel switches use the same clean-checkout, idle-state and backup checks as other updates. Each activation records schema fingerprints for the Factory database and watcher queue in each known state. Update backs up both databases wherever they exist and records the release they came from. A downgrade checks the fingerprints recorded for the target release. Returning to stable uses the verified upgrade backup when fingerprints are missing or a schema changed. The backup must match any recorded fingerprints. Matching schemas keep the current databases. Restoring the backup requires confirmation and discards database work done since the upgrade.

An interactive start can move the old state home when it is idle. The migration leaves a junction to preserve paths. `npm run migrate-state` performs the migration on demand. `npm run link-cli` replaces the old same-checkout link and verifies the current command and its deprecated alias. Keep the junction. See [cleanup](CLEANUP.md).

| Maintenance command | What it updates |
| --- | --- |
| `npm run update` | npm dependencies, Temporal images and services, Codebase Memory, and the Temporal CLI and Herdr Core for local tests. |
| `npm run update -- temporal-cli` | Only the Temporal CLI fixture under `.factory/temporal-tools/cli`. |
| `npm run update -- herdr-core` | Only the pinned Herdr Core test fixture under `.factory/herdr-core/cli`. The test harness uses it when `HERDR_CORE_PATH` is unset. |
| `npm run update:skills` | Refresh the pinned upstream skills in a development checkout. Review the changes alongside the pinned role adaptations. |

## Local verification

The captured project contract sets the required delivery checks. The Developer supplies focused author evidence and commits a candidate. The Runner executes the required delivery checks and retains the results and revision bindings. The Verifier receives passing results and assesses acceptance and design where the checks leave questions open. The ticket retains suggestions for converting mechanical findings into checks.

| Stage | Runtime requirement |
| --- | --- |
| Candidate | Runs required fast, full and remote CI checks before independent source review. A failed or unexecutable command uses the ticket’s review allowance and sends the Developer its diagnostic. |
| Integration | Reconciles the current target and verifies the resulting candidate. Runs full checks and any fast checks that need fresh execution. Matching fast-check receipts can be reused. |
| Delivery | Records the observed update to the local target. Tracked edits or file collisions in a checked-out target can block it. |

`cleanChecks` defaults to true. Required checks run in a detached checkout. Set it to false when they must use the Developer's checkout. Missing tools or failed commands leave unresolved evidence for repair or a hold. A repaired candidate or changed environment can require another run.

`timeouts` accepts `developer`, `verifier` and `check` in milliseconds. Roles default to no deadline and checks to one hour. Use `0` to remove a deadline. `checkBudget.fastSeconds` and `checkBudget.fullSeconds` default to 120 and 600. These budgets produce warnings. The dashboard can also show that a check failed and then passed on the same candidate and base.

`concurrency` is an optional positive model capacity. Interactive Orchestrator startup needs capacity for at least two. `parallelism` defaults to `"auto"` and sizes admissions from machine capacity. An object with positive integer `maxParallelTickets`, `maxAgentsPerTicket` or `maxLocalJobs` sets the corresponding project bounds. The scheduler holds new starts after 60 seconds of continuous pressure.

### Agent cost budgets

Set `costBudgets` in the global `config.json` or the project's `crucible.json`. A project setting overrides the corresponding global default.

- `goal` limits total spend for a goal, including its planning and repair turns.
- `projectDay` limits spend for the project each UTC day. `machineDay` limits all projects on the machine each UTC day and belongs in the global file.
- Each limit accepts `tokens`, `usd`, or both. `roleShares` assigns a fraction of the goal limit to each listed role. For example, `"roleShares": {"verifier": 0.4}` caps Verifier spend at 40% of the goal limit.
- Dollar spend is always an estimate from reported token usage, never a provider bill. Crucible bundles the OpenAI Standard short-context rates for current Codex models (GPT-6.3 Astra, GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Sol, and GPT-6.1 Terra), GitHub's own AI Credit rates for Copilot (1 credit = USD 0.01; its OpenAI, Claude, Gemini, MAI, Grok and Kimi models by Copilot model ID, short-context tier), and the Anthropic API rates for current Claude models in Claude Code, including dated IDs and the `fable`, `opus`, `sonnet` and `haiku` aliases. Claude cache writes use the 5-minute rate, and Claude Haiku 5.5 uses its long-prompt rate. Global `costBudgets.prices` entries add models or override these estimates by provider and reported model. Each entry gives `input`, `output` and `cached` rates in USD per million tokens, with `cacheCreation` for separately reported cache writes. Setup status recommends per-goal and per-day dollar limits with token equivalents at the highest configured rate. Setup status names the sources of the configured roles' estimates under `budgets.pricing.basis` (OpenAI API rates, GitHub Copilot AI Credit rates, Anthropic API rates or configured prices). A `costBudgets.prices` key must match the model ID as the CLI reports it. Copilot plans still on legacy premium requests are billed by request multipliers, which this estimate does not model. [OpenAI pricing](https://developers.openai.com/api/docs/pricing) · [Copilot pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing) · [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- `crucible setup budget` refuses a dollar limit while a configured role's model has no price. If a model without a price still runs under a dollar limit, the dashboard shows one warning a day for that budget, and the dollar limit counts only priced usage.

For example, `"costBudgets": {"goal": {"tokens": 200000}, "projectDay": {"tokens": 800000}}` sets token limits for a project. `crucible status --json` shows recorded spend and counts invocations with unknown usage or cost. Its `unreported` count is runs that ended without any usage from the provider ("usage unknown"): passed, failed, stopped or cancelled by the Runner, or a settled remote writer. `inFlight` is runs admitted but not ended yet, including a resumed run; holds and the Project page name both counts separately. Daily totals use the UTC day each turn starts, including follow-ups. Running turns can finish after a limit is reached. Raise the applicable limit and run `crucible recheck --intake <intake-id>` to release the held work, or cancel the goal. The dashboard's ticket detail shows a **Spend** section with the ticket's spend and each repair round's; a goal's detail shows the whole goal and each ticket. With a limit set, the Orchestrator's planning turn names the limit and the spend so far, plans within what is left, and says when a plan probably needs more. Reopen a foreground Codex session after adding its first spending limit so it starts with admission enabled.

### Codebase Memory settings

The graph is indexed once when a worker starts and refreshed after a Developer's commit and at the worker's exit. `codebaseMemoryLimits` in the global `config.json` sets the limits (`stallSeconds`, `perGraphSeconds`, `ceilingMinutes`, `attempts`, `hookRefreshSeconds`; see [Integrations](INTEGRATIONS.md)). The refresh after a commit runs in a detached, lease-guarded process, not in the hook, so the 15 s hook timeout does not limit it and `hookRefreshSeconds` (default 60) only bounds the wait at worker exit. `crucible config` prints the limits in force and says when a value is capped by the ceiling.

Each worker invocation keeps `codebase-memory-index.json` (the startup index and its commit) and `codebase-memory-refresh.json` (the latest refresh: `running`, `refreshed`, `failed` with its error, or `skipped`, and the commit the graph is at). After a commit the worker is told, through hook output, which commit its graph is at against HEAD. Ticket and goal details show graph, native and shell reads per role; `crucible doctor` warns when at least three recent workers had a ready graph and none queried it. Set `codebaseMemory: false` in the project to run without the graph.

### Machine leases

Machine leases are experimental and off by default. Set `CRUCIBLE_MACHINE_LEASES=1` in the environment that starts each participating CLI, worker, dashboard, or test run.

Crucible installs, workers and commands wrapped with `crucible lease run` under one Windows account share `%LOCALAPPDATA%\Crucible-Leases\machine-leases.sqlite` outside their state directories. First use creates the directory with inheritance disabled and Full Control for the owning account alone. Crucible checks permissions on the directory, table and SQLite sidecars. `crucible doctor` reports the location and permission failures.

```powershell
$env:CRUCIBLE_MACHINE_LEASES = '1'
crucible lease run --kind suite --exclusive -- npm run test:fast
crucible lease run --kind build --max-wait 120 -- npm run build
crucible lease list --json
```

| Command | Result |
| --- | --- |
| `lease acquire --kind <suite\|scenario\|browser\|agent\|build> [--exclusive] [--urgent] [--max-wait <seconds>] [--max-duration <seconds>] [--owner-pid <pid>] [--json]` | Prints the lease ID or JSON receipt for a short reservation. The calling process owns the lease by default. |
| `lease release <id> [--owner-pid <pid> \| --stale] [--json]` | Releases a reservation using its acquire binding. `--stale` lets the Windows account owner override a stale process-bound lease. |
| `lease run --kind <kind> [--exclusive] [--urgent] [--max-wait <seconds>] -- <command> [args...]` | Runs one command in a Windows Job Object and returns its exit code. The contained worker still holds the lease if the invoking CLI exits first. |
| `lease list [--json]` | Shows held, stale, and recently expired leases with their PIDs, kinds, and times. The waiting list orders urgent requests first. Within each priority, exclusive requests come first. |

`lease acquire` waits up to four hours by default. `lease run` waits for admission by default and accepts an explicit `--max-wait` limit. Use `0` for one admission attempt. Requests default to normal priority. Use `--urgent` for owner-directed priority. Urgent requests have first claim on admission and running leases keep their slots.

PowerShell and callers that invoke `cmd /c call crucible.cmd` own reservations made through that shim. When a batch build calls the shim, the build's `cmd.exe` process owns the reservation, even if its launcher exits. An explicit `--owner-pid` must identify the caller or one of its live descendants.

The default lease age limits are four hours for a suite or agent, two hours for a build, one hour for a scenario, and 30 minutes for a browser. A reservation expires when the holder exits, reaches its maximum duration, or misses its renewal window of one minute or a quarter of that duration, whichever is shorter. Contained workers, checks and test suites renew their process-bound leases while they run. If a live holder goes a full age limit without renewing, `lease list` shows it as stale with the time and lease ID. It still blocks admission. The account owner can free the lease while the holder is still running with `crucible lease release <id> --stale`. If the holder renews first, the lease becomes ineligible for override.

An exclusive request lets running workers, checks and suites finish and holds new heavy starts of the same or lower priority while it waits. A held exclusive lease blocks all other starts. A nested exclusive request from contained work or from a descendant of a worker with a legacy lease fails before joining the queue. Start that command from an unleased shell. If ancestry for a held legacy worker lease is unavailable, the request fails with the holding PID. Interactive and Orchestrator sessions run without machine leases. Workers and tests report what blocks admission and when the wait began. The command timeout starts after admission, including when a suite child waits for SQLite to check its parent lease. Ordinary external leases share the local-job bound with Crucible checks. The bound defaults to half the logical cores, rounded down, with a minimum of one.

With the experiment enabled, set `parallelism.stepDownAfterSeconds` to a positive integer to pause the newest ready ticket in the queue while another ticket runs. The setting adds to the initial 60-second pressure window, so a value of 120 steps down after three minutes. The dashboard shows one pressure pause per repository. The pause lasts at least 60 seconds. After 60 seconds at or below 85% CPU, with at least 2 GiB free memory and no slow-check pressure, the paused ticket has first claim on an available slot. Running tickets and owner pauses keep their existing controls.

With leases enabled, full and fast test suites take exclusive leases. Focused Temporal scenarios and browser files take ordinary leases, and focused unit files run directly through the harness. Plain harness runs wait up to four hours for admission and share `%LOCALAPPDATA%\Temp\Crucible-Test-Leases\machine-leases.sqlite`. Set `CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY` to that directory when using `lease list` or overriding a stale plain harness lease. Set it to another absolute Temp path to share a chosen isolated table across commands. Use `crucible lease run` to share a compatible lease with the account's Factory. Tests inside the harness use disposable lease tables.

### Windows verification admission

Windows has one short slot and a pool of long slots. `HERDR_FACTORY_VERIFICATION_SLOTS` overrides the number of long slots with a value from 1 to 16. Set it where the Runner starts; Crucible passes it to every check it launches. Set `verificationClass: "short"` for predictably short commands. For inferred npm checks, list the script names under `herdrFactoryShortChecks` in `package.json`. Queue time is recorded separately from command time.

Fast ordinary checks can declare exact repository-relative paths under `crossBaseInputs.exclude`. This declares that the command depends on neither those files nor Git revision metadata. An empty list requires equivalent trees. Reuse across a moved base still requires matching policy, command, tracked inputs and qualified environment evidence. For inferred npm checks, `herdrFactoryCrossBaseInputs` supplies the declaration by script name.

### Project-owned affected checks

Git-aware commands receive `HERDR_CHECK_BASE` and `HERDR_CHECK_CANDIDATE`. A declarative `affected` check selects `components` by their `paths` and runs each selected `executable` with its `args`. Directory paths end in `/`. File paths are exact. A rename selects both paths, a deletion its old path, and `sharedPaths` select every component. Unmapped changes run the optional `default` commands in addition to matched components. Without `default`, every component runs. Keep always-required checks as separate entries.

The retained check output records the base and candidate commits, planned commands, and any unmapped paths that triggered a fallback. It states whether the configured default or every component was selected.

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

### Architecture invariants

The Developer and Verifier receive numbered rules under `## Invariants` in the target's root `ARCHITECTURE.md` and named rules in `docs/invariants/*.md`. Both formats can coexist. Only the root overview counts toward the architecture word budget.

For example, put these rules in `docs/invariants/ledger.md`:

```markdown
## LEDGER-001

Never overwrite a posted entry.
scope: src/ledger/, src/billing/
check: ledger append test (fast)

## LEDGER-002

Record the author of every adjustment.
```

Use regular Markdown files directly in that directory. Each file may start with one level-one title. Start every rule with a level-two heading containing only its unique uppercase ID ending in a hyphen and digits. Keep that ID when editing or moving a rule. Fenced code inside a rule stays part of it. An invalid heading, empty rule, duplicate ID or a linked `docs/invariants` directory stops every named rule from loading: the numbered rules still apply, and the Developer, Verifier and setup findings show the error until it is fixed. Reserve the directory for rules. A named rule carries its ID, source path and a stable numeric index derived from its ID (one plus the first six SHA-256 bytes as a big-endian integer). Verdicts use that supplied index; `changesDecision` takes the index or the ID itself (`["LEDGER-001"]`). A collision counts as a duplicate. Existing numbered rules keep their numbers.

The Verifier reports each supplied rule as `held`, `violated` or `changed`. A missing report or a violation rejects the ticket.

An invariant can apply to part of the repository. Put a `scope:` line of its own under the rule. List repository paths separated by commas, using the [affected check](#project-owned-affected-checks) path rules: a directory ends in `/` (`dir/**` means the same), and any other path names one exact file.

```markdown
## Invariants

1. **Amounts are integer cents.** Every stored amount is an integer number of cents.
2. **The ledger is append-only.** Entries are never updated or deleted.
   check: ledger append test (fast)
   scope: src/ledger/, src/billing/, migrations/
```

An invariant without `scope:` is global, so a file without scopes works as before. The Developer gets every invariant with its scope, because it decides which paths it changes. When a candidate goes to review, Crucible reads its committed changes from the base, counting both paths of a rename. A repair's new candidate is read again. The Verifier gets the global rules plus each scoped rule that matches a changed path, under its original number. The rules left out are listed by number, title and scope with their count. The Verifier must report every supplied rule, and the Runner ignores reports on the rules left out. The Verifier can still raise a violation of such a rule as a finding. Reviews of an already satisfied target and final goal reviews get every rule.

A scope path that is a directory at the base counts as a directory even without its `/`. Paths are case-sensitive, as in Git. A scope path can name nothing at the base or among the changes, for example after a misspelling, a case mistake, a file written with `/`, or a directory not created yet. Then the rule applies to the ticket and the assignment carries a warning. A scope entry that is another glob pattern, an absolute path or `..` also adds a warning, and that invariant applies to every ticket until it is fixed. A `scope:` line with spaces inside an entry is read as ordinary rule text. The per-rule and whole-list excerpt budgets apply to the Verifier's narrowed list. The ticket on the dashboard shows each judged rule's scope and the rules left out of scope.

### Runner check activity

Open a ticket to see its pipeline, check position and review evidence. Check output and results are retained with their invocation. Check times are grouped by tier where available. See [cleanup and retained work](CLEANUP.md) before removing local artifacts.
