# Crucible

Crucible is a local software factory. Give it a written request or links to existing GitHub issues for a project. Its Orchestrator turns the request into a plan of tickets with acceptance criteria. Coding agents implement each ticket in an isolated Git worktree, and independent agents review the result. The runtime runs the project's own checks on a clean checkout by default and merges verified work into the target branch. The owner answers decisions the agents cannot settle.

## Use it through your agent (recommended)

A **superagent** is your own AI coding agent, such as Claude Code, Codex or Copilot CLI, running Crucible for you with the bundled skill. It drafts requests, answers routine holds within its grants and verifies deliveries. Crucible can wake its standing session for holds, warnings and scheduled reminders. You can give it a project-scoped `start` grant and override its hold answers. [Superagent permissions](docs/REFERENCE.md#operating-crucible)

Use Crucible through a superagent (recommended), through the dashboard on a phone or desktop, or directly through the CLI.

### Set up a superagent

1. Install Crucible using [Quick start](#quick-start).
2. Accept setup's default to install the skill for the selected agent tool and register its identity.
3. Give your agent the skill. Follow its setup steps for automatic waking or a manual listener. [Superagent skill](skills/superagent/crucible-superagent/SKILL.md)
4. Open **Superagent** in the dashboard to see listeners, schedules, claims and decisions. [Dashboard sign-in](docs/REFERENCE.md#dashboard-sign-in)

## How a ticket flows

```mermaid
flowchart TD
    I[Intake] --> P[Validated plan]
    P --> D[Developer]
    D --> V[Independent review<br/>and fast checks]
    V --> C[Integration checks<br/>including full tier]
    C --> M[Delivery]
    V -. findings .-> R[Repair]
    C -. failure .-> R
    R --> D
```

A ticket that cannot be repaired stops. Triage tries to settle it before it reaches the owner:

```mermaid
flowchart TD
    S[Stopped ticket] --> T[Triage]
    T -->|proposed ruling| U[Independent ruling review]
    T -->|unresolved| O[Needs you]
    U -->|cleared| B[Back to the Developer]
    U -->|needs a decision| O
    O -->|decision| B
    O -->|re-check| K[Back to review and checks]
```

| Step | What happens |
| --- | --- |
| Intake | The Orchestrator reads the request and any linked GitHub issues. It chooses an intake route and asks about missing requirements if needed. |
| Plan | The runtime validates acceptance coverage and dependencies before dispatch. Independent tickets can run in parallel. A ticket can bind to an existing issue or create one through the project tracker. |
| Develop | One Developer owns the ticket, tests changed behavior and assembles any scoped contributions into one candidate. |
| Verify | Independent Verifiers review the candidate. The first review can use several passes. The runtime can run fast checks alongside review. The full tier runs at integration, with fresh fast runs where existing evidence no longer applies. |
| Repair | The Developer gets actionable review or check failures. On eligible holds, the Orchestrator triages the stop and a separate agent reviews a proposed ruling. |
| Deliver | The runtime confirms the checks and the local branch update. A bound tracker ticket gets a delivery comment and is closed if the tracker call succeeds. |

When triage cannot settle a ticket, **Needs you** shows the question and the available answers. Tap a suggested answer to apply it, or enter your own when the hold offers that option. Intake questions and permission requests can also appear there.

## The engineering method

Crucible applies a fixed method at intake, development and review, built from Matt Pocock's engineering skills. The Orchestrator chooses a route that fits the request and writes observable acceptance criteria. The Developer implements against those criteria and the project's recorded decisions. The Verifier reviews the exact candidate independently, and the runtime gates delivery on the verdict and the project's checks. [Pinned upstream skills](https://github.com/mattpocock/skills/tree/9169c92c5e536f285f006f878095963b4afc675e)

### Intake routes

`intake.workflow` defaults to `suggest`, which offers one route or confirms scope on the first applicable turn. `auto` runs the appropriate route without asking which to use. `skip` settles the ticket directly and asks only questions that block it.

| Route | When to use it | Skills involved | What it produces |
| --- | --- | --- | --- |
| Direct | Clear small feature, trivial fix or ordinary docs edit | No special intake skill | One outcome with observable acceptance criteria |
| Substantial feature | Behavior needs clarification or several outcomes | `grill-with-docs`, `to-spec`, `to-tickets` if it splits | Settled terms and decisions, a spec and tickets with dependencies where needed |
| Architecture | New project or changes to public contracts, data, persistence or structure | `grill-with-docs`, `architecture`, `to-spec`, `to-tickets` | Agreed `ARCHITECTURE.md` and decision records, then a foundation outcome and its dependents |
| Open decision | Product direction, a factual gap or uncertain UI or state behavior | `grilling`, `research` or `prototype` as needed | A settled choice, cited findings or a prototype conclusion that can inform a ticket |
| Bug or regression | A failure needs diagnosis | `diagnosing-bugs` | Reproduction, cause, expected behavior and regression-test requirement |
| Refactor | Redesign one module or survey the codebase | `codebase-design` or `improve-codebase-architecture` | Proposed change and behavior to preserve |
| Agent instructions | Change guidance that agents read | `writing-for-agents` | Scoped edit and its destination |

`to-spec` can synthesize a settled conversation into a product spec. `to-tickets` can split an existing spec or request into independently verifiable outcomes. The runtime checks that the plan covers every goal criterion by index and that dependencies resolve without cycles.

### Skills by role

| Role | Skills it is given | What they make it do |
| --- | --- | --- |
| Orchestrator | Embedded `grill-with-docs`, `grilling`, `domain-modeling` and Crucible's `architecture`, with pinned references for the selected route | Inspect the repository, ask material questions with recommendations, record decisions and turn the result into a brief or ticket plan. Apply the Stop Ladder to keep scope tied to the request and project obligations. |
| Developer | Adapted `implement` and `tdd`, with `diagnosing-bugs`, `codebase-design`, `domain-modeling` and `writing-for-agents` as references | Own one candidate, test changed behavior through its public interfaces and retain observed RED and GREEN evidence. |
| Verifier | Adapted `code-review` | Inspect the committed candidate and retained evidence against both acceptance and project standards. Report each supplied invariant and send concrete findings back for repair. |

### What steers the agents

| Artifact | Who reads it | How it is enforced |
| --- | --- | --- |
| Request, tickets and acceptance criteria | Orchestrator, Developer, Verifier | Runtime validates the brief and plan structure. The Verifier checks the candidate against the criteria. |
| `CONTEXT.md` and `GLOSSARY.md` | Orchestrator, Developer, Verifier | Prompt guidance for project facts and shared domain language. The Verifier reviews material changes to project memory. |
| ADRs in `docs/adr/` | Orchestrator, Developer, Verifier | The Verifier checks applicable decisions and flags unauthorized changes. |
| `ARCHITECTURE.md` | Orchestrator, Developer, Verifier | The Verifier checks the architecture against the candidate and compares agreed documents to the commit that seeded them. |
| Invariants in `ARCHITECTURE.md` | Orchestrator, Developer, Verifier | The Verifier traces behavior and reports each supplied rule. The runtime rejects a missing report, a violation or a reported change without ticket authorization and a record update. |
| `AGENTS.md` | Agents working in the repository | Repository guidance. `crucible init` creates it if missing. |
| Project `checks` | Developer, Verifier, runtime | The runtime runs the captured commands and requires passing evidence for delivery. This includes any architecture tests or lints the project configures. |
| Findings ledger | Developer, Verifier, Orchestrator during triage | The runtime records findings and rulings. A repeated class can require a class-wide repair or stop repairs for replanning. |
| `.factory/lessons.md` | Orchestrator in controlled intake, Developer, Verifier | The Verifier reviews new lessons. The runtime enforces a 40-line cap when the candidate changes the file. |

See [intake routes and an invariant example](docs/SKILL-WORKFLOW.md), [worker, superagent and third-party skills](docs/SKILLS.md) and [engineering and verification](docs/ENGINEERING.md).

## What it is built on

| Component | Use |
| --- | --- |
| TypeScript on Node.js ≥24.12 | Node runs the source directly via `npm run factory`. The linked `crucible` command and release activation use compiled entry points. |
| Temporal | Workflows coordinate intake turns, goals, ticket dependencies, assignments, repairs and controls. Activities run agents, Git and check commands. Temporal keeps workflow history so a restarted worker can resume. |
| SQLite | Stores local projects, conversations, ticket bindings and execution records. The default database is `%LOCALAPPDATA%\crucible\factory.sqlite`. |
| Git worktrees | Isolate each ticket and its contributors. The runtime can create a separate detached checkout for required checks. |
| Codex, Claude Code and Copilot CLIs | Run agent roles with separately configured models and reasoning effort. |
| Herdr | Supplies terminal panes for the interactive Orchestrator and for viewing running agents on the host. |
| Dashboard | Plain HTML, CSS and JavaScript served by Node. The browser polls for snapshots. |
| Tailscale Serve | Lets a configured tailnet login act as owner from a phone or another device. |
| Codebase Memory and bundled skills | The optional MCP index helps agents find symbols and callers in their own worktree. Pinned skills supply planning, implementation and review guidance. |

## Quick start

```powershell
npx "github:VAR00000/crucible#v1.1.0" setup
```

Then hand over to your agent: see [Use it through your agent](#use-it-through-your-agent-recommended).

Find the latest version tag on the repository's Tags page and substitute it in the command. [Crucible Tags](https://github.com/VAR00000/crucible/tags)

Use a native Windows terminal with Node.js and Git. This command runs the selected repository's build code with your permissions before setup asks any questions. To inspect the code first, clone the repository, check out the pinned release and review it before running the manual commands below. For agent-assisted installs, use the [installation runbook](docs/INSTALL.md). After setup, run `doctor` using the command path setup printed.

### Manual setup

Use native Windows with Git, Node.js 24.12 or newer, Docker with Compose, Herdr and the signed-in agent CLIs you configure. Install the target project's own tools. For GitHub issues, install and sign in to `gh`.

Only run these commands in a new, authorized release checkout after checking for an existing installation. Follow the [manual installation steps](docs/INSTALL.md#appendix-manual-installation) for the path, state and command checks.

```powershell
npm ci
npm run build
npm run link-cli
```

The link installs `crucible` and the deprecated `herdr-factory` alias.

Start Docker. For a new bundled deployment with free ports, set the local database credential as described in [Temporal setup](docs/REFERENCE.md#temporal-setup), then run this from the Crucible checkout. If a deployment is live, ask its owner whether to connect to it or choose separate ports.

```powershell
docker compose -f deploy/temporal/compose.yaml up -d --wait
```

The Compose project is named `herdr-factory-temporal`. The default server and UI ports are `7233` and `8233` on loopback.

Change to the root of the target repository. This example assumes a Node project with tests and a configured Git identity. Use that project's actual check command.

```powershell
crucible init --check "tests=node --test" --backend-cli codex --model gpt-6.2-sol --reasoning low
```

`init` creates `crucible.json`, adds `AGENTS.md` if missing and commits the setup files. It uses the current branch as the target. If your directory is empty and you omit `--check`, it can start in [bootstrap mode](docs/REFERENCE.md#new-repositories-and-bootstrap).

If `init` lists missing steering documents, ask the Orchestrator for the Architecture intake route to record them.

Here is a minimal `crucible.json` for a repository targeting `main`. The Verifier inherits the default CLI and model and overrides the effort.

```json
{
  "id": "my-tool",
  "repo": ".",
  "target": "main",
  "checks": [
    { "name": "tests", "executable": "node", "args": ["--test"], "tier": "fast" }
  ],
  "backend": {
    "default": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
    "roles": { "verifier": { "reasoning": "medium" } }
  }
}
```

Save the request in `request.txt`. Describe the expected behavior and any constraints, or paste the GitHub issue URLs and say what to do with them.

```powershell
crucible intake crucible.json request.txt
crucible dashboard
```

`intake` prints the Orchestrator's reply and the next command. A settled request that authorizes implementation can start delivery immediately. For an interactive Orchestrator, run `crucible` in the project folder.

### Deliver follow-ups to one pull request

Keep the integration branch in `target`. Configure `"deliveryBranches": ["feature/*"]` and use `--delivery-branch feature/json` on each fresh `intake` or `submit` for that pull request. The branch stays local. [Branch rules and start grants](docs/REFERENCE.md#feature-branch-delivery)

## Operating Crucible

Project limits follow linked worktrees; projects sharing a repository share its tightest caps. A busy reservation queues work. After a timed-out check exhausts its recovery window, restore the environment and use **Re-check** on the existing ticket.

| Dashboard view | What to look for |
| --- | --- |
| **Now** | Running and waiting tickets with their project, current role, recent activity and ticket details; filter by project, status or text, and resize columns (the view survives a refresh). Look under **History** for finished work and **Drafts** for intake drafts. |
| **Needs you** | A question, permission request or stopped ticket with its reason and available actions. |
| **Projects** | The dependency graph across a project's tickets. Tap a node for its pipeline, review findings and available actions. |

Open **More** on a project and choose **Start work** to send a new request. With a connected superagent that holds the project's `start` grant, it goes to the superagent first (**Send to <superagent>**), and **Send to the Orchestrator directly** skips it. In a ticket, you can answer a hold or approval, override an applied decision where offered, or use **Re-check** to rerun a failed check on the held candidate. **Pause**, **Resume** and **Cancel** control unfinished goals. The project menu can archive an idle project. **Show archived** lets you bring it back.

The dashboard normally listens on port 8240 and is opened at its per-install address `http://hf-<id>.localhost:8240` (127.0.0.1 and localhost pages move there). `crucible dashboard` opens a one-use owner link. On a phone, use Tailscale Serve on the host and allow your login under `dashboard.tailscaleUsers` with the matching HTTPS origin. See [dashboard sign-in](docs/REFERENCE.md#dashboard-sign-in) for setup and revocation.

Windows setup offers dashboard autostart. On an existing installation, use `crucible doctor --fix` to register a missing task and `crucible doctor --json` to check the task and dashboard. `crucible dashboard --ensure` is the background start that leaves a serving dashboard in place. See [dashboard autostart](docs/REFERENCE.md#dashboard-autostart).

Run `crucible --help` for the available commands and their arguments. Use `--state <directory>` with project commands to select a different state. The [command reference](docs/REFERENCE.md#commands) explains goal controls, dashboard sign-in and watcher registrations.

State normally lives in `%LOCALAPPDATA%\crucible`. The worker removes eligible delivered worktrees and later reclaims safely stopped worktrees after their retention period. See [cleanup and retained work](docs/CLEANUP.md).

### Updates

Run `crucible update --check` to see the next release and `crucible update` to install it. Setup defaults to stable. Use `crucible update --channel canary` for daily prereleases or `crucible update --channel stable` to return to the last stable release. You can also name a published version tag. Close Orchestrators before updating. Running goals keep running: update checks that their histories replay on the new release and moves them to it, or names why they must finish first. [Update procedure](docs/INSTALL.md#update)

`crucible version`, the dashboard footer and `crucible doctor` show the installed channel. The footer and doctor show available updates from that channel. Set `"checkForUpdates": false` in the installation's `.factory/installation.json` to turn off automatic checks. [Release checks](docs/REFERENCE.md#release-channels)

After updating, read the release notes in the terminal or open **What's new** on the dashboard. Use `crucible whatsnew --json` to read the notes and actions as data. [Changelog](CHANGELOG.md)

### Versions

Crucible uses major.minor.patch versions. Patch releases contain fixes only. Minor releases add commands or features and existing installations upgrade without extra action. Major releases require the owner to act when the state or configuration format changes.

## Configuration

Project settings go in `crucible.json`. Global settings go in `%LOCALAPPDATA%\crucible\config.json`. See the [configuration reference](docs/REFERENCE.md) for defaults, precedence and examples.

| File | Top-level key | Meaning |
| --- | --- | --- |
| Project | `id` | Stable project identifier. |
| Project | `repo` | Repository path relative to the config, or an absolute path. |
| Project | `target` | Local branch that receives delivery. |
| Project | `checks` | Required local commands and opt-in [remote CI checks](docs/REFERENCE.md#remote-ci-checks). |
| Project | `remoteWriters` | Set `enabled: true` to authorize hosted Developer turns using the private `origin` remote and a connected superagent chat. `runner` picks the host: `claude` (Claude cloud session, the default), `codex` (Codex cloud task) or `copilot` (Copilot coding agent); Codex cloud and Copilot need the owner's account set up for them, so a project names them explicitly. `codexEnvironment` names the Codex cloud environment ID. `maxConcurrent` defaults to 4. Turns fall back to local execution when no chat or slot is available. Claude and Copilot writers run Crucible's guard as a hook; Codex cloud runs no repository hooks. The Runner checks Codex and Copilot results against the ticket's write scope again on return. The Runner verifies returned work locally. |
| Project | `remoteWriterProtectedPaths` | Extra repository-relative files or directories remote writer results cannot change. Matches are case-insensitive. |
| Project | `bootstrap` | Lets a new repository start with empty checks and declare them in its first delivery. |
| Project | `backend` | Default and `roles` bindings for `orchestrator`, `developer`, `verifier`, `triage` and `rulingReview`. |
| Project | `permissions` | Per-project overrides for access, network hosts and approval wait. |
| Project | `concurrency` | Optional model-capacity setting used by worker and interactive startup. |
| Project | `parallelism` | `"auto"` or explicit caps for parallel tickets, agents per ticket and local jobs. |
| Project | `review` | `firstPassVerifiers` sets the number of independent first-review passes. |
| Project | `maxRepairRounds` | Verifier rejection limit for the ticket ladder. |
| Project | `autonomy` | `"conservative"` allows validated autonomous decisions. `"ask"` routes proposed decisions to the owner. |
| Project | `timeouts` | Developer, Verifier and check deadlines. |
| Project | `checkBudget` | Advisory check time budgets for the fast and full tiers. |
| Project | `cleanChecks` | Set false to run required checks in the Developer's checkout. |
| Project | `cleanup` | `retainDays` for Blocked or Cancelled worktrees. |
| Project | `tracker` | GitHub, Azure DevOps or local-only ticket binding. |
| Project | `intake` | `workflow` chooses whether intake suggests, skips or applies an engineering route. |
| Project | `architecture` | `rules` selects the project's architecture guidance file. |
| Project | `codebaseMemory` | Set false to turn off worktree indexing. |
| Global | `version` | Configuration format version. Use `1`. |
| Global | `default` | Default CLI, model and reasoning effort. |
| Global | `roles` | Role overrides, including `triage` and `rulingReview`. |
| Global | `permissions` | Default access, network hosts and approval wait. |
| Global | `dashboard` | `origins` allows external dashboard addresses. `tailscaleUsers` allows owner sign-in by Tailscale login. |

## Develop Crucible

Crucible refuses its own repository, its worktrees and other clones as targets. Make Crucible changes directly in a separate worktree and follow the [repository instructions](AGENTS.md). You can develop and test Crucible on Windows or Linux ([Linux development](docs/ENGINEERING.md#linux-development)); every change must still pass the Windows CI.

| Command | What it runs |
| --- | --- |
| `npm run build` | Compiles TypeScript and builds the Windows job helper required by the test harness. |
| `npm run check` | TypeScript checking for the main project, the linter and the public scan. |
| `npm run lint` | The linter alone ([Biome](https://biomejs.dev), configured in `biome.json`). |
| `npm run coverage` | The full harness with coverage of `src/`; pass harness arguments after `--`. The report lands in `coverage/`. |
| `npx tsc -p src/temporal/tsconfig.json --noEmit` | TypeScript checking for the Temporal runtime. |
| `npm run test:fast` | Tests that need no Temporal server. |
| `npm test` | The full harness, including Temporal scenarios and the Python helper test. |
| `npm test -- test/dashboard.test.ts` | A focused file through the Windows containment harness. |

The harness runs bounded pools and runs files that hold shared machine resources alone. Run one harness command at a time. The [Temporal scenarios](test/temporal), watcher and browser tests, and tests that use Herdr or private temporary directories require the harness. See the [cleanup guide](docs/CLEANUP.md) and [live fixture rules](test/live/README.md).

### Documentation

| Document | Purpose |
| --- | --- |
| [Workflow example](docs/WORKFLOW-EXAMPLE.md) | Follow an example from intake to delivery. |
| [Engineering methods](docs/ENGINEERING.md) | Developer, Verifier and runtime responsibilities. |
| [Skills and intake routes](docs/SKILL-WORKFLOW.md) | Choose a method for a request. |
| [Installation runbook for agents](docs/INSTALL.md) | Hand this to an agent to install Crucible and walk you through the choices. |
| [Superagent skill](skills/superagent/README.md) | Let an agent run Crucible for you by writing requests, answering holds, watching runs and filing defects. |
| [Integrations](docs/INTEGRATIONS.md) | Trackers, Herdr, Glassbox and Codebase Memory. |

## Known limits

- Execution is single-machine. Native Windows is the only supported platform for production use; Linux is for developing Crucible only.
- Temporal bounds goal history. Current slot waiting stays inside activities to avoid repeated workflow events. Very long goals have no automatic history rollover.
- Delivery can update a checklist Crucible created in a tracker. Acceptance checkboxes on pre-existing issues stay as written.
- The dashboard has no push notifications.
