<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/wordmark-dark.png">
    <img src="docs/images/readme/wordmark-light.png" alt="Crucible" width="420">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/VAR00000/crucible/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/VAR00000/crucible/ci.yml?branch=main&logo=github&label=CI" alt="CI"></a>
  <a href="https://github.com/VAR00000/crucible/releases/latest"><img src="https://img.shields.io/github/v/release/VAR00000/crucible?label=release&color=e2541a" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <br>
  <img src="https://img.shields.io/badge/Windows-supported-0078D4?logo=windows" alt="Windows: supported">
  <img src="https://img.shields.io/badge/Linux-supported-0078D4?logo=linux&logoColor=white" alt="Linux: supported">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524.12-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 24.12 or later">
</p>

<h3 align="center">Describe the work to your agent. Crucible plans, builds, reviews, tests and merges it.</h3>

<p align="center">
  <img src="docs/images/readme/hero.png" alt="A software factory on your machine: a superagent chat reports a delivered ticket that the Verifier accepted and the checks passed, in front of the Crucible dashboard's Now page">
</p>

Crucible is a software factory that runs on your own machine. You describe the work in your Claude Code, Codex or Copilot chat. Crucible splits it into tickets, builds each one in its own Git worktree, has a separate agent review it, runs your project's checks on a clean checkout and merges only what passes. Decisions about scope and requirements stay with you.

## Get started

1. Run this in a terminal with Node.js and Git:

   ```powershell
   npx "github:VAR00000/crucible#v1.5.3" setup
   ```

2. Answer setup's questions. Its defaults install the skill that turns your agent chat into your **superagent**.
3. Open that chat and ask it to set up a project. It guides you through checks, rules, models, budgets and permissions.
4. Request work in that chat and follow it on the dashboard.

