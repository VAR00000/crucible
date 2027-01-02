# Superagents

[Back to README](../README.md) · [Every command and flag](REFERENCE.md#operating-crucible)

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

## What a superagent does

| Job | How it does it |
| --- | --- |
| Set up a project | Walks you through setup in chat, one stage at a time (repository, checks, lint and coverage, property tests, screenshots of the running app, architecture invariants, tracker, models, budgets, chat connection), applying only what you approve. |
| Start and steer work | Turns your request into a written brief and sends it to the Orchestrator with `crucible intake ... --as <name>` once you granted `start` for the project. Changes of direction, re-plans, questions to a goal's Orchestrator and new attempts go through it too. |
| Answer holds | Claims a hold, reads its brief (ticket, reviews, findings, proposal, earlier owner decisions in the same project) and answers with one of the offered answers and a reason. The answers on the page are suggestions: say what you want in your own words, and the superagent picks the answer that fits, passes your words on as your decision, or asks you back. A few questions have only the listed answers, such as whether a ticket that is already done still runs. |
| Run grilling with you | A grilling, grill-with-docs, to-questionnaire or wayfinder round is yours, even when it holds owner authority. Its event says `Audience: owner`; the superagent puts every question to you in full in the chat (context, options, recommendation), explains when you ask, and sends your decision for each question back to the Orchestrator in one answer. Crucible refuses an answer that lacks your decision for any question. |
| Watch runs | Receives warnings, ended goals, idle notices and scheduled reminders, and reports what needs you. |
| Verify deliveries | Checks that a delivered goal did what was asked and files a defect through intake when it did not. |
| Keep notes | Writes a private notebook that every later brief includes, so it remembers what it learned about your projects. |

Every action is recorded in `crucible superagent log` with who did it, the decision and the stated reason. You can replace any answer it gave while the hold is still open (tell the chat, or answer from your terminal), and the dashboard's **Superagent decision** link opens the exact entry.

## One overall superagent or one per project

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

## Experimental Council

Council lets Codex and Copilot join a discussion in your superagent chat. It is experimental and off until you turn it on:

```text
crucible superagent council on
```

A superagent with owner authority for all projects can also turn it on when you ask. This changes the whole installation and adds the message cards to Claude Code. In a chat that is already open, type `/reload-plugins` to load them. `crucible superagent council off` turns Council off and removes the cards. You can still end an open Council after that.

Start your superagent chat with `claude --verbose`, in Herdr or in another terminal. Then say “Invite Codex and Copilot to review this design.” Only Claude Code can host this experiment. If Crucible cannot verify that you started this session with `--verbose`, it stops before inviting anyone. Restart the same foreground session using the session ID it gives you and keep your existing launch options and restrictions. Attaching to a running background session will not change its flags.

Check the proposed brief, guests and models before choosing a mode. Codex uses OpenAI’s `gpt-6.2-sol` and Copilot uses Google’s `gemini-4-hydrogen`. If your plan excludes a model, the turn pauses. Council never requests a replacement. The guests receive the shared brief and permitted discussion. Keep private details out of that text. Each guest turn uses its provider's sign-in and consumes usage. Crucible gives the guest a fresh profile without your personal instructions, extensions or MCP servers. Inviting Copilot leaves your experimental mode setting alone. If no Copilot account is selected, Council asks the GitHub CLI for the active github.com token and passes it only to the Copilot turn.

Both guests inherit the chat’s HTTP and HTTPS proxy settings (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`) and certificate paths (`SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `CODEX_PROXY_CERT`). A proxy URL with embedded credentials makes them available to the guest CLI. Keep proxy credentials out of the brief.

On Windows, Codex guests can run without Developer Mode. If Windows denies a symbolic link, Council copies only the sign-in into the temporary profile. At turn exit it saves a renewed sign-in only if your original is unchanged. Your own sign-in or sign-out takes priority. A hard stop before cleanup can require signing in again.

| Choose | What happens |
| --- | --- |
| Round robin | Claude answers first, then each guest sees earlier replies and answers once in invitation order. |
| Independent | Each participant answers without seeing the others' answers to this question. The answers appear together. |
| Debate | Participants respond in order for the number of rounds you choose, from one to eight. |
| Independent then Debate | Everyone commits an opinion independently. After the reveal, they debate for the number of rounds you chose. |

Ask “Codex, why?” for a single reply visible to the group, or “Debate those answers for two rounds” after a reveal. Say **“End the Council”** to keep your chat open and dismiss the guests. If Claude is busy, interrupt the turn first. Never use `/exit` to dismiss guests.

After pressing Esc during a guest turn, ask Claude for Council status. If the turn stopped, you can retry it, skip it or end the Council immediately. A guest that is still answering keeps its turn. After a crash, the next Council command checks for abandoned profiles in this Crucible state, even in a resumed chat.

If a guest fails, Claude tells you what Council could verify. Install a missing CLI or sign in before retrying. You can also skip the turn or end the discussion. Once a Council reaches its turn or history limit, only skip and end are available for the paused turn.

Guest replies can contain `[credential redacted]` in place of text that resembles a secret, including some long names. The rest of the answer stays visible. Only the redacted version enters the discussion.

### Message cards

From the invitation until the end of the Council, each message is a card with a name and a color: You, Claude, Codex or Copilot. The Council commands and their codes are hidden. If Claude changes your words before sharing them with the guests, the shared text is shown too. A guest's words are shown unchanged. A pause, a skipped turn and a failed command stay visible with their reason.

The cards are a [Claude Code mod](https://code.claude.com/docs/en/plugins/mods/overview). A mod runs inside Claude Code with your permissions. This one only reads the conversation and draws it. It runs no command and opens no file. To see the original commands, disable `crucible-council-view` in `/plugin`, or turn Council off after it ends.

### Limits

- Council needs a connected Claude Code superagent chat started with `--verbose`. Codex and Copilot can only be guests.
- The cards need Claude Code 2.1.287 or later, in a terminal or in Herdr. In an older version, or where mods are turned off, Council works and shows its plain commands.
- The cards are not drawn in the Claude apps, on the web, or on a phone connected to the chat. You see the plain commands there.
- The first lines of a Council can still show Claude loading its instructions.
- After Claude Code compacts a long chat, older messages of a Council can lose their card. Nothing is lost from the discussion.
- The guests see only the brief and the Council discussion. They cannot read your project, use tools or do work.
- One Council runs in a chat at a time. A guest has two minutes for each answer, and one Council allows 40 guest turns. An answer can have at most 8,192 bytes.
- Each guest answer counts against that provider's plan. The guest models are fixed.
- Council has been used with a signed-in Codex on Linux, also in a Herdr terminal. A signed-in Copilot, and Council in a chat on Windows, have not been tried yet.

If a sequential reply is hidden, rewritten or delayed until the entire round finishes, stop the experiment. [Commands](REFERENCE.md#experimental-council)

## How events reach it

Crucible's dashboard watches every goal every few seconds and puts each change into a durable queue. A superagent receives that queue in one of three ways:

| Delivery | How it works | Use it when |
| --- | --- | --- |
| Connected chat | `crucible superagent connect --as <name>` from inside your open chat. You can name and rename the chat as you like; the superagent stays the same. Crucible sends each event into that chat as a message starting with `Crucible:`, with the event ID and the claim and answer commands. One chat per identity; connecting another chat moves the events there. | You talk to your agent in a chat you keep open. Setup connects the chat you set up from. |
| Automatic waking | Install with `--launcher auto`. The dashboard starts or resumes the identity's standing session for each event, within limits you set (default: at most one run at a time, a 60-second gap, 6 runs an hour, 24 a day, 15 minutes a run). | Nobody keeps a chat open, for example overnight. |
| Manual listening | The agent runs `crucible watch wait --name <name> --as <name>` in the background and handles each event it returns. | Any other harness, scripts or experiments. |

In [Herdr](REFERENCE.md#operating-crucible), a connected chat's tab is named after what the superagent looks after, such as `🔥 webshop superagent`. `crucible superagent reopen on` opens all superagent chats again when you open Herdr after a restart.

Claude Code, Codex and Copilot CLI all work as connected chats and as woken sessions. Copilot CLI needs its experimental mode for a connected chat, because Crucible delivers messages to it through a small extension.

| Event | When it arrives |
| --- | --- |
| `needs-owner` | A ticket hold, planning question or permission request appears in **Needs you**. |
| `stalled` | A ticket or CI run made no progress past its limit. It also arrives when one of Crucible's own steps failed ten times in a row, is paused in Temporal, or is taken by no worker. It closes by itself when the work moves again. |
| `banner` | A dashboard warning appears, such as a stopped worker or a failing Temporal server. |
| `goal-ended` | A goal finished, failed, was cancelled or stopped. |
| `idle` | No goals are running any more and nothing waits for you (overall superagents only). |
| `scheduled` | One of the identity's schedules fired, with its note. |
| `escalation` | A superagent missed a deadline or hit a wake limit, so you are told. |
| `hold-resolved` | Someone else answered a hold this superagent had claimed. |
| `progress` | A ticket was delivered (opt in with `--events`; it never wakes anyone). |

Deadlines keep a silent superagent from stalling work. By default it has ten minutes to pick an event up and sixty minutes to handle it. A missed deadline marks the event **Unhandled** on the dashboard and records an escalation for you. A question that waits for you is no missed event there: it says **Waits for you since** and the time. The hold itself still waits for your answer until its own owner deadline (seven days by default), and you can give that answer in the chat.

A message can get lost when your chat's model is at a usage limit or its connection drops. Crucible repeats a question that the chat did nothing about after 15 minutes, then less and less often. After an update, each connected chat reads the release notes, tells you what is new and loads its new skills.

A [schedule](SCHEDULING.md) sends a note to one superagent. Use `--cron` for a recurring UTC time or `--at` for one future time. Try the [five-minute delivery test](SCHEDULING.md#test-delivery-in-five-minutes) to check that your agent picks up the event and records a result.

```powershell
crucible schedule add daily-health --name superagent --cron '0 9 * * *' --note 'Review Crucible health.'
crucible schedule add check-results --name superagent --at '2027-01-15T16:30:00Z' --note 'Review the latest outcome.'
```

## What it is allowed to do

A superagent acts only through its own credential (`--as <name>`), and each command checks its permissions. Permissions are yours to give and take back, from your terminal; the dashboard's **Superagent** page shows them.

| Permission | Default | What it allows |
| --- | --- | --- |
| `status`, `reports`, `watch`, `note` | On | Read status, reports, conversations and hold briefs; listen, claim and complete events; keep its notebook. |
| `answer` | On | Answer a ticket hold with one of the offered answers, reply to a planning question, or record a change you landed by hand. |
| `recheck`, `restart` | On | Re-check a held ticket after an environment fix; restart a stopped Crucible worker. |
| `start` (per project) | Off | Send new requests for that project to the Orchestrator. The grant pins the project's repository, target branch, checks and worker policy as you approved them. If any of those changes later, the grant shows as stale with each change listed, and the superagent cannot start work until you approve again, so it can never loosen its own checks. |
| `amend` | Off | Apply rulings you type in chat to held tickets. |
| `pause`, `resume`, `cancel`, `discard`, `dismiss` | Off | Control goals and drafts. |
| `manage`, `schedule` | Off | Pause or resume listeners; add or remove its own schedules. |
| `owner` (per project or all) | Off | Act as you: anything you can do, when you ask it in the chat. For its projects: goals and holds, worker prompts, its own `start` grant and permissions, removing the project. It also widens its own scope and owner authority when you ask for something outside them. With owner authority for all projects: other superagents' permissions and owner authority, scopes, removing identities, listeners, schedules and pausing the whole installation. |

```powershell
crucible superagent permissions superagent                        # show grants
crucible superagent permissions superagent --grant start --project shop
crucible superagent permissions superagent --grant amend
crucible superagent permissions superagent --grant owner --project shop
crucible superagent permissions superagent --revoke owner
```

Owner authority is the one opt-in: a superagent holding it has parity with you, so you never have to make a change yourself that you asked it for. Everything it does as owner is in its action log under its name, and each change to who may do what (permissions, owner authority, scopes, identities, removed projects, the whole-installation pause) shows a notice on the **Superagent** page until it is marked handled. Those notices and `idle` events never escalate to you for a missed pick-up. The page only shows; every owner action is a command, so when you ask, the superagent closes escalations (its own included) and marks notices handled itself (`crucible notify handled <event> --as <name>`). A superagent without owner authority stays limited to its grants.

A connected chat is also never treated as you. Crucible recognises the chat by its session ID, its process and the chat CLI processes above any command it runs, and refuses owner commands from it, even after you say "yes" in that chat. The chat uses `--as <name>` with what you granted. Because a chat without owner authority cannot grant itself anything, setup asks the `start`, `amend` and owner-authority questions before it connects the chat. To approve something later, use your own terminal or another chat. Setting up or joining a project, updating and repairing Crucible need none of this: ask in the chat.

## Set it up and keep it healthy

Setup offers to install the skill for your chosen agent and register an identity named `superagent` (installation question Q14), asks whether it should act as you for every project (Q16), and per project grants `start` and `amend` and connects the chat. Afterwards:

- `crucible superagent list` shows every identity, its scope, grants, connected chat and whether a `start` grant has gone stale.
- The dashboard **Superagent** page shows listeners, heartbeats, the standing session, limits, claims, schedules and the action log. It changes nothing: pause, resume, permissions and removal are `crucible superagent` commands.
- `crucible doctor` fails **Superagent listeners** when goals are running and every superagent is offline or paused.
- `crucible superagent pause <name>` and `resume <name>` stop and restart its event delivery.
- `crucible superagent remove <name>` revokes its token, releases its claims and removes its skill copy if nothing else uses it.

See the [superagent skills](../skills/superagent/README.md) and the [operating reference](REFERENCE.md#operating-crucible) for every command and flag.
