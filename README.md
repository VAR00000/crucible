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

<h3 align="center">Ask your agent in plain words. Crucible plans, builds, reviews, tests and merges the work.</h3>

<p align="center">
  <img src="docs/images/readme/hero.png" alt="A software factory on your machine: a superagent chat reports a delivered ticket that the Verifier accepted and the checks passed, in front of the Crucible dashboard's Now page">
</p>

Crucible is a software factory that runs on your own machine. You say what you want in your own Claude Code, Codex or Copilot chat. Crucible turns it into tickets, builds each one in its own Git worktree, has a separate agent review it, runs your project's checks on a clean checkout and merges only what passes. You decide what only you can decide.

## Get started

1. Run this in a terminal with Node.js and Git:

   ```powershell
   npx "github:VAR00000/crucible#v1.5.1" setup
   ```

2. Answer setup's questions. Its defaults install the skill that turns your agent chat into your **superagent**.
3. Open that chat and ask it to set up a project. It walks you through checks, rules, models, budgets and what it may do on its own.
4. From then on, ask for work in plain words, and watch it on the dashboard.

You need Windows or Linux ([what Linux needs](docs/INSTALL.md#linux)), Docker, Herdr, and at least one signed-in agent CLI. The command runs the selected release's build code with your permissions before setup asks any questions; to read the code first, install it [by hand](docs/OPERATING.md#manual-setup). The [installation guide](docs/INSTALL.md) has every step, and you can hand it to an agent.

## What it does

- **Asks before it builds.** It clears up what is vague, writes down what "done" means and splits a big request into [tickets that fit together](docs/HOW-IT-WORKS.md#how-a-ticket-flows).
- **One agent builds, another judges.** A separate Verifier reviews every result, on [any mix of models](docs/SETTINGS.md#roles-models-and-personas) you like. Rejected work goes back for repair.
- **Your checks decide.** Nothing that fails your [tests, lint, coverage or mutation testing](docs/SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation) is delivered.
- **Your superagent runs it for you.** It starts work, follows it and answers what you [allow it to answer](docs/SUPERAGENT.md#what-it-is-allowed-to-do). Everything it does is logged.
- **It keeps going.** Work survives restarts, crashes and power cuts, and pauses at the [budget](docs/SETTINGS.md#budgets-capacity-and-time) you set.

There is much more, such as phone notifications, issue trackers and checks against real environments: [all features, one line each](docs/FEATURES.md).

## Static checks and invariants

Agents forget rules, above all in the tenth feature. In Crucible, your project's rules decide what is delivered. There are two kinds, and you choose both:

- **Static checks** are tools that read the code, such as lint, a type check or a secret scan. They stop what a tool can see, such as a page that talks to the database directly, and they give the same answer every time.
- **Invariants** are promises in plain words that must always hold, such as "an order total is never negative". The Developer gets them before it builds. The Verifier, a separate agent, must then report on every one that applies to the change.

If a check fails, or an invariant is broken or missing from the report, the work goes back for repair.

**Why both?** Say a new refund feature passes lint and every test, because no test tries a refund. It can still push an order total below zero. The Verifier has the rule in front of it and can send the work back. An agent can miss something too, so the guide shows how to back an invariant with a test.

To add one, tell your superagent: "Add an invariant: an order total is never negative. Back it with a test."

[Which rule belongs where, with examples](docs/RULES-AND-CHECKS.md)

## How it works

Orange is your side, grey is Crucible itself, blue is the work of its AI agents and green is your repository.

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

The dashboard shows what runs, what was delivered, what it cost and what waits for you, on your computer and [on your phone](docs/DASHBOARD.md#on-your-phone). You answer in your superagent chat. [Tour of the dashboard](docs/DASHBOARD.md)

## Tested on hard projects

When Crucible says that something is "Delivered", can you rely on it? To find out, we gave it three projects that are hard even for experienced developers:

- **Acorn parser:** a deep change inside a widely used JavaScript library.
- **SQL database:** a small database of its own, from an empty folder.
- **Shared spreadsheet:** several people edit one sheet at once, also offline.

Crucible builds each project three times, from one written request, with nobody there to answer questions. On the way we cut the power for ten minutes and ask for one thing more. Only when it says "Delivered" do we test the result, with hundreds of checks that it never saw.

**Eight of the nine runs are graded so far, and every check passed in all eight.** Longer searches afterwards still found five bugs in the spreadsheets.

In the picture, each ring is one run. Each piece of a ring is one area of the request, such as "undo", and it is green when all checks for that area passed.

<p><picture>
  <source media="(max-width: 600px)" srcset="docs/images/hard-projects/nine-runs-phone.svg">
  <img src="docs/images/hard-projects/nine-runs.svg" alt="Three dials, one per project: the Acorn parser, a SQL database and a shared spreadsheet. Each has a ring per run with a piece for every area of the request, lit when all hidden checks in it passed.">
</picture></p>

[See the projects, every result and what went wrong](docs/HARD-PROJECTS.md)

## Releases

**Stable** is the tested release that setup installs. **Canary** gets fixes and features first, often the same day. Switch any time with `crucible update --channel canary` or `--channel stable`. [How the channels differ](docs/OPERATING.md#stable-and-canary-releases) · [Changelog](CHANGELOG.md)

## Documentation

| Read | To |
| --- | --- |
| [Install, update and remove](docs/INSTALL.md) | Set Crucible up, by yourself or with an agent. |
| [Static checks and invariants](docs/RULES-AND-CHECKS.md) | Choose the rules your project must never break, and set them up. |
| [Superagents](docs/SUPERAGENT.md) | Decide what your superagent does and may do. |
| [Schedule work](docs/SCHEDULING.md) | Set a recurring or one-time reminder and check what the agent did. |
| [Dashboard](docs/DASHBOARD.md) | Know what every page and status word means. |
| [Settings](docs/SETTINGS.md) | Choose checks, models, budgets and limits. |
| [Worked example](docs/WORKFLOW-EXAMPLE.md) | Follow one real feature from the request to the delivered commit, with pictures. |
| [All documents](docs/README.md) | Find the rest, with the full command and configuration reference. |

## Known limits

- Crucible runs on one machine, on Windows or Linux ([Linux limits](docs/INSTALL.md#linux-limits)). macOS is not supported.
- A very long goal has no automatic rollover of its history, which Temporal limits in size.
- In an issue tracker, Crucible only ticks checklists it created. Checkboxes in issues that existed before stay as they are.
