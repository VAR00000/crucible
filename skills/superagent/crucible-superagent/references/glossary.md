# Crucible glossary

Answer a question about a dashboard or `crucible status` word from this page, in the owner's language, without investigating first. Read status or the dashboard only when the owner asks about a specific goal or ticket.

## How work is organized

- **Request**: what the owner asks for, in a chat or the terminal. One request opens one intake.
- **Intake**: the planning conversation with the Orchestrator. Each exchange is a **turn** (Temporal ID `factory-turn-<intake>-<n>`). "Planning turn retained as intake <id>" is printed before every planning turn and names the intake it is recorded under; it is not a failure. A failed turn replies "The planning turn failed: …" and exits non-zero.
- **Intake reply fields**: `ready` means the plan is settled and waits for the go; `started` lists the tickets of a goal that started; `next` is the command to continue, start or follow it.
- **Who answers for you**: the Superagent page's panel. Per superagent: **Connected** (its chat), **Listening**, **Awake** or **Wakes automatically** (no chat, but reachable) or **Not connected**, its chat, backend, when it last reached Crucible (any command it ran), its permissions, owner authority and last actions. When none is connected or none reached Crucible in the last 24 hours, its one line (`Superagent: none connected`, `not connected` or `not seen recently`) moves to the top of every dashboard page.
- **Draft**: an intake whose plan is not started yet. The dashboard lists it under **Drafts**.
- **Work in progress**: the dashboard's list on **Now** with one row per running goal: **Stage** (each live ticket's step), **Who** (the agent role and model, the Runner for checks, Crucible for a merge, or nobody while it waits), **In stage** (time in that step) and **Spend** (the goal's recorded spend so far, estimated dollars; `+` when part is unknown). The owner acts through this chat, never on the page.
- **Usage words**: **Activity** is what a run did (Planning, Implementation, Verification, Parallel review, Repairs, Re-verification, Recovery for a retry or correction, Coordination, Final review of the whole goal). **Size** (XS to XL) is the Orchestrator's estimate at planning. **First-pass delivery** needed no repair; **First verification** passed its first finished review. **Tokens / delivery** divides all use of the period by its deliveries; **Direct / delivery** is the delivered tickets' own whole use. **≥** means that some use is missing or still running.
- **Goal**: the delivery run of one started intake. It has the same ID as its intake.
- **Outcome / ticket**: one independently verifiable piece of a goal's plan, with its own Developer, Verifier and checks. A ticket is an outcome bound to a tracker issue (`#12`, `AB#12`) or kept local without a tracker.
- **Bound issue**: an existing tracker issue a request names (`--issue`). With `tracker: none` it is a link only, shown on the goal without comments or state changes. The goal's tickets work its scope, and one issue can cover a whole plan (an umbrella issue). The start assigns it to the owner's account. Delivery comments on it and closes it.
- **Tracker queue**: the Projects page also lists the project tracker's open issues that no goal has delivered. Crucible never picks one up on its own; a request that names it starts the work.
- **Bootstrap**: a new or empty repository without checks. Its first goal gets a **gate-setup** ticket ("Set up project checks") that commits the real checks; every other ticket waits for it.
- **Checks**: the project's configured commands, its only quality policy. **Fast** tier is the default; **full** tier marks slow or shared-resource checks (environment checks default to it), which run one at a time and are never reused from an earlier run.
- **Runner**: Crucible's own process that runs checks and records their results. **Verifier**: the independent reviewing agent that reads the candidate and passes or rejects it. **Developer**: the one agent that writes a ticket's change. **Orchestrator**: plans, triages repeated findings and prepares rulings.
- **Candidate**: the Developer's commit under review. **Round**: one Developer attempt and its review.

## Invariants section

The Project page ends with **Invariants**: the project's invariants (`docs/invariants/*.md` by file and ID prefix, the numbered `ARCHITECTURE.md` invariants as **Project-wide**), read-only. Invariants change through a delivered change to their files, which the superagent can start.

- **Check / Pending / Verifier**: how an invariant is enforced. **Check**: a configured check or tagged test named after the invariant (its ID, or `Invariant <n>` for a numbered invariant) has passed. **Pending**: one is named after it but has no pass yet. **Verifier**: only the Verifier judges it.
- Per delivery: **Held** (the invariant applied and passed), **Sent back, then fixed** (a violated verdict, an invariant reported changed in a rejected round, or a failed check named after it that was not marked flaky, repaired before delivery), **Changed by your decision** (the delivery rewrote the invariant), **Not touched** (the change was outside the invariant's `scope:`, so it did not apply), **Not reviewed** (no review reported it, such as a delivery older than the invariant).
- **Health** (last 30 days): **Worth a real check** lists Verifier-only invariants that sent work back at least twice; offer a check ticket. **Applied often, never sent anything back** (applied at least 5 times) is a question, not a problem; invariants with a scope typo are left out. **Not tested lately** means no change reached the invariant's paths, which says nothing about its value. **This project's checks** lists every configured check with its tool, runs, failures, flaky runs and typical time, plus coverage and mutation trends.
- **Scope typo: applies everywhere**: the invariant's `scope:` names a path that does not exist, so every change answers for it until fixed.

## Dashboard status words

State is the goal or ticket `state` in the dashboard data (`/api/dashboard`); a value in parentheses is not a state. The goal list in `crucible status` shows the run's status instead (below).

| Label | State | Meaning | Owner action |
| --- | --- | --- | --- |
| Draft | question | A plan not started yet. | Start or discard it when ready. |
| Planning | planning | The Orchestrator is working on a turn. | None. |
| Plan ready | question | The plan is settled and waits for the go. Lists show it as **Needs you**. `#12 is assigned to <name>` means that someone else has one of its tickets, so it did not start. | Start it (starting it again starts a taken ticket anyway), or reply with changes. |
| Your reply | question | The Orchestrator asked a question. Lists show it as **Needs you**. | Answer it. |
| Needs you | (any, with a hold) | A hold: a decision, Re-check or approval only the owner can give. | Read the question and answer it. |
| Answer in your superagent chat: <Backend> chat “<name>” | (Needs you item) | The connected superagent chat that holds this item: its backend and chat name, from the superagent records. | Answer in that chat. |
| No superagent chat connected for <project> | (Needs you item) | No connected, reachable chat receives the `needs-owner` events of this item's project; a chat of another project may be connected. | Connect a chat: `crucible superagent connect --as <superagent>`, from that chat. |
| Goal not found | (detail) | A link or push named a goal the dashboard no longer holds. | Ask the superagent chat about the goal. |
| as of <time> | (header) | When the dashboard last read every ticket's status from its workflow; the superagent reads the same record. | None. |
| Worker down | (header) | Work waits and no Crucible worker has run for a minute. It stays until a worker runs, also when the warning behind the bell is hidden. | Do what the warning says, usually `crucible run`. |
| Temporal down | (header) | Temporal has not answered for a minute; progress shown is the last confirmed state. It stays also when the warning is hidden. | Start Temporal, see `crucible doctor`. |
| Out of date | (header) | The dashboard answers, but it has stopped refreshing Crucible's state: the bell's warning says since when. | Read `crucible status`; check `crucible doctor`. |
| Offline | (header) | The dashboard server has not answered this page for 30 seconds. | It starts again with the next Crucible command, or run `crucible dashboard`. |
| Number on the bell | (header) | The open warnings. Amber counts them; red says that one of them stops the work or makes the page unreliable. | Open the bell and read them. |
| Waiting for you | waiting | A step waits for the owner's approval or terminal prompt. | Answer it. |
| Waiting | waiting | Waits on something outside the worker: CI, a repository, a prerequisite, or the resume after an answered hold. | None; it resumes by itself. |
| Provider limit | waiting | The model provider's usage limit; resumes at the shown time. **Final review waiting for provider limit** is the same wait of the whole goal's reviewer. | None. |
| No connection | waiting | A worker cannot reach its model provider; tries again by itself for 2 to 3 hours, the final reviewer of a goal for an hour or more. | None. |
| Paused | waiting | Paused by the owner or a superagent. | Resume when wanted. |
| Queued | queued, (tracker issue) | A ticket waits for a machine slot or its prerequisite tickets. Under machine pressure the scheduler starts no new ones. On the Projects page: an open tracker issue no goal has taken. | None, or start a request for that issue. |
| In progress elsewhere | (tracker issue) | A branch outside Crucible works that tracker issue: its name has the issue's number, such as `work-12`, `fix/12` or `12-login-form` with a word from the issue's title. | None. |
| Running | running | An AI agent (Developer, Verifier or Orchestrator) is working now. | None. |
| Stuck | running | A running ticket or its CI made no progress past the project's stall limit. | Find out why; tell the owner if it needs them. |
| Repairing | running | The Developer is fixing a rejection or failed check. A run that takes over from an interrupted one stays on its attempt. | None. |
| In progress | running | No AI agent is working right now: Crucible itself runs a step (a check or a merge), starts the next one, or keeps a review waiting for a free place on the machine (**Verifier queued**). | None. |
| Preparing a ruling / Ruling review | running | Repairs stopped because a problem kept coming back or a repair made no progress; the Orchestrator gives the Developer a different approach, or proposes a ruling or asks a question for the owner. Ruling review appears only on goals started before 1.4.3, where a reviewer checked the ruling first. | Asked to decide. |
| Not started | held, queued | Never ran: a prerequisite ticket stopped, or (graph only) it has not started yet. | Fix or rerun a stopped prerequisite. |
| Blocked | blocked | Stopped after its repairs or by a hold it cannot pass. | Read the reason; rerun, amend or cancel. |
| Crucible fault | blocked | Crucible itself failed (for example a guard denied a needed command). | File the defect; Run again once fixed. |
| Delivered | delivered | Merged into the target after passing checks and review; Crucible closes its issue. | None. |
| Delivered (landed by hand) | delivered | Someone merged the change outside Crucible and recorded it. | None. |
| Delivered (not verified) | delivered | Delivered without a usable final verification. | Check the evidence. |
| Superseded | delivered, finished | Another ticket replaced it. | None. |
| Open | delivered | Delivered, but its tracker issue is open again (Projects graph: **Open again**, in the tracker's line). | Decide whether more work is needed. |
| Report ready | stopped, finished | A research or question ticket finished with a report, not code. | Read the report. |
| No change | finished | The conversation ended without work. | None. |
| Cancelled | stopped | Cancelled by the owner or a superagent. | None. |
| Stopped | stopped | The run ended early (terminated, failed or timed out), finished with **Delivery not confirmed**, or ended with its remaining tickets cancelled ("2 of 3 delivered, 1 cancelled"). | Rerun if still wanted; for Delivery not confirmed, see below. |
| External wait | waiting | Graph word for a wait outside Crucible. | None. |
| Unknown | unknown | Status could not be read yet. A goal that just started, or any running one after the dashboard restarts, stays under **Work in progress** with the step **Reading its status** until its first report arrives. | Refresh. |

**Since you last looked** (on **Now**, right below Needs you) lists what ended or was decided after this browser last showed the dashboard: **Delivered** (a goal with result `delivered`), **Failed** (result `blocked`, `failed`, `terminated` or `timed-out`; a cancel is not a failure) and **Decided for you** (an action a superagent took under owner authority, from its action log). The browser keeps the time of its last look in its own storage, so another device has its own feed; the first look from a browser covers the last 24 hours. It only reports: the owner asks about or acts on an item in the chat.

The Projects graph counts tickets by one word per phase: tickets that wait for another ticket or a free place are **Not started**, blocked ones **Needs you**, waits outside Crucible **External wait**, undelivered tickets of an ended goal **Stopped** (**Finished** when it ended with a report or another ticket replaced it), those of a goal whose status could not be read **Unknown**, and open tracker issues without a goal **Queued** (also a delivered one that was opened again). It draws open goals only; the others are the lines "N goals delivered" (or "finished"), "N goals ended early" (cancelled, failed, not confirmed, or blocked and no longer waiting for the owner, also when only the final review was rejected) and "N goals with unknown status" at the bottom, and the tracker's issues the line "N tickets queued in the tracker". What belongs to no single ticket, such as planning, the final review, a question about the whole goal or why it was cancelled, has a dot of its own labelled **Goal**.

Step texts beside the label say more, for example **Delivery not confirmed**: the goal finished but its commits are not found on the target. When the change did land (for example squash-merged by hand), record the landing with `crucible land <goal> <base>..<tip> --outcome <key>`, the command `crucible doctor` names for the same unconfirmed delivery.

## Goal results and `crucible status`

`crucible status` lists each goal with its intake ID, project and a `status` object:

- `status.status` from Temporal: `RUNNING`, `COMPLETED`, `CANCELLED`, `TERMINATED`, `FAILED` or `TIMED_OUT`.
- Before the run exists: `START_NOT_ISSUED` (queued, start not sent yet), `START_UNACKNOWLEDGED` (start sent, not confirmed), `DELIVERY_START_ENDED` (the start failed; `diagnostic` says why; a settled plan starts again with a `start` answer, written as `{"decision":"start"}`, to its planning event; `crucible run --intake <goal>` starts it only for the owner. An owner-cancelled start is not restarted by a superagent), `WAITING_ON_GOAL` (the plan's brief depends on another goal; `goal` names it, the start is retried when it is delivered).
- Unreadable: `UNAVAILABLE` (Temporal could not be read) or `HISTORY_UNAVAILABLE` (Temporal no longer has the history; the Crucible record is shown).
- Older local goals show `status.phase`: `Intake`, `Unfinished`, `Delivered` or `Completed`.

A finished goal's `result` on the dashboard is one of `delivered`, `completed` (a report, or ended without confirmed delivery), `superseded`, `blocked`, `cancelled`, `terminated`, `failed` or `timed-out`.

**A cancelled goal's tickets**: tickets it already delivered stay closed. Every other bound issue gets a comment saying Crucible cancelled it and stays open; blocked tickets are commented and left open too. Nothing picks them up automatically: a later request that names those issues starts them again (**Run again** is offered only on a recently blocked goal or a Crucible fault). Closing them is the owner's choice.

## Event kinds

| Kind | Meaning |
| --- | --- |
| `needs-owner` | A hold: a question, Re-check or approval. Needs a decision. |
| `stalled` | A ticket or CI run made no progress past its limit (the **Stuck** chip), or one of Crucible's own steps keeps failing, is paused in Temporal or is taken by no worker. Crucible keeps trying; `detail` holds the last failure, so tell the owner what to repair (a full disk, a missing folder). Closes by itself when work moves. |
| `banner` | A dashboard warning, such as the worker or Temporal being down. A banner with warning key `chat-unreachable:<name>` means the connected chat's session can no longer be found (for example after it was closed), or that several open sessions share its name (rename one with `/rename`): reconnect it from the chat with `crucible superagent connect --as <name>`. Events for that chat wait instead of escalating one by one. |
| `goal-ended` | A goal finished. |
| `idle` | Nothing is running. |
| `start-request` | No longer raised: the owner asks for work in the chat (the dashboard is read-only). A registration saved with it still loads. |
| `escalation` | A deadline or limit passed. The hold it names can still be claimed and answered; the escalation of a warning closes when the warning clears. The chat's identity can acknowledge it with `watch ack`. |
| Waiting on goal | A settled plan whose brief depends on another goal: the dashboard shows `Plan settled; waiting on goal <id> to land` never `planning`, and it needs nobody. The start is retried when that goal is delivered, also across an update; if it is cancelled or fails, the request returns as a hold. |
| Deferred | A superagent parked a claimed hold until a goal ends or a time passes (`Deferred: <reason>`). It does not escalate and returns as a normal event. |
| `progress` | Opt-in progress notes. |
| `scheduled` | A reminder the superagent set. |
| `hold-resolved` | Someone else answered the hold this chat claimed. |
| `remote-writer-request` / `remote-writer-cancelled` | Start or stop a hosted Developer run ([hosted Developers](../../crucible-cloud/SKILL.md)). |

Only `needs-owner` asks for a decision. How to handle and close each kind is in [the event guide](watchers.md#handle-each-kind).

## Superagent permissions

The owner grants these to a superagent identity; only `start` and `owner` name projects. The defaults are `status`, `reports`, `watch`, `answer`, `recheck`, `restart` and `note`.

| Permission | Lets the chat |
| --- | --- |
| `status` | read goals and status |
| `reports` | read reports, conversations and event briefs |
| `watch` | receive and claim events |
| `answer` | choose an offered answer to a hold, reply to a planning question, or record a landing made by hand |
| `recheck` | re-check the same candidate after new evidence |
| `restart` | restart the Crucible worker for a goal |
| `note` | leave handover notes |
| `amend` | apply the owner's own ruling to a held ticket |
| `cancel`, `pause`, `resume` | control goals |
| `discard`, `dismiss` | drop a draft or hide a goal from Needs you |
| `manage` | pause and resume superagent listeners |
| `schedule` | set reminders |
| `start` | start requests on the granted project (a start grant pins its checks and worker policy) |
| `owner` | act as the owner, with `--as`, for the listed projects (`ownerProjects`, `*` for all): goals, holds, worker prompts, your own `start` grant and permissions, project removal; widen your own scope and owner authority; with `*`, also other identities, owner grants, listeners, schedules and the whole-installation pause |

Without owner authority, permissions and identities stay with the owner; with owner authority for all projects you change them as the owner does.
