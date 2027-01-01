# How Crucible works

[Back to README](../README.md#how-it-works), which shows the parts below as one chart.

## The parts

| Layer | What it does |
| --- | --- |
| **You** | Say what you want in your agent chat, decide what only you may decide, and watch progress on the dashboard. |
| **Superagent** | Your agent working for you under a named identity with permissions you grant. It writes requests, steers goals, answers routine holds, verifies deliveries and escalates the rest. It never edits product code. [How superagents work](SUPERAGENT.md#superagents) |
| **crucible CLI** | The one entry point. Every superagent command runs as its identity (`--as <name>`) and is checked against its grants and scope. |
| **Temporal and the Crucible worker** | Temporal keeps each goal's history durable, so work survives restarts, power cuts and updates. The worker's workflows plan, assign, review, repair, triage and deliver, and its activities run the agents, Git and the checks. |
| **Agent roles** | Separate agents with separate prompts and skills: the Orchestrator plans, the Developer builds, the Verifier reviews independently, triage proposes how to settle stuck tickets. Each role can use a different CLI and model. [Roles, models and personas](SETTINGS.md#roles-models-and-personas) |
| **Runner and worktrees** | Each ticket gets its own Git worktree. The Runner runs your project's checks on a clean checkout and nothing is delivered unless they pass and the Verifier accepts. |
| **Dashboard** | Watches every goal, queues events for your superagents, sends push notifications and shows you what needs you. [The dashboard](DASHBOARD.md#the-dashboard) |
| **SQLite** | Keeps the projects, tickets, findings, decisions and spend that the dashboard shows. |
| **Optional extras** | An issue tracker (GitHub or Azure DevOps) whose tickets Crucible binds and closes, and hosted Developers (Claude cloud, Codex cloud or Copilot) that can take Developer turns. |

## How a ticket flows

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

Crucible goes on repairing only while it helps. A failed check runs once more, and once on the old version, before anyone repairs it. A failure that the old version has too goes to triage first, and a repair that brings the work no closer stops the repairs. Triage then has the ticket checked again when the environment was the cause, gives the Developer a different approach once, or brings you a proposal or a question:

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
    t -->|different approach| d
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
| Intake | The Orchestrator reads the request and any linked GitHub issues or Azure DevOps work items. It chooses an intake route and asks about missing requirements if needed. |
| Plan | The runtime validates acceptance coverage and dependencies before dispatch. Independent tickets can run in parallel. A ticket can bind to an existing issue or create one through the project tracker. |
| Develop | One Developer owns the ticket, tests changed behavior and assembles any scoped contributions into one candidate. |
| Verify | Independent Verifiers review the candidate. The first review can use several passes. The runtime runs the project's checks before the review. The full tier runs again at integration, with fresh fast runs where existing evidence no longer applies. |
| Repair | A failed check is confirmed with a second run, then the Developer gets the actionable review or check failures. When a repair makes no progress, or on other eligible holds, the Orchestrator triages the stop: it gives the Developer a different approach under the same acceptance, or proposes a ruling, split or narrowing for you to decide. |
| Deliver | The runtime confirms the checks and the local branch update. A bound tracker ticket shows on its own board when it is started or blocked. On delivery it gets a comment and is closed if the tracker call succeeds. |

When triage cannot settle a ticket, **Needs you** shows the question and the available answers. Answer in the superagent chat: pick a suggested answer, or give your own when the hold offers that option. Intake questions and permission requests can also appear there.

## The engineering method

Crucible applies a fixed method at intake, development and review, built from Matt Pocock's engineering skills. The Orchestrator chooses a route that fits the request and writes observable acceptance criteria. The Developer implements against those criteria and the project's recorded decisions. The Verifier reviews the exact candidate independently, and the runtime gates delivery on the verdict and the project's checks. [Pinned upstream skills](https://github.com/mattpocock/skills/tree/a4351dd7ce7ab86cc94a183efb05abaccbae2470)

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
| Invariants in `ARCHITECTURE.md` | Orchestrator, Developer, Verifier | The Verifier traces behavior and reports each supplied invariant. The runtime rejects a missing report, a violation or a reported change without ticket authorization and a record update. |
| `REVIEW.md` | Verifier | Put a `REVIEW.md` at your project's root and the Verifier reads it at review time, the same on Claude, Codex and Copilot. It says where to look and how to cite; it never lowers the blocking bar or replaces the acceptance criteria. |
| `AGENTS.md` | Agents working in the repository | Repository guidance. `crucible init` creates it if missing. |
| Project `checks` | Developer, Verifier, runtime | The runtime runs the captured commands and requires passing evidence for delivery. This includes any architecture tests or lints the project configures. |
| Changes to existing tests, benchmarks, and build or check settings | Verifier | The runtime lists them from the diff. The Verifier must approve each one as needed by the ticket. A change that weakens the judgement rejects the candidate, and a pass that skips one does not count. |
| Findings ledger | Developer, Verifier, Orchestrator during triage | The runtime records findings and rulings. A repeated class can require a class-wide repair or stop repairs for replanning. |
| `.factory/lessons.md` | Orchestrator in controlled intake, Developer, Verifier | The Verifier reviews new lessons. The runtime enforces a 40-line cap when the candidate changes the file. |

See [intake routes and an invariant example](SKILL-WORKFLOW.md), [worker, superagent and third-party skills](SKILLS.md) and [engineering and verification](ENGINEERING.md).

## What it is built on

| Component | Use |
| --- | --- |
| TypeScript on Node.js ≥24.12 | Node runs the source directly via `npm run factory`. The linked `crucible` command and release activation use compiled entry points. |
| Temporal | Workflows coordinate intake turns, goals, ticket dependencies, assignments, repairs and controls. Activities run agents, Git and check commands. Temporal keeps workflow history so a restarted worker can resume. |
| SQLite | Stores local projects, conversations, ticket bindings and execution records. The default database is `%LOCALAPPDATA%\crucible\factory.sqlite` (Linux: `~/.local/share/crucible/factory.sqlite`). |
| Git worktrees | Isolate each ticket and its contributors. The runtime can create a separate detached checkout for required checks. |
| Codex, Claude Code and Copilot CLIs | Run agent roles with separately configured models and reasoning effort. |
| Herdr | Supplies terminal panes for your superagent chat and for viewing running agents on the host. |
| Dashboard | Plain HTML, CSS and JavaScript served by Node. The browser polls for snapshots. |
| Tailscale Serve | Lets a configured tailnet login act as owner from a phone or another device. |
| Codebase Memory and bundled skills | The optional MCP index helps agents find symbols and callers in their own worktree. Pinned skills supply planning, implementation and review guidance. |
