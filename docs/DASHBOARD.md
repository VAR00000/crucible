# The dashboard

[Back to README](../README.md#the-dashboard) · [Dashboard reference](REFERENCE.md#dashboard)

The dashboard is where you watch the factory. It is read-only: every decision that is yours you make in your superagent chat (or your terminal). It runs on your machine, opens in any browser and works as an installable app on a phone. Starting and steering work is your superagent's job: ask it in your chat, and the dashboard shows the result. The screenshots below use Crucible's own demo data.

## Now

![The Now page: counters for Needs you, Work in progress, Up next and Delivered, then the tickets that need you with the chat to answer in, what happened since you last looked, and the work in progress](images/dashboard-now.png)

**Now** is the home page. Four counters at the top jump to its sections. **Needs you** comes first and names the chat to answer in. **Since you last looked** lists what was delivered, what failed and what a superagent decided for you since this browser last looked. **Work in progress** has one row per running goal with its project, stage (for example **Orchestrator planning**, **Developer working**, **Check 2 of 3 running**), who works on it, how long it has been in that stage and its spend. **Up next** and **Delivered in the last 24 hours** follow. Filter by project, status or text, and resize the columns; the view keeps your choices across refreshes. The page updates by itself every few seconds, and the header's **as of** time says when it last read every ticket's status.

| Status | What it means |
| --- | --- |
| **Planning** | The Orchestrator is working on the request: reading the repository, asking questions or writing tickets. |
| **Running** | An AI agent (Orchestrator, Developer or Verifier) is working on it right now. |
| **In progress** | No agent is working right now: Crucible itself runs a check or a merge, or is starting the next step. |
| **Repairing** | The Verifier or a check sent the ticket back, and the Developer is fixing it. |
| **Waiting** / **Queued** | The ticket waits for another ticket, a free slot or a busy check, or a settled plan waits for another goal to land. |
| **Paused** | You or your superagent paused it. It stays under Work in progress and continues after a resume. |
| **Stuck** | It made no progress past its limit. The ticket says what it was doing. |
| **Provider limit** | The agent CLI reported a usage limit. The ticket resumes when the limit resets. |
| **No connection** | A worker cannot reach its model provider. The ticket tries again by itself every few minutes, for 2 to 3 hours, and goes on where it stopped. |
| **Needs you** | It cannot continue without your answer: a held ticket, a planning question or a plan that waits for your go. |
| **Draft** | An intake conversation that has not started work yet. |
| **Delivered** | Verified and merged into the target branch. **Delivered (not verified)** marks an old delivery without a recorded candidate. |
| **Not started** | The ticket has not run, because a ticket it depends on is not finished or has stopped. |
| **Blocked** / **Cancelled** | The ticket stopped. Its detail says why and lists **Run again** where that can help. |

**History** lists finished goals and tickets, and **Drafts** lists intake conversations you have not started yet.

## A ticket's story

![A ticket opened from History: its pipeline from planning through a failed check, a repair and delivery, with findings and check results beside it](images/dashboard-ticket.png)

Tap any row to open its detail. **Pipeline** tells the ticket's story round by round: planning, the ticket being filed, each Developer attempt, each Verifier review (tap **Verifier** to read the verdict), each check run, every repair and the final merge. **Event history** lists every recorded step with its time. **Evidence** shows the Verifier's acceptance notes, invariant reports and the tail of every failed check, so you can see exactly why work was sent back.

The **Context** column on the right collects what you need to judge the ticket: worker output, the ticket's **Spend** per repair round, open findings, check results with timings, applied decisions and the tickets it depends on. Where a ticket needs a decision from you, the ways out are listed at the top, such as **Override** for an applied decision or **Re-check** after you fixed a check's environment, with "Answer in your superagent chat." To answer, change a running goal, re-plan it, try it again or ask its Orchestrator something, tell your superagent.

## Needs you

![Needs you: a held ticket with a proposed rule, a recommended answer and other ways forward](images/dashboard-needs-you.png)

**Needs you** is the only place that waits for you. Each card says what is blocked, why, what the Orchestrator proposes and what each answer will do, the recommended one first, and names the superagent chat to answer in. Tell your superagent which one you choose, or your own words where the hold offers them. **Show the full rule** expands a proposed ruling with what it would now accept and refuse. Planning questions from the Orchestrator, permission requests from agents (approve or decline in the chat, or in the worker terminal) and re-checks after an environment fix also land here. **Applied decisions** on the right lists rulings Crucible already applied; ask the superagent to override one while it can still be changed.

When a superagent has claimed a hold, the card names it and when it claimed it. You can still answer the hold yourself (`crucible superagent answer` from your terminal), and your answer replaces the superagent's. A hold the superagent parked on purpose shows **Deferred: \<reason>**.

## Projects

![Projects: a project's open requests as small graphs of glowing tickets, with threads from what is done to what runs and what waits, and the finished requests as one line](images/dashboard-projects.png)

**Projects** draws a project as one graph you can move and zoom like a map. Each open request is a small graph of its own, read from left to right: the green tick holds its delivered tickets, the glowing dots are the tickets at work or waiting for you, and the grey circles come next. A thread from A to B means B waits for A. The ring round a dot grows longer and thicker as the ticket passes Developer, Verifier and Checks, and closes when it merges. The counts on top name each colour; tap one to light up its tickets. Planning, the final review and a question about the whole request have a dot of their own. Finished requests share one line at the bottom, so the graph stays small however long the project runs.

Drag to move, pinch or Ctrl+wheel to zoom, and use **Whole project** to go back to the overview. On a phone the overview has one or two columns and scrolls down. From afar you read the requests, and the small arrow says that a tap flies in to one: anywhere on it, until its tickets fill the screen. Tap a ticket for its card: the step it is in, its repairs, what it waits for and holds up, and how earlier attempts ended. A request of one ticket opens that card at once, and closing a card takes you back. **Open full ticket** opens the same page as from the list, with every round, what the Verifier rejected and why, and the event history. Tap a green tick or a line at the bottom for the tickets behind it. **Full screen** gives the graph the whole window.

The tabs above the graph switch between projects, and **Project details** opens the project's setup, readiness, spend and rules. What the project's setup still lacks is one line above the graph, such as **3 setup notes**, that opens the same page. For a project bound to GitHub or Azure DevOps, one more line lists the tracker's open work items that no request works on yet, in priority order. An Azure DevOps project is often shared, so its queue lists only the repository's scope (a parent work item, area path, tag or saved query that init infers and `crucible setup tracker scope` changes) plus the work items Crucible filed or bound, never the whole project; see [Azure DevOps queue scope](REFERENCE.md#azure-devops-queue-scope). A queued item shows the first line of its description. **Show archived** lists archived projects. To archive or remove a project, ask the superagent (`crucible project archive|remove`; removal shows a preview first). Project details ends with **Rules**: the project's invariants by area and how each is enforced, read-only like the rest. [Rules section](REFERENCE.md#rules-section)

## Superagent

For [scheduled reminders](SCHEDULING.md), check the last time the reminder fired, then find its `scheduled` event under **Events**. The handling result and any linked goal tell you what happened after that.

![The Superagent page: Who answers for you with each superagent's chat, permissions and last actions, then the listeners and the events they received](images/dashboard-superagent.png)

The **Superagent** page opens with **Who answers for you**: each superagent, whether its chat is connected, when it last reached Crucible, what it may do and its last actions. While none is connected, or none was seen in the last 24 hours, every page of the dashboard says so at the top.

Below it, **Listeners** adds each one's scope, events, `start` grants, deadlines, standing session and wake limits. **Events** shows what was sent to which superagent, who claimed it, and which deadlines were missed and escalated to you; handled events fold into one line. The page is read-only: to change permissions or owner authority, grant or re-approve `start`, change wake limits, pause or resume a listener, release a claim, reset the standing session or remove the identity, ask your superagent chat. The **Action log**, closed until you open it, links every superagent decision to its goal.

## On your phone

<img src="images/dashboard-phone.png" alt="The Now page on a phone, with the tab bar at the bottom" width="300">

[Set it up step by step](PHONE.md). On a phone the same pages sit behind a tab bar at the bottom. Open the dashboard at its HTTPS address over Tailscale, sign in once, and install it as an app (on iPhone and iPad: **Add to Home Screen**). Then tap the bell, open **Send notifications to your devices** and choose **Enable on this device** to get push notifications for holds, warnings, ended goals and superagent escalations, each switchable per device. A push names the goal and what it needs and opens that goal; **Hide goal names on the lock screen** keeps one device's text generic. [Owner notifications](REFERENCE.md#owner-notifications)

## Other things on the dashboard

- **Warnings** wait behind the bell in the header, with a count on it. They name problems the Factory found, such as a stopped worker, Temporal being down, a stale `start` grant or a superagent that cannot be reached, each with what to do. When work can't run or the page can't be trusted, the count turns red and the header says why in place of **Online**: **Worker down**, **Temporal down**, **Out of date** or **Offline**. **Hide** hides one in this browser; `crucible notify handled <event>` (or the superagent) closes it for everyone. A stopped worker, Temporal being down or a dashboard server that stops answering shows only once it has lasted a minute, since a start or restart clears those by itself; the connection state in the header covers those seconds. Coming back to the tab or the phone app after it was in the background reconnects quietly: the header says Connecting… while it refreshes, with no offline line for the time it was away.
- **What's new** appears after an update with the release notes and any action the release needs from you.
- **How to read this** explains every word and colour on the page.
- The footer shows the state directory, installed release and channel, and any available update.
