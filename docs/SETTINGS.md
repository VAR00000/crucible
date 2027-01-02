# Settings

[Back to README](../README.md)

These are the settings people ask about most. The full list is under [Configuration](#configuration) and in the [configuration reference](REFERENCE.md).

## Quality gates: tests, lint, coverage and mutation

A project's `checks` are its whole quality policy. Crucible runs them on a clean checkout of every candidate and delivers nothing that fails them. [Set them up step by step](CHECKS.md). There is no hidden language-specific gate: if you want lint, coverage, property tests or mutation testing to block delivery, you configure it, and a configured tool that is missing fails the check instead of quietly passing. [Invariant or check?](RULES-AND-CHECKS.md) explains, with examples, what to leave to a check and what to record as an architecture invariant.

| Gate | How to turn it on | What blocks delivery |
| --- | --- | --- |
| Tests | `crucible setup checks add tests -- npm test`, or inferred at `init` (npm `test` script, `cargo test`, `go test ./...`, `dotnet test`, pytest, `make test`). | A non-zero exit. |
| Lint | `crucible setup checks add lint -- npm run lint`. Setup suggests a linter for your stack: Biome or ESLint for npm, Ruff or flake8 for Python, `dotnet format --verify-no-changes`, `go vet`, `cargo clippy -- -D warnings`. A suggestion marked "to install" becomes the first ticket's job. | Any lint error. |
| Coverage | `crucible setup coverage --report coverage/lcov.info --min-lines 80 --min-branches 70 --baseline coverage-baseline.json -- npm run coverage`. Reads LCOV, Cobertura XML or a Go cover profile. | A failed run, a missing or stale report, a total under a minimum, or a total more than 0.5 points below the baseline committed on the target branch, so a change can never quietly lower coverage. |
| Mutation | A top-level `mutation` object with your mutation tool's command and `maxSurvivors` (default 0). Crucible passes the changed files in `HERDR_MUTATION_FILES` and expects a JSON list of surviving mutants. [Ask your superagent to set it up](CHECKS.md#beyond-the-basics); its script counts only the lines a ticket changed. | More survivors than allowed. The Developer gets the list of survivors to kill. |
| Property tests | `"kind": "property"` on a check, one per rule: `crucible setup checks add "REFUND-001 property test" --property -- node --test properties/refund.js`. Or ask for one, and the ticket writes the test and adds the check. [Step by step](PROPERTY-TESTS.md) | An input that breaks the rule. Its result is shown apart from the ordinary tests, linked to the invariant that its name starts with. |
| Running app | Ask your superagent. A ticket writes a script that starts your app and saves screenshots, and sets it as the top-level `appEvidence` object. It runs on tickets that change what users see. The Verifier gets the screenshots, and a pull request you ask for can show them. [Details and limits](REFERENCE.md#running-app-check) | The script fails or saves nothing, or the Verifier sends the work back for what it sees. |
| Architecture invariants | Numbered invariants in `ARCHITECTURE.md`, or named invariants such as `## LEDGER-001` in `docs/invariants/*.md`, each with an optional `scope:` of paths. | The Developer starts with the titles of the scoped ones and gets the texts that its change falls under before the review. The Verifier must report on every invariant in scope. A violation, or a change to an invariant without authorization, sends the ticket back. |
| Lean 4 proof | A check with `"kind": "lean"` ([guide](LEAN.md)) for a critical rule of your project, one check per model, such as "a payment is released once". | A changed or unfinished proof, a custom axiom, or production code that disagrees with the proven model. |
| Evals | For behaviour a model produces: a check that runs a small fixed case set against a pinned model and exits non-zero below a pass rate, usually `full` and `exclusive`. | A pass rate under the threshold. |
| Hosted CI | A check with `"kind": "ci"` ([guide](HOSTED-CI.md)) that waits for your hosted pipeline's result on the candidate. | A failed or missing pipeline result. |

Each check has a `tier`: both tiers run on every candidate before review, and `full` checks run again at integration, before delivery. Mark a check `exclusive` when it needs a shared port, database or device, so runs take turns. Tickets show **not set up for this project** when coverage, mutation testing or property tests are absent, so you always see what was not measured. The Verifier also reads `coverage.json` for the coverage of the files the candidate changed.

Example with tests, lint, a property test, coverage and mutation:

```json
{
  "checks": [
    { "name": "tests", "executable": "npm", "args": ["test"], "tier": "fast" },
    { "name": "lint", "executable": "npm", "args": ["run", "lint"], "tier": "fast" },
    { "name": "REFUND-001 property test", "kind": "property", "executable": "node", "args": ["--test", "properties/refund.js"] },
    { "name": "e2e", "executable": "npm", "args": ["run", "e2e"], "tier": "full", "exclusive": true }
  ],
  "coverage": {
    "executable": "npm", "args": ["run", "coverage"],
    "report": "coverage/lcov.info", "minLines": 80, "baseline": "coverage-baseline.json"
  },
  "mutation": { "executable": "node", "args": ["scripts/mutate-stryker.mjs"], "maxSurvivors": 0 }
}
```

## Roles, models and personas

Crucible's work is split into roles, and each role can run on a different agent CLI and model with its own reasoning effort. That lets one model write the code while a different model, from a different provider if you like, judges it.

| Role | Persona | Recommended binding (Claude Code example) |
| --- | --- | --- |
| `orchestrator` | The planner. Interviews you, chooses an intake route, writes acceptance criteria and splits the work into tickets. | General coding model, such as Claude Sonnet, at `medium`. |
| `developer` | The engineer. Owns one ticket, writes tests first, implements and repairs. | General coding model, at `medium`. |
| `verifier` | The independent reviewer. Runs as a separate agent that judges the committed candidate against the acceptance criteria, the retained evidence and the project's invariants, then accepts it or sends findings back. | Strongest review model, such as Claude Opus, at `medium`. |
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
| `maxRepairRounds` | 5 | How many Verifier rejections a ticket may take. Repairs get more focused as rejections repeat, triage steps in two rounds before the limit, or as soon as a repair makes no progress, and the last one goes to you. |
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
| `remoteWriters` | [Step by step](HOSTED-DEVELOPERS.md). Let Developer turns run as hosted sessions (Claude cloud by default, or Codex cloud or Copilot coding agent). Their results are checked against the ticket's scope and verified locally like any other candidate. |

### Set a spending limit and see that it works

1. In the project's folder, run `crucible setup budget --goal usd:20 --day usd:60`. Use a plain number, such as `--goal 3000000`, for a limit in tokens. Commit `crucible.json`. Until then, no delivery stops because of it, unless the delivery changes the same file.
2. Run `crucible config`. It shows the limits in force.
3. After the next request, open the goal on the dashboard. **Spend** shows what it has used. The amount in dollars is an estimate, not your bill.

At the limit, new work waits and appears under **Needs you**. Work that is already running may finish, so the total can end a little above the limit. Tell your superagent the answer that **Needs you** offers, which has a new limit in it, or raise the limit with the same command and ask for a re-check. You can also cancel the goal.

### How much runs at once

With `"parallelism": "auto"`, the default, Crucible looks at your processors, CPU load and free RAM each time a ticket, an agent or a check wants to start. Processors are the logical ones that Task Manager shows, so a PC with 8 cores often has 16.

| What | At most |
| --- | --- |
| Tickets | Half your processors. A ticket that waits for you, that you paused or that waits for its hosted Developer does not count. One that a [cost budget](REFERENCE.md#agent-cost-budgets) stopped makes room for other requests only. When it goes on, it runs beside the others, so there can be one more for a while. |
| Agents per ticket | One for every 5 GB of RAM in the machine, up to 3. |
| All agents together | As many as fit in the free RAM: 0.6 GB for each new one, with 2 GB left over. |
| Checks, such as tests and builds | Half your processors. Of these, one long check per 8 processors runs at a time on the whole machine, plus one that is [marked as short](REFERENCE.md#verification-admission). |

So a PC with 16 processors and 32 GB of RAM works on up to 8 tickets, with up to 3 agents each, and runs 2 long checks at a time. One of each can always run, however small or busy the machine is.

**When the machine is busy**, Crucible holds back:

- After a minute with the CPU above 85%, or with less than 2 GB of RAM free, nothing new starts next to work of the same kind. Running work is never stopped.
- After two minutes with the CPU below 70% on average and more than 4 GB free, it starts more again.
- Crucible's own merge of a target branch that moved never waits: it is a few seconds of Git.

A ticket with nothing running that waits for its turn says **Waiting for a free place on this machine** on the dashboard, with the reason.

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
| Project | `target` | Local branch that receives delivery. It must be the branch itself, not a symbolic ref to another one. |
| Project | `deliveryBranches` | Branch prefixes, such as `["feature/*"]`, that a request may [deliver to](REFERENCE.md#feature-branch-delivery) instead. |
| Project | `reviewers` | Who Crucible asks to [review the pull requests](REFERENCE.md#pull-requests) of deliveries: GitHub logins or `owner/team`, or Azure DevOps addresses and groups. Set it with `crucible setup reviewers`. |
| Project | `checks` | Required local commands and opt-in [hosted CI checks](REFERENCE.md#hosted-ci-checks). |
| Project | `coverage` | A [coverage check](REFERENCE.md#project-checks) with optional minimums and a baseline. |
| Project | `mutation` | A mutation testing check on the changed files, with `maxSurvivors`. |
| Project | `appEvidence` | The [running-app check](REFERENCE.md#running-app-check). |
| Project | `environments` | How agents reach your [real environments](REFERENCE.md#environment-profiles). |
| Project | `costBudgets` | Spending limits `goal` and `projectDay`, and `roleShares`. |
| Project | `remoteWriters` | Set `enabled: true` to authorize hosted Developer turns using the private `origin` remote and a connected superagent chat. `repository` names a private GitHub repository (`owner/name` or its address) to exchange the work through instead of `origin`; a project in Azure Repos needs it, because the three hosts open only GitHub repositories. `runner` picks the host: `claude` (Claude cloud session, the default), `codex` (Codex cloud task) or `copilot` (Copilot coding agent); Codex cloud and Copilot need the owner's account set up for them, so a project names them explicitly. `codexEnvironment` names the Codex cloud environment ID. `maxConcurrent` defaults to 4. Turns fall back to local execution when no chat or slot is available. Claude and Copilot writers run Crucible's guard as a hook; Codex cloud runs no repository hooks. The Runner checks Codex and Copilot results against the ticket's write scope again on return. The Runner verifies returned work locally. |
| Project | `remoteWriterProtectedPaths` | Extra repository-relative files or directories hosted Developer results cannot change. Matches are case-insensitive. |
| Project | `bootstrap` | Lets a new repository start with empty checks and declare them in its first delivery. |
| Project | `backend` | Default and `roles` bindings for `orchestrator`, `developer`, `verifier` and `triage`. |
| Project | `permissions` | Per-project overrides for access, network hosts and approval wait. |
| Project | `concurrency` | Optional model-capacity setting used by the worker. |
| Project | `parallelism` | `"auto"` or explicit caps for parallel tickets, agents per ticket and local jobs. |
| Project | `review` | `firstPassVerifiers` sets the number of independent first-review passes. `allowPartialVerifiers` lets a review go on when an extra pass fails. |
| Project | `maxRepairRounds` | Verifier rejection limit for the ticket ladder. |
| Project | `triage` | `narrowingRounds`, as [above](#repairs-and-holds). |
| Project | `holds` | `ownerTimeoutHours`, as [above](#repairs-and-holds). |
| Project | `timeouts` | Developer, Verifier and check deadlines. |
| Project | `checkBudget` | Advisory check time budgets for the fast and full tiers. |
| Project | `cleanChecks` | Set false to run required checks in the Developer's checkout. |
| Project | `cleanup` | `retainDays` for Blocked or Cancelled worktrees. |
| Project | `tracker` | GitHub, Azure DevOps or local-only ticket binding; `tracker.scope` narrows an Azure DevOps queue. |
| Project | `intake` | `workflow` chooses whether intake suggests, skips or applies an engineering route. |
| Project | `planning` | `requireCaseBlock`: set false to make each ticket's list of cases optional. A damaged list still holds its ticket. |
| Project | `architecture` | `rules` selects the project's architecture guidance file. `words` is the length that `crucible architecture check` allows `ARCHITECTURE.md` (default 500). |
| Project | `stall` | Minutes without progress before a stall warning: `ciMinutes` (20), `resourceMinutes` (30) and `activityMinutes` (45). |
| Project | `codebaseMemory` | Set false to turn off worktree indexing. |
| Project | `setup` | Written by Crucible: the setup steps and [recommendations](DASHBOARD.md#recommendations) you declined. |
| Global | `version` | Configuration format version. Use `1`. |
| Global | `default` | Default CLI, model and reasoning effort. |
| Global | `roles` | Role overrides, including `triage`. |
| Global | `permissions` | Default access, network hosts and approval wait. |
| Global | `costBudgets` | Default spending limits, `machineDay` for all projects together, and `prices` for models Crucible has no price for. |
| Global | `triage` | Default `narrowingRounds`. |
| Global | `holds` | Default `ownerTimeoutHours`. |
| Global | `dashboard` | `origins` allows external dashboard addresses. `tailscaleUsers` allows owner sign-in by Tailscale login. |
| Global | `codebaseMemoryLimits` | Limits for [Codebase Memory](INTEGRATIONS.md#codebase-memory-mcp). |
| Global | `usageReport` | How far back the dashboard's [Usage report](REFERENCE.md#usage-report) reads, and when it flags a ticket. |
| Global | `projectDefaults` | What a new project starts with, from the installation questions. |
| Global | `superagentChatCommand` | Another program that [delivers messages](REFERENCE.md#connect-the-owners-chat) to a Claude Code chat. |
| Global | `selfTarget` | Only for developing Crucible itself. |

You rarely edit the file by hand: ask your superagent, or use a `crucible setup` command where there is one. Run `crucible config` in the project to see the models and permissions in force with where each comes from, and the budgets and Codebase Memory limits. Run `crucible setup status` to see which setup stages are done. `crucible config` and `crucible setup sync` also name a top-level setting in `crucible.json` that Crucible does not know, such as a misspelled one, because it does nothing. Every `crucible setup` command that changes `crucible.json` also refreshes the stored project record the dashboard and new goals read. If you edit the file by hand, `setup status` reports `repository.recordDrift` and the fix: run `crucible setup sync`. Run the same command in the new folder after you rename or move a project's folder.
