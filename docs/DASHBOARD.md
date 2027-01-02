# The dashboard

[Back to README](../README.md#the-dashboard) · [Dashboard reference](REFERENCE.md#dashboard)

The dashboard is where you watch Crucible. It is read-only: every decision that is yours you make in your superagent chat (or your terminal). It runs on your machine, opens in any browser and works as an installable app on a phone. Starting and steering work is your superagent's job: ask it in your chat, and the dashboard shows the result. The screenshots below use Crucible's own demo data.

## Now

![The Now page: counters for Needs you, Work in progress, Up next and Delivered, then the tickets that need you with the chat to answer in, what happened since you last looked, and the work in progress](images/dashboard-now.png)

**Now** is the home page. Four counters at the top jump to its sections. **Needs you** comes first, names the chat to answer in and gives one row to each thing that is wanted of you, the longest wait first; the menu and the **Needs you** page count the same. Before your first request it says how to ask for one. A long question starts at what it asks. **Since you last looked** lists how every request that ended came out (delivered, no change, cancelled or failed, where one that waits for you says **Needs you**), what you decided through the chat and what a superagent decided for you since this browser last looked. **Work in progress** has one row per running goal with its project, stage (for example **Orchestrator planning**, **Developer working**, **Check 2 of 3 running**), who works on it, how long it has been in that stage and its spend. **Up next** and **Delivered in the last 24 hours** follow. Filter by project, status or text; the filters pick the events under **Since you last looked** too. The threads on the counters and beside those events are decoration: they show activity, never which ticket depends on which.

Arrange the page as you like it. Drag a column heading to move the column and its edge to resize it; every table on the dashboard then has that order. A table that gets wider than the page scrolls inside its frame. **Layout** moves the sections and the columns with buttons, and **Reset layout** brings back the usual arrangement without touching your filters. This browser keeps your choices.

The page updates by itself every few seconds, and the header's **as of** time says when it last read every ticket's status.

When a ticket was started more than once, the **Evidence** tab of its page says, once the last run has ended, how often and how the last run ended; open that line to go to an earlier run.

Under Work in progress, a stage that is too long for the coloured status, or the stages of several tickets, stands under the title, one line for each ticket. A goal at work also names there each of its tickets that needs you.

| Status | What it means |
| --- | --- |
| **Planning** | The Orchestrator is working on the request: reading the repository, asking questions or writing tickets. |
| **Running** | An AI agent (Orchestrator, Developer or Verifier) is working on it right now. |
| **In progress** | No agent is working right now: Crucible itself runs a check or a merge, or is starting the next step. |
| **Repairing** | The Verifier or a check sent the ticket back, and the Developer is fixing it. |
| **Waiting** / **Queued** | The ticket waits for another ticket, a free slot or a busy check, or a settled plan waits for another goal to land. A queued ticket says how many run and starts by itself. |
| **Paused** | You or your superagent paused it. It stays under Work in progress and continues after a resume. While it says **Pausing** instead, an agent or a check can still be at work: **Who** names it, and the ticket says that it ends first. Once nothing of it runs, the next ticket can start. |
| **Stuck** | It made no progress past its limit. It stands under Needs you, and its row says what it was doing. |
| **Claude limit**, **Codex limit**, **Copilot limit** | The agent CLI reported a usage limit (**Provider limit** when the CLI is not known). The ticket resumes when the limit resets. |
| **Sign-in** | Claude, Codex or Copilot is signed out on the computer that runs Crucible. One item under Needs you names the command for all work that waits. After the sign-in it goes on by itself within about 5 minutes. |
| **No connection** | A worker cannot reach Claude, Codex or Copilot. The row names it and the time of the next try. The ticket tries again by itself every few minutes, for 2 to 3 hours, and goes on where it stopped. |
| **Needs you** | It cannot continue without your answer: a held ticket, a planning question or a plan that waits for your go. |
| **Draft** | An intake conversation that has not started work yet. |
| **Delivered** | Verified and on the target branch in the repository on this computer. The page says whether that commit is in `origin` yet and, for a branch other than the main one, that main is unchanged. When you asked for a pull request, the page and the row on **Now** say that it is not open yet, and then how it stands, with a link: open, open as a draft, merged or closed. If the main branch in `origin` has the work already and no pull request is found for it, the page says that ([Ask for a pull request](OPERATING.md#ask-for-a-pull-request)). **Delivered (not verified)** marks an old delivery without a recorded candidate. |
| **Not started** | The ticket has not run: a ticket it depends on is not finished or has stopped, or it only waits for a free place. |
| **Blocked** / **Cancelled** | The ticket stopped. Its detail says why and lists **Run again** where that can help. In **History** an older run that a later one delivered says **Run again, delivered** with a link to it. |

A request whose other tickets were delivered and passed the final review is finished, not stopped, also when you cancelled one: it reads such as **Finished: 2 delivered, 1 cancelled by you at 10:19**.

**History** lists finished goals and tickets by day, and **Drafts** lists intake conversations you have not started yet. Each has its own search and sorting.

## A ticket's story

![A ticket opened from History: its pipeline as one line of steps from planning through a failed check, a repair and delivery, with the context beside it](images/dashboard-ticket.png)

Tap any row to open its page. The menu stays where it is, and the link at the top, such as **‹ History**, takes you back to where you were. Under the title, on every tab, **Open ticket** opens the ticket in your tracker, on GitHub or Azure DevOps, and **Technical log (Temporal)** opens the raw run history. **Pipeline** tells the ticket's story round by round: planning (without the time it waited for your reply), the ticket being filed, each Developer attempt, each Verifier review (tap **Verifier** to read the verdict), each check run, every repair and the final merge. When the target branch changed in the same place while the ticket was being built, the delivered ticket says so, with the commit and the files. **Event history** lists the start and end of every recorded step with its time, oldest first like the pipeline. **Evidence** shows the Verifier's acceptance notes, invariant reports and the tail of every failed check, so you can see exactly why work was sent back. It also counts the commands that went against a working rule for agents; Crucible only writes them down, and there is nothing for you to do. **Usage** lists what every run used ([Usage](#usage)).

**Chosen for you**, above the pipeline, lists what the agents settled without asking you and you can notice from outside the code: a behaviour, saved data, a public interface or a new dependency. Each line says what was chosen and what the alternative was. **Hard to undo** marks a choice that saved data or other programs will depend on; those come first. Planning's choices appear as soon as the plan is settled, those of a Developer when the ticket is delivered. There is nothing to confirm: leave them, or tell your superagent "undo the second one", which starts a normal new request. When nothing was recorded for a delivered request or ticket, one line says so. That doesn't prove that there was no choice: a Developer that works in the cloud can't report any yet, and requests planned before version 1.8.0 recorded none.

**Context**, beside the pipeline or below it on a phone, collects what you need to judge the ticket. Open a line to read it: worker output, the ticket's **Spend** per repair round beside that of the whole goal (the figure on **Now**, which also counts planning, the other tickets and the final review), open findings, check results with timings, applied decisions and the tickets it depends on. Where a ticket needs a decision from you, the ways out are listed at the top, such as **Override** for an applied decision, **Re-check** after you fixed a check's environment, or **Go on** once a program, service or access that the work needs is there. When the target branch fails the same check or the cause lies outside the code, more repairs of the ticket aren't offered. Where what is wrong is a file of the repository on the target branch, the first way is **Let Crucible repair main first**: your superagent sends the repair as a request of its own and lets the ticket go on once it is delivered. The other way is **I repair it myself, then Re-check**, and it is the only one when the cause lies elsewhere, such as a settings file on the computer. A ticket that contradicts itself offers each side, and **Neither has to change** for a cause outside the ticket. The ways stand there with "Answer in your superagent chat." To answer, change a running goal, re-plan it, try it again or ask its Orchestrator something, tell your superagent.

## Needs you

![Needs you: a held ticket that waits for an answer to a proposed ruling, and the chat to answer in](images/dashboard-needs-you.png)

**Needs you** is the only place that waits for you. Each line says which ticket waits and what for. Tap it for the ticket's page, which says at the top what is blocked, why, what the Orchestrator proposes and, under **Suggested answers**, what each answer will do, the recommended one first, and names the superagent chat to answer in. Name the ticket in your answer when more than one waits, or the request when it has no ticket yet: the page shows a whole line to write, such as `AB#232: (a)`. A ticket that contradicts itself, such as an example that gives another number than its formula, offers each side as a choice; the other side is then changed to agree with it. It also says when your last answer left both in place. When the question names choices of its own, such as (a) or (b), answer with one of those or with one of the suggested answers below it. You can always just say what you want instead: your superagent matches your words to what can be done, passes them on as your answer, or asks back. A ticket waits as long as you like, and other work goes on. A ticket that a cost budget stopped shows how much is used of which limit and offers an answer with a new limit in it: what is used now, and room on top for each request that waits, by what requests in the project usually take, or 5 million tokens where nothing was built in the last 30 days; once you raised it, or a new day began, it says that only your **Re-check** is missing. Tell your superagent which one you choose, or your own words where the hold offers them. **Show the full ruling** expands a proposed ruling with what it would now accept and refuse. Planning questions from the Orchestrator, permission requests from agents (approve or decline in the chat, or in the worker terminal) and re-checks after an environment fix also land here. When planning failed because the planner's own answer was incomplete, the page says so: say "plan it again", or discard the request. What was wrong with its answer is folded below. **Applied decisions** below lists rulings Crucible already applied; ask the superagent to override one while it can still be changed.

When a superagent has claimed a hold, the ticket's page names it and when it claimed it. You can still answer the hold yourself (`crucible superagent answer` from your terminal), and your answer replaces the superagent's. A hold the superagent parked on purpose shows **Deferred: \<reason>**.

## Knowledge

![Knowledge graph showing the areas of a project as boxes, with its rules, decisions, components, checks and proofs as circles and a word on each line](images/dashboard-knowledge.png)

On **Projects**, choose **Knowledge** beside **Project details**. Crucible builds the [knowledge graph](REFERENCE.md#ontology-and-knowledge-graph) from files on the registered target branch at the commit shown. Reload to pick up a new commit. Select a circle to follow links, then expand the file path for source text or a result for delivery details. Search by ID, word or path.

Drag to move, and pinch, use the wheel with Ctrl or press **−** and **+** to zoom. **Fit** shows the whole project, and a tap on an area flies in. Each kind of item has its own mark: rules (invariants) are orange, decisions purple, components teal, checks green, Lean proofs blue with a ∀, journeys yellow and terms pink. Files, instructions and the project itself are grey. A white ring marks the item you selected. A green dot on a check or proof means that it passed last time. In **Structure**, **Impact** and **Health** you can drag a node onto another in its area, or press Shift and an arrow key, to swap them. The browser remembers each view. **Reset layout** clears that project’s positions. Each line names its relationship, such as `motivates` or `constrains`, where there is room. Select an item to see all its relationships. On a phone, the reader opens below the graph.

The selected item stays selected when you change the view:

- **Structure** groups items by area. A plain link shows when you point at one of its ends.
- **Decisions** puts the newest decision first, the ones it replaced below it, and the rules and components it led to beside it.
- **Assurance** groups rules and journeys by what is known about them: a check failed, the checks passed, a check is linked but has no result here, the rule only names its check, the rule leaves it to the reviewer, or nothing is linked. Nothing linked does not mean untested.
- **Impact** puts the selected item in the middle, what points to it on the left and what it points to on the right. Select a neighbor to follow the chain.
- **Health** shows the items with findings: **To fix**, **To review** or **Gap**.

Expand **Compare passages** to review suspected copies alongside the rule. In **Structure**, **Show files** adds the documents that all this is written in, as a box of their own below the areas.

On a ticket’s **Evidence** tab, open **Knowledge impact** when available. Plan uses team files and agreed document paths. Diff uses the recorded base and attributable delivery. Both indicates overlap. Missing inputs stay unavailable. Scope matches are predictions, separate from verification.

Use **Compare commits** to inspect one commit or compare two commits reachable from the registered branch. Leave **Show commit** empty for the target tip. Impact marks additions (+), removals (−), changes (Δ) and applicable base invariants (•). Comparisons omit current check results.

## Projects

![Projects: a project's open goals as small graphs of glowing tickets, with threads from what is done to what runs and what waits, and the finished goals as one line](images/dashboard-projects.png)

**Projects** draws a project as one graph you can move and zoom like a map. Each open goal (a request at work) is a small graph of its own, read from left to right: the green tick holds its delivered tickets, the glowing rings are the tickets at work or waiting for you, and the grey circles come next. A thread from A to B means B waits for A; the light that travels along it shows the direction, not progress. The outer ring round a ticket grows longer and thicker as the ticket passes Developer, Verifier and Checks, and closes when it merges. The counts on top name each colour; tap one to light up its tickets. Planning, the final review and a question about the whole goal have a dot of their own. Finished goals share one line at the bottom, so the graph stays small however long the project runs.

For a goal with several tickets, open the whole goal by its name in the graph and choose **Graph** under **Tickets in this goal**. It uses the same map as Projects and shows just that run. Tap a ticket to see its dependencies and earlier attempts. Choose **List** to return to the ticket list. The dashboard remembers the choice on this device.

Drag to move, pinch or Ctrl+wheel to zoom, and use **Whole project** to go back to the overview. An upright phone opens at reading size, one goal under the other, and scrolls down. **Fit** shows the whole project there and **Width** goes back to reading size. On its side a phone shows the desktop page. Turn it as you like: the project, the filter, an open ticket and your own zoom stay. From afar you read the goals, and the small arrow says that a tap flies in to one: anywhere on it, until its tickets fill the screen. Up close, tap a goal's name, the line with the arrow above its tickets, to open the whole goal. Tap a ticket for its card: the step it is in, its repairs, what it waits for and holds up, and how earlier attempts ended. A goal of one ticket opens that card at once, and closing a card takes you back. **Open full ticket** opens the same page as from the list, with every round, what the Verifier rejected and why, and the event history. Tap a green tick or a line at the bottom for the tickets behind it. **Full screen** gives the graph the whole window.

The tabs above the graph switch between projects, and **Project details** opens the project's setup, readiness, spend and invariants. What the project's setup still lacks is one line above the graph, such as **3 setup notes**, that opens the same page. For a project bound to GitHub or Azure DevOps, one more line lists the tracker's open work items that no goal works on yet, in priority order. An Azure DevOps project is often shared, so its queue lists only the repository's scope (a parent work item, area path, tag or saved query that init infers and `crucible setup tracker scope` changes) plus the work items Crucible filed or bound, never the whole project; see [Azure DevOps queue scope](REFERENCE.md#azure-devops-queue-scope). A queued item shows the first line of its description, and **In progress elsewhere** when somebody else already works on it. **Show archived** lists archived projects. To archive or remove a project, ask the superagent (`crucible project archive|remove`; removal shows a preview first). Project details ends with **Invariants**: they are listed by area, with a search and filters for what needs a look, and each opens with its text, the paths it covers and its checks. **Compare** sets them against the latest deliveries. [Invariants section](REFERENCE.md#invariants-section)

### Recommendations

![Recommendations: cards for features that the project does not use yet, each with what it gives, what it takes and the sentence for the superagent](images/dashboard-recommendations.png)

**Recommendations**, beside **Project details**, lists what Crucible can do that this project does not use yet, so you don't have to follow every release. Each card says what you get, what it takes and the sentence to send to your superagent, and links to the guide. Nothing on the page is required.

- **Worth a look** holds what something in the project speaks for, and says why. For example, a project with a pipeline file for GitHub Actions or Azure Pipelines gets **Hosted CI**.
- **Every kind of check** lists all of them, such as lint, coverage, mutation testing and property tests, with what each one does and whether this project uses it. A kind that has nothing to look at says what is missing, such as **No TypeScript or Python found** beside the type check.
- **Also possible** holds the rest. Only you can tell whether it is worth it.
- **For all your projects** holds what you set up once for everything, such as phone notifications.
- **You said no** names what you turned down. Tell your superagent "we don't want mutation testing here" to move a card there.
- **Also in use** names what else is set up already, and what it gives you.

Each time you open it, the page reads your settings, a few files in the repository and what your superagents have set up. No agent runs for it, so it costs no tokens. Crucible knows a tool such as a linter by the commands of your checks. It follows `npm run`, `pnpm`, `yarn` and `bun` into the scripts of `package.json`. When a check starts a shell script, a program or a build file such as a Makefile that names the tool, or one that can't be read, nobody can tell whether the tool runs. It then isn't offered, and the list of checks says **Can’t tell from the settings**. A tool that runs only in your hosted pipeline can still be listed. A new setting appears after your superagent saved it.

## Usage

![Usage: total tokens, estimated cost and deliveries, the use of each day by role, the split between roles, and the tokens read from the cache](images/dashboard-usage.png)

**Usage** shows where the tokens went, across all projects of this installation. On a phone it is in the header, and the project, the comparison and the refresh are under **Filters**. Held upright, the phone has one panel for consumption: tap **Total tokens** or **Est. cost** to choose what the chart shows, and drag across it to read a date and its values. **The same as a table** has them in rows. Deliveries, tokens per delivery and first-pass deliveries follow below it. Turning the phone keeps your filters, the tab and an open ticket.

| Tab | What it answers |
| --- | --- |
| **Overview** | Where did the tokens go, and how did that change? |
| **Tickets** | What did each goal and ticket use, with its shared work, repairs and time? |
| **Agents** | Which roles, models and runs did the work? |
| **Efficiency** | Which Developers, or Developer and Verifier pairs, deliver with fewer tokens and repairs? Did an update make tickets slower? |
| **Optimization** | Which tickets are worth a look, and why? |

Choose a project and a period at the top. Tap a role, project, model, activity or stream in a chart or table to see that work alone; tap it again, or its label at the top, to undo. Tap a day to look closer, or drag across the chart. A date you type applies on Enter or when you leave the field. With the keyboard, a mark of a chart shows its values when you tab to it, and the arrow keys walk through the days of an area chart. **Filters** has the rest, such as size and repair round. The address keeps your choices, so you can reload the page or save a view. The figures are read again about once a minute, and **as of** says when. They wait while you read a value with the keyboard. A ticket opens on its own **Usage** tab, which lists every run, check and wait in order. While the ticket runs, that tab is read again each minute too.

How to read the figures:

- **Tokens** count on the UTC day the agent got its message (what it uses after midnight still counts on that day, until its next message), as input, cache reads, cache writes and output together. **Est. cost** comes from list prices and is not your bill.
- **Cached tokens** shows over time what agents read from the provider's cache, what they wrote to it and what was new, with the share that came from the cache. A cache read costs a fraction of new input. **≈** marks a share that misses runs which are still going or did not report it.
- **≥** marks a total that misses something: an agent is still running, or a provider did not report its use. The saved CSV tables say it in columns of their own, such as **Tokens incomplete**. **Unknown** is never shown as zero.
- **Tokens / delivery** divides everything used in the period by the tickets delivered in it, so planning, the final review and failed work count. **Direct / delivery**, under Efficiency, is what the delivered tickets used themselves, also before the period.
- **Compare previous period** sets the figures against the same number of days before. A day that is still going is compared up to the same time of day.
- **First-pass delivery** needed no repair at all. **First verification** passed its first finished review, even if a check had failed before.
- **Agent time** adds up every run, so two agents side by side count twice. Models that worked in one run share its time by their tokens. **Elapsed** is the time on the clock. Tests, waiting for you and other waiting, such as for a usage limit, are separate.
- **Its commands** is the part of the agent time in which the agents' own commands ran, such as tests and measurements, in the background too. The rest is thinking. Copilot doesn't tell how long a command goes on in the background, so there only the time the agent waits for it counts. Its commands are unknown for hosted Developers, for runs that were cut off and for runs from before 1.5.5.
- **Size** (XS to XL) is what the Orchestrator estimated when it planned the ticket. Tickets from before this feature show **Unknown**.

**Versions**, under Efficiency, shows how long tickets took on each Crucible version, over all recorded deliveries whatever the period. **Working time** leaves out the time a ticket waited for you. **Acceptance** is how much text the tickets' acceptance criteria hold, so you see when tickets asked for more. **Like for like** compares only tickets of the same project, size, models and effort with those of an earlier version, and says how many there are on each side, the newest 100 of a kind at most. With fewer than 8 on a side it says **Too few to tell**. It calls a version slower or faster only from a quarter up and when chance hardly explains it. A canary counts with the version it leads to. A ticket that an update came in between is left out, and older runs get their version from the record of your updates. A version that is clearly slower also appears under **Optimization**. It tells you where to look and proves no cause, because your requests change too, and a computer that is busy with other work makes any version look slow.

**Optimization** compares a ticket with earlier deliveries of the same size in the same project, and only once there are enough of them. It also lists interrupted runs, retries, repeated repairs, stopped tickets and a high share of review. It gives you a reason to look, not a promise that the tokens could have been saved.

**Export** saves the table you see (on **Overview** the projects table) or all records as CSV, or the whole analysis as JSON for your superagent to look into. Everything comes from what Crucible already recorded on your machine: the report makes no model calls and sends nothing. Your providers do not tell Crucible how much of a subscription is left, so the page does not show it. How far back the page reads and when it flags a ticket are [settings](REFERENCE.md#usage-report).

## Superagent

For [scheduled reminders](SCHEDULING.md), check the last time the reminder fired, then find its `scheduled` event under **Events**. The handling result and any linked goal tell you what happened after that.

![The Superagent page: Who answers for you with each superagent's chat and permissions, the recent decisions, and the listeners and schedules beside them](images/dashboard-superagent.png)

The **Superagent** page opens with **Who answers for you**: each superagent, whether its chat is connected, when it last reached Crucible and what it may do. **Recent decisions** lists what each of them did last; tap one to read what was decided, about which work, by whom (**You** when the superagent only passed your answer on), why and how it ended. **Events** names the request and what is asked, or the warning. While none is connected, or none was seen in the last 24 hours, this page and the bell on every page say so, with the reason: its chat was closed and how to get it back, Crucible's messages do not reach the chat, or somebody paused it and which command resumes it.

Tap one of the **Schedules** to read the reminder's text and when it is sent, on your clock; a schedule sends that text to a superagent and never runs a script. **Technical details** has its cron line.

Tap one of the **Listeners** to read what it is, what it listens to, what it does for you and how it stands now. **Technical details** below has its events, `start` grants, deadlines, standing session and wake limits. **Events** shows what was sent to which superagent, who claimed it, and which deadlines were missed and escalated to you; handled events fold into one line. The page is read-only: to change permissions or owner authority, grant or re-approve `start`, change wake limits, pause or resume a listener, release a claim, reset the standing session or remove the identity, ask your superagent chat. The **Action log**, closed until you open it, links every superagent decision to its goal.

## On your phone

<img src="images/dashboard-phone.png" alt="The Now page on a phone, with the tab bar at the bottom" width="300">

[Set it up step by step](PHONE.md). Upright, a phone has the same pages behind a tab bar at the bottom. On its side it shows every page as a computer does, with the menu at the left, only smaller. Open the dashboard at its HTTPS address over Tailscale, sign in once, and install it as an app (on iPhone and iPad: **Add to Home Screen**). Then tap the bell, open **Send notifications to your devices** and choose **Enable on this device** to get push notifications for holds, warnings, ended goals and superagent escalations, each switchable per device. A push names the goal and what it needs and opens that goal; **Hide goal names on the lock screen** keeps one device's text generic. [Owner notifications](REFERENCE.md#owner-notifications)

## Other things on the dashboard

- **Warnings** wait behind the bell in the header, with a count on it. They name problems Crucible found, such as a stopped worker, Temporal being down, a GitHub or Azure sign-in without which delivered tickets stay open, a stale `start` grant or a superagent that cannot be reached, each with what to do. They also say when no superagent is connected or none was seen for a day. **Hide** hides one in this browser; `crucible notify handled <event>` (or the superagent) closes it for everyone. A stopped worker, Temporal being down or a dashboard server that stops answering shows only once it has lasted a minute, since a start or restart clears those by itself; meanwhile the header says **Checking…** or **Connecting…**. Coming back to the tab or the phone app after it was in the background shows the loading screen until the page is up to date, with no offline line for the time it was away.
- **What stops the work** turns the word at the top right into a red button on every page: **Work is stopped** while the worker or Temporal (the service that keeps the progress of all work) is down, **Page is out of date** or **Offline** when the page can't be trusted, and **Chat not reachable** while something waits for you and no superagent chat can be reached. One message without a receipt does not count: Crucible sends it again after a minute, and only when that fails too the button turns red. **Work is stopped** also stands there when everything that runs has waited for a minute or longer for Claude, Codex or Copilot, because it can't be reached or is signed out. The card then says which one, since when, when Crucible tries next and what to check if it lasts. While other work goes on, only the row says it. A usage limit never raises the card, because its end is known. A missing sign-in is one card and counts once, also when it keeps your superagent chat from answering. A phone shows it shorter, such as **Stopped** or **No chat**. Tap it to come to the first card under **Needs you**: it says what happened, that nothing is lost and what to do, which is often nothing. The card counts as one thing that needs you and goes away by itself. While the worker or Temporal is down, the rows under Work in progress and an open ticket show the last known step, with nobody working on it. For a stopped worker the card says whether Crucible restarts it, or why not and which command starts it.
- **Paused** in the header, with a calm card under **Needs you**, means that somebody paused all of Crucible with `crucible pause`. The card says who and since when, and it does not count. Nothing runs and nothing is lost; `crucible resume` goes on. A paused ticket says the same: who paused it and since when, that this is no fault, and how to go on. A request you send meanwhile is kept, shows **Waits for crucible resume** and starts by itself after it. If a worker runs all the same, the header says **Not stopped** (or **Pausing** while the pause still stops things), and the card says that work can go on and what to run. A pause also stops the dashboard's own server, so an open page keeps showing what it last knew and says since when it has heard nothing. A planning answer you give meanwhile is kept like a request; an answer to a ticket or a final review is refused, so give it again after the resume.
- **What's new** appears after an update with the release notes and any action the release needs from you.
- **How to read this** explains every word and colour on the page.
- The footer shows the state directory, installed release and channel, and any available update.