You need Windows or Linux ([what Linux needs](docs/INSTALL.md#linux)), Docker, Herdr, and at least one signed-in agent CLI. The command runs the selected release's build code with your permissions before setup asks any questions; to read the code first, install it [by hand](docs/OPERATING.md#manual-setup). The [installation guide](docs/INSTALL.md) has every step, and you can hand it to an agent.

## What it does

- **Requirements first.** Crucible clarifies open questions, records acceptance criteria and splits large requests into [coordinated tickets](docs/HOW-IT-WORKS.md#how-a-ticket-flows).
- **Independent review.** A separate Verifier agent reviews every result. You [choose the model for each role](docs/SETTINGS.md#roles-models-and-personas). Rejected work returns to the Developer for repair.
- **Enforced quality checks.** Nothing that fails your [tests, lint, coverage or mutation testing](docs/SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation) is delivered.
- **Delegated operation.** Your superagent starts work, monitors it and answers questions [within the permissions you grant](docs/SUPERAGENT.md#what-it-is-allowed-to-do). Its actions are logged.
- **Durable execution.** Work resumes after restarts, crashes and power cuts, and pauses at the [budget](docs/SETTINGS.md#budgets-capacity-and-time) you set.

Crucible also supports phone notifications, issue trackers and checks against real environments. See the [full feature list](docs/FEATURES.md).

## Static checks and invariants

AI agents do not reliably follow project rules, especially as a codebase grows. Crucible therefore verifies every change against the rules you define before it is delivered. There are two kinds of rule:

- **Static checks** are tools that analyze the code without running it, such as linters, type checkers and secret scanners. They give the same result every time and suit rules that a tool can detect, such as "pages never access the database directly".
- **Invariants** are written requirements that must always hold, such as "an order total is never negative". The Developer agent receives them before it starts. The Verifier must then report on each one that applies to the change.

If a check fails, or an invariant is violated or missing from the report, the work returns for repair.

The two complement each other. For example, a new refund feature can pass linting and all existing tests and still allow a negative order total, because no test covers refunds. The Verifier reviews the change against the invariant and can reject it. Because an agent's review can also miss a defect, we recommend a test for each invariant where possible.

To add an invariant, ask your superagent: "Add an invariant: an order total is never negative. Back it with a test."

[How to choose between checks and invariants, with examples](docs/RULES-AND-CHECKS.md)

## How it works

Orange marks what you use, grey Crucible's own components, blue its AI agents and green your repository.

```mermaid
---
config:
  look: classic
  fontFamily: ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif
  themeCSS: ".edgeLabel p { padding: 1px 8px; border-radius: 6px; background: #57606a; } .labelBkg { background: transparent !important; }"
  themeVariables: { lineColor: "#8b949e", edgeLabelBackground: "transparent" }
  flowchart: { nodeSpacing: 24, rankSpacing: 30, diagramPadding: 8, wrappingWidth: 280, subGraphTitleMargin: { top: 6, bottom: 10 } }
---
flowchart TB
    you("<b>You</b>"):::you
    chat("<b>Superagent</b><br/>your agent chat"):::you
    dash("<b>Dashboard</b><br/>browser or phone"):::you

    subgraph machine["<b>Crucible on your machine</b>"]
        cli("<b>crucible CLI</b><br/>checks every permission"):::core
        temporal("<b>Temporal</b><br/>durable workflows"):::core
        db("<b>SQLite</b><br/>tickets, decisions, spend"):::core

        subgraph agents["<b>AI agents</b>, each on the CLI and model you pick"]
            direction LR
            orch("<b>Orchestrator</b><br/>plans the tickets"):::agent
            dev("<b>Developer</b><br/>builds and repairs"):::agent
            ver("<b>Verifier</b><br/>reviews the result"):::agent
            tri("<b>Triage</b><br/>helps stuck tickets"):::agent
            orch ~~~ dev
            ver ~~~ tri
        end

        runner("<b>Runner</b><br/>your checks, clean checkout"):::core
        cli --> temporal
        cli --> db
        temporal --> agents
        db ~~~ agents
        agents --> runner
    end

    repo("<b>Your target branch</b><br/>verified work only"):::done

    you -->|asks| chat
    you -->|watches| dash
    chat <-->|requests, events| machine
    dash ---|live view| machine
    machine --> repo
    %% The empty last node keeps GitHub's zoom buttons off the chart on a phone.
    repo ~~~ space[" <br/> "]:::space

    classDef you fill:#c2410c,stroke:#c2410c,color:#fff,rx:10,ry:10
    classDef agent fill:#1d4ed8,stroke:#1d4ed8,color:#fff,rx:10,ry:10
    classDef core fill:#475569,stroke:#475569,color:#fff,rx:10,ry:10
    classDef done fill:#15803d,stroke:#15803d,color:#fff,rx:10,ry:10
    classDef space fill:none,stroke:none
    linkStyle default color:#fff
    classDef zone fill:#8b949e1a,stroke:#8b949e66,rx:12,ry:12
    class machine,agents zone
```

[How it works](docs/HOW-IT-WORKS.md) follows a ticket step by step and explains each part.

## The dashboard

![The Now page: counters for Needs you, Work in progress, Up next and Delivered, then the tickets that need you with the chat to answer in, what happened since you last looked, and the work in progress](docs/images/dashboard-now.png)

The dashboard shows work in progress, deliveries, costs and open questions, on your computer and [on your phone](docs/DASHBOARD.md#on-your-phone). You answer in your superagent chat. [Tour of the dashboard](docs/DASHBOARD.md)

## Tested on hard projects

How reliable is the status "Delivered"? We tested Crucible on three projects that are demanding even for experienced developers:

- **Acorn parser:** a deep change inside a widely used JavaScript library.
- **SQL database:** a small database of its own, from an empty folder.
- **Shared spreadsheet:** several people edit one sheet at once, also offline.

Crucible built each project three times from one written request, without anyone answering questions. Each run included a simulated ten-minute power cut and one change request. After delivery, we graded the result with hundreds of checks that Crucible had not seen.

**In all nine runs, every check passed.** Extended testing afterwards found five bugs in the spreadsheet runs.

In the chart, each ring is one run and each segment is one area of the request, such as "undo". A segment is green when all checks for that area passed.

<p><picture>
  <source media="(max-width: 600px)" srcset="docs/images/hard-projects/nine-runs-phone.svg">
  <img src="docs/images/hard-projects/nine-runs.svg" alt="Three dials, one per project: the Acorn parser, a SQL database and a shared spreadsheet. Each has a ring per run with a piece for every area of the request, lit when all hidden checks in it passed.">
</picture></p>

[Projects, detailed results and known problems](docs/HARD-PROJECTS.md)

## Releases

**Stable** is the tested release that setup installs. **Canary** gets fixes and features first, often the same day. Switch at any time with `crucible update --channel canary` or `--channel stable`. [How the channels differ](docs/OPERATING.md#stable-and-canary-releases) · [Changelog](CHANGELOG.md)

## Documentation

| Read | To |
| --- | --- |
| [Install, update and remove](docs/INSTALL.md) | Set up Crucible, manually or with an agent. |
| [Static checks and invariants](docs/RULES-AND-CHECKS.md) | Define and enforce the rules of your project. |
| [Superagents](docs/SUPERAGENT.md) | Configure your superagent's tasks and permissions. |
| [Schedule work](docs/SCHEDULING.md) | Set a recurring or one-time reminder and check what the agent did. |
| [Dashboard](docs/DASHBOARD.md) | Look up every page and status. |
| [Settings](docs/SETTINGS.md) | Choose checks, models, budgets and limits. |
| [Worked example](docs/WORKFLOW-EXAMPLE.md) | Follow one real feature from the request to the delivered commit, with pictures. |
| [All documents](docs/README.md) | Find the rest, with the full command and configuration reference. |

## Known limits

- Crucible runs on one machine, on Windows or Linux ([Linux limits](docs/INSTALL.md#linux-limits)). macOS is not supported.
- A very long goal has no automatic rollover of its history, which Temporal limits in size.
- In an issue tracker, Crucible only ticks checklists it created. Checkboxes in issues that existed before stay as they are.
