<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/wordmark-dark.png">
    <img src="docs/images/readme/wordmark-light.png" alt="Crucible" width="420">
  </picture>
</h1>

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

> This page describes the newest canary, `v1.5.0-canary.20261223.2`. For the latest stable release, v1.4.2, read [its README](https://github.com/VAR00000/crucible/blob/v1.4.2/README.md).

Crucible is a local software factory. Give it a written request or links to existing GitHub issues for a project. Its Orchestrator turns the request into a plan of tickets with acceptance criteria. Coding agents implement each ticket in an isolated Git worktree, and independent agents review the result. The runtime runs the project's own checks on a clean checkout by default and merges verified work into the target branch. The owner answers decisions the agents cannot settle.

You work with Crucible through your **superagent**: your own Claude Code, Codex or Copilot CLI chat with the Crucible skill. You tell it what you want; it starts and steers the work, answers what it is allowed to answer and brings you the rest. The dashboard is where you watch the work and see what waits for your decision.

## Features

What Crucible does, one line each. Each name links to more detail. **(1.5)** marks a feature that needs Crucible 1.5 or later. While the latest stable release is older than that, you get it from the [canary channel](#stable-and-canary-releases).

### Ask and decide

- **[Superagent](#superagents):** ask for work in plain words, in your own Claude Code, Codex or Copilot chat. It starts the work, follows it and brings you what only you can decide.
- **[Permissions](#what-it-is-allowed-to-do):** you choose what the superagent may do on its own, up to acting fully as you. Everything it does is logged.
- **[Change of course](#operating-crucible):** ask your superagent to pause, resume, re-plan or cancel running work, within the permissions you gave it.
- **[One superagent or several](#one-overall-superagent-or-one-per-project):** one chat for everything, or a separate one per project, each with its own permissions.
- **[Events, waking and reminders](#how-events-reach-it):** questions, warnings and finished work arrive in your chat. With no chat open, Crucible can wake the superagent itself, and you can schedule regular work such as a daily health check.
- **[Guided setup](#get-started):** once the prerequisites are in place, one command installs Crucible, then your agent walks you through setting up each project.
- **[Exploring your app](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#exploring-the-app) (1.5):** on request or on a schedule, the superagent uses your app in a browser the way a user would, and plans a fix for each bug it can repeat, for you to start.

### Plan

- **[Questions before work](#intake-routes):** the Orchestrator settles what is unclear first, by asking you, looking up facts or trying a prototype, and writes down what "done" means.
- **[Tickets that fit together](#how-a-ticket-flows):** a big request becomes several tickets with their dependencies, and independent ones run in parallel.
- **[New projects](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#new-repositories-and-bootstrap):** start from an empty folder. The first ticket sets up the project's checks before feature work begins.
- **[Architecture rules](#what-steers-the-agents):** your written rules and decisions guide every agent, and the Verifier reports on each rule that applies.
- **[Issue trackers](https://github.com/VAR00000/crucible/blob/canary/docs/INTEGRATIONS.md#ticket-trackers):** start from a GitHub issue, which Crucible reads, or link an Azure DevOps work item and describe it in your request. Crucible assigns them to you when the work starts, asks first if a teammate already has one, and comments on them and closes them when the work lands.

### Build and review

- **[Separate worktrees](#what-it-is-built-on):** every ticket is built in its own Git worktree, so parallel work never mixes.
- **[Test-first development](#skills-by-role):** the Developer writes a failing test before the change and keeps the proof of both runs.
- **[Independent review](#roles-models-and-personas):** a separate Verifier judges the committed result against the ticket. Up to three can review the first attempt.
- **[Automatic repair](#how-a-ticket-flows):** rejected work goes back to the Developer, up to a limit you set. A ticket that stays stuck comes to you with a proposed way forward.
- **[Any mix of models](#roles-models-and-personas):** give each role its own CLI, model and effort, so one provider's model can check another's work.
- **[Joint merges](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#overlapping-tickets):** tickets that turn out to change the same files can be merged, reviewed and checked as one. Overlaps known at planning run one after the other.
- **[Security review](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#security-review):** when planning calls for one, for example because the work touches secrets or untrusted input, the review must show evidence for each risk it named.
- **[Your review guide](#what-steers-the-agents) (1.5):** a `REVIEW.md` in your project tells the Verifier where to look.
- **[Code map](https://github.com/VAR00000/crucible/blob/canary/docs/INTEGRATIONS.md#codebase-memory-mcp):** an optional index helps agents find functions and their callers in larger repositories.
- **[Hosted Developers](#configuration):** optionally build in Claude cloud, Codex cloud or Copilot. The result is still checked on your machine.

### Check before delivery

- **[Your own checks](#quality-gates-tests-lint-coverage-and-mutation):** the tests, lint, coverage and mutation testing you configure run on a clean checkout, and nothing that fails them is delivered.
- **[Hosted CI](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#remote-ci-checks):** delivery can also wait for your pipeline on GitHub Actions to pass.
- **[Real environments](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#environment-profiles):** run checks against a test or staging system and investigate problems there, within the access you set.
- **[Running-app check](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#running-app-evidence) (1.5):** the Verifier also looks at screenshots or output of the running app, and a pull request you ask for can show the screenshots. Off until you turn it on.
- **[Final review](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#stage-conformance-review):** a goal with several tickets ends with one review of the whole result, and up to five places where it drifted from your architecture become follow-up tickets.

### Watch

- **[Dashboard](#the-dashboard):** every goal and ticket as it happens, with its current step, its full story and what it cost.
- **[Needs you](#needs-you):** one list of everything that waits for your decision, with the possible answers. You answer in your superagent chat.
- **[Project map](#projects) (1.5):** each project as one graph you move and zoom, on desktop and phone: what is done, what runs now, what comes next and what waits for you.
- **[Phone app and notifications](#on-your-phone):** the same pages on your phone, with a push when something needs you.
- **[Agents in Herdr](https://github.com/VAR00000/crucible/blob/canary/docs/INTEGRATIONS.md#agent-terminals) (1.5):** when your superagent chat runs in Herdr, the Developers and Verifiers at work are listed under it, and a click opens their terminal.
- **[Project rules](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#rules-section) (1.5):** on each project's page, every rule, how it is enforced and what it caught recently. [Rule or check?](https://github.com/VAR00000/crucible/blob/canary/docs/RULES-AND-CHECKS.md) helps you choose.

### Run it

- **[Survives restarts](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#dashboard-autostart):** running work continues after a restart, a crash or a power cut. A step that was cut off runs again.
- **[Budgets and capacity](#budgets-capacity-and-time):** limit tokens or dollars per goal and per day, and how much runs at once. Work pauses at a limit.
- **[Feature branch delivery](#deliver-follow-ups-to-one-pull-request):** collect several goals on one branch for a single pull request.
- **[Stable and canary releases](#stable-and-canary-releases):** choose how early you get changes. An update carries running goals over, or names the ones that must finish first.
- **[Health check](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#commands):** `crucible doctor` finds problems in the installation, and `--fix` repairs what it can.
- **[Standard Windows accounts](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#non-admin-windows-account) (1.5):** Crucible runs without admin rights and lists the few one-time steps that need an administrator.

## Architecture overview

Orange is your side (you and your superagent), grey is Crucible's own machinery, blue is the work of its AI agents and green is your repository. The other charts on this page use the same colours.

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

| Layer | What it does |
| --- | --- |
| **You** | Say what you want in your agent chat, decide what only you may decide, and watch progress on the dashboard. |
| **Superagent** | Your agent working for you under a named identity with permissions you grant. It writes requests, steers goals, answers routine holds, verifies deliveries and escalates the rest. It never edits product code. [How superagents work](#superagents) |
| **crucible CLI** | The one entry point. Every superagent command runs as its identity (`--as <name>`) and is checked against its grants and scope. |
| **Temporal and the Crucible worker** | Temporal keeps each goal's history durable, so work survives restarts, power cuts and updates. The worker's workflows plan, assign, review, repair, triage and deliver, and its activities run the agents, Git and the checks. |
| **Agent roles** | Separate agents with separate prompts and skills: the Orchestrator plans, the Developer builds, the Verifier reviews independently, triage proposes how to settle stuck tickets. Each role can use a different CLI and model. [Roles, models and personas](#roles-models-and-personas) |
| **Runner and worktrees** | Each ticket gets its own Git worktree. The Runner runs your project's checks on a clean checkout and nothing is delivered unless they pass and the Verifier accepts. |
| **Dashboard** | Watches every goal, queues events for your superagents, sends push notifications and shows you what needs you. [The dashboard](#the-dashboard) |
| **SQLite** | Keeps the projects, tickets, findings, decisions and spend that the dashboard shows. |
| **Optional extras** | An issue tracker (GitHub or Azure DevOps) whose tickets Crucible binds and closes, and hosted writers (Claude cloud, Codex cloud or Copilot) that can take Developer turns. |

### Get started

1. Install Crucible using [Quick start](#quick-start).
2. Accept setup's default to install the skill for your agent tool and register the `superagent` identity.
3. Open your agent chat and ask it to set up a project. It walks you through checks, rules, tracker, models, budgets and its own permissions, and connects the chat. [Superagent skill](https://github.com/VAR00000/crucible/blob/canary/skills/superagent/crucible-superagent/SKILL.md)
4. From then on, ask your superagent for work in plain words. Open the dashboard to watch; answer what needs you in the chat. [Dashboard sign-in](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#dashboard-sign-in)

## Superagents

A superagent is a named identity that your own agent uses to operate Crucible on your behalf. Crucible itself runs the Orchestrator, Developer and Verifier. The superagent sits on your side of the table: it writes requests, follows runs, answers the questions it is allowed to answer and tells you about the rest. It never edits product code itself. Changes always go through intake, so every change gets a plan, a reviewed candidate and the project's checks.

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
    sa("<b>Superagent</b><br/>your agent chat"):::you
    q("<b>Event queue</b><br/>questions, warnings, results"):::core
    t("<b>Tickets</b><br/>built, reviewed and checked"):::agent
    o("<b>Orchestrator</b><br/>plans the tickets"):::agent
    q -->|events| sa
    you <-->|"asks, decides"| sa
    sa -->|answers| t
    sa -->|new work| o
    o --> t
    t --> q
    %% The empty last node keeps GitHub's zoom buttons off the chart on a phone.
    q ~~~ space[" <br/> "]:::space

    classDef you fill:#c2410c,stroke:#c2410c,color:#fff,rx:10,ry:10
    classDef agent fill:#1d4ed8,stroke:#1d4ed8,color:#fff,rx:10,ry:10
    classDef core fill:#475569,stroke:#475569,color:#fff,rx:10,ry:10
    classDef space fill:none,stroke:none
    linkStyle default color:#fff
```

### What a superagent does

| Job | How it does it |
| --- | --- |
| Set up a project | Walks you through setup in chat, one stage at a time (repository, checks, lint and coverage, screenshots of the running app, architecture rules, tracker, models, budgets, chat connection), applying only what you approve. |
| Start and steer work | Turns your request into a written brief and sends it to the Orchestrator with `crucible intake ... --as <name>` once you granted `start` for the project. Changes of direction, re-plans, questions to a goal's Orchestrator and new attempts go through it too. |
| Answer holds | Claims a hold, reads its brief (ticket, reviews, findings, proposal, earlier owner decisions in the same project) and answers with one of the offered answers and a reason. |
| Run grilling with you | A grilling, grill-with-docs, to-questionnaire or wayfinder round is yours, even when it holds owner authority. Its event says `Audience: owner`; the superagent puts every question to you in full in the chat (context, options, recommendation), explains when you ask, and sends your decision for each question back to the Orchestrator in one answer. Crucible refuses an answer that lacks your decision for any question. |
| Watch runs | Receives warnings, ended goals, idle notices and scheduled reminders, and reports what needs you. |
| Verify deliveries | Checks that a delivered goal did what was asked and files a defect through intake when it did not. |
| Keep notes | Writes a private notebook that every later brief includes, so it remembers what it learned about your projects. |

Every action is recorded in `crucible superagent log` with who did it, the decision and the stated reason. You can replace any answer it gave while the hold is still open (tell the chat, or answer from your terminal), and the dashboard's **Superagent decision** link opens the exact entry.

### One overall superagent or one per project

Each identity has a scope: one project, or all projects. Within that scope you can also narrow it to one goal or to chosen event kinds. Pick the shape that matches how you work.

| Shape | Install | What it receives | Typical use |
| --- | --- | --- | --- |
| Overall superagent | `crucible superagent install superagent --tool claude` (no `--project`) | Holds and events from every project, plus installation-wide warnings and the idle notice, which only unscoped identities get. | One chat that runs your whole factory. This is what setup creates by default. |
| Per-project superagent | `crucible superagent install shop-bot --tool codex --project shop` | Holds and events of that one project only. | A separate chat, tool or model per project, or a project you want watched more closely. |
| Goal or event watcher | `--goal <id>` or `--events needs-owner,goal-ended` on either shape | Only that goal or those event kinds. | A short-lived listener for one big goal, or an alerts-only identity. |

You can run several identities side by side, for example one overall superagent in Claude Code plus a per-project one in Codex. Each event goes to every identity whose scope covers it, and the first to claim it owns it: the others see the claim and stay out. A claim is a lease, renewed while the claimant works, so a superagent that goes quiet loses it and someone else can pick the event up.

Change an identity's scope in place, keeping its token, permissions, connected chat and history:

```powershell
crucible superagent scope superagent --project shop      # narrow to one project
crucible superagent scope superagent --all-projects      # widen to every project
crucible superagent scope superagent --any-goal --events needs-owner,banner,goal-ended
```

Narrowing releases the identity's claims outside the new scope so another identity can answer them. Widening offers every open hold the change brings into scope. You, or a superagent with owner authority, change a scope, and Crucible refuses to narrow an identity while it still holds a `start` grant for a project outside the new scope. Revoke that first.

`start` is granted per project and stays inside the scope: a per-project superagent can hold it only for its own project. Owner authority is separate from the scope. The scope decides which events reach a superagent, and owner authority decides what it may do, for named projects or for all of them.

### How events reach it

Crucible's dashboard watches every goal every few seconds and puts each change into a durable queue. A superagent receives that queue in one of three ways:

| Delivery | How it works | Use it when |
| --- | --- | --- |
| Connected chat | `crucible superagent connect --as <name>` from inside your open chat. You can name and rename the chat as you like; the superagent stays the same. Crucible sends each event into that chat as a message starting with `Crucible:`, with the event ID and the claim and answer commands. One chat per identity; connecting another chat moves the events there. | You talk to your agent in a chat you keep open. Setup connects the chat you set up from. |
| Automatic waking | Install with `--launcher auto`. The dashboard starts or resumes the identity's standing session for each event, within limits you set (default: at most one run at a time, a 60-second gap, 6 runs an hour, 24 a day, 15 minutes a run). | Nobody keeps a chat open, for example overnight. |
| Manual listening | The agent runs `crucible watch wait --name <name> --as <name>` in the background and handles each event it returns. | Any other harness, scripts or experiments. |

In [Herdr](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#operating-crucible), a connected chat's tab is named after what the superagent looks after, such as `🔥 webshop superagent`. `crucible superagent reopen on` opens all superagent chats again when you open Herdr after a restart.

Claude Code, Codex and Copilot CLI all work as connected chats and as woken sessions. Copilot CLI needs its experimental mode for a connected chat, because Crucible delivers messages to it through a small extension.

| Event | When it arrives |
| --- | --- |
| `needs-owner` | A ticket hold, planning question or permission request appears in **Needs you**. |
| `stalled` | A ticket or CI run made no progress past its limit. It closes by itself when the work moves again. |
| `banner` | A dashboard warning appears, such as a stopped worker or a failing Temporal server. |
| `goal-ended` | A goal finished, failed, was cancelled or stopped. |
| `idle` | No goals are running any more (overall superagents only). |
| `scheduled` | One of the identity's schedules fired, with its note. |
| `escalation` | A superagent missed a deadline or hit a wake limit, so you are told. |
| `hold-resolved` | Someone else answered a hold this superagent had claimed. |
| `progress` | A ticket was delivered (opt in with `--events`; it never wakes anyone). |

Deadlines keep a silent superagent from stalling work. By default it has ten minutes to pick an event up and sixty minutes to handle it. A missed deadline marks the event **Unhandled** on the dashboard and records an escalation for you. The hold itself still waits for your answer until its own owner deadline (seven days by default).

Schedules give a superagent regular work, such as a daily health check or a reminder to look at a result later:

```powershell
crucible schedule add daily-health --name superagent --cron '0 9 * * *' --note 'Review Factory health.'
crucible schedule add check-results --name superagent --at '2027-01-15T16:30:00Z' --note 'Review the latest outcome.'
```

### What it is allowed to do

A superagent acts only through its own credential (`--as <name>`), and each command checks its permissions. Permissions are yours to give and take back, from your terminal; the dashboard's **Superagent** page shows them.

| Permission | Default | What it allows |
| --- | --- | --- |
| `status`, `reports`, `watch`, `note` | On | Read status, reports, conversations and hold briefs; listen, claim and complete events; keep its notebook. |
| `answer` | On | Answer a ticket hold with one of the offered answers, reply to a planning question, or record a change you landed by hand. |
| `recheck`, `restart` | On | Re-check a held ticket after an environment fix; restart a stopped Factory worker. |
| `start` (per project) | Off | Send new requests for that project to the Orchestrator. The grant pins the project's repository, target branch, checks and worker policy as you approved them. If any of those changes later, the grant shows as stale with each change listed, and the superagent cannot start work until you approve again, so it can never loosen its own checks. |
| `amend` | Off | Apply rulings you type in chat to held tickets. |
| `pause`, `resume`, `cancel`, `discard`, `dismiss` | Off | Control goals and drafts. |
| `manage`, `schedule` | Off | Pause or resume listeners; add or remove its own schedules. |
| `owner` (per project or all) | Off | Act as you: anything you can do, when you ask it in the chat. For its projects: goals and holds, worker prompts, its own `start` grant and permissions, removing the project. It also widens its own scope and owner authority when you ask for something outside them. With owner authority for all projects: other superagents' permissions and owner authority, scopes, removing identities, listeners, schedules and pausing the whole Factory. |

```powershell
crucible superagent permissions superagent                        # show grants
crucible superagent permissions superagent --grant start --project shop
crucible superagent permissions superagent --grant amend
crucible superagent permissions superagent --grant owner --project shop
crucible superagent permissions superagent --revoke owner
```

Owner authority is the one opt-in: a superagent holding it has parity with you, so you never have to make a change yourself that you asked it for. Everything it does as owner is in its action log under its name, and each change to who may do what (permissions, owner authority, scopes, identities, removed projects, the whole-Factory pause) shows a notice on the **Superagent** page until it is marked handled. Those notices and `idle` events never escalate to you for a missed pick-up. The page only shows; every owner action is a command, so when you ask, the superagent closes escalations (its own included) and marks notices handled itself (`crucible notify handled <event> --as <name>`). A superagent without owner authority stays limited to its grants.

A connected chat is also never treated as you. Crucible recognises the chat by its session ID, its process and the chat CLI processes above any command it runs, and refuses owner commands from it, even after you say "yes" in that chat. The chat uses `--as <name>` with what you granted. Because a chat without owner authority cannot grant itself anything, setup asks the `start`, `amend` and owner-authority questions before it connects the chat. To approve something later, use your own terminal or another chat.

### Set it up and keep it healthy

Setup offers to install the skill for your chosen agent and register an identity named `superagent` (installation question Q14), asks whether it should act as you for every project (Q16), and per project grants `start` and `amend` and connects the chat. Afterwards:

- `crucible superagent list` shows every identity, its scope, grants, connected chat and whether a `start` grant has gone stale.
- The dashboard **Superagent** page shows listeners, heartbeats, the standing session, limits, claims, schedules and the action log. It changes nothing: pause, resume, permissions and removal are `crucible superagent` commands.
- `crucible doctor` fails **Superagent listeners** when goals are running and every superagent is offline or paused.
- `crucible superagent pause <name>` and `resume <name>` stop and restart its event delivery.
- `crucible superagent remove <name>` revokes its token, releases its claims and removes its skill copy if nothing else uses it.

See the [superagent skills](https://github.com/VAR00000/crucible/blob/canary/skills/superagent/README.md) and the [operating reference](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#operating-crucible) for every command and flag.

## The dashboard

The dashboard is where you watch the factory. It is read-only: every decision that is yours you make in your superagent chat (or your terminal). It runs on your machine, opens in any browser and works as an installable app on a phone. Starting and steering work is your superagent's job: ask it in your chat, and the dashboard shows the result. The screenshots below use Crucible's own demo data.

### Now

![The Now page: counters for Needs you, Work in progress, Up next and Delivered, then the tickets that need you with the chat to answer in, what happened since you last looked, and the work in progress](docs/images/dashboard-now.png)

**Now** is the home page. Four counters at the top jump to its sections. **Needs you** comes first and names the chat to answer in. **Since you last looked** lists what was delivered, what failed and what a superagent decided for you since this browser last looked. **Work in progress** has one row per running goal with its project, stage (for example **Orchestrator planning**, **Developer working**, **Check 2 of 3 running**), who works on it, how long it has been in that stage and its spend. **Up next** and **Delivered in the last 24 hours** follow. Filter by project, status or text, and resize the columns; the view keeps your choices across refreshes. The page updates by itself every few seconds, and the header's **as of** time says when it last read every ticket's status.

| Status | What it means |
| --- | --- |
| **Planning** | The Orchestrator is working on the request: reading the repository, asking questions or writing tickets. |
| **Running** | An AI agent (Orchestrator, Developer or Verifier) is working on it right now. |
| **In progress** | No agent is working right now: Crucible itself runs a check or a merge, or is starting the next step. |
| **Repairing** | The Verifier or a check sent the ticket back, and the Developer is fixing it. |
| **Waiting** / **Queued** | The ticket waits for another ticket, a free slot or a busy check, or a settled plan waits for another goal to land. |
| **Paused** | You or your superagent paused it. It continues after a resume. |
| **Stuck** | It made no progress past its limit. The ticket says what it was doing. |
| **Provider limit** | The agent CLI reported a usage limit. The ticket resumes when the limit resets. |
| **No connection** | A Claude or Codex worker cannot reach its model provider. The ticket tries again by itself every few minutes, for 2 to 3 hours, and goes on where it stopped. A ticket on Copilot CLI still ends (a tracked parity gap). |
| **Needs you** | It cannot continue without your answer: a held ticket, a planning question or a plan that waits for your go. |
| **Draft** | An intake conversation that has not started work yet. |
| **Delivered** | Verified and merged into the target branch. **Delivered (not verified)** marks an old delivery without a recorded candidate. |
| **Not started** | The ticket has not run, because a ticket it depends on is not finished or has stopped. |
| **Blocked** / **Cancelled** | The ticket stopped. Its detail says why and lists **Run again** where that can help. |

**History** lists finished goals and tickets, and **Drafts** lists intake conversations you have not started yet.

### A ticket's story

![A ticket opened from History: its pipeline from planning through a failed check, a repair and delivery, with findings and check results beside it](docs/images/dashboard-ticket.png)

Tap any row to open its detail. **Pipeline** tells the ticket's story round by round: planning, the ticket being filed, each Developer attempt, each Verifier review (tap **Verifier** to read the verdict), each check run, every repair and the final merge. **Event history** lists every recorded step with its time. **Evidence** shows the Verifier's acceptance notes, invariant reports and the tail of every failed check, so you can see exactly why work was sent back.

The **Context** column on the right collects what you need to judge the ticket: worker output, the ticket's **Spend** per repair round, open findings, check results with timings, applied decisions and the tickets it depends on. Where a ticket needs a decision from you, the ways out are listed at the top, such as **Override** for an applied decision or **Re-check** after you fixed a check's environment, with "Answer in your superagent chat." To answer, change a running goal, re-plan it, try it again or ask its Orchestrator something, tell your superagent.

### Needs you

![Needs you: a held ticket with a proposed rule, a recommended answer and other ways forward](docs/images/dashboard-needs-you.png)

**Needs you** is the only place that waits for you. Each card says what is blocked, why, what the Orchestrator proposes and what each answer will do, the recommended one first, and names the superagent chat to answer in. Tell your superagent which one you choose, or your own words where the hold offers them. **Show the full rule** expands a proposed ruling with what it would now accept and refuse. Planning questions from the Orchestrator, permission requests from agents (approve or decline in the chat, or in the worker terminal) and re-checks after an environment fix also land here. **Applied decisions** on the right lists rulings Crucible already applied; ask the superagent to override one while it can still be changed.

When a superagent has claimed a hold, the card names it and when it claimed it. You can still answer the hold yourself (`crucible superagent answer` from your terminal), and your answer replaces the superagent's. A hold the superagent parked on purpose shows **Deferred: \<reason>**.

### Projects

![Projects: a project's open requests as small graphs of glowing tickets, with threads from what is done to what runs and what waits, and the finished requests as one line](docs/images/dashboard-projects.png)

**Projects** draws a project as one graph you can move and zoom like a map. Each open request is a small graph of its own, read from left to right: the green tick holds its delivered tickets, the glowing dots are the tickets at work or waiting for you, and the grey circles come next. A thread from A to B means B waits for A. The ring round a dot grows longer and thicker as the ticket passes Developer, Verifier and Checks, and closes when it merges. The counts on top name each colour; tap one to light up its tickets. Planning, the final review and a question about the whole request have a dot of their own. Finished requests share one line at the bottom, so the graph stays small however long the project runs.

Drag to move, pinch or Ctrl+wheel to zoom, and use **Whole project** to go back to the overview. On a phone the overview has one or two columns and scrolls down. From afar you read the requests, and the small arrow says that a tap flies in to one: anywhere on it, until its tickets fill the screen. Tap a ticket for its card: the step it is in, its repairs, what it waits for and holds up, and how earlier attempts ended. A request of one ticket opens that card at once, and closing a card takes you back. **Open full ticket** opens the same page as from the list, with every round, what the Verifier rejected and why, and the event history. Tap a green tick or a line at the bottom for the tickets behind it. **Full screen** gives the graph the whole window.

The tabs above the graph switch between projects, and **Project details** opens the project's setup, readiness, spend and rules. What the project's setup still lacks is one line above the graph, such as **3 setup notes**, that opens the same page. For a project bound to GitHub or Azure DevOps, one more line lists the tracker's open work items that no request works on yet, in priority order. An Azure DevOps project is often shared, so its queue lists only the repository's scope (a parent work item, area path, tag or saved query that init infers and `crucible setup tracker scope` changes) plus the work items Crucible filed or bound, never the whole project; see [Azure DevOps queue scope](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#azure-devops-queue-scope). A queued item shows the first line of its description. **Show archived** lists archived projects. To archive or remove a project, ask the superagent (`crucible project archive|remove`; removal shows a preview first). Project details ends with **Rules**: the project's invariants by area and how each is enforced, read-only like the rest. [Rules section](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#rules-section)

### Superagent

![The Superagent page: Who answers for you with each superagent's chat, permissions and last actions, then the listeners and the events they received](docs/images/dashboard-superagent.png)

The **Superagent** page opens with **Who answers for you**: each superagent, whether its chat is connected, when it last reached Crucible, what it may do and its last actions. While none is connected, or none was seen in the last 24 hours, every page of the dashboard says so at the top.

Below it, **Listeners** adds each one's scope, events, `start` grants, deadlines, standing session and wake limits. **Events** shows what was sent to which superagent, who claimed it, and which deadlines were missed and escalated to you; handled events fold into one line. The page is read-only: to change permissions or owner authority, grant or re-approve `start`, change wake limits, pause or resume a listener, release a claim, reset the standing session or remove the identity, ask your superagent chat. The **Action log**, closed until you open it, links every superagent decision to its goal.

### On your phone

<img src="docs/images/dashboard-phone.png" alt="The Now page on a phone, with the tab bar at the bottom" width="300">

On a phone the same pages sit behind a tab bar at the bottom. Open the dashboard at its HTTPS address over Tailscale, sign in once, and install it as an app (on iPhone and iPad: **Add to Home Screen**). Then tap the bell, open **Send notifications to your devices** and choose **Enable on this device** to get push notifications for holds, warnings, ended goals and superagent escalations, each switchable per device. A push names the goal and what it needs and opens that goal; **Hide goal names on the lock screen** keeps one device's text generic. [Owner notifications](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#owner-notifications)

### Other things on the dashboard

- **Warnings** wait behind the bell in the header, with a count on it. They name problems the Factory found, such as a stopped worker, Temporal being down, a stale `start` grant or a superagent that cannot be reached, each with what to do. When work can't run or the page can't be trusted, the count turns red and the header says why in place of **Online**: **Worker down**, **Temporal down**, **Out of date** or **Offline**. **Hide** hides one in this browser; `crucible notify handled <event>` (or the superagent) closes it for everyone. A stopped worker, Temporal being down or a dashboard server that stops answering shows only once it has lasted a minute, since a start or restart clears those by itself; the connection state in the header covers those seconds. Coming back to the tab or the phone app after it was in the background reconnects quietly: the header says Connecting… while it refreshes, with no offline line for the time it was away.
- **What's new** appears after an update with the release notes and any action the release needs from you.
- **How to read this** explains every word and colour on the page.
- The footer shows the state directory, installed release and channel, and any available update.

## Stable and canary releases

Crucible publishes on two channels. You choose one per installation and can switch at any time.

| | Stable | Canary |
| --- | --- | --- |
| What it is | A tested release such as `v1.4.2`, the newest release on the repository's `main` branch. | A prerelease such as `v1.5.0-canary.20261222` from the `canary` branch. Fixes and features reach it first, often the same day they are made. |
| How often | When a series of canaries has proven itself and the version is promoted. | Whenever there is a fix or feature worth shipping. A second canary on the same UTC day gets a sequence number, such as `v1.5.0-canary.20261222.2`. |
| What it has passed | Everything a canary passed, plus the release pull request's checks on `main`. | The full CI on the exact published tree (every test shard on Windows and on Linux, the setup checks and a real upgrade on Windows from the latest stable and canary releases), then a live end-to-end run of real projects with real agents that must end with no findings (the owner can waive the Windows release smoke, and the release notes say so). |
| Release notes | The full changelog of the version. | Only what changed since the previous canary of the same version, with the full list folded below. |
| Choose it when | You want the fewest surprises. | You reported a bug and want the fix now, or you want new features early. |

Setup installs stable. Installing from a canary tag (`npx "github:VAR00000/crucible#<canary tag>" setup`) records the canary channel instead. Find the tags on the [Tags page](https://github.com/VAR00000/crucible/tags).

```powershell
crucible update --check                 # show what the next update would install
crucible update                         # install it
crucible update --channel canary        # switch to canary and install the newest one
crucible update --channel stable        # go back to the newest stable release
crucible update v1.4.2                  # install a named version
```

A stable release is promoted from a published canary (or a staged revision) of the same version, with the changelog folded into one version section, after the complete test suite and CI on the exact commit pass. A version number is shared by its canaries and its stable release, so `1.5.0` canaries lead up to stable `1.5.0`.

Each update first backs up the Factory database and the watcher queue. Going back to an older release restores that backup only if the database format differs, after asking you. Restoring discards database work done since the upgrade and needs all goals finished or cancelled first.

## Settings that shape the work

These are the settings people ask about most. The full list is under [Configuration](#configuration) and in the [configuration reference](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md).

### Quality gates: tests, lint, coverage and mutation

A project's `checks` are its whole quality policy. Crucible runs them on a clean checkout of every candidate and delivers nothing that fails them. There is no hidden language-specific gate: if you want lint, coverage or mutation testing to block delivery, you configure it, and a configured tool that is missing fails the check instead of quietly passing. [Rule or check?](https://github.com/VAR00000/crucible/blob/canary/docs/RULES-AND-CHECKS.md) explains, with examples, what to leave to a check and what to record as an architecture rule.

| Gate | How to turn it on | What blocks delivery |
| --- | --- | --- |
| Tests | `crucible setup checks add tests -- npm test`, or inferred at `init` (npm `test` script, `cargo test`, `go test ./...`, `dotnet test`, pytest, `make test`). | A non-zero exit. |
| Lint | `crucible setup checks add lint -- npm run lint`. Setup suggests a linter for your stack: Biome or ESLint for npm, Ruff or flake8 for Python, `dotnet format --verify-no-changes`, `go vet`, `cargo clippy -- -D warnings`. A suggestion marked "to install" becomes the first ticket's job. | Any lint error. |
| Coverage | `crucible setup coverage --report coverage/lcov.info --min-lines 80 --min-branches 70 --baseline coverage-baseline.json -- npm run coverage`. Reads LCOV, Cobertura XML or a Go cover profile. | A failed run, a missing or stale report, a total under a minimum, or a total more than 0.5 points below the baseline committed on the target branch, so a change can never quietly lower coverage. |
| Mutation | A top-level `mutation` object with your mutation tool's command and `maxSurvivors` (default 0). Crucible passes the changed files in `HERDR_MUTATION_FILES` and expects a JSON list of surviving mutants. | More survivors than allowed. The Developer gets the list of survivors to kill. |
| Running app | Ask your superagent. A ticket writes a script that starts your app and saves screenshots, and sets it as the top-level `appEvidence` object. It runs on tickets that change what users see. The Verifier gets the screenshots, and a pull request you ask for can show them. [Details and limits](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#running-app-evidence) | The script fails or saves nothing, or the Verifier sends the work back for what it sees. |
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

### Roles, models and personas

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

### Repairs and holds

| Setting | Default | What it decides |
| --- | --- | --- |
| `maxRepairRounds` | 5 | How many Verifier rejections a ticket may take. Repairs get more focused as rejections repeat, triage steps in two rounds before the limit, and the last one goes to you. |
| `triage.narrowingRounds` | 2 | How many reviews in a row must find distinct defects before triage may propose shipping less now and filing the rest as a follow-up. |
| `holds.ownerTimeoutHours` | 168 | How long a hold waits for you before the ticket ends Blocked. |
| `intake.workflow` | `"suggest"` | Whether intake offers a route (`suggest`), picks one itself (`auto`) or goes straight to a ticket (`skip`). Set it with `crucible setup intake`. |

### Budgets, capacity and time

| Setting | What it does |
| --- | --- |
| `costBudgets` | Spending limits per goal, per project per day and per machine per day, in tokens or estimated dollars, with optional per-role shares. `crucible setup budget --goal usd:20 --day usd:60` sets the per-goal and per-project daily limits; set `machineDay` in the global `config.json`. Work pauses at a limit until you raise it and ask for a **Re-check**. The dashboard's **Spend** section shows cost per goal, ticket and repair round. |
| `parallelism` | `"auto"` sizes work to the machine. Or set `maxParallelTickets`, `maxAgentsPerTicket` and `maxLocalJobs`. |
| `timeouts` | Deadlines for the Developer, the Verifier and checks, in milliseconds. Checks default to one hour. |
| `checkBudget` | Warning thresholds for the fast and full check tiers (120 and 600 seconds). |
| `permissions` | `yolo` (unattended agent mode, on by default), the network hosts a sandboxed Codex worker may reach, and how long an approval request waits for you. |
| `remoteWriters` | Let Developer turns run as hosted sessions (Claude cloud by default, or Codex cloud or Copilot coding agent). Their results are checked against the ticket's scope and verified locally like any other candidate. |

## Quick start

```powershell
npx "github:VAR00000/crucible#v1.4.2" setup
```

Then hand over to your agent: see [Get started](#get-started).

Find the latest version tag on the repository's Tags page and substitute it in the command. [Crucible Tags](https://github.com/VAR00000/crucible/tags)

Crucible runs on native Windows and on Linux (glibc, x64 or arm64); check the [Linux requirements and limits](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#linux) first there, and use a tag of a [release that supports Linux](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#linux-limits). Use a terminal with Node.js and Git. On Windows a standard (non-admin) account works; see [Non-admin Windows account](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#non-admin-windows-account) for the one-time administrator steps. This command runs the selected repository's build code with your permissions before setup asks any questions. To inspect the code first, clone the repository, check out the pinned release and review it before running the manual commands below. For agent-assisted installs, use the [installation runbook](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md). After setup, run `doctor` using the command path setup printed.

### Manual setup

Use native Windows or Linux with Git (2.44 or newer on Linux), Node.js 24.12 or newer, Docker with Compose, Herdr and the signed-in agent CLIs you configure. Install the target project's own tools. For GitHub issues, install and sign in to `gh`.

Only run these commands in a new, authorized release checkout after checking for an existing installation. Follow the [manual installation steps](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#appendix-manual-installation) for the path, state and command checks.

```powershell
npm ci
npm run build
npm run link-cli
```

The link installs `crucible` and the deprecated `herdr-factory` alias.

Start Docker. For a new bundled deployment with free ports, set the local database credential as described in [Temporal setup](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#temporal-setup), then run this from the Crucible checkout. If a deployment is live, ask its owner whether to connect to it or choose separate ports.

```powershell
docker compose -f deploy/temporal/compose.yaml up -d --wait
```

The Compose project is named `herdr-factory-temporal`. The default server and UI ports are `7233` and `8233` on loopback.

Change to the root of the target repository. This example assumes a Node project with tests and a configured Git identity. Use that project's actual check command.

```powershell
crucible init --check "tests=node --test" --backend-cli codex --model gpt-6.2-sol --reasoning low
```

`init` creates `crucible.json`, adds `AGENTS.md` if missing and commits the setup files. It uses the current branch as the target. If your directory is empty and you omit `--check`, it can start in [bootstrap mode](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#new-repositories-and-bootstrap).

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

Normally your superagent runs these commands for you. `intake` prints the Orchestrator's reply and the next command. A settled request that authorizes implementation can start delivery immediately. For an interactive Orchestrator, run `crucible` in the project folder.

### Deliver follow-ups to one pull request

Keep the integration branch in `target`. Configure `"deliveryBranches": ["feature/*"]` and use `--delivery-branch feature/json` on each fresh `intake` or `submit` for that pull request. The branch stays local. [Branch rules and start grants](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#feature-branch-delivery)

## How a ticket flows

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
    i("<b>Intake</b><br/>your request"):::you
    p("<b>Plan</b><br/>tickets with criteria"):::agent
    c("<b>Integrate</b><br/>full checks again, merged result"):::core
    d("<b>Develop</b><br/>in its own worktree"):::agent
    v("<b>Verify</b><br/>all checks, then review"):::agent
    m("<b>Deliver</b><br/>to your target branch"):::done
    c -.->|failed check| d
    v -.->|findings| d
    i --> p --> d --> v --> c --> m
    %% The empty last node keeps GitHub's zoom buttons off the chart on a phone.
    m ~~~ space[" <br/> "]:::space

    classDef you fill:#c2410c,stroke:#c2410c,color:#fff,rx:10,ry:10
    classDef agent fill:#1d4ed8,stroke:#1d4ed8,color:#fff,rx:10,ry:10
    classDef core fill:#475569,stroke:#475569,color:#fff,rx:10,ry:10
    classDef done fill:#15803d,stroke:#15803d,color:#fff,rx:10,ry:10
    classDef space fill:none,stroke:none
    linkStyle default color:#fff
```

A ticket that cannot be repaired stops. Triage has it checked again when the environment was the cause, and otherwise brings you a proposal or a question:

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
    s("<b>Stopped ticket</b>"):::core
    t("<b>Triage</b><br/>proposes a way forward"):::agent
    k("<b>Review and checks</b><br/>run again"):::core
    o("<b>You decide</b><br/>in your superagent chat"):::you
    d("<b>Developer</b><br/>continues the ticket"):::agent
    s --> t
    t -->|re-check| k
    t -->|proposal or question| o
    o -->|re-check| k
    o -->|decision| d
    d --> k
    %% The empty last node keeps GitHub's zoom buttons off the chart on a phone.
    k ~~~ space[" <br/> "]:::space

    classDef you fill:#c2410c,stroke:#c2410c,color:#fff,rx:10,ry:10
    classDef agent fill:#1d4ed8,stroke:#1d4ed8,color:#fff,rx:10,ry:10
    classDef core fill:#475569,stroke:#475569,color:#fff,rx:10,ry:10
    classDef space fill:none,stroke:none
    linkStyle default color:#fff
```

| Step | What happens |
| --- | --- |
| Intake | The Orchestrator reads the request and any linked GitHub issues. It chooses an intake route and asks about missing requirements if needed. |
| Plan | The runtime validates acceptance coverage and dependencies before dispatch. Independent tickets can run in parallel. A ticket can bind to an existing issue or create one through the project tracker. |
| Develop | One Developer owns the ticket, tests changed behavior and assembles any scoped contributions into one candidate. |
| Verify | Independent Verifiers review the candidate. The first review can use several passes. The runtime runs the project's checks before the review. The full tier runs again at integration, with fresh fast runs where existing evidence no longer applies. |
| Repair | The Developer gets actionable review or check failures. On eligible holds, the Orchestrator triages the stop and proposes a ruling, split or narrowing for you to decide. |
| Deliver | The runtime confirms the checks and the local branch update. A bound tracker ticket gets a delivery comment and is closed if the tracker call succeeds. |

When triage cannot settle a ticket, **Needs you** shows the question and the available answers. Answer in the superagent chat: pick a suggested answer, or give your own when the hold offers that option. Intake questions and permission requests can also appear there.

## The engineering method

Crucible applies a fixed method at intake, development and review, built from Matt Pocock's engineering skills. The Orchestrator chooses a route that fits the request and writes observable acceptance criteria. The Developer implements against those criteria and the project's recorded decisions. The Verifier reviews the exact candidate independently, and the runtime gates delivery on the verdict and the project's checks. [Pinned upstream skills](https://github.com/mattpocock/skills/tree/6634aff3416b6cd9cc6ac825ab68349096ff35eb)

### Intake routes

`intake.workflow` defaults to `suggest`, which offers one route or confirms scope on the first applicable turn. `auto` runs the appropriate route without asking which to use. `skip` settles the ticket directly and asks only questions that block it.

| Route | When to use it | Skills involved | What it produces |
| --- | --- | --- | --- |
| Direct | Clear small feature, trivial fix or ordinary docs edit | No special intake skill | One outcome with observable acceptance criteria |
| Substantial feature | Behavior needs clarification or several outcomes | `grill-with-docs`, `to-spec`, `to-tickets` if it splits | Settled terms and decisions, a spec and tickets with dependencies where needed |
| Architecture | New project or changes to public contracts, data, persistence or structure | `grill-with-docs`, `architecture`, `to-spec`, `to-tickets` | Agreed `ARCHITECTURE.md` and decision records, then a foundation outcome and its dependents |
| Very large work | Many decisions are still open | `wayfinder`, then the route that fits | A map of the decisions, settled one by one, before any ticket is written |
| Open decision | Product direction, a factual gap or uncertain UI or state behavior | `grilling`, `research` or `prototype` as needed | A settled choice, cited findings or a prototype conclusion that can inform a ticket |
| Bug or regression | A failure needs diagnosis | `diagnosing-bugs` | Reproduction, cause, expected behavior and regression-test requirement |
| Defect in a real environment | It shows in a test or staging system you declared | `investigation`, then `diagnosing-bugs` | What was observed and ruled out, and a check that reproduces the defect |
| Refactor | Redesign one module or survey the codebase | `codebase-design` or `improve-codebase-architecture` | Proposed change and behavior to preserve |
| Agent instructions | Change guidance that agents read | `writing-for-agents` | Scoped edit and its destination |

`to-spec` can synthesize a settled conversation into a product spec. `to-tickets` can split an existing spec or request into independently verifiable outcomes. The runtime checks that the plan covers every goal criterion by index and that dependencies resolve without cycles.

### Skills by role

| Role | Skills it is given | What they make it do |
| --- | --- | --- |
| Orchestrator | Embedded Crucible `architecture`, with `grill-with-docs`, `grilling`, `domain-modeling` and the other intake methods as pinned references for the selected route | Inspect the repository, ask material questions with recommendations, record decisions and turn the result into a brief or ticket plan. Apply the Stop Ladder to keep scope tied to the request and project obligations. |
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
| `REVIEW.md` | Verifier | Put a `REVIEW.md` at your project's root and the Verifier reads it at review time, the same on Claude, Codex and Copilot. It says where to look and how to cite; it never lowers the blocking bar or replaces the acceptance criteria. |
| `AGENTS.md` | Agents working in the repository | Repository guidance. `crucible init` creates it if missing. |
| Project `checks` | Developer, Verifier, runtime | The runtime runs the captured commands and requires passing evidence for delivery. This includes any architecture tests or lints the project configures. |
| Findings ledger | Developer, Verifier, Orchestrator during triage | The runtime records findings and rulings. A repeated class can require a class-wide repair or stop repairs for replanning. |
| `.factory/lessons.md` | Orchestrator in controlled intake, Developer, Verifier | The Verifier reviews new lessons. The runtime enforces a 40-line cap when the candidate changes the file. |

See [intake routes and an invariant example](https://github.com/VAR00000/crucible/blob/canary/docs/SKILL-WORKFLOW.md), [worker, superagent and third-party skills](https://github.com/VAR00000/crucible/blob/canary/docs/SKILLS.md) and [engineering and verification](https://github.com/VAR00000/crucible/blob/canary/docs/ENGINEERING.md).

## What it is built on

| Component | Use |
| --- | --- |
| TypeScript on Node.js ≥24.12 | Node runs the source directly via `npm run factory`. The linked `crucible` command and release activation use compiled entry points. |
| Temporal | Workflows coordinate intake turns, goals, ticket dependencies, assignments, repairs and controls. Activities run agents, Git and check commands. Temporal keeps workflow history so a restarted worker can resume. |
| SQLite | Stores local projects, conversations, ticket bindings and execution records. The default database is `%LOCALAPPDATA%\crucible\factory.sqlite` (Linux: `~/.local/share/crucible/factory.sqlite`). |
| Git worktrees | Isolate each ticket and its contributors. The runtime can create a separate detached checkout for required checks. |
| Codex, Claude Code and Copilot CLIs | Run agent roles with separately configured models and reasoning effort. |
| Herdr | Supplies terminal panes for the interactive Orchestrator and for viewing running agents on the host. |
| Dashboard | Plain HTML, CSS and JavaScript served by Node. The browser polls for snapshots. |
| Tailscale Serve | Lets a configured tailnet login act as owner from a phone or another device. |
| Codebase Memory and bundled skills | The optional MCP index helps agents find symbols and callers in their own worktree. Pinned skills supply planning, implementation and review guidance. |

## Operating Crucible

Project limits follow linked worktrees; projects sharing a repository share its tightest caps. A busy reservation queues work. After a timed-out check exhausts its recovery window, restore the environment and use **Re-check** on the existing ticket.

Ask your superagent to start, change, re-plan, pause, resume or cancel work; it acts within the permissions you gave it and tells you what it did. It also answers holds and approvals and overrides an applied decision for you; the dashboard only shows them. `crucible project archive` hides an idle project (**Show archived** brings it back on the dashboard) and `crucible project remove` removes it completely, after a preview and the typed project ID.

The dashboard normally listens on port 8240, or on the port you gave setup; a dashboard without a recorded port takes the next free one when another program or user has 8240. It is opened at its per-install address `http://hf-<id>.localhost:8240` (127.0.0.1 and localhost pages move there). `crucible dashboard` opens a one-use owner link. On a phone, use Tailscale Serve on the host and allow your login under `dashboard.tailscaleUsers` with the matching HTTPS origin. See [dashboard sign-in](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#dashboard-sign-in) for setup and revocation.

Setup offers dashboard autostart (a scheduled task on Windows, a systemd user timer on Linux). On an existing installation, use `crucible doctor --fix` to register a missing task and `crucible doctor --json` to check the task and dashboard. `crucible dashboard --ensure` is the background start that leaves a serving dashboard in place. See [dashboard autostart](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#dashboard-autostart).

On Windows, `crucible tray on` adds an icon next to the clock: green while the dashboard runs, red when it does not. A click opens the dashboard. See [dashboard tray icon](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#dashboard-tray-icon).

Run `crucible --help` for the available commands and their arguments. Use `--state <directory>` with project commands to select a different state. The [command reference](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#commands) explains goal controls, dashboard sign-in and watcher registrations.

State normally lives in `%LOCALAPPDATA%\crucible` (Linux: `~/.local/share/crucible`). The worker removes eligible delivered worktrees and later reclaims safely stopped worktrees after their retention period. See [cleanup and retained work](https://github.com/VAR00000/crucible/blob/canary/docs/CLEANUP.md).

### Updates

Run `crucible update --check` to see the next release and `crucible update` to install it. Use `crucible update --channel canary` for canaries or `crucible update --channel stable` to return to the last stable release. You can also name a published version tag. Close Orchestrators before updating. Running goals keep running: update checks that their histories replay on the new release and moves them to it, or names why they must finish first. [Update procedure](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#update)

`crucible version`, the dashboard footer and `crucible doctor` show the installed channel. The footer and doctor show available updates from that channel. Set `"checkForUpdates": false` in the installation's `.factory/installation.json` to turn off automatic checks. [Release checks](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#release-channels)

After updating, read the release notes in the terminal or open **What's new** on the dashboard. Use `crucible whatsnew --json` to read the notes and actions as data. [Changelog](https://github.com/VAR00000/crucible/blob/canary/CHANGELOG.md)

### Versions

Crucible uses major.minor.patch versions. Patch releases contain fixes only. Minor releases add commands or features and existing installations upgrade without extra action. Major releases require the owner to act when the state or configuration format changes.

## Configuration

Project settings go in `crucible.json`. Global settings go in `%LOCALAPPDATA%\crucible\config.json` (Linux: `~/.local/share/crucible/config.json`). See the [configuration reference](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md) for defaults, precedence and examples.

| File | Top-level key | Meaning |
| --- | --- | --- |
| Project | `id` | Stable project identifier. |
| Project | `repo` | Repository path relative to the config, or an absolute path. |
| Project | `target` | Local branch that receives delivery. |
| Project | `checks` | Required local commands and opt-in [remote CI checks](https://github.com/VAR00000/crucible/blob/canary/docs/REFERENCE.md#remote-ci-checks). |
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

## Develop Crucible

Crucible refuses its own repository, its worktrees and other clones as targets. Make Crucible changes directly in a separate worktree and follow the [repository instructions](https://github.com/VAR00000/crucible/blob/canary/AGENTS.md). You can develop and test Crucible on Windows or Linux ([development](https://github.com/VAR00000/crucible/blob/canary/docs/ENGINEERING.md#development-on-windows-and-linux)); every change must pass the CI on both.

| Command | What it runs |
| --- | --- |
| `npm run build` | Compiles TypeScript and builds the job helper the test harness needs on Windows. |
| `npm run check` | TypeScript checking for the main project, the linter and the public scan. |
| `npm run lint` | The linter alone ([Biome](https://biomejs.dev), configured in `biome.json`). |
| `npm run coverage` | The full harness with coverage of `src/`; pass harness arguments after `--`. The report lands in `coverage/`. |
| `npx tsc -p src/temporal/tsconfig.json --noEmit` | TypeScript checking for the Temporal runtime. |
| `npm run test:fast` | Tests that need no Temporal server. |
| `npm test` | The full harness, including Temporal scenarios and the Python helper test. |
| `npm test -- test/dashboard.test.ts` | A focused file through the containment harness. |

The harness runs bounded pools and runs files that hold shared machine resources alone. Run one harness command at a time. The [Temporal scenarios](https://github.com/VAR00000/crucible/blob/canary/test/temporal), watcher and browser tests, and tests that use Herdr or private temporary directories require the harness. See the [cleanup guide](https://github.com/VAR00000/crucible/blob/canary/docs/CLEANUP.md) and [live fixture rules](https://github.com/VAR00000/crucible/blob/canary/test/live/README.md).

### Documentation

| Document | Purpose |
| --- | --- |
| [Workflow example](https://github.com/VAR00000/crucible/blob/canary/docs/WORKFLOW-EXAMPLE.md) | Follow an example from intake to delivery. |
| [Rule or check?](https://github.com/VAR00000/crucible/blob/canary/docs/RULES-AND-CHECKS.md) | Decide what to record as an invariant and what to leave to a static check or test. |
| [Engineering methods](https://github.com/VAR00000/crucible/blob/canary/docs/ENGINEERING.md) | Developer, Verifier and runtime responsibilities. |
| [Skills and intake routes](https://github.com/VAR00000/crucible/blob/canary/docs/SKILL-WORKFLOW.md) | Choose a method for a request. |
| [Installation runbook for agents](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md) | Hand this to an agent to install Crucible and walk you through the choices. |
| [Superagent skill](https://github.com/VAR00000/crucible/blob/canary/skills/superagent/README.md) | Let an agent run Crucible for you by writing requests, answering holds, watching runs and filing defects. |
| [Integrations](https://github.com/VAR00000/crucible/blob/canary/docs/INTEGRATIONS.md) | Trackers, Herdr, Glassbox and Codebase Memory. |

## Known limits

- Execution is single-machine, on native Windows or on Linux ([Linux limits](https://github.com/VAR00000/crucible/blob/canary/docs/INSTALL.md#linux-limits)). macOS is not supported.
- Temporal bounds goal history. Current slot waiting stays inside activities to avoid repeated workflow events. Very long goals have no automatic history rollover.
- Delivery can update a checklist Crucible created in a tracker. Acceptance checkboxes on pre-existing issues stay as written.

