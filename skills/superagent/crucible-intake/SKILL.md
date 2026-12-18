---
name: crucible-intake
description: Choose an intake method for a first request, an idea, an architecture question or a bug.
---

# Intake

Follow the [Crucible router](../crucible/SKILL.md) rules for owner replies. Read the project's `intake.workflow` through setup status. Use an explicitly named route or opt-out. For a first eligible request, `suggest` gives one route and a one-line reason and waits for confirmation. `auto` chooses and runs one route, briefly explaining why. `skip` settles the request directly. Answer simple questions directly.

| Need | Route |
| --- | --- |
| Unresolved product decisions | grilling |
| Unresolved product decisions in a repository with a glossary (`CONTEXT.md`) or ADRs (`docs/adr/`) | grill-with-docs |
| Boundaries, consequential decisions or project invariants | architecture |
| A design question that requires something runnable | prototype |
| Settled scope for a substantial build | to-spec, then to-tickets if independently verifiable slices are needed |
| A factual question that needs evidence | research |
| A broken behavior or regression | diagnosing-bugs |
| A defect that shows in a declared environment (test tenant, staging) | diagnosing-bugs on the investigation route, which first reads the environment through its profile's read tools ([environments](../crucible-superagent/references/environments.md)) |
| A module interface or test seam | codebase-design |
| A question about how existing code is structured | improve-codebase-architecture |

When both grilling rows fit, take grill-with-docs: read the glossary and ADRs before the first question, use their terms, and record new terms and decisions for them. A structure question takes its route, not a direct answer: survey the code, give supported options, and end with a scoped refactor brief that names the behaviour to preserve. For research, link each primary source (its URL) beside the claim it supports.

Read the selected SKILL.md before recommending the route. Setup status gives the installation's `skills` directory: read `<skills>/third-party/matt-pocock/<route>/SKILL.md` for Matt Pocock's methods and `<skills>/worker/architecture/SKILL.md` for architecture. Do not search the disk for them. For setup-mode architecture, use the method to discuss and draft invariants and decisions in chat, with a `scope:` line on each rule that governs only some paths. Apply approved documents within the project's authorized scope. Keep this stage out of ticket dispatch.

For a delivery request, hand the approved scope and route to the Orchestrator through the registered project's intake, and always submit with `--as <identity>`. Submit approved independent work in the same turn. When it needs code that a running goal has not landed, record it in Crucible now: open the request with the approved brief, ask for the plan without starting, tell the owner it waits there, and delegate the settled draft once that goal lands. When the plan settles, claim its hold and run `crucible superagent defer <event> --reason "<why>" --until-goal <goal-id> --as <name>`: it shows as waiting on that goal, not needing the owner, and the hold comes back when that goal ends. Never release a parked hold: its handling deadline then escalates it as missed. Never keep approved work only in the chat, where it is lost with the session. Reserve the owner context for setup writes. Answer an Orchestrator planning question through its hold with `crucible superagent answer` as the [holds skill](../crucible-holds/SKILL.md) describes, never by continuing the intake with `crucible intake <project.json> <message.txt> <intake-id>`; the one exception is retrying a failed turn, below. When Crucible refuses a continuation and names a hold, answer that hold. A grilling, grill-with-docs, to-questionnaire or wayfinder round is the owner's: put every question to them in full in the chat, never condensed, and send their decisions back in one answer, as [owner rounds](../crucible-holds/SKILL.md#owner-rounds) describes. Crucible supplies the captured methods. Give the Project or ticket page link when reporting progress. Use the [start grant and intake commands](../crucible-superagent/references/commands.md#start-a-request) and the [brief format](../crucible-superagent/references/intake-briefs.md).

Before the first intake in a chat, confirm the identity is connected to this chat, as the [router](../crucible/SKILL.md) describes. If `crucible intake` prints a warning that the identity cannot be reached, connect it to this chat now, unless the router names another cause (a missing grant or a declined chat stage).

When the owner names an existing issue or work item, pass `--issue <id or URL>` on the fresh intake (a URL is required when the project's tracker is `none`; it is then only a link).

A `start-request` event is the owner's Start work text, sent to you because you hold the project's start grant: shape it as above and submit it, passing the existing work item it names as `--issue <URL>`, or ask the owner a question; then close it with `crucible superagent complete <event> --intake <id> --reason <text> --as <identity>`, naming the intake you started, so the dashboard links it to the goal.

Run `crucible intake … --json` in the foreground and read its reply: it returns when the Orchestrator's turn ends, with its plan, question or failure. Then report and stop as the [router](../crucible/SKILL.md) says; Crucible messages you for everything after that. If the turn failed (the reply starts with `The planning turn failed:` and the command exits non-zero), retry the intake named by `Planning turn retained as intake <id>` with the original request text as the [start commands](../crucible-superagent/references/commands.md#start-a-request) describe, instead of opening a new request.

For existing tickets, read **Still needed?** before dispatch. Already satisfied requires independent evidence for every case and passing checks on the target commit. Send partly done work through ruling review and ask the owner about closing superseded tickets. [Ruling review](../crucible-superagent/references/triage.md)

A prototype delivers to the project's target like any ticket, so never promise the owner a separate branch for it. Ask for a throwaway prototype ticket (`prototype:true`): the Developer builds and runs the code in its artifact directory, outside the worktree, and the target gets at most a decision note under `docs/prototypes/`. Report the finding and the chosen design; the prototype code stays in the ticket's evidence. A prototype never sets up a new project's checks; Crucible runs the setup ticket first and refuses a goal where the prototype would have to.

For dispatch, give each ticket a local fenced `crucible-cases` block with JSON `{"cases":[{"id":"unique","text":"observable acceptance"}]}`. A ticket also waits while the project contract (`.factory/contract.yaml`) has an open ambiguity naming it, about its input format or state model. Use captured decisions to answer the Orchestrator's question about an unclear ticket or that ambiguity, or bring the decision to the owner. The owner can choose **Dispatch as is**.

When the brief names security-relevant work, tell the Orchestrator what you know: untrusted input reaching a model or shell, secrets or tokens, outbound network to arbitrary hosts, writes outside the workspace, and whether it is deployed publicly. Its security pass decides whether every review needs a security section. A planned goal's final review also files drift, vacuous checks and scaling risks as follow-up tickets; report those links to the owner.
