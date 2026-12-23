# Settings

[Back to README](../README.md)

These are the settings people ask about most. The full list is under [Configuration](#configuration) and in the [configuration reference](REFERENCE.md).

## Quality gates: tests, lint, coverage and mutation

A project's `checks` are its whole quality policy. Crucible runs them on a clean checkout of every candidate and delivers nothing that fails them. There is no hidden language-specific gate: if you want lint, coverage or mutation testing to block delivery, you configure it, and a configured tool that is missing fails the check instead of quietly passing. [Rule or check?](RULES-AND-CHECKS.md) explains, with examples, what to leave to a check and what to record as an architecture rule.

| Gate | How to turn it on | What blocks delivery |
| --- | --- | --- |
| Tests | `crucible setup checks add tests -- npm test`, or inferred at `init` (npm `test` script, `cargo test`, `go test ./...`, `dotnet test`, pytest, `make test`). | A non-zero exit. |
| Lint | `crucible setup checks add lint -- npm run lint`. Setup suggests a linter for your stack: Biome or ESLint for npm, Ruff or flake8 for Python, `dotnet format --verify-no-changes`, `go vet`, `cargo clippy -- -D warnings`. A suggestion marked "to install" becomes the first ticket's job. | Any lint error. |
| Coverage | `crucible setup coverage --report coverage/lcov.info --min-lines 80 --min-branches 70 --baseline coverage-baseline.json -- npm run coverage`. Reads LCOV, Cobertura XML or a Go cover profile. | A failed run, a missing or stale report, a total under a minimum, or a total more than 0.5 points below the baseline committed on the target branch, so a change can never quietly lower coverage. |
| Mutation | A top-level `mutation` object with your mutation tool's command and `maxSurvivors` (default 0). Crucible passes the changed files in `HERDR_MUTATION_FILES` and expects a JSON list of surviving mutants. | More survivors than allowed. The Developer gets the list of survivors to kill. |
| Running app | Ask your superagent. A ticket writes a script that starts your app and saves screenshots, and sets it as the top-level `appEvidence` object. It runs on tickets that change what users see. The Verifier gets the screenshots, and a pull request you ask for can show them. [Details and limits](REFERENCE.md#running-app-evidence) | The script fails or saves nothing, or the Verifier sends the work back for what it sees. |
| Architecture rules | Numbered invariants in `ARCHITECTURE.md`, or named rules such as `## LEDGER-001` in `docs/invariants/*.md`, each with an optional `scope:` of paths. | The Verifier must report on every rule in scope. A violation, or a change to a rule without authorization, sends the ticket back. |
| Evals | For behaviour a model produces: a check that runs a small fixed case set against a pinned model and exits non-zero below a pass rate, usually `full` and `exclusive`. | A pass rate under the threshold. |
| Remote CI | A check with `"kind": "ci"` that waits for your hosted pipeline's result on the candidate. | A failed or missing pipeline result. |

Each check has a `tier`: both tiers run on every candidate before review, and `full` checks run again at integration, before delivery. Mark a check `exclusive` when it needs a shared port, database or device, so runs take turns. Tickets show `coverage: not configured` or `mutation: not configured` when a gate is absent, so you always see what was not measured. The Verifier also reads `coverage.json` for the coverage of the files the candidate changed.

Example with tests, lint, coverage and mutation:

```json
{
  "checks": [
    { "name": "tests", "executable": "npm", "args": ["test"], "tier": "fast" },
    { "name": "lint", "executable": "npm", "args": ["run", "lint"], "tier": "fast" },
    { "name": "e2e", "executable": "npm", "args": ["run", "e2e"], "tier": "full", "exclusive": true }
  ],
  "coverage": {
    "executable": "npm", "args": ["run", "coverage"],
    "report": "coverage/lcov.info", "minLines": 80, "baseline": "coverage-baseline.json"
  },
  "mutation": { "executable": "node", "args": ["scripts/mutate-changed.mjs"], "maxSurvivors": 0 }
}
```

## Roles, models and personas

Crucible's work is split into roles, and each role can run on a different agent CLI and model with its own reasoning effort. That lets one model write the code while a different model, from a different provider if you like, judges it.

| Role | Persona | Recommended binding (Claude Code example) |
| --- | --- | --- |
| `orchestrator` | The planner. Interviews you, chooses an intake route, writes acceptance criteria and splits the work into tickets. | General coding model, such as Claude Sonnet, at `medium`. |
| `developer` | The engineer. Owns one ticket, writes tests first, implements and repairs. | General coding model, at `medium`. |
| `verifier` | The independent reviewer. Runs as a separate agent that judges the committed candidate against the acceptance criteria, the retained evidence and the project's rules, then accepts it or sends findings back. | Strongest review model, such as Claude Opus, at `medium`. |
| `triage` | The referee for a stuck ticket. Proposes a ruling, a split, a narrowing or a re-check, or asks you. Falls back to `orchestrator`. | Same as the Orchestrator. |

Every CLI is a first-class choice: `claude` (Claude Code), `codex` (Codex) and `copilot` (Copilot CLI) can each fill any role. Mixing them is a deliberate way to get independent opinions, for example a Codex Developer reviewed by a Claude Verifier. Setup recommends a model for each role from the CLIs you have signed in, and you can change any of them.

Bind roles per project in `crucible.json`:

```json
{
  "backend": {
    "default": { "cli": "claude", "model": "claude-sonnet-5-6", "reasoning": "medium" },
    "roles": {
      "verifier": { "cli": "codex", "model": "gpt-6.3-astra", "reasoning": "high" }
    }
  },
  "review": { "firstPassVerifiers": 2 }
}
```

For machine-wide defaults, put `"version": 1` with `default` and `roles` at the top level of `%LOCALAPPDATA%\crucible\config.json` (Linux: `~/.local/share/crucible/config.json`; no `backend` wrapper); `review` is a project setting only. The most specific setting wins: project role, project default, global role, global default. `review.firstPassVerifiers` (1 to 3) runs several independent Verifiers on the first review of each candidate and combines their findings. Reopen an open Orchestrator after changing bindings.

## Repairs and holds

| Setting | Default | What it decides |
| --- | --- | --- |
| `maxRepairRounds` | 5 | How many Verifier rejections a ticket may take. Repairs get more focused as rejections repeat, triage steps in two rounds before the limit, and the last one goes to you. |
| `triage.narrowingRounds` | 2 | How many reviews in a row must find distinct defects before triage may propose shipping less now and filing the rest as a follow-up. |
| `holds.ownerTimeoutHours` | 168 | How long a hold waits for you before the ticket ends Blocked. |
| `intake.workflow` | `"suggest"` | Whether intake offers a route (`suggest`), picks one itself (`auto`) or goes straight to a ticket (`skip`). Set it with `crucible setup intake`. |

## Budgets, capacity and time

| Setting | What it does |
| --- | --- |
| `costBudgets` | Spending limits per goal, per project per day and per machine per day, in tokens or estimated dollars, with optional per-role shares. `crucible setup budget --goal usd:20 --day usd:60` sets the per-goal and per-project daily limits; set `machineDay` in the global `config.json`. Work pauses at a limit until you raise it and ask for a **Re-check**. The dashboard's **Spend** section shows cost per goal, ticket and repair round. |
| `parallelism` | `"auto"` sizes work to the machine: see [How much runs at once](#how-much-runs-at-once). Or set `maxParallelTickets`, `maxAgentsPerTicket` and `maxLocalJobs`. |
| `timeouts` | Deadlines for the Developer, the Verifier and checks, in milliseconds. Checks default to one hour. |
| `checkBudget` | Warning thresholds for the fast and full check tiers (120 and 600 seconds). |
| `permissions` | `yolo` (unattended agent mode, on by default), the network hosts a sandboxed Codex worker may reach, and how long an approval request waits for you. |
| `remoteWriters` | Let Developer turns run as hosted sessions (Claude cloud by default, or Codex cloud or Copilot coding agent). Their results are checked against the ticket's scope and verified locally like any other candidate. |

### How much runs at once

With `"parallelism": "auto"`, the default, Crucible looks at your processors, CPU load and free RAM each time a ticket, an agent or a check wants to start. Processors are the logical ones that Task Manager shows, so a PC with 8 cores often has 16.

| What | At most |
| --- | --- |
| Tickets | Half your processors. A ticket that waits for you does not count. |
| Agents per ticket | One for every 5 GB of RAM in the machine, up to 3. |
| All agents together | As many as fit in the free RAM: 0.6 GB for each new one, with 2 GB left over. |
| Checks, such as tests and builds | Half your processors. Of these, one long check per 8 processors runs at a time on the whole machine, plus one that is [marked as short](REFERENCE.md#verification-admission). |

So a PC with 16 processors and 32 GB of RAM works on up to 8 tickets, with up to 3 agents each, and runs 2 long checks at a time. One of each can always run, however small or busy the machine is.

**When the machine is busy**, Crucible holds back:

- After a minute with the CPU above 85%, or with less than 2 GB of RAM free, nothing new starts next to work of the same kind. Running work is never stopped.
- After two minutes with the CPU below 50% and more than 4 GB free, it starts more again.

**What it does not see:** the GPU and the disk. It also counts tickets, agents and checks for each repository by itself, so two busy projects can start twice as many. Only the CPU, the RAM and the limit on long checks hold for all of them together.

If your computer still gets slow, set lower limits in `crucible.json`:

```json
{ "parallelism": { "maxParallelTickets": 2, "maxAgentsPerTicket": 1, "maxLocalJobs": 2 } }
```

Then run `crucible setup sync` in the project, so that Crucible reads the change. A limit that you leave out stays automatic, and Crucible still holds back when the machine is busy. The limits on agents and checks then also reach requests that are already running. The one on tickets counts for new requests. Projects that share a repository share its tightest limits, also across linked worktrees.

## Configuration

Project settings go in `crucible.json`. Global settings go in `%LOCALAPPDATA%\crucible\config.json` (Linux: `~/.local/share/crucible/config.json`). See the [configuration reference](REFERENCE.md) for defaults, precedence and examples.

| File | Top-level key | Meaning |
| --- | --- | --- |
| Project | `id` | Stable project identifier. |
| Project | `repo` | Repository path relative to the config, or an absolute path. |
| Project | `target` | Local branch that receives delivery. |
| Project | `checks` | Required local commands and opt-in [remote CI checks](REFERENCE.md#remote-ci-checks). |
| Project | `remoteWriters` | Set `enabled: true` to authorize hosted Developer turns using the private `origin` remote and a connected superagent chat. `runner` picks the host: `claude` (Claude cloud session, the default), `codex` (Codex cloud task) or `copilot` (Copilot coding agent); Codex cloud and Copilot need the owner's account set up for them, so a project names them explicitly. `codexEnvironment` names the Codex cloud environment ID. `maxConcurrent` defaults to 4. Turns fall back to local execution when no chat or slot is available. Claude and Copilot writers run Crucible's guard as a hook; Codex cloud runs no repository hooks. The Runner checks Codex and Copilot results against the ticket's write scope again on return. The Runner verifies returned work locally. |
| Project | `remoteWriterProtectedPaths` | Extra repository-relative files or directories remote writer results cannot change. Matches are case-insensitive. |
| Project | `bootstrap` | Lets a new repository start with empty checks and declare them in its first delivery. |
| Project | `backend` | Default and `roles` bindings for `orchestrator`, `developer`, `verifier` and `triage`. |
| Project | `permissions` | Per-project overrides for access, network hosts and approval wait. |
| Project | `concurrency` | Optional model-capacity setting used by worker and interactive startup. |
| Project | `parallelism` | `"auto"` or explicit caps for parallel tickets, agents per ticket and local jobs. |
| Project | `review` | `firstPassVerifiers` sets the number of independent first-review passes. |
| Project | `maxRepairRounds` | Verifier rejection limit for the ticket ladder. |
| Project | `timeouts` | Developer, Verifier and check deadlines. |
| Project | `checkBudget` | Advisory check time budgets for the fast and full tiers. |
| Project | `cleanChecks` | Set false to run required checks in the Developer's checkout. |
| Project | `cleanup` | `retainDays` for Blocked or Cancelled worktrees. |
| Project | `tracker` | GitHub, Azure DevOps or local-only ticket binding; `tracker.scope` narrows an Azure DevOps queue. |
| Project | `intake` | `workflow` chooses whether intake suggests, skips or applies an engineering route. |
| Project | `architecture` | `rules` selects the project's architecture guidance file. |
| Project | `codebaseMemory` | Set false to turn off worktree indexing. |
| Global | `version` | Configuration format version. Use `1`. |
| Global | `default` | Default CLI, model and reasoning effort. |
| Global | `roles` | Role overrides, including `triage`. |
| Global | `permissions` | Default access, network hosts and approval wait. |
| Global | `dashboard` | `origins` allows external dashboard addresses. `tailscaleUsers` allows owner sign-in by Tailscale login. |

Most settings have a guided command, so you rarely edit the file by hand. Run `crucible config` in the project to see every effective value and where it came from, and `crucible setup status` to see which setup stages are done. Every `crucible setup` command that changes `crucible.json` also refreshes the stored project record the dashboard and new goals read. If you edit the file by hand, `setup status` reports `repository.recordDrift` and the fix: run `crucible setup sync`. Run the same command in the new folder after you rename or move a project's folder.
