<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/wordmark-dark.png">
    <img src="docs/images/readme/wordmark-light.png" alt="Crucible" width="372">
  </picture>
</p>

<p align="center">
  <sub><b>crucible</b> /ˈkruːsɪbəl/ <i>noun</i></sub>
  <br>
  <sub><b>1.</b> a vessel for melting and refining metal &nbsp; <b>2.</b>&nbsp;a&nbsp;severe&nbsp;test&nbsp;that&nbsp;proves&nbsp;a&nbsp;thing's&nbsp;worth</sub>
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
   npx "github:VAR00000/crucible#v1.7.0" setup
   ```

2. Answer setup's questions. Its defaults install the skill that turns your agent chat into your **superagent**.
3. Open that chat and ask it to set up a project. It guides you through checks, rules, models, budgets and permissions.
4. Request work in that chat and follow it on the dashboard.

You need Windows or Linux ([what Linux needs](docs/INSTALL.md#linux)), Docker, Herdr, and at least one signed-in agent CLI. macOS is not supported. The command runs the selected release's build code with your permissions before setup asks any questions; to read the code first, install it [by hand](docs/OPERATING.md#manual-setup). The [installation guide](docs/INSTALL.md) has every step, and you can hand it to an agent.

## What it does

- **Requirements first.** Crucible clarifies open questions, records acceptance criteria and splits large requests into [coordinated tickets](docs/HOW-IT-WORKS.md#how-a-ticket-flows).
- **Independent review.** A separate Verifier agent reviews every result. You [choose the model for each role](docs/SETTINGS.md#roles-models-and-personas). Rejected work returns to the Developer for repair.
- **Enforced quality checks.** Nothing that fails your [tests, lint, coverage, property tests or mutation testing](docs/SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation) is delivered.
- **Proofs for critical rules.** Prove the few rules that must never break with [Lean 4](docs/LEAN.md), such as "a payment is released once", and every later change that breaks one is stopped. Off until you ask for it.
- **A map of what your project knows.** See its areas, decisions, rules and checks as [one connected map](#project-knowledge), and find out why a rule exists and what guards it.
- **Delegated operation.** Your superagent starts work, monitors it and answers questions [within the permissions you grant](docs/SUPERAGENT.md#what-it-is-allowed-to-do). Its actions are logged.
- **Durable execution.** Work resumes after restarts, crashes and power cuts, and pauses at the [budget](docs/SETTINGS.md#budgets-capacity-and-time) you set.

Crucible also supports phone notifications, issue trackers and checks against real environments. See the [full feature list](docs/FEATURES.md).

## Static checks and invariants

AI agents do not reliably follow project rules, especially as a codebase grows. Crucible therefore verifies every change against the rules you define before it is delivered. There are two kinds of rule:

- **Static checks** are tools that analyze the code without running it, such as linters, type checkers and secret scanners. They give the same result every time and suit rules that a tool can detect, such as "pages never access the database directly".
- **Invariants** are written requirements that must always hold, such as "an order total is never negative". The Developer agent receives them before it starts. The Verifier must then report on each one that applies to the change.

If a check fails, or an invariant is violated or missing from the report, the work returns for repair.

The two complement each other. For example, a new refund feature can pass linting and all existing tests and still allow a negative order total, because no test covers refunds. The Verifier reviews the change against the invariant and can reject it. Because an agent's review can also miss a defect, we recommend a test for each invariant where possible.

On the project page, **Invariants** lists them by area, with the checks linked to each and their latest result. **No check linked** means that only the Verifier guards the invariant, as far as Crucible knows.

To add an invariant, ask your superagent: "Add an invariant: an order total is never negative. Back it with a test."

For an app with a user interface, **journeys** describe what its users want to do. Your superagent can walk them like a user and report what no check expects.

[How to choose between checks, invariants and journeys, with examples](docs/RULES-AND-CHECKS.md)

## Project knowledge

A project's rules, decisions and terms usually lie in many separate files. Crucible reads them as one **ontology**: every item has a type, such as decision, rule, component, check, proof, user journey or term, and every link says what it means, such as "this decision *motivates* this rule" or "this check *tests* it". You see the result as a map that you can zoom from the whole project to one item.

<p><a href="docs/DASHBOARD.md#knowledge"><picture>
  <source media="(max-width: 600px)" srcset="docs/images/dashboard-knowledge-phone.png">
  <img src="docs/images/dashboard-knowledge.png" alt="The knowledge map of an example project: its areas as boxes, with rules, decisions, components, checks, a Lean proof and a user journey as circles, and a word on each line such as tests, motivates or constrains">
</picture></a></p>

It answers questions such as:

- Why does this rule exist, and which decision led to it?
- Which rules have a check or proof behind them, and which have none?
- What else does a change to this component touch?

The map comes straight from the files in your repository, so there is no second copy to maintain. `crucible architecture knowledge` also reports broken links and rules that were copied into other documents.

To see it, open **Projects** on the dashboard and choose **Knowledge**, or [try it in the live demo](https://var00000.github.io/crucible/). [How to read the map](docs/DASHBOARD.md#knowledge)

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

The dashboard shows work in progress, deliveries, costs and open questions, on your computer and [on your phone](docs/DASHBOARD.md#on-your-phone). You answer in your superagent chat. [Open the live demo](https://var00000.github.io/crucible/) with example data, or take the [tour of the dashboard](docs/DASHBOARD.md).

## Test runs

When Crucible reports a ticket as delivered, is the result right? Two large test runs with real AI agents examine this. The results were graded with checks that Crucible had not seen.

<p><a href="docs/test-runs/HARD-PROJECTS.md"><picture>
  <source media="(max-width: 600px)" srcset="docs/images/readme/test-run-hard-phone.svg">
  <img src="docs/images/readme/test-run-hard.svg" alt="Three hard projects: 9 of 9 runs passed every hidden check. Read the report.">
</picture></a></p>

**[Three hard projects](docs/test-runs/HARD-PROJECTS.md)** shows the finished programs, how each run went, and the five bugs that longer testing found afterwards.

<p><a href="docs/test-runs/TEN-DAYS.md"><picture>
  <source media="(max-width: 600px)" srcset="docs/images/readme/test-run-days-phone.svg">
  <img src="docs/images/readme/test-run-days.svg" alt="Ten days of real use: 87 of 91 everyday requests delivered and right. Read the report.">
</picture></a></p>

**[Ten days of real use](docs/test-runs/TEN-DAYS.md)** compares Azure DevOps with GitHub, checks the Usage report token by token, and describes the 20 problems it found in Crucible.

**[Ten days again, on version 1.5.4](docs/test-runs/TEN-DAYS-AGAIN.md)** repeats them two days later on a new version: 88 of 91 requests were right, and both runs together 175 of 182.

## Releases

**Stable** is the tested release that setup installs. **Canary** gets fixes and features first, often the same day. Switch at any time with `crucible update --channel canary` or `--channel stable`. [How the channels differ](docs/OPERATING.md#stable-and-canary-releases) · [Changelog](CHANGELOG.md)

## Documentation

| Read | To |
| --- | --- |
| [Install, update and remove](docs/INSTALL.md) | Set up Crucible, manually or with an agent. |
| [Checks, invariants and journeys](docs/RULES-AND-CHECKS.md) | Define and enforce the rules of your project. |
| [Superagents](docs/SUPERAGENT.md) | Configure your superagent's tasks and permissions. |
| [Schedule work](docs/SCHEDULING.md) | Set a recurring or one-time reminder and check what the agent did. |
| [Dashboard](docs/DASHBOARD.md) | Look up every page and status. |
| [Settings](docs/SETTINGS.md) | Choose checks, models, budgets and limits. |
| [Worked example](docs/WORKFLOW-EXAMPLE.md) | Follow one real feature from the request to the delivered commit, with pictures. |
| [All documents](docs/README.md) | Find the rest, with the full command and configuration reference. |
