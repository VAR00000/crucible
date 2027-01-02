# Crucible glossary

Answer a question about a dashboard or `crucible status` word from this page, in the owner's language, without investigating first. Read status or the dashboard only when the owner asks about a specific goal or ticket.

## How work is organized

- **Request**: what the owner asks for, in a chat or the terminal. One request opens one intake.
- **Intake**: the planning conversation with the Orchestrator. Each exchange is a **turn** (Temporal ID `factory-turn-<intake>-<n>`). "Planning turn retained as intake <id>" is printed before every planning turn and names the intake it is recorded under; it is not a failure. A failed turn replies "The planning turn failed: …" and exits non-zero.
- **Intake reply fields**: `ready` means the plan is settled and waits for the go; `started` lists the tickets of a goal that started; `next` is the command to continue, start or follow it.
- **Who answers for you**: the Superagent page's panel. Per superagent: **Connected** (its chat), **Listening**, **Awake** or **Wakes automatically** (no chat, but reachable) or **Paused**, **Chat unreachable** or **Not connected** (**Not connected yet** before the first request), its chat, backend, when it last reached Crucible (any command it ran), its permissions and owner authority; **Recent decisions** below has its last actions, without taking events on and giving them back. **Decided by** says **You** when its reason or answer records that the owner decided. When none is connected or none reached Crucible in the last 24 hours, its line says so, and the bell of every page lists it: `Superagent: none connected`, `not connected` or `not seen recently`, that its chat is closed or gone, that Crucible's messages do not reach the chat, or who paused it. It names only superagents that have a chat, when one has.
- **Events** on the Superagent page: **Waits for you since** is a question for the owner, not a missed deadline. **Nothing to do** is a goal that was delivered, cancelled or replaced.
- **Draft**: an intake whose plan is not started yet. The dashboard lists it under **Drafts**.
- **Work in progress**: the dashboard's list on **Now** with one row per running goal: **Stage** (each live ticket's step), **Who** (the agent role and model, the Runner for checks, Crucible for a merge, or nobody while it waits), **In stage** (time in that step) and **Spend** (the goal's recorded spend so far, estimated dollars; `+` when part is unknown). The owner acts through this chat, never on the page.
- **Usage words**: **Activity** is what a run did (Planning, Implementation, Verification, Parallel review, Repairs, Re-verification, Recovery for a retry or correction, Coordination, Final review of the whole goal). **Size** (XS to XL) is the Orchestrator's estimate at planning. **First-pass delivery** needed no repair; **First verification** passed its first finished review. **Tokens / delivery** divides all use of the period by its deliveries; **Direct / delivery** is the delivered tickets' own whole use. **≥** means that some use is missing or still running.
- **Goal**: the delivery run of one started intake. It has the same ID as its intake.
- **Outcome / ticket**: one independently verifiable piece of a goal's plan, with its own Developer, Verifier and checks. A ticket is an outcome bound to a tracker issue (`#12`, `AB#12`) or kept local without a tracker.
- **Bound issue**: an existing tracker issue a request names (`--issue`). With `tracker: none` it is a link only, shown on the goal without comments or state changes. The goal's tickets work its scope, and one issue can cover a whole plan (an umbrella issue). The start assigns it to the owner's account. While the goal runs, the issue shows started (GitHub label `in progress`, Azure DevOps first In Progress state) and waiting for an answer (label `blocked`, tag `Blocked`); Crucible sets and removes these itself, so never set them by hand. For an umbrella issue the start also comments with the goal's tickets and puts them below it (sub-issues on GitHub, child items in Azure DevOps). Delivery of the whole goal, with a passed final review, comments on it and closes it. A goal that stops says there what is missing and leaves it open until a later goal has delivered the rest. A cancelled ticket or a final review that did not pass keeps it open: the owner closes it.
- **Tracker queue**: the Projects page also lists the project tracker's open issues that no goal has delivered. Crucible never picks one up on its own; a request that names it starts the work.
- **Bootstrap**: a new or empty repository without checks. Its first goal gets a **gate-setup** ticket ("Set up project checks") that commits the real checks; every other ticket waits for it.
- **Checks**: the project's configured commands, its only quality policy. **Fast** tier is the default; **full** tier marks slow or shared-resource checks (environment checks default to it), which run one at a time and are never reused from an earlier run.
- **Runner**: Crucible's own process that runs checks and records their results. **Verifier**: the independent reviewing agent that reads the candidate and passes or rejects it. **Developer**: the one agent that writes a ticket's change. **Orchestrator**: plans, triages repeated findings and prepares rulings.
- **Chosen for you**: what planning and the Developers settled without asking the owner and the owner can notice, each with its alternative; **Hard to undo** marks what saved data or other programs will depend on. It is for information: nothing waits for it, and a new request changes one.
- **Candidate**: the Developer's commit under review. **Round**: one Developer attempt and its review.

## Recommendations page

**Recommendations** on a project lists the features it does not use, read-only: **Worth a look** (something in the project speaks for it), **Every kind of check** (what each one does and whether it is used, or what was not found that it needs), **Also possible**, **For all your projects** (set up once for the installation), **You said no** and **Also in use**. Each card gives the sentence that the owner sends you. Set the feature up through the skill or reference for it, usually [quality setup](quality-setup.md). It knows a check by its command, so look inside the project's scripts and pipeline before you add a linter or a scan that may already run there. When the owner asks what they are not using, read `recommendations` in `crucible setup status --json` and name at most three from `worth`, each with its reason.

## Invariants section

The Project page ends with **Invariants**: the project's invariants (`docs/invariants/*.md` by file and ID prefix, the numbered `ARCHITECTURE.md` invariants as **Project-wide**), read-only. Invariants change through a delivered change to their files, which the superagent can start.

- **Verifier only / Verifier + check / Verifier + test**: who guards an invariant, as far as Crucible knows. The Verifier always does; a check or tagged test is linked by its name or tag.
- **Check passed on #12 / Check failed on #12**: its last run on the newest delivery; tickets still at work do not count. **Test passed / Test failed**: a tagged test in the project's newest request. **No result yet**: linked, nothing recorded. **Names a test or check**: the invariant's `check:` line names one, but no check of the project is named after the invariant. It may run inside another check, such as the whole test suite; Crucible doesn't know, so it shows no result. Not a gap by itself.
- **Compare** sets the invariants against the latest deliveries.
- Per delivery: **Held** (the invariant applied and passed), **Sent back, then fixed** (a violated verdict, an invariant reported changed in a rejected round, or a failed check named after it that was not marked flaky, repaired before delivery), **Changed by your decision** (the delivery rewrote the invariant), **Not touched** (the change was outside the invariant's `scope:`, so it did not apply), **Not reviewed** (no review reported it, such as a delivery older than the invariant).
- **Health** (last 30 days): **Sent back often** lists invariants that sent at least two deliveries back, with or without a linked check. **Applied often, never sent anything back** (applied at least 5 times) is a question, not a problem; invariants with a scope typo are left out. **Not tested lately** means no change reached the invariant's paths, which says nothing about its value. **This project's checks** lists every configured check with its tool, runs, failures, flaky runs and typical time, plus coverage and mutation trends.
- **Scope typo: applies everywhere**: the invariant's `scope:` names a path that does not exist, so every change answers for it until fixed.

## Dashboard status words

State is the goal or ticket `state` in the dashboard data (`/api/dashboard`); a value in parentheses is not a state. The goal list in `crucible status` shows the run's status instead (below).

| Label | State | Meaning | Owner action |
| --- | --- | --- | --- |
| Draft | question | A plan not started yet. | Start or discard it when ready. |
| Planning | planning | The Orchestrator is working on a turn. | None. |
| Plan ready | question | The plan is settled and waits for the go. Lists show it as **Needs you**. `#12 is assigned to <name>` means that someone else has one of its tickets, so it did not start. | Start it (starting it again starts a taken ticket anyway), or reply with changes. |
| Your reply | question | The Orchestrator asked a question. Lists show it as **Needs you**. | Answer it. |
| Needs you | (any, with a hold) | A hold: a decision, Re-check or approval only the owner can give. Its row on **Now** says what is wanted. | Read the question and answer it. |
| Waiting for your reply / Waiting for your decision | (current step) | *Reply*: planning asks something before the ticket exists. *Decision*: a ticket that was at work stopped at a choice. | Answer it; both wait without a deadline. |
| There is room in it again | (cost budget wait) | The limit was raised, or a new UTC day began, since the turn was held. | Re-check. |
| Answer in your superagent chat: <Backend> chat “<name>” | (Needs you item) | The connected superagent chat that holds this item: its backend and chat name, from the superagent records. `<name> is paused` or `Crucible is paused` behind it: the answer is only taken after the resume. | Answer in that chat; when paused, first run the command it names. |
| Started by itself: the request says what to build, and no question was open | (planning step) | Nobody had to say proceed: no route applied and the request ordered the work. | Nothing. To stop it, say cancel and the title in the chat; the page shows those words only while the work runs. |
| Not now | (settled plan under Needs you) | The owner keeps the plan for later. You answer its hold with `{"answer":"not-now","reason":"<their words>"}`, and it waits under Drafts for a week; for another day use `crucible superagent defer --until`. | None until they order it. |
| Build it as the ticket says / Build it as described | (way under Needs you) | Starts the work without a list of examples; the ticket's or the request's own words decide when it is done. | Choose it when those words say enough. |
| Ask about it | (way under Needs you) | The chat answers from the ticket's failures, findings and commits. The ticket goes on waiting. | Ask in the chat, then choose a way. |
| It may only choose one of the answers listed here | (Needs you item) | The chat has no owner authority for this project, so it cannot pass on an answer in your own words. | Choose a listed answer, or run the command shown beside it. |
| No superagent chat connected for <project> | (Needs you item) | No connected, reachable chat receives the `needs-owner` events of this item's project; a chat of another project may be connected. | Connect a chat: `crucible superagent connect --as <superagent>`, from that chat. |
| Goal not found | (detail) | A link or push named a goal the dashboard no longer holds. | Ask the superagent chat about the goal. |
| as of <time> | (header) | When the dashboard last read every ticket's status from its workflow; the superagent reads the same record. | None. |
| Paused | (header) | All of Crucible is paused with `crucible pause`; a calm card under **Needs you** says by whom and since when, and counts as nothing. It stays when the pause has stopped the dashboard server, and then says since when the page has heard nothing. | `crucible resume` when wanted. |
| Not stopped (phone: Still runs), Pausing | (header) | A pause is recorded but a worker runs, so work can go on. **Not stopped**: run `crucible pause` again, or `crucible resume`. **Pausing**: the pause is still stopping things. | As the card says. |
| Waits for crucible resume | (row) | A request sent while Crucible is paused. It is kept and starts by itself after the resume. | None; do not send it again. `discard` or `cancel` calls it off. |
| Finished / Finished: N delivered, N cancelled | (goal) | The delivered tickets passed the final review and the others were cancelled. Nothing is open. | None. |
| Work is stopped (phone: Stopped) | (header, first card under Needs you) | Temporal or the worker has been down for a minute, or everything that runs has waited that long for Claude, Codex or Copilot, which can't be reached or is signed out; the card says which. Nothing is lost. It counts as one thing that needs the owner. With Temporal or the worker down, rows and open tickets show `Last known: <step>`, and rows **Nobody: work stands still**. All goes back by itself, also when the warning behind the bell is hidden. | Worker: nothing while the card says that Crucible restarts it, else the command on the card. Temporal: start it, see `crucible doctor`. Service away: none; if it lasts, check that machine's internet connection and the service's status page. Signed out: the command on the card. |
| Chat not reachable (phone: No chat) | (header, first card under Needs you) | Something waits for the owner and no superagent chat can be reached: closed, its messages fail, or none connected. Other work goes on. | What the card says, usually `crucible superagent connect --as <superagent>` from the chat. |
| Checking… | (header) | Temporal, the worker or the refresh of the page has failed for less than a minute, as in a restart. | None. |
| Page is out of date (phone: Outdated) | (header, first card under Needs you) | The dashboard answers, but it has stopped refreshing Crucible's state: the card says since when. | Read `crucible status`; check `crucible doctor`. |
| Offline | (header, first card under Needs you) | The dashboard server has not answered this page for 30 seconds. | It starts again with the next Crucible command, or run `crucible dashboard`. |
| Number on the bell | (header) | The open warnings. Amber counts them; red says that one of them stops the work or makes the page unreliable. | Open the bell and read them. |
| Waiting for you | waiting | A step waits for the owner's approval or terminal prompt. | Answer it. |
| Waiting | waiting | Waits on something outside the worker: CI, a repository, a prerequisite, or the resume after an answered hold. | None; it resumes by itself. |
| Provider limit / Claude limit / Codex limit / Copilot limit | waiting | The usage limit of that CLI; resumes at the shown time. **Final review waiting for the Claude limit** is the same wait of the whole goal's reviewer. | None. |
| Waiting for the Claude sign-in | waiting | Claude (or Codex, or Copilot) is signed out on the Crucible machine. Its agents wait, nothing is lost and nothing counts as failed. One item under Needs you and one event cover all requests that wait. | `claude auth login`, `codex login` or `copilot login` on that machine renews it. The work goes on by itself within about 5 minutes; no Re-check or retry. |
| GitHub refuses the push, Azure DevOps refuses the push | waiting | The service does not let Crucible push the temporary branch that starts the hosted build. The reason holds the service's answer. | The owner gives the account the right to write there, or signs in to Git again; the push is tried again by itself. |
| Can't push to GitHub since … | running | The service cannot be reached, so the hosted build cannot start yet. | None; it is tried again by itself. |
| Pushed at …, no build has started yet | running | The branch arrived and no hosted build runs for it. | After some minutes, check that the build's trigger covers the branch prefix. |
| Waiting for GitHub, Waiting for Azure DevOps | waiting | The tracker cannot be reached, so a new request cannot read its ticket yet. Not a sign-in problem. | None; it tries again for up to an hour. |
| Closing the ticket | waiting | (step of a delivered ticket) The delivery is done, but its issue or work item is still open. The step says why and when Crucible tries again: every two minutes while the service can't be reached. | None, unless it names a sign-in: then the bell says so too, and the ticket stays open until the owner signs in. |
| No connection | waiting | A worker cannot reach Claude, Codex or Copilot (**Waiting for Claude, next try 11:44**); tries again by itself for 2 to 3 hours, the final reviewer of a goal for an hour or more. | None. |
| Paused | waiting | Paused by the owner or a superagent. | Resume when wanted. |
| Pausing | waiting | A pause is asked for, and the step that runs now still ends first. | None; it turns to Paused. |
| Queued | queued, (tracker issue) | A ticket waits for a machine slot or its prerequisite tickets. Under machine pressure the scheduler starts no new ones. On the Projects page: an open tracker issue no goal has taken. | None, or start a request for that issue. |
| In progress elsewhere | (tracker issue) | A branch outside Crucible works that tracker issue: its name has the issue's number, such as `work-12`, `fix/12` or `12-login-form` with a word from the issue's title. | None. |
| Running | running | An AI agent (Developer, Verifier or Orchestrator) is working now. | None. |
| Stuck | running | A running ticket or its CI made no progress past the project's stall limit. It stands under Needs you. | Find out why; tell the owner if it needs them. |
| Repairing | running | The Developer is fixing a rejection or failed check. A run that takes over from an interrupted one stays on its attempt. | None. |
| Developer goes on | running | The Developer continues its own work after an interruption or an answer of the owner. Nothing was rejected, so it counts as no repair. The same holds for **Developer compares its change with 3 more invariants**: its commit falls under scoped invariants of which it had only the titles, so it gets their texts before the review. | None. |
| In progress | running | No AI agent is working right now: Crucible itself runs a step (a check or a merge), starts the next one, or keeps a review waiting for a free place on the machine (**Verifier queued**). | None. |
| Preparing a ruling / Ruling review | running | Repairs stopped because a problem kept coming back or a repair made no progress; the Orchestrator gives the Developer a different approach, or proposes a ruling or asks a question for the owner. Ruling review appears only on goals started before 1.4.3, where a reviewer checked the ruling first. | Asked to decide. |
| Not started | held, queued | Never ran: a prerequisite ticket stopped, or (graph only) it has not started yet. | Fix or rerun a stopped prerequisite. If it was cancelled, ask whether to continue without it. |
| Waits for a cancelled ticket | blocked | The goal ended, and these tickets never started only because the owner cancelled the one they waited for. | Ask the owner: continue without it (`continue-dependants`), or dismiss and leave them open. |
| Blocked | blocked | Stopped after its repairs or by a hold it cannot pass. | Read the reason; rerun, amend or cancel. |
| Crucible fault | blocked | Crucible itself failed (for example a guard denied a needed command). | File the defect; Run again once fixed. |
| Delivered | delivered | On the target branch of the local repository after passing checks and review; the page says whether `origin` has it, and how the pull request stands that the owner asked for. Crucible closes its issue, with a pull request only once that is merged: until then the issue is open and **in review**. Without one the issue closes once the work is pushed; a repository without an `origin` closes it at once. | Open that pull request if it is still missing. |
| Run again | blocked | An older run that stopped; a later run delivered its ticket. | None. |
| Delivered (landed by hand) | delivered | Someone merged the change outside Crucible and recorded it. | None. |
| Delivered (not verified) | delivered | Delivered without a usable final verification. | Check the evidence. |
| Superseded | delivered, finished | Another ticket replaced it. | None. |
| Open | delivered | Delivered, but its tracker issue is open again (Projects graph: **Open again**, in the tracker's line). | Decide whether more work is needed. |
| Report ready | stopped, finished | A research or question ticket finished with a report, not code. | Read the report. |
| No change | finished | The conversation ended without work. | None. |
| Cancelled | stopped | Cancelled by the owner. The page says when, and which superagent passed it on (**Cancelled by you, passed on by** its name), and that nothing was merged. Its tracker item stays open. | None. |
| Failed / Timed out / Terminated | stopped | The goal's run ended early by itself: it failed, ran out of time or was terminated. Only the goal reads this; its tickets that were not delivered read **Stopped**, delivered ones stay **Delivered**. | Rerun if still wanted. |
| Stopped | stopped | A ticket that was not delivered when its goal's run ended early (the goal says how: **Failed**, **Timed out** or **Terminated**) or with **Delivery not confirmed**, see below. A goal reads it when it ended with **Delivery not confirmed** or with its remaining tickets cancelled ("2 of 3 delivered, 1 cancelled"). | Rerun if still wanted. |
| Waiting | waiting | Graph word for a wait outside Crucible. | None. |
| Unknown | unknown | Status could not be read yet. A goal that just started, or any running one after the dashboard restarts, stays under **Work in progress** with the step **Reading its status** until its first report arrives. | Refresh. |

**Since you last looked** (on **Now**, right below Needs you) lists what ended or was decided after this browser last showed the dashboard: **Delivered** (a goal with result `delivered`), **No change** (the target already had it), **Cancelled** (called off or discarded; when that came through a superagent, its line says **by you, passed on by** and its name, or names the superagent alone when it decided that itself), **Ended** (any other result, such as a report), **Failed** (result `blocked`, `failed`, `terminated` or `timed-out`), **You decided** (the owner's own decision, with **passed on by** and the superagent's name when it came through the chat) and **Decided for you** (what a superagent decided by itself under owner authority). Both come from the action log and link the request; a refused or failed command is not listed. The browser keeps the time of its last look in its own storage, so another device has its own feed; the first look from a browser covers the last 24 hours. It only reports: the owner asks about or acts on an item in the chat.

The Projects graph counts tickets by one word per phase: tickets that wait for another ticket or a free place are **Not started**, blocked ones **Needs you**, waits outside Crucible **Waiting**, undelivered tickets of an ended goal **Stopped** (**Finished** when it ended with a report or another ticket replaced it), those of a goal whose status could not be read **Unknown**, and open tracker issues without a goal **Queued** (also a delivered one that was opened again). It draws open goals only; the others are the lines "N goals delivered" (or "finished"), "N goals ended early" (cancelled, failed, not confirmed, or blocked and no longer waiting for the owner, also when only the final review was rejected) and "N goals with unknown status" at the bottom, and the tracker's issues the line "N tickets queued in the tracker". What belongs to no single ticket, such as planning, the final review, a question about the whole goal or why it was cancelled, has a dot of its own labelled **Goal**.

Step texts beside the label say more, for example **Delivery not confirmed**: the goal finished but its commits are not found on the target. When the change did land (for example squash-merged by hand), record the landing with `crucible land <goal> <base>..<tip> --outcome <key>`, the command `crucible doctor` names for the same unconfirmed delivery.

## Goal results and `crucible status`

`crucible status` lists each goal with its intake ID, project, a `status` object and, for an open request while the dashboard runs, `page`: the lines of **Now** about it (`ticket`, `step`, `who`, where `You` is the owner, `since`, `waitsFor`). The `status` object:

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
| `banner` | A dashboard warning, such as the worker or Temporal being down (told once it lasted a minute, because a start or a restart clears it sooner). A banner with warning key `chat-unreachable:<name>` means the connected chat's session can no longer be found (for example after it was closed), or that several open sessions share its name (rename one with `/rename`): reconnect it from the chat with `crucible superagent connect --as <name>`. Events for that chat wait instead of escalating one by one. |
| `goal-ended` | A goal finished. |
| `idle` | Nothing is running and nothing in **Needs you** waits. The notice goes away by itself once work runs or waits again. |
| `start-request` | No longer raised: the owner asks for work in the chat (the dashboard is read-only). A registration saved with it still loads. |
| `escalation` | A deadline or limit passed. The hold it names can still be claimed and answered; the escalation of a warning closes when the warning clears. The chat's identity can acknowledge it with `watch ack`. |
| Waiting on goal | A settled plan whose brief depends on another goal: the dashboard shows `Plan settled; waiting on goal <id> to land` never `planning`, and it needs nobody. The start is retried when that goal is delivered, also across an update; if it is cancelled or fails, the request returns as a hold. |
| Deferred | A superagent parked a claimed hold until a goal ends or a time passes (`Deferred: <reason>`). It does not escalate and returns as a normal event. |
| `progress` | News that asks nothing: a ticket of a larger request was delivered, a pull request was merged or closed, other people commented or reviewed, or a reviewer could not be asked. A connected chat gets these with `goal-ended`. All other progress notes are opt-in. |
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
| `recheck` | re-check the same candidate after new evidence, or go on once something missing is there |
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
