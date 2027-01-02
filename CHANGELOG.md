# Changelog

## 1.8.5

## 1.8.4

### What changed

- **In short:** Setting a project up and joining a colleague's work from the chat alone. Nobody has to type the registration in a terminal any more. Agents also wait less for Crucible, and it uses less of your processor.
- **You set a project up, or join a colleague's, from the chat alone,** whatever you answered about owner rights. Before, a chat that used its superagent name was refused at registration and sent you to a terminal. Checks, tickets, a first spending limit, updates and `doctor` work the same way. The chat gains no right over the project by it. A chat that you limited to one project sets up only that one.
- Joining a repository that already has a `crucible.json` now says that the project was registered on this computer and that nothing was changed, instead of "Already initialized".
- Your own no to owner rights, to registering a project or to connecting a chat stays on your computer. It no longer lands in the `crucible.json` that your team shares.
- A command that needs `--as` now names the exact command to run.
- A connected chat that asks `crucible setup` for owner rights is refused, and your own next setup no longer grants that request. A setup of 1.8.3 or earlier that stopped before it gave your chat owner rights asks you again.
- **Crucible recommends a property test when a new invariant needs one.** When your superagent proposes or records an invariant, or a delivery follows one that you wrote by hand, it judges whether random inputs could find a break that examples miss. Only then does it recommend a property test, with such an input. No work waits for your answer, and after a no it is not offered again for that invariant.
- When a Verifier reports the same invariant twice, the worse report counts. Before, a later "held" could hide a "violated".
- A list indented under an invariant in `ARCHITECTURE.md`, such as numbered steps, now stays part of it. Before, a step could take the place of the next invariant.
- Text such as `<!-- keep -->` in an acceptance line no longer disappears from the cases that agents get.
- **Agents wait less for Crucible.** The check before each tool call takes less than half the time it took, on Windows and on Linux. Before a command that uses Git, Windows gains a third.
- **Running agents use less of your processor.** Crucible looks at a quiet agent once a second instead of up to eight times, unless the agent writes something. On a Windows machine with four cores, four quiet agents kept 1.7 cores busy, and now less than half a core.
- **An open dashboard fetches only what changed.** With 1,000 finished requests it loaded 1.9 MB every two seconds, and now less than 1 kB while nothing changes. Its server does half the work in the background.
- A delivery starts Git about a quarter less often.

### What to do after updating

- Nothing. If you typed setup commands in a terminal because your chat was refused, ask the chat to do it from now on.

## 1.8.3

### What changed

- **In short:** Deliveries, setup and project removal stay correct when two things happen at the same moment or a step fails halfway. Failures say why, and the dashboard shows the pull request you asked for.
- **When something fails, Crucible says why.** `crucible update` and `setup` now print what `npm`, Git or Docker said when a step stops, and not only advice such as "check registry access". Credentials in that text stay hidden. The same goes for about fifty other messages that hid their cause, among them a broken settings file (now with its line), start at boot, the tray icon, an unreadable ticket, a hosted build on GitHub or Azure DevOps whose job list is missing, doctor's consistency checks and the Invariants section. An update runs with the installed release's code, so the new messages show from the first update after this one.
- **The dashboard shows the pull request you asked for.** When your request says to open a pull request after the delivery, the ticket and **Now** say that it is still to come, and then link it and show whether it is open, a draft, merged or closed, on GitHub and on Azure DevOps. `crucible pull-request` records one that Crucible does not find by itself.
- **A delivery no longer disappears when you abort a rebase.** While a rebase of the target branch is under way in any worktree, Crucible waits, names the folder and delivers once you choose Re-check (#1436).
- **A delivery changes your folder completely or not at all.** When Git can't delete or change a file there, Crucible puts the other files back, keeps what you saved meanwhile and says which file is the problem. Before, a deleted file could stay, or half of the change (#1439).
- **Two setup commands at the same moment both keep their change,** and so does a manual edit of `crucible.json` that you save while one runs (#1450).
- **A cancelled ticket is no longer built by another ticket of the same request.** The other tickets are told what you cancelled. Those that already run hear it at their next review or repair, and a criterion that names the cancelled work counts without it.
- A token at the start of a line (npm, AWS, Azure DevOps and others) is now hidden in the dashboard's data and in saved check reports too, not only in plain logs. A name of 42 letters at the start of a line no longer makes that data unreadable.
- **The dashboard uses one word for one thing.** A goal header counts its tickets with the words of its graph, such as "Needs you", a ticket that never started says "Not started", a ticket whose pause still takes hold says "Pausing", and repairs are named by their cause, such as "2 after a Verifier rejection".
- **An agent that finished but hangs while closing no longer looks busy until its time limit.** Crucible takes its written result after 15 seconds and stops the leftover process. Node can hang this way on Windows.
- **A GitHub run that waits for your own runner says when none is online,** and names the labels it waits for, as on Azure DevOps. It needs a token that may read the repository's runners.
- `crucible cancel` takes `--reason <text>`, and the page of the cancelled work shows it.
- When you say "later" to a question that was already passed on to you, your superagent with owner authority can now set it aside, and the escalation closes with it.
- The warning that a model has no price no longer escalates to you as if it waited for an answer.
- When the command that starts a plan is stopped before it finishes, the page now says that Crucible starts the plan by itself after 5 minutes.
- When the planner leaves out a required field, Crucible now shows it the whole form it has to return.
- A delivered ticket whose acceptance boxes stayed open now says why on its dashboard page, under **Acceptance boxes**, in the words of its comment. When GitHub or Azure DevOps refuses the tick, the comment and the page give that reason too.
- A "delivered" message to the chat speaks of a waiting ticket only when a ticket of the project really waits.
- When a run fails, its page and your superagent now say why.
- When you remove `costBudgets` instead of raising a limit, the budget stop ends with it.
- A request stopped by the budget of one role, or by a budget of an earlier day, is no longer overtaken by other requests when its next ticket can start.
- A ticket whose hosted build was cancelled and waits for you no longer takes a place, so the next ticket starts.
- After **Not now** on a plan that had been passed on to you, the chat no longer says that the question is still open.
- Your superagent no longer takes `az account show` as proof that you are not signed in to Azure DevOps.
- **Money shows two decimals,** and "<$0.01" for less than a cent. A total that is only partly known reads "≥ $1.50".
- **Pages that contradicted each other now agree.** Filters keep the rows they name, the numbers on the project page count the same seven calendar days, filtered counts say out of how many, and "No worker output recorded" no longer stands above a working agent.
- **Many small faults are fixed,** among them the graph key and the header that a graph covered, ticket names on usage runs, dates and times on Usage, and a few layouts on narrow screens.
- Crucible now treats Temporal's "something went wrong, please retry", which it answers while its database is away, as a short outage: it starts its stopped local Temporal services again, and no longer records a planning reply as lost because of it.
- **A request whose planning never started no longer advises a command that refuses.** The dashboard says that it settles by itself after about five minutes, and then asks you to reply again or discard it.
- **A delivery spread over two branches no longer counts as confirmed.** The dashboard says "Delivered" only when one branch holds all of its commits.
- **Two identical requests sent at the same moment no longer both start.** The second one is refused like any other repeat.
- **A failed message to a Claude chat no longer makes the chat count as lost.** Only an answer that the session does not exist does.
- **After a delivery, the superagent's brief also holds what you wrote after your first message,** such as a pull request you asked for later.
- **Retries of a tracker update keep their waiting time after a restart,** and a ticket that fails later gets its own waiting time.
- **The Invariants page no longer shows an old pass for a check whose command you changed.** The check has no result until it runs again.
- Starting a drafted plan by hand is no longer refused with "The running factory uses a different native launch environment" only because the worker has the dashboard's settings `CRUCIBLE_DASHBOARD_STATE` and `HERDR_TEMPORAL_UI` and your shell does not.
- When Crucible cannot assign a ticket to you, the goal's **Ticket filed** step on the dashboard says which one and why. This includes a GitHub issue that someone else was assigned to in the same moment Crucible filed it.
- **A project that is being removed takes no new work.** A request that arrived during the removal could be deleted without a backup (#1441).
- **Cleanup keeps a Git repository inside a dependency or cache folder** such as `.tools` when it has commits that no branch of its remotes is known to have. Plain clones still go (#1434).
- **A coverage baseline that Git can't read now fails the check.** Before, it counted as missing and any coverage passed (#1428).
- **The coverage baseline that Crucible suggests works as it is,** also for reports without branches, such as Go profiles (#1430).
- **A coverage of exactly the minimum passes.** 69 of 100 lines no longer counted as less than 69% (#1429).
- **Two goals paused, or two projects archived, at the same moment are both recorded.**
- **A project removal that stopped while it deleted a worktree finishes when you run it again.** Before, it refused because Git still listed the deleted folder.
- A Council guest that cannot reach its service now says so and names the connection and the proxy settings as the thing to check.
- When a delivered ticket could not be closed on GitHub or Azure DevOps, the worker log now says why.
- The README no longer describes the big test runs. Their reports stay in `docs/test-runs/` and are linked from the list of all documents.

### What to do after updating

- Nothing. Reload a dashboard page that was open during the update.
- Only if your GitHub checks run on your own runners: let Crucible's GitHub token read the repository's runners, so that it can tell you when none is online.

## 1.8.2

### What changed

- **In short:** The dashboard's menu is easier to read, a goal opens from its name on Projects, and a request says when no choices were recorded.
- **The menu icons have clearly different colours.** Now is orange, Needs you yellow, Projects violet, History blue, Drafts green and Usage pink. The icon of the open page keeps its own colour; before, it turned orange and looked like its neighbours. On a phone the open page now stands in a quiet grey box instead of under a short orange bar.
- **Projects opens a whole goal from its name.** In the graph, tap or click the name above a goal's tickets to open the goal's page; a small arrow beside it shows that it opens. Seen from afar, a tap still flies in to the goal first, and a goal of one ticket still opens its card.
- When no choices were recorded for a delivered request, its page now says so, instead of showing nothing where **Chosen for you** would stand.

### What to do after updating

- Nothing. Reload a dashboard page that was open during the update.

## 1.8.1

### What changed

- **In short:** Agents can no longer act as you or get around the block on publishing, and tickets hide the credentials that an agent quoted.
- A Developer, Verifier or Orchestrator can no longer run `crucible` commands that act as you, such as giving a superagent owner authority or answering a question. Commands that only read still work.
- The block on pushing and publishing now also holds when the command stands behind another word, in brackets or inside `bash -c`. It covers moving a shared branch, changes through `gh` and `az`, and publishing packages too. It prevents accidents and is no sandbox.
- Titles, texts and comments that Crucible writes on GitHub and Azure DevOps tickets now hide the tokens, keys and passwords in addresses that Crucible recognises.

### What to do after updating

- Nothing. Tickets that were written before the update stay as they are.

## 1.8.0

### What changed

- **In short:** Every delivery now tells you what the agents chose without asking you, and what is hard to undo later. More places hide passwords, tokens and keys.
- **Chosen for you**: every delivery now names what the agents settled without asking you and you can notice, each with its alternative. What is **Hard to undo** later, such as a file format for saved data, comes first. The list is on the request's page, in the delivery message of your superagent and in the closing comment on the ticket, on GitHub and Azure DevOps. Nothing waits for you: leave it, or tell your superagent which one to undo.
- The saved output of a check no longer holds passwords, tokens and keys once the check has ended or was stopped, so an agent that opens the log file doesn't see them either. Logs from before this version stay as they are.
- `crucible setup`, `update`, `doctor`, `pause`, `resume` and `uninstall` now hide credentials in what they print, as the other commands do.
- **Recommendations** now says why a type check has nothing to look at, **No TypeScript or Python found**, instead of "Doesn't apply here". A project with TypeScript files but no `tsconfig.json` is now offered a type check.

### What to do after updating

- Nothing. Requests that were planned before the update show no list, or only what their Developers chose.

## 1.7.5

### What changed

- **In short:** Passwords, tokens and keys are now hidden in the output of failed checks, and every finding of a review now counts.
- Passwords, tokens and keys are now hidden in the output of a failed check before the Developer that repairs it gets it, in what `gh` or `az` printed when a ticket could not be filed or changed, and in the errors of most `crucible` commands. Setup, update and doctor print theirs as before. The password in an address such as `postgres://app:password@host` is hidden there and in the dashboard too. The log file of a check on your computer still holds its full output, and an agent that opens that file sees it.
- A review with several long findings now records each of them. Before, only the first counted, so Crucible could ask you about lost evidence while a finding that a repair can solve was still open.
- When Crucible itself found a violated invariant beside the Verifier's findings, the notes of those findings went to the wrong one, and a problem that came back was not recognised.
- When the Orchestrator decides against making a ticket smaller, that no longer counts as a rule of yours, so problems that keep coming back are still counted.
- A word that the ticket doesn't define is recognised again after you withdraw a rule about it, or when another finding has the same label.

### What to do after updating

- Nothing.

## 1.7.4

### What changed

- **In short:** A rejected review can no longer turn into a pass when Crucible can't read one of its findings. Recommendations no longer suggests checks you already run, and you can install Crucible with one prompt.
- When a review rejected a ticket for a changed lessons file that is allowed, and also gave a finding that Crucible could not read, Crucible dropped that finding and passed the ticket. The rejection now stays.
- **Recommendations** and `crucible setup status` no longer offer lint, a type check, end-to-end tests, a scan or evals that a check already runs inside a script, such as `npm run check`. When a Makefile, a shell script or a program names the tool and nobody can tell whether it runs, they offer nothing, and the list of checks says **Can’t tell from the settings**.
- Install Crucible with one prompt: the README now gives you a sentence to paste into Claude Code, Codex or Copilot. Your agent then checks your computer, asks you the few questions that matter and installs Crucible, following [these instructions](https://github.com/VAR00000/crucible/blob/main/docs/INSTALL-WITH-AGENT.md). Setup in a terminal works as before.
- The mutation testing recipe for TypeScript says which StrykerJS version TypeScript 7 needs, and what to do when the first run fails because StrykerJS adds a comment to the files in its copy.

### What to do after updating

- Nothing.

## 1.7.3

### What changed

- **In short:** Each project has a **Recommendations** page that lists the Crucible features it does not use yet, so you don't have to follow every release. Mutation testing is easier to set up.
- Open **Recommendations** beside **Project details** on the Projects page. Each card says what the feature gives, what it takes and the sentence to send to your superagent. What fits the project comes first, with the reason. **Every kind of check** shows all checks side by side, with what each one does. Features for the whole installation, such as phone notifications, scheduled work and automatic waking, are there too. [How to read it](docs/DASHBOARD.md#recommendations)
- You can turn a feature down: tell your superagent, and it moves to **You said no**. `crucible setup decline` now also takes a feature, such as `mutation`.
- `crucible setup status` names the unused features too, so your superagent can answer "What are we not using?"
- Mutation testing is easier to set up. It plants small bugs and checks that your tests notice. Ask your superagent for it, for example for your billing code: the Developer now has ready scripts for JavaScript, TypeScript, C#, Python and Rust, tried on Windows and Linux, and only bugs in the lines a ticket changed count, so old code never blocks a ticket.
- When two repairs of a ticket did not solve it, the Developer now first names what both took for granted and builds the next one on something else.
- The guides now distinguish the **knowledge graph** of project decisions, rules and checks from **Codebase Memory**, the optional index of symbols and calls.

### What to do after updating

- Nothing.

## 1.7.2

### What changed

- **In short:** Your team can see on its own board which tickets Crucible has started and which ones are blocked.
- When an agent begins to work on a ticket, its Azure DevOps work item moves to the first In Progress state of your process, such as Active, Doing or Committed. A GitHub issue gets the label `in progress`.
- When a ticket waits for an answer or stops as blocked, the work item gets the tag `Blocked`, and the issue gets the label `blocked`. The comment with the reason comes as before.
- These marks go away by themselves when you answer, cancel, or the work is delivered. Whatever a person set or moved stays as it is. [How it looks on each tracker](docs/REFERENCE.md#started-and-blocked-on-the-board)

### What to do after updating

- On GitHub, make sure your account may change labels in the repository (triage access, or write access the first time). If it may not, the work goes on, and `crucible status` says why the ticket does not show it.

## 1.7.1

### What changed

- **In short:** The knowledge graph is tidier, and you can see at a glance which of your checks are property tests and Lean proofs.
- On the **knowledge graph**, every name now stays inside the box of its area, on a phone and on a PC. Long names keep a smaller size from afar instead of crossing the border.
- The item you select on the graph now gets a white ring and keeps the color of its kind. Before, it turned orange like an invariant.
- With a phone on its side, the graph uses the whole width, so its names are larger, and the headings of areas are no longer cut off.
- The checks of a project show their kind as a colored label with an icon, so property tests and Lean proofs stand out. A property test has its own mark on the knowledge graph too.
- The box about property tests on a project's **Health** tab says in plain words which invariant each one tests and whether it failed in the last 30 days.
- The README and the dashboard guide now show the knowledge graph.

### What to do after updating

- Nothing.

## 1.7.0

### What changed

- **In short:** Explore the knowledge graph to see how areas, decisions, rules, checks and proofs connect. Rules can also be tested on hundreds of random inputs instead of a few chosen ones.
- **Knowledge graph:** open **Knowledge** from Projects to see a project's areas, decisions, rules, checks, Lean proofs and user journeys as one graph. Every line says what it means, such as `motivates` or `tests`. Drag, pinch and zoom from the whole project down to one item, and tap an item to read it. Five views answer different questions: how the project is built, why, how sure you can be, what a change touches, and what needs attention. [How to read it](docs/DASHBOARD.md#knowledge)
- A ticket's **Evidence** tab links to the knowledge that its plan and its delivery touch, and you can compare two commits.
- `crucible architecture knowledge` finds broken links, rules that are copied into other documents and rules without a check. `crucible architecture template` prints a short template for areas, decisions and journeys.
- New projects keep their rules in `docs/invariants/` and link to them from the architecture overview. Existing projects stay as they are.
- Rules about amounts, permissions, states or the order of events can get a **property test**: it tries hundreds of random inputs instead of a few chosen ones. The plan asks for one where examples would not be enough, the Developer writes it with the usual tool for the language, and the Verifier judges whether it says what the rule means. The same commit always gets the same inputs, and every failing input stays as an ordinary test.
- A property test is a check of its own, never hidden in the ordinary tests. A new check kind, `"kind": "property"` (`crucible setup checks add <name> --property -- <command>`), gives it its own result on the ticket, in the project's checks and beside its invariant. It already runs on the ticket that adds it. Setup suggests property tests for your stack, and a Lean 4 proof now also has its own label. [The guide](docs/PROPERTY-TESTS.md)
- The comparison between your code and a Lean 4 model can use random inputs too. A failure prints its seed, and `CRUCIBLE_COMPARISON_SEED` repeats it. A comparison that takes only `compare` works as before. [An example with refunds](docs/examples/lean/README.md#compare-with-random-inputs)

### What to do after updating

- Nothing. Open **Knowledge** beside **Project details** on the Projects page. To start with property tests, follow [the guide](docs/PROPERTY-TESTS.md).

## 1.6.1

### What changed

- **In short:** You can prove critical rules of a project with Lean 4, such as "a payment is released once". Crucible then refuses every later change that breaks one of them. It is off until a project asks for it. [The guide](docs/LEAN.md) explains when a proof is worth it, what happens on a ticket and what a proof cannot show.
- A check with `"kind": "lean"` in `crucible.json` protects the proof, the comparison with your real code and the Lean version. A ticket cannot change them. The check runs on every candidate and again just before delivery.
- The proof has to be finished and may use only Lean's three standard axioms. The comparison has to run to its end, compare at least one case and find no difference.
- When Lean is missing on the machine or has another version, the ticket asks for setup and a re-check instead of a repair.
- Planning lists the proven rules of a project. The Orchestrator, Developer and Verifier get instructions about Lean only when the project has a proof or the request asks for one. Every other project's work stays as it was.

### What to do after updating

- Nothing. To use a proof, install the pinned Lean version on the machine that runs your checks and follow [the guide](docs/LEAN.md).

## 1.6.0

### What changed

- **In short:** Everything Crucible asks you is now one record that the dashboard, your superagent, the commands and the tracker comment all read, so they offer the same answers. The Verifier checks each invariant where a change touches it, and rejects a second way beside the one an invariant describes.

**Questions**

- A question of a ticket or a request offers the same answers wherever you read it. Questions that an earlier version asked stay open and can be answered after the update.
- What a request asks while it is planned (a question, a failed turn, a settled plan, a start that came to nothing) is such a record too, and so are a used budget, an agent's request, stopped work, a pause and a wait for something outside Crucible. The brief of a superagent names the reason in `waitsFor`, so it no longer has to guess it from a sentence.
- An offered answer that narrows or splits a ticket, or revokes a decision, is now offered and taken exactly where it is allowed. It was shown to a superagent that may not give it, and refused even under owner authority.
- `crucible superagent answer` without `--as` takes the owner's own answer on a ticket that is already done or replaced. It was refused before, and a superagent without owner authority was offered it although it may not give it.
- After a delivery start that failed without a recorded reason, the superagent is no longer offered an answer that Crucible then refuses.

**Invariants**

- The Verifier rejects a change that adds a second way beside the one an invariant describes, such as a second copy of the data, also when the invariant's text doesn't forbid it in so many words. When the request itself asks for that, the Developer reports the conflict instead of building it.
- The Verifier sees which changed files each invariant is about, so it checks an invariant where it matters. The final review of a goal gets only the invariants that concern what the goal changed.
- The final review of a goal can no longer pass while it reports an invariant as violated.
- When the Verifier calls an invariant kept but notes a doubt about it, Crucible asks it once more to decide. Before, such a doubt ended as a note.
- Agents no longer read an invariant a second time in a long `ARCHITECTURE.md`: they get the invariants themselves and the lines of the other sections.
- An invariant whose text changed while a ticket runs is given to the Developer again at the hand-over. Before, one with the same number counted as already given.
- `crucible architecture copies` finds invariants whose text is repeated in `AGENTS.md`, `REVIEW.md` or a second invariant, so that each one stands in one place.
- The guide on invariants and the superagent now also ask what an invariant forbids, not only how things work.

**Dashboard**

- The list under a question says what it is: **Suggested answers, or just say what you want**.
- The dashboard no longer says that a proof is missing for some decisions that wait for something else.
- Beside **Since you last looked**, the threads meet the dot of every event. With three events they passed the middle one, and with five or more the second one, which looked disconnected.

### What to do after updating

- Reload an open dashboard.

## 1.5.8

### What changed

- **In short:** Setup works again on a computer without Herdr. Plans now take your invariants into account, and Crucible no longer asks again about a change you have already allowed. When planning fails, you see why.

**Setup and commands**

- `npx "github:VAR00000/crucible#<tag>" setup` works again on a computer without Herdr Core, or with a local Temporal address where nothing answers yet. Since 1.5.0 it stopped with "upstream.json was not found" before it could offer to install them.
- `crucible doctor` no longer crashes with "Channel has been shut down" when the Temporal server is stopped while requests are open. It names the command that starts the containers that setup created, and so does `crucible resume`.
- `crucible status` during a pause says to run `crucible resume`. It advised starting a worker, which a pause refuses.
- `crucible update` names the running goals by a short title instead of their whole request.

**Planning**

- The planner gets the project's recorded invariants together with the request; before, it was only told to read them. A plan could assume "rounded down" where an invariant says "rounded half up", and only the Verifier noticed.
- "Planning failed" says what stopped the planning turn, for example that Claude, Codex or Copilot could not be reached. It gave no reason before.
- Planning with Copilot ends with that message when Copilot CLI opens without a connection. It stayed in planning forever.
- A plan for a throwaway prototype can no longer put its code in a folder of the repository, such as `prototype/`, which Crucible never delivers. The Developer was sent back again and again.

**Questions and repairs**

- Your "Change the recorded invariant <number or ID>: …" also counts in the middle of an answer, when it starts a sentence. Crucible passed the work and still asked the same question after every round.
- When a Developer reports that its ticket contradicts an invariant, the question reaches you at once. Crucible refused the report when it named the invariant's ID, number or file beside the quoted words, and you were asked only after three repairs.
- When a ticket contradicts Crucible's rule for prototypes, you are asked too, with an answer that works for a prototype. The Developer's report of it was refused before.
- A Developer who brings a ticket up to date with the target branch can now take a file from that branch. Crucible refused it, although the same Developer may merge the branch, and the ticket got stuck when two requests changed the same file.

**Dashboard**

- On a ticket's page, **Event history** now runs oldest first, like **Pipeline**, so both tabs read in the same direction.
- A ticket's page has **Open ticket** beside **Technical log (Temporal)** on every tab, on GitHub and Azure DevOps. On a phone, the commit under **Evidence** now stands level with the link beside it.
- On the project page, **Invariants** names work without a tracker item by its title. It said "Check passed on outcome".

### What to do after updating

- Reload an open dashboard.

## 1.5.7

### What changed

- **In short:** `crucible update` now also keeps Temporal, Codebase Memory and Herdr current. A project can have many invariants without crowding the Developer's instructions, and the dashboard lists them all and says what stands behind each. Many texts on the dashboard are shorter and plainer.

**Updates**

- `crucible update` brings an older Temporal, Codebase Memory and Herdr up to the versions the release was tested with, and never moves a newer one back. Crucible pauses briefly when Temporal or Herdr has to restart, and your goals continue. Temporal's data is copied first, and the previous version comes back if the new one does not start. It updates the Temporal containers that setup created; a Temporal CLI or a server of your own stays as it is. This was tried on a real Linux installation, but not yet with Docker Desktop on Windows.
- A new installation without Docker now gets Temporal CLI 1.11 (Server 1.33).
- Matt Pocock's skills are updated to their newest version.

**Invariants**

- Many invariants no longer crowd the Developer's instructions. It starts with the full text of the invariants for the whole project and one title line for each of the others. When it hands in its work, Crucible compares the changed files with the scopes and gives it the texts it has not had, in the same session and before the review. This does not count as a repair. It works the same with Claude Code, Codex and Copilot; a hosted Developer gets the list in its brief.
- Invariants are never cut short any more. Before, Crucible shortened long ones, and all of them when there were many, down to their titles.
- The project page lists the invariants by area, with every linked check and test tag and its latest result. Search them, or filter for a failed check, a missing result, a scope typo or invariants that sent work back often. An invariant whose `check:` line names one that Crucible can't link shows **Names a test or check**, and one with neither shows **Verifier only**. **Compare** holds the comparison with the latest deliveries.
- A named invariant with a scope shows its real title where a ticket lists what is out of scope, instead of only its ID or a long number.
- The new guide [How to write an invariant](docs/WRITING-INVARIANTS.md) shows how to find the promises worth writing down, word them, choose their scope and back them with a test. Your superagent follows it when it proposes or reviews one.

**Dashboard**

- The status of a goal on Now is short again. With several tickets at work, the coloured pill held the full stage of each and grew to a block of text on a phone. It now says only the status, and each ticket's stage has a line of its own under the title. A goal at work also names which of its tickets needs you.
- Earlier runs of a ticket are one line. Its page says how many times the ticket was started before and how the last run ended, and opens to the newest five.
- **Since you last looked** starts anew when the phone had closed the page in the background; before, it went on from the older visit.
- On a phone, the tabs of a ticket that waits for you show their own content first; the question stood above every tab, so nothing seemed to happen. A ticket's page no longer ends in an empty screen.
- The Superagent page says in plain words what a listener and a schedule are. A schedule opens to its whole text, and its time stands in words, on your clock.
- **Drafts** no longer takes over the search and the sorting of **History**, which could hide every draft. With a filter on, an empty section of **Now** says that nothing matches, not that nothing needs you.
- A ticket that waits for something outside Crucible is **Waiting** on the project graph too, as in the lists. The title and × of the graph's list of delivered goals stay in reach while it scrolls.
- The Evidence of a blocked ticket says what to do **Before it runs again**; its "Next" read like one more choice. A short suggestion stands once on its question, not twice.
- On a phone held sideways, the tables on **Now** leave out the columns that had room for one letter, so names and status can be read.
- The help says what amber and red mean, gives the steps in their order, and has a title and a Close button.
- Usage writes a rise above 999% as such, says that the chart's top line is the total, and leaves out a time that nobody recorded.
- The public demo moves on while you are away and contradicts itself less.

**Exploring your app**

- When your superagent explores your app, it now also finds what a user would stumble over: text that is unclear, too long, doubled or out of date, pages that contradict each other, and what does not fit a phone. It opens old entries as well as new ones and comes back later to compare.
- The guide on checks and invariants now explains journeys too, and when to use which.

### What to do after updating

- **Run `crucible update` a second time.** The first run still uses the updater of your old version, which does not know Temporal, Codebase Memory and Herdr. The second run brings those that Crucible manages up to date.
- Reload an open dashboard.

## 1.5.6

### What changed

- **In short:** The dashboard now looks and behaves the same on every screen. Codex and Copilot can now join a discussion in your Claude Code chat, as an experiment that is off by default. Crucible asks less often for something you already allowed, and the dashboard has a public demo.

**Dashboard**

- A phone on its side now shows the desktop layout on every page of the dashboard. Before, it had a different layout on Usage, on Projects and on the other pages.
- The dashboard shows one loading screen on every load, with the glowing crucible and the word Loading from the first moment. This also covers a reload, another page and the return to the tab.
- The menu shows the count of **Needs you** on every page, also on Now, and **What's new** stays in the header while you read it.
- The tickets of a goal are drawn as the same graph as on Projects. The graph of a finished goal shows its tickets and what waited for what.
- On a low screen the graph of a small project is shown in full with readable names, and the page scrolls over it.
- Turning a phone keeps what you were reading in view, and turning it back returns to the same place. An update no longer moves the page while you read the graph of a goal.
- After a lost connection Usage reads its figures again by itself, and a link to another page keeps the page you have until the dashboard is back.
- Charts on Usage no longer get oversized lettering in a window between a phone's and a desktop's width.

**Public demo**

- The dashboard has a [public demo](https://var00000.github.io/crucible/) with example data. It is updated with each stable release.

**Council (experimental)**

- A Council lets Codex and Copilot join a discussion in your Claude Code superagent chat. It is off by default. Turn it on with `crucible superagent council on`, or ask a superagent with owner authority for all projects. Start the chat with `claude --verbose`, say who to invite and choose how to discuss.
- In a terminal or Herdr, a Council draws one labelled card per speaker and hides its commands. This needs Claude Code 2.1.287 or later. The Superagent guide lists the limits. A Council on Windows and one with a signed-in Copilot have not been tried yet.

**Your answers and permissions**

- When you allow a change of behaviour, the Developer now also updates the other tests that expect the old behaviour, instead of stopping to ask you about each one. A test you told it to leave alone stays as it is, and the Verifier still reviews every changed test.
- When you change a project rule in your own words while a ticket waits for you, a superagent with owner authority passes that on as the permission, so you are not asked for the same permission again.
- What you say in an answer to a planning question now wins over a recommendation. "Otherwise go with your recommendation" only fills in what you left open.

**Also**

- Agents are told to wait for a background command in a way that ends with the command. Before, a Developer sometimes went on waiting for minutes after it had finished.

### What to do after updating

- Reload an open dashboard.

## 1.5.5

### What changed

- **In short:** This version repairs what 1.5.4 made slower: big plans again ask for as much proof as in 1.5.3, not about half as much more. Usage now compares how long tickets take on each Crucible version, finished work folders no longer pile up on disk, and faults found by a second ten-day test are fixed.

**Plans and tickets**

- Fixed: since 1.5.4, a plan with several tickets wrote its decisions into every ticket and asked for about half again as much proof. The planner's instructions had lost the sentence that the Developer reads the plan's notes, and three that keep acceptance short. They are back, and big plans ask for as much as in 1.5.3.
- Fixed: a Developer that finds a contradiction in the plan is heard at once, also when it left a draft without a commit. Before, Crucible asked it to commit that draft again and again, and the owner never saw the contradiction.
- Fixed: Claude Code sometimes takes a broken answer out of its own transcript and tries again. Crucible took that for tampering and stopped the agent.
- Fixed: a Developer in the cloud that ran a required check with a pipe was refused with a text that sounded like a ban on the check, and could give up. The refusal and its instructions now say how to run the check.
- Fixed: when a request of a work item was split into several tickets, that work item could stay open for up to an hour after everything was delivered. It is now closed within minutes.
- Fixed: a request that was sent twice for one work item was reported as "Goal ended with unknown state". The request that does the work now reports alone.

**Usage**

- A new **Versions** table under Efficiency shows how long tickets took on each Crucible version, with their commands, thinking, tokens, repairs and first pass. It compares only tickets of the same project, size, models and effort, says how many there are, and says "Too few to tell" below 8. A version that is clearly slower appears under Optimization.
- Usage shows how long the agents' own commands ran, apart from their thinking, for each ticket and as a median. This is recorded from 1.5.5 on.
- The exported records name the Crucible version of each run and the time of its commands.

**Disk space**

- Fixed: the work folder of a delivered ticket stayed on disk when the project's build had written files that Git ignores, such as `dist`. Such folders are now removed, also those left by earlier tickets. When another file keeps a delivered folder, such as a local `.env`, Crucible removes its dependencies and caches (`node_modules`) and leaves the rest (#1305).

**Your superagent chat**

- Fixed: superagents told some owners that running work could not be cancelled, because Crucible had shown them `crucible discard` for other work. It now shows one command for calling work off, `crucible cancel`, before and after the start, and a refused `discard` names it.
- Fixed: when a request asked for a pull request after the delivery, a superagent chat could read that, say that it was not done and leave it there. The chat's standing instruction now says that a request recorded in Crucible is your order, and the chat does it. The same holds when you ask for it in the chat: a chat had refused, because project changes go through intake.
- A superagent told about a question that has no fixed choices now reads that the owner can answer it in their own words. It read only **Discard** before.

**Also**

- A plan that you keep for later with **Not now** says so, and shows until when in plain words.
- Behind a company proxy, the certificates named by `CURL_CA_BUNDLE`, `SSL_CERT_FILE` or `SSL_CERT_DIR` now also count when Crucible reads issues and work items.
- When the dashboard's process ends before it can say why, such as without memory, the reason is now in `<state>/dashboard/crash.log`.
- The reports about big tests of Crucible are now in their own folder, `docs/test-runs/`, with a new one, `TEN-DAYS-AGAIN.md`, about ten days of work on 1.5.4.

### What to do after updating

- Reload an open dashboard.

## 1.5.4

### What changed

- **In short:** The dashboard now has the design it was meant to have, with new lettering and a new project graph. It says what is true, what waits for you and what to do, and a long test of every page found hundreds of small faults that are now fixed. Requests get stuck far less often: missing sign-ins, lost connections, budgets, pauses and stopped builds now wait, say why and go on by themselves where they can.

**The dashboard's look**

- A ticket opens as a page beside the menu, with its pipeline as one card and the context beside it. **Needs you** is a short list of what waits, the longest wait first; a tap opens the ticket with the answers. **History** and **Drafts** are lists by day (#1234).
- New lettering: titles in Lora, everything else in Inter. Both fonts come with Crucible, so every device shows the same letters, also without the internet (#1267).
- The project graph has a new look: a dark blue night sky, fine threads with a light travelling along each, and tickets at work as glowing rings. What it shows and how it is used stay the same (#1266).
- The red line at the top of every page is gone. What stops the work turns the word at the top right into a red button, which leads to a first card under **Needs you**: what happened, that nothing is lost and what to do. All other warnings stand behind the bell.
- Tap a listener or a recent decision on the **Superagent** page to read in plain words what it is, what it did, for which work and how it ended (#1234).
- **Usage** has a new chart, **Cached tokens**: how much agents read from the cache, wrote to it and read new. A figure that was only partly measured is marked **≥**, and one that nobody measured reads Unknown instead of 0 (#1234).
- **Spend** on a ticket's page shows the ticket's own use beside that of the whole goal.
- Pages keep their place: Back, Forward, reload, an update and a new sign-in bring you back to where you were, with your filters, your selected text and the keyboard's position (#1234).
- Many layout faults on phones, on small windows and in print are fixed.

**What the dashboard says**

- **Now**, the number in the menu and the **Needs you** page count the same things, and each row says what is wanted of you.
- Nothing is shown as running while it waits. Planning that has not started, a build in a queue, work held by a budget and a pause are shown as waiting, and their clocks stand still.
- A question reaches you whole, with its choices and what each one does. A ticket that contradicts itself quotes each side and lets you name the right one.
- When the target branch fails the same check, the page says that this change did not cause it, and offers to let Crucible repair the main branch first or to do it yourself.
- **Since you last looked** tells **You decided** from **Decided for you**, and also lists cancelled requests, planning that failed and work that needed no change.
- A delivered ticket says whether its commit is only on this computer or pushed, and a delivery to another branch says that main is unchanged.
- A cancelled ticket keeps its rounds and says who cancelled it, when, and which commit holds the unfinished change.

**Requests and tickets that no longer get stuck**

- A request that clearly orders something to be built starts by itself after planning when no question is open, and says how to stop it. When you ask only for a plan, or send no more than a link, it asks you first. **Not now** keeps a plan under **Drafts**. The Orchestrator and your superagent judge what you mean, in any language.
- When the sign-in of Claude, Codex or Copilot has run out, the work waits instead of ending **Blocked**. **Needs you** says it once, with the command to run, and the work goes on by itself after the sign-in.
- GitHub or Azure DevOps that can't be reached is no longer taken for a missing sign-in. A request that names a ticket waits up to an hour, and a delivered ticket is closed soon after the service is back.
- A ticket whose Developer stopped because a program, a service or an access is missing offers **Go on** once it is there: the same work continues with the same acceptance (#1244).
- While Crucible is paused, nothing but `crucible resume` starts a worker. A request that you send meanwhile is kept and starts afterwards.
- A project folder that is renamed or missing, or a `crucible.json` that can't be read, shows under **Needs you** at once, with the folder or the line.
- A ticket that waits for a raised budget, or that you paused, no longer keeps the next one waiting. A budget stop suggests a limit that leaves enough room.
- Cancelling a queued ticket no longer makes the whole request fail. Cancelling a ticket that others wait for asks first what happens to them: `--dependents build` or `--dependents cancel` (#1246).
- Two open requests never work on one issue or work item. The second one is refused and names the first.
- A Verifier whose process dies without a verdict starts once more by itself on the same finished work. A plan whose start failed is started again every five minutes.
- Fixed: when the shared delivery of several tickets could not be confirmed, Crucible retried in a loop that raised a new notice each round (#1201).
- Fixed: a rule change that you approved during planning was refused by the review (#1252).
- Work that ends without any change is no longer called delivered: the ticket says **Already satisfied**, or asks you.

**GitHub and Azure DevOps**

- An issue or work item that you name for a request with several tickets now lists them, becomes their parent and is closed when all of them are delivered (#1238).
- A build that nobody runs says why: a refused push, a workflow or pipeline that is switched off, or no machine online in the Azure pool. The ticket asks you and goes on once that is put right.
- A build that somebody cancelled no longer says "CI running". It stands under **Needs you** with the run to start again.
- Comments on tickets are more exact: which ways out a blocked ticket has, which criteria an amendment changed, and that the owner changed the ticket during the work (#1244, #1249).
- The Developer's step names the cloud a hosted Developer works in and links its session when the address is known (#1251).

**Your superagent chat**

- The superagent looks at what waits before it answers, finds the request you mean by its title or by your answer, and reads out the question with all its choices.
- `crucible superagent resume --as <name>` lists everything that waits, and `crucible status` says what is wrong for the whole installation and what each open request does.
- A cancel is never taken as an answer to a question.
- A superagent with owner authority for a project can set its spending limits, with `crucible setup budget --project <id> --as <name>`.
- The same escalation reaches the chat once, and a question that is answered elsewhere is taken back with one short message.

**Also**

- Fixed: Crucible counted Copilot's cached tokens twice. Its tokens and estimated cost were too high in **Usage**, in **Spend** and against `costBudgets`; runs that are already recorded are corrected too (#1223).
- A new page, `docs/TEN-DAYS.md`, reports ten days of work with Crucible, and the README shows the new logo.
- Updated dependencies: `@modelcontextprotocol/server` 2.6 and `ws` 8.23.4.

### What to do after updating

- Reload an open dashboard.
- If you use Azure Pipelines on your own machines: Crucible can name a pool without a machine only when its token may read agent pools.

## 1.5.3

### What changed

- **In short:** Azure DevOps projects now have what GitHub projects have: hosted builds, hosted Developers and linked work items. The dashboard has a new look on computer and phone, and a **Usage** page shows where the tokens went. A long test with many projects found 13 problems that are now fixed.
- A check on Windows that ended early with an error, such as a missing program, could stay "running" until its time limit, although its result was already written. It now ends at once (#1074).
- New in the dashboard: **Usage** shows where the tokens went, by project, ticket, role, model and kind of work, with trends, a comparison with the period before, the tickets worth a look, and export as CSV or JSON. A ticket has a **Usage** tab with every run in order. It works on the phone too, and on its side the phone shows the whole desktop page (#1223).
- The Orchestrator gives each new ticket a size from XS to XL when it plans, without an extra model call, so that the report compares a ticket with similar ones. Older tickets show Unknown (#1223).
- The new global setting `usageReport` says how far back the report reads and when it flags a ticket (#1223).
- Fixed: behind a proxy, Crucible could not reach its own Temporal server on this computer (#1229).
- Fixed: right after a hard stop of the computer, a command could fail with "database is locked" and lose the request. Crucible now waits a few seconds for the database to recover (#1230).
- Fixed: when the computer was shut down while Crucible was stopping, Crucible stayed off after the next start (#1231).
- The dashboard has a new look: each counter on **Now** has its own woven threads that end in a glowing dot, and **Since you last looked** is a timeline with threads beside it. They are decoration, stand still with reduced motion and rest while the page is hidden (#1234).
- Arrange the dashboard as you like: drag a column heading to move the column, or open the new **Layout** panel on **Now** to move sections and columns and to reset them. Your browser keeps the arrangement, and saved widths and filters stay as they are (#1234).
- The filters on **Now** also apply to **Since you last looked** (#1234).
- The dashboard opens with a new picture: threads of light run down through the glowing crucible while the first data loads. It ends as soon as the page is ready, on a tap or on Escape, plays once in a browser tab and stands still with reduced motion. A refresh or a return to the tab shows a plain “Loading…”. A pinned iPhone app starts with the same crucible (#1234).
- The dots on the counters, the timeline and the project graph have a brighter middle, a thin ring and a soft light, and a slow wave runs down the threads beside **Since you last looked** (#1234).
- The header shows the glowing crucible of the opening instead of the old logo, on a phone without the word (#1234).
- A ticket's **Pipeline** has the same threads: they join the steps a round has reached. The charts on **Usage** have finer lines, softer colours and a soft light, and a step whose use nobody measured is now a gap in the chart instead of a zero (#1234).
- New icons in the menu and the header, softer state colours on every page, and a browser and app icon that shows the glowing crucible (#1234).
- **Usage** on an upright phone has one consumption panel: tap **Total tokens** or **Est. cost** to choose what the chart shows, and drag across it to read a date and its values (#1234).
- **Projects** on a phone opens at reading size. **Fit** shows the whole project and **Width** goes back. A phone on its side shows the whole project with short names, and turning the phone keeps the project, the filter, the open ticket and your zoom (#1234).
- Fixed: a review answered twice in broken JSON blocked the ticket and with it the goal. Crucible now starts one fresh Verifier for the same change first (#1236).
- `crucible retry` now takes every stopped ticket, not only one that stopped because of a fault (#1237).
- Fixed: a passed hosted build was thrown away when its temporary branch could not be deleted. It now counts, and the result names the branch and the missing right (#1239).
- A hosted build that takes longer than allowed now goes straight to **Needs you** and says so. Before, the Developer got a repair turn for it and the reason was lost (#1242).
- Fixed: a ticket that could not be closed or commented on during an outage of GitHub or Azure DevOps never heard how it ended. Crucible keeps trying by itself, and cancelling the goal no longer takes back a delivery (#1243).
- The delivery comment says when a ticket's description was changed after the work started, on GitHub and on Azure DevOps (#1247).
- Fixed: a ticket that waited for its hosted Developer took a ticket place on your computer, so other tickets waited although nothing ran (#1250).
- The **Usage** report no longer shows a ticket with a hosted Developer as complete: the Developer in the cloud does not report its tokens, so its run now counts as unknown (#1251). **About these numbers** also says that Crucible's short calls to your superagent chat are left out (#1233).
- Fixed: an unknown value in the address of the **Usage** page left it empty (#1253).
- Delivery can wait for Azure Pipelines, the same way as for GitHub Actions: Crucible pushes the finished change to a temporary branch, waits for the run and gives a failed run's logs to the Developer. An organization without a free agent is reported as unavailable instead of as a failed build (#933).
- Hosted Developers work for projects in Azure Repos and with any tracker. Claude cloud, Codex cloud and Copilot open only GitHub repositories, so you name a private one in `remoteWriters.repository` for exchanging the work (#933).
- A request can link Azure DevOps work items: Crucible reads their description, acceptance criteria and comments like those of a GitHub issue, and the Verifier gets them too (#933).
- `crucible init --azure-devops <organization/project>` creates the repository in Azure DevOps and pushes to it. Setup also accepts an Azure DevOps project for tickets and checks the Azure CLI (#933).
- Fixed: on a real Azure DevOps organization, Crucible could create work items but not update or close them (#933).
- Fixed: Crucible's tickets and comments showed raw Markdown and Crucible's own marker lines in Azure DevOps. They now show headings, lists, code, tables and links like on GitHub, with the acceptance list once and ticked where you see it (#933).
- New Azure DevOps work items get the tag, area or parent you chose as the queue's scope, and links to the work items they depend on or were split from (#933).
- Azure DevOps tokens are masked in reports and logs, and the dashboard links commits and runs in Azure DevOps (#933).
- One word for each thing. What the dashboard called a rule is now an **invariant** everywhere, as in the guides: a project's page has **Invariants** with a line that says what one is. Project files, settings and commands keep their names, and a check named `Rule <n> …` still proves invariant `<n>`; new checks can be named `Invariant <n> …`.
- To let a running ticket change an invariant, answer with a line that starts "Change the recorded invariant <number or ID>:". The older "Change the recorded rule …" still works.
- Other double names are gone too: Crucible no longer calls itself the Factory, a Developer that runs in the cloud is a hosted Developer, checks on GitHub Actions or Azure Pipelines are hosted CI, and the dashboard says goal for the work that your request started.

### What to do after updating

- Reload an open dashboard. The icon of an app that you installed on a phone changes only when you remove it and add it again.
- Restart a superagent chat that was open during the update if it does not say what is new by itself.
- Run `crucible doctor` and apply what it suggests.

## 1.5.2

### What changed

- **In short:** a bug fix release. Removing a project no longer deletes unfinished work when its repository was moved or deleted. The spend of Claude workers is counted more completely and says so when a part is unknown. Repairs that make progress are no longer stopped by mistake, and comments reach the right GitHub issue, once. Every change is listed below.
- With a dollar limit set, a Claude worker that starts without a connection no longer makes the dashboard warn for the rest of the day that a price is missing (#1206).
- When a Claude worker is stopped while a background sub-agent writes a message, the part that Claude Code already showed counts where Crucible can tell that it is missing. Otherwise the spend says "partly unknown" instead of looking complete (#1206).
- Removing a project whose repository was moved, deleted or cloned again no longer deletes its work folders without asking. Crucible lists the folders that it cannot check and refuses until the repository is back or `--discard-unlanded` is passed (#1212).
- A decision is commented on a GitHub issue only after GitHub confirmed that it belongs to the project's repository, so a repository that took over an old name gets no comment (#1213).
- With `planning.requireCaseBlock` set to `false`, a ticket whose list of cases is damaged waits for you instead of starting without the cases (#1214).
- The Orchestrator reads an unknown spend as unknown, not as 0 tokens, and a partly known one as "at least" (#1215).
- The dashboard describes the commands and files of a Copilot worker like those of Claude and Codex (#1216).
- Two failed checks that name different files in the temporary folder no longer count as the same failure, so repairs that move on are not stopped (#1217).
- `watcher.log` is written again after a crash, also when another process got the old process number (#1218).
- The result of a remote CI check is commented once on its ticket, also when Crucible was interrupted right after posting (#1219).
- A background refresh of the Codebase Memory index is stopped only when Crucible can confirm that the process is its own (#1220).

### What to do after updating

- Restart a superagent chat that was open during the update if it does not say what is new by itself.
- Run `crucible doctor` and apply what it suggests.

## 1.5.1

### What changed

- **In short:** a stability release. Agents no longer get stuck on a command that hangs, and work that a power-off, a restart or a lost connection cut off goes on by itself. Every repair has to earn the next one, and a Developer can't quietly change the checks it is judged by. What a reviewer noted in passing is no longer lost. You hear of a step that keeps failing instead of reading "working" for ever. Unused parts are gone: machine leases, the Orchestrator chat in the terminal, Glassbox and webhook wakes. The documentation has short step-by-step guides. Every change is listed below.
- A goal you paused is under Work in progress with a Paused mark, not under Needs you. The question after a refused triage proposal says in plain words what was wrong with it.
- A message that reached your superagent chat inside its JSON wrapper counts as delivered, so the dashboard no longer shows Chat unreachable for it. The sender is also told more clearly to send only the text.
- On Linux, a program that detaches itself as the last thing a wake or a check does (`setsid … &`, a daemon) is now stopped with it, as on Windows. A process of a wake can also no longer hide from the owner fence by naming another job folder.
- `crucible doctor --fix` during a pause leaves autostart and the worker off until `crucible resume`, and says so. Before, it could start the dashboard again within five minutes.
- Linux: dashboard autostart keeps the proxy, certificate and agent folder settings it recorded when a later `doctor --fix` or `update` runs from a shell without them, and `doctor` names the difference.
- On Linux, `crucible update` to a release that only installs on Windows stops before anything changes and names the reason, also with `--dry-run`.
- The checks of two projects can be verified at the same time. `crucible setup status --verify-checks` no longer stops with `database is locked` while another project's checks run, and a store that stays busy is named (#1077).
- The review that decides on Delivered now also compares the result with your own words after **Run again**, for dependent tickets continued after a rerun, for a goal linked to an earlier one, and when all but one ticket of a goal were cancelled.
- When a warning clears, such as a budget warning whose day or request has ended, its escalation closes with it. Before, the Superagent page kept "Superagent escalation … Pick-up deadline missed." with nothing left to do. A warning that cleared before its pick-up deadline no longer escalates (#1092).
- A request that just started no longer jumps to **History** as "Status unavailable" until its first report arrives. It stays under **Work in progress** with the step "Reading its status". The same goes for every running request after the dashboard restarts (#1100).
- When a superagent chat takes a question and does nothing about it, for example because its model is at a usage limit or its connection dropped, Crucible sends it again: one `Crucible: still waiting` message after 15 minutes, then less and less often, until the chat reacts or the question is settled. Before, the chat never heard of it again and only the dashboard showed it (#1110).
- A ticket on Copilot CLI also waits when it cannot reach its provider or reaches a usage limit. It shows **No connection** or **Provider limit** with the next try and goes on in the same session. Before, the ticket ended as Blocked.
- A rule change that you approve on a running ticket now passes its next review and the final review of the whole request. The answer on the card says which recorded rule it changes, and the ticket may then change that rule and no other. In your own answer or amendment, start a line with `Change the recorded rule LEDGER-001:`. A superagent needs owner authority to give such an answer (#1119). On a ticket that runs while you update, the final review also gets your earlier answers.
- `crucible intake` no longer waits without a word when a cost budget is used up. It says which budget holds the request, that the request is saved, and what lets it go on, and then ends. The planning turn that runs after the limit was raised no longer asks the owner to raise it (#1121).
- The first two requests of a new project can be sent at the same moment. The second one waits for the first one's start instead of ending with `repository ownership requires reconciliation`, and a start that never finished is named with the command that frees the repository (#1122).
- **Needs you** names the right superagent chat when requests of several projects wait for you. One sentence above the rows still says it when it is true for all of them; otherwise each row says its own. "No superagent chat connected" now names the project. On the **Superagent** page a superagent that is reachable without a chat reads **Listening**, **Awake** or **Wakes automatically** instead of **Connected** (#1123, #1107).
- The step of a ticket says what is happening after an interruption. When a Developer's process ends without a result and its run is started again, the step stays "Developer working" (or the same repair round) instead of "Developer repairing (round 1)", because nothing was rejected. A review that waits for a free place on the machine reads "Verifier queued" instead of "Verifier reviewing". The dashboard and the superagent show the same words (#1124).
- When you change a value on a running ticket, such as the number of decimals, the acceptance examples that only follow from the old value change with it. Before, the Verifier could reject the work for such an example and ask you again.
- `crucible run --intake <id>` on a request that was cancelled or has ended says so and fails, instead of answering `"worker": "ready"` while nothing runs again. It names what works: a new request (#1131).
- `npm run update` in an installation made by setup now updates the Temporal containers that setup created, with their own ports, password and data. Before, it looked for containers under another name, updated nothing and still reported success. It now fails when those containers are gone (#1136).
- `npm run update` no longer runs `npm update`, so the next `crucible update` no longer stops with "The checkout is dirty." If an earlier run already changed the lock file, run `git checkout -- package-lock.json` in the installation's folder once (#1136).
- The final review of a whole goal starts again by itself when its process, its worker or the machine went away; only the third time it asks you. Its 20 minutes now count only what the reviewer works: not a wait for a usage limit, a budget or a place on the machine, not the pauses between its tries to reach the provider, and not the time that the machine is off. Before, a second restart, a longer one, or a usage limit that reset later put the goal in **Needs you** as "Final review could not run: activity ScheduleToClose timeout" (#1137).
- Waiting for a usage limit or a lost connection no longer uses up the time limit of any other worker either, such as the Orchestrator's 30 minutes for a decision, or `timeouts.developer` and `timeouts.verifier` in a project (#1137).
- While the final review runs, its ticket says so, also when it runs again after your answer or when every check ran before the ticket's own review. Before, the ticket could say **Waiting to resume** or **Checks starting**. While that reviewer waits for its provider, the ticket shows when it goes on (#1137).
- `crucible pause` and `crucible update` no longer wait for a running final review, because it goes on or starts again afterwards. When an update stops for an agent that waits for a usage limit, it now says that this can take hours and how to update sooner (#1137).
- Your superagent now knows every command, option and setting of Crucible. Say what should be different ("it makes my computer slow", "ask me sooner", "wait longer for me"), and it finds the setting, tells you what changes and sets it after your yes. Before, more than half of the settings were missing from its instructions.
- `crucible config` and `crucible setup sync` name a top-level setting in `crucible.json` that Crucible does not know. Before, a misspelled setting did nothing and nobody told you.
- The table in `docs/SETTINGS.md` lists every setting.
- `crucible config` and `crucible setup sync` also name a misspelled setting inside a check, `intake`, `holds` and `tracker`, such as `exclusve`. Before, it did nothing and nobody told you.
- Claude and Copilot workers can stop a command of their own that hangs or can only fail. Before, the guard refused it, so a finished review could wait 10 minutes for a leftover command, and a Developer waited for tests that could no longer pass. A worker still cannot stop another worker's command this way (#1142).
- Claude workers can load the code index tools. Claude Code shows such tools only after a tool search, which the guard refused (#1142).
- After an update, every connected superagent chat gets one message, also when the restart was quick. The chat reads the release notes, tells you what is new, and reads its own Crucible skills again. Before, a quick update sent nothing, and an open chat kept working from its old skills (#1143).
- A question that nobody picked up within ten minutes can still be claimed and answered from the superagent's chat. Before, every claim was refused once it was escalated to you, also with owner authority, so your answer had to be given in a terminal (#1144).
- A wrong result that a reviewer noted without rejecting for it no longer gets lost. Such notes used to stay inside the review, and those of a rejected review were gone once the repair passed, so a known bug could be delivered as "nothing is missing". Now they reach the final review of a split request, which judges them against the whole request, and `crucible status --intake <id> --json`, the ticket's closing comment and the dashboard. Your superagent checks them before it tells you that nothing is missing. Smaller remarks, such as missing tests, stay with their review on the dashboard (#1146).
- For contributors: the code scan of a CI export fails when CodeQL finds something, so a finding shows on the change that brings it and not first on the release pull request (#1147).
- A worker can no longer end another ticket's work on the same machine by accident. The guard refuses to stop processes by name or through a search, such as `pkill`, `taskkill /IM` or `Stop-Process -Name`, and by the ID of a process that is not the worker's own (#1150).
- A command that a Claude Verifier leaves running no longer holds its finished review for up to 10 minutes: it ends at its timeout (#1151).
- A question that your superagent parked with `crucible superagent defer` comes back to it when its time comes, also when you paused and resumed that superagent meanwhile. Before, it stayed only under **Needs you**, and nobody was told again.
- When you let a ticket change a recorded rule, its contributions may now change that rule too. Before, a contribution's Verifier refused the change you had approved.
- The project's **Parallelism** line on the dashboard counts the running tickets. Before, it called them agents and always said `0 checks running`.
- The portal no longer lists a goal under Needs you while a finished ticket waits for overlapping tickets or leaves a joint merge. Crucible ends that wait by itself, and the ticket now says so.
- A power-off or crash in the first second of a Developer, Verifier or check no longer leaves its ticket at "Developer working" for ever, with a pause that never settles. The run starts again by itself, as one that was cut off later does, and a launch that keeps failing asks you after a few minutes with the reason (#1164).
- An amendment of the last ticket of a split request, given while that ticket waited for the others, could let it be delivered before the final review of the whole request. That ticket now gets the final review first, as it does without an amendment. A ticket that was already running when you updated goes on as it started (#1166).
- A real loss of power can no longer leave an empty record of a Developer, Verifier or check behind. With such a file its ticket stayed at "Developer working" for ever, and pausing it hung as well (#1167).
- When a part of a ticket or a merge that Crucible makes itself can't start, the ticket now asks you with the reason. Before, the ticket looked busy for ever, ended, or paid for a repair that had nothing to repair. A launch whose folder can't be created asks you as well, and a run that never started no longer counts as still in flight in the cost overview (#1164, #1170).
- You and your superagent now hear of a step of Crucible that keeps failing, is paused in Temporal, or that no worker takes. Until now Temporal tried such a step again for ever and the ticket only said "working". The **Stuck** card names the step and its last failure, and closes when the step works again (#1171).
- Rare waits without an end are gone: a changed backend that can't be recorded, a folder whose parent is a file, a delivery whose worker is lost in its first second, and a part inside a part that lost its review. Each goes on by itself or asks (#1171).
- More of Crucible's records survive a loss of power, among them the findings and decisions of a ticket, the plan of a goal and the Factory's pause (#1171).
- **Re-check** says what it does: it repeats only the step that stopped, which can also be a merge or a review (#1171).
- Every repair has to earn the next one. A required check that fails runs once more on the same commit before anyone repairs it; if it then passes, it is reported as flaky and the ticket goes on. If it fails again, it runs once on the old version too: a failure that was there before goes to the Orchestrator first, not to a repair. After a repair Crucible compares the failure with the rounds before. When the same failure is back, or no code changed, repairs stop and the Orchestrator steps in: it gives the Developer one different approach under the same acceptance, proposes a correction to the ticket, or asks you. So a speed limit inside the machine's noise no longer costs hours. No requirement is loosened without you (#1181).
- A Developer can no longer quietly change what its ticket is judged by. Crucible lists every change to existing tests and benchmarks, to build, lint, test and CI settings, and to scripts that your checks run. The Verifier must approve each one as needed by the ticket. A change that only makes a check or limit look met is sent back. New tests and new npm dependencies are not affected (#1183).
- Machine leases are gone: `crucible lease`, the `CRUCIBLE_MACHINE_LEASES` setting, `parallelism.stepDownAfterSeconds`, and the lease row on the dashboard and in `crucible doctor`. They were experimental and off by default. Before updating, remove `crucible lease run … --` from your checks and scripts and keep the command behind it: such a check now fails as an unknown command, also in goals that already run. Nothing makes Crucible wait any longer for heavy commands you start by hand. How many tickets, agents and checks run at once is decided as before by `parallelism`. An installation that still has one of these settings updates and starts normally; the setting does nothing (#1184).
- Webhook wakes are gone: `crucible watch register --webhook <url> --secret-file <path>`. Nobody used them; `--command` can call any URL. A webhook watcher saved by an earlier release no longer posts anything. The dashboard names it until you remove it with `crucible watch unregister --name <name>` (#1185).
- The experimental `CRUCIBLE_READ_GUARD=enforce` is gone. The read guard always records reads outside a worker's scope and lets them proceed, as it did by default. Refused writes stay refused. An installation that still sets it updates and starts normally; the setting does nothing (#1185).
- `crucible backfill-acceptance` and `crucible promote-lesson` are gone. New deliveries tick their acceptance boxes themselves, and a lesson for every project can be written straight into the global `architecture.md` (#1185).
- The bundled skills `ask-matt`, `wait-what` and `implement-spec` are gone; no role used them (#1185).
- The Orchestrator chat in the terminal is gone: `crucible` without arguments now prints the usage, and `crucible chat` and `crucible send` say what to use instead. Ask your connected superagent chat, or use `crucible intake`. Planning, delivery, follow-ups on a running goal and holds work as before. Requests of that chat that are already in delivery go on. Conversations that never started delivery stay readable: `crucible status` lists them and `crucible conversation <id>` shows one. They can't be answered or started any more; close one with `crucible discard <id>` and send the request again if you still want it. Close the chat before you update (#1186).
- Glassbox, the review window of that chat, is gone with it (#1186).
- `crucible status --json` still has `orchestrator`; it now only says how to ask the Orchestrator about a goal (#1186).
- Crucible no longer moves the old state folder of early releases by itself when it starts. `npm run migrate-state` does it (#1186).
- The reminder in the terminal chat that newer engineering skills exist is gone (#1186).
- A CI export no longer refuses the folder that the spend ledger made first. Folders made by earlier releases are closed to other accounts on the next export.
- When a review was cut off twice, the superagent can run it again with the answer its brief offers. Before, Crucible refused that answer and only the owner could give it (#1190).
- After a busy minute, Crucible no longer works on one ticket at a time for a long while: it starts more again after two minutes with the CPU below 70% on average (before: two minutes always below 50%). A finished ticket no longer waits for a place just to merge the target branch, and a ticket that does wait for a place says so in the portal, with the reason.
- When you send a request with `crucible submit` and your superagent answers Crucible's question about its acceptance, the plan is made on the CLI you configured. Before, it could run on Copilot. If that planning turn fails, the question says so and takes another answer; before, it refused every answer and the request was stuck (#1196).
- When planning a request fails, your superagent can plan the same request again: the event takes an answer, and the brief gives the reasons and names the command. Before, its answer was refused and nothing told it how to go on. A question that starts with a number now shows its first sentence on the card, not only `1.` (#1197).
- Your decisions for a planning question can be sent again as often as needed when planning itself fails, for example during an outage. Before, the fourth try was refused and you had to answer in a terminal. Your superagent tells you after three failures on the same answer (#1199).
- When planning fails after an answer about acceptance, your superagent reads the whole error, not only its first sentence (#1199).
- A question that your superagent put off stays under **Needs you**. Before, it showed as "Plan settled" and moved to the drafts, although no plan was settled (#1199).
- When somebody else merges the branches of overlapping tickets while Crucible is integrating them, each ticket is reviewed again on the result. Before, Crucible reported all of them as Delivered and closed them, even if that merge had lost their work (#1200).
- The dashboard starts on a new Linux account that has no `~/.local/share` folder yet.
- Crucible no longer records far too little spend for Claude workers, so token and dollar limits hold when they should. Before, Crucible kept only a small last count when a background command ended after the final answer, left out sub-agents on the worker's own model, and counted nothing for a worker that was stopped. A stopped worker now counts with what it had used until then, except the output of its last messages. Expect higher totals than before for the same work (#1205).
- The public documentation is now only about using Crucible on your own project: the README, the documents in `docs/` (listed in `docs/README.md`) and the superagent's skills. The documents on how Crucible itself is built, tested and released are no longer part of the public repository, so links to those sections of `docs/ENGINEERING.md`, such as the day-in-the-life test and publishing releases, no longer lead to them. `AGENTS.md` and `REVIEW.md` of Crucible's own repository went with them; the ones in your project work as before.
- The installation guide said that `crucible update` moves the Temporal containers and Codebase Memory to a new release's versions. It does not. To move both, run `npm run update -- temporal codebase-memory` in Crucible's installation folder.
- A public copy made with `.publish-exclude` can leave out `AGENTS.md`, `CLAUDE.md` and `REVIEW.md`. The scan no longer refuses every document that names one of these files; it still refuses a link or a path to an excluded one.
- Fewer folders at the top of the repository. `experiments/` is gone: it only forwarded releases up to 1.3.0 to the worker's current place. **Update from 1.3.0 or earlier to 1.5.0 first (`crucible update v1.5.0`), and then to a later release.** Updates from 1.4.0 or later need nothing. The changelog fragments moved from `changes/` to `docs/changes/`, the sample project settings to `docs/examples/` and the logo artwork to `docs/images/`.
- After an update from one canary to another, the printed release notes and `crucible whatsnew` no longer miss a change whose entry resembles one that a stable release has already taken into the changelog.
- A [scheduling guide](docs/SCHEDULING.md) shows how to set up recurring work, check a reminder in five minutes and find out what the superagent did.
- New step-by-step guides, each from the first step to seeing it work: [phone and notifications](docs/PHONE.md), [checks](docs/CHECKS.md), [GitHub Actions](docs/HOSTED-CI.md), [real environments and trying your app](docs/ENVIRONMENTS.md) and [Developers in the cloud](docs/HOSTED-DEVELOPERS.md). Spending limits and feature branches have short steps too.
- `crucible setup status --verify-checks` runs a check that failed again. Before, a check you had repaired stayed marked as failing until its command changed.
- `crucible dashboard --revoke` works again. It asked for a value and ended no session.
- The README is much shorter: what Crucible does, how to get started, one chart of how it works, and links. Everything else moved unchanged into guides of its own in `docs/`: `FEATURES.md`, `HOW-IT-WORKS.md`, `SUPERAGENT.md`, `DASHBOARD.md`, `SETTINGS.md` and `OPERATING.md` (daily use, updates and releases).
- `docs/HARD-PROJECTS.md` is new: Crucible makes a deep change in a JavaScript parser and builds a SQL database and a shared spreadsheet, three times each, and is graded with checks it never saw. Results are added run by run.
- `docs/SETTINGS.md` now says how `"parallelism": "auto"` decides how many tickets, agents and checks run at once, and what it does when the machine is busy.
- Setup and `crucible doctor` no longer read the Windows account name they show from the environment, so GitHub's code scanning stops taking that line for a leaked secret.

### What to do after updating

- Before you update from 1.3.0 or earlier, update to 1.5.0 first (`crucible update v1.5.0`).
- Before you update, close an open Orchestrator chat (`crucible` or `crucible chat`) in the terminal. Ask your superagent chat instead, or use `crucible intake`.
- Before you update, remove `crucible lease run … --` from your checks and scripts and keep the command behind it. Such a check fails now.
- The update from 1.5.0 prints only a link instead of the release notes. `crucible whatsnew` shows them afterwards.
- If you call a URL with `crucible watch register --webhook`, register a `--command` that calls it, and remove the old watcher with `crucible watch unregister --name <name>`.
- To move the Temporal containers and Codebase Memory to the versions of this release, run `npm run update -- temporal codebase-memory` in Crucible's installation folder.
- Restart a superagent chat that was open during the update if it does not say what is new by itself.
- Run `crucible doctor` and apply what it suggests.

## 1.5.0

### What changed

- **In short:** Linux is supported beside Windows. The dashboard only shows, and you decide in your superagent chat. Each project is one map that you move and zoom. Superagent chats can open again by themselves with Herdr. The Verifier can check the running app. Triage no longer applies anything on its own. Crucible assigns the tickets it starts to you, so two people don't build the same issue. Claude Opus 5.6 and Sonnet 5.6 can be chosen for any role. An optional Windows tray icon shows whether the dashboard runs. Every change is listed below.
- A triage rule may list what is out of scope as several lines instead of one text; before, such a rule was refused as unbounded. A correction turn after that refusal now says what a bounded rule needs. When the Orchestrator's proposal is refused again after its correction, the owner gets a question that names the proposal and the refusal and offers to keep the acceptance, instead of a decision hold with no offered answer and no word about the proposal (#1005).
- CI: the informational Windows legs of the `upgrade` job (update with a goal in flight, npm shims under pwsh 7 and Windows PowerShell 5.1) failed on every run for reasons of their own setup. Their request now runs without the agent binding that setup's readiness fixtures record (a hosted runner has no agent CLI), their project needs no case lists, their scripted worker claims the runner with the launch settings of its installation (the CLI replaced it otherwise and needed Herdr Core to start a real one), the update leg stages the pinned Herdr Core test build for the goal's check and delivery, and the shim leg's scratch profile carries Git's long-path setting that doctor requires; the scripted worker polls the task queue named by the state's real path, as the CLI does (a runner's temporary path holds a short name), and a later shell's doctor accepts the one listener row that an earlier shell's waiting plan makes required (#1008).
- Delivering one ticket no longer freezes the worker while another ticket waits for the same repository. Waits for the repository lock now let the delivery that holds it finish (#1010).
- Every delivered ticket now sends its "Ticket delivered" event, also when closing it in the tracker failed, when the target already satisfied it, when it was landed by hand or when its delivery was not verified. Before, only a ticket labelled exactly "Delivered" sent one (#1011).
- Starting a goal while another ticket is being delivered in the same repository no longer freezes the worker for up to five seconds and then fails; the start waits its turn (#1013).
- A planning answer or reply from a shell that does not match the worker's launch environment is refused before anything is stored, so the same answer works from a matching shell. A stored reply whose planning turn never started, because its command stopped, returns to **Needs you** after 5 minutes, where it can be answered again or discarded; before, the goal stayed in planning with no way out (#1014).
- A goal or ticket whose next agent turn a cost budget stops shows under **Needs you** as **Cost budget reached**, with the spend, the limit and the Re-check way out, and the superagent gets an event. Before, it kept its last step, such as "Verifier reviewing", with nothing running (#1015).
- Messages to a connected Claude Code chat are sent with Haiku at low effort instead of the owner's default model. A sender that is not signed in says so instead of only "exited with code 1", and the connection test tells the chat not to reply (#1016).
- Approving a stale start grant again marks the notice about it handled. Cancelling a goal that is still being planned or has not started says so and names what works (#1018).
- The Superagent page no longer shows **Connected** for a superagent whose chat cannot be reached. It shows **Chat unreachable** in the warning colour with the reason, and the command that reconnects a chat that is gone, and the line on top of the other pages agrees (#1020).
- A role's JSON result that escapes an apostrophe as `\'` is read instead of being thrown away, so a passed review no longer blocks its goal. When a reply looks like JSON but does not parse, the reminder says what is wrong. (#1024)
- A message delivered to a connected Claude Code chat is no longer recorded as failed when the sender explains itself after confirming. The dashboard showed **Chat unreachable** for a working chat, and the chat got the message again (#1034).
- Running Developers and Verifiers are listed under your superagent chat in Herdr's Agents list, without opening a pane. Click one to look at its terminal. The chat must run in Herdr and be connected to Crucible. (#1037)
- Naming or renaming a chat no longer confuses a superagent about who it is (#1043). A chat now reads its identity from Crucible: `crucible superagent list` opens with "This chat is superagent …", `crucible setup status` says the same, and a refused `--as` names the right identity. The skills no longer mix up the two names.
- `crucible superagent connect --as <name>` finds the chat by itself, so `--session` is only needed from outside the chat or when Claude Code's session list cannot be read. A chat that already is one superagent becomes a second one only with `--confirm <name>`.
- When several open Claude Code sessions have the connected chat's name, no message can reach it. The chat now shows as unreachable with the way out: rename one of them.
- Two folders with the same name no longer share one project. `crucible init` gives the second one the next free ID (`app-2`) and says so, and a second copy of a project file is refused with both ways out. Before, a request from the second folder was refused, but the first project then read the second folder's settings, checks and ticket queue. After you rename or move a project's folder, `crucible setup sync` in the new folder moves the project with its goals and settings; before, `setup sync` and `init` pointed to each other, and `init --force` made a second project without the checks (#1045).
- The dashboard, chat names and pane titles show the project ID that commands take, instead of the folder name. `superagent install`, `superagent scope` and `watch register` refuse a project or goal that does not exist and list the registered IDs with their folders. Before, they accepted it and the superagent heard nothing (#1046).
- After a GitHub repository is renamed or transferred, its ticket queue stays readable, Developers and Verifiers still get the ticket's text, delivered tickets still close, `--issue` takes URLs with either name, and CI runs, PR readback and the remote writer's visibility check work through the old name. A ticket under any other name is still refused (#1047).
- An approved change of a numbered rule in ARCHITECTURE.md stays with that rule when rules are added, removed or replaced before delivery. Before, the approval followed the number, so the approved change was rejected and a change of another rule could pass. Tickets also name the rule beside its number (#1048).
- Branches such as `feature/2-factor-login`, `fix/404-page` or `release/24-1` no longer mark tickets #2, #404 or #24 as In progress elsewhere. A number followed by words counts when the ticket's title has the first of those words; `work-12`, `issue/12` and `fix/12` count as before (#1049).
- Planning sees every open goal of the project. Before, it saw at most 12 and dropped the newest, so a request such as "once X is delivered" could fail to find X (#1050).
- On a phone-width screen with wide fonts, such as a Linux browser's defaults, the dashboard no longer scrolls sideways: the header's status controls move to a second row, and **View ticket** keeps its full width (#1052).
- Setup, `doctor`, `doctor --fix`, `uninstall` and `uninstall --stop-only` now work on Linux (Ubuntu 24.04 tested), with bundled Temporal on Docker or an existing Temporal server. Commands go to npm's global folder, or to `~/.local/bin` without `sudo` when that folder is not yours. Doctor names the Linux fix for Git 2.44 or newer, Docker and the `docker` group, and setup and `doctor --fix` can install Herdr Core and the Temporal CLI for your user. See "Linux" in docs/INSTALL.md. Windows is unchanged.
- `npm run activate` and worker replacement now work on a Linux installation, and the restart and recovery commands they print are quoted for a Linux shell. As on Windows, an activation that would replace files another process still uses names that process and keeps the previous release.
- On Linux the dashboard now starts by itself: setup adds a systemd user timer that checks it every five minutes, from boot when lingering is enabled and otherwise from sign-in. Setup turns lingering on when that needs no password, and `doctor` names `loginctl enable-linger` when it does. `pause`, `resume`, `doctor --fix`, update and uninstall handle the timer as they handle the Windows task. Run setup or `doctor --fix` from your usual shell so the timer gets its `PATH` and proxy settings. Windows is unchanged.
- On Linux, superagents can now be woken automatically: `superagent install --launcher` accepts `auto` or an executable that only you or root can change, including npm and native installs of Claude Code, Codex and Copilot.
- On Linux, the processes a watcher command leaves running are now stopped when the command ends, also when they left its process group. A process that detaches itself completely (a daemon) in the moment before the command ends can still escape (#1069); on Windows it cannot.
- On Linux, the notice about changed Matt Pocock skills now shows as a desktop notification (through `notify-send` or the notification service) when your desktop has one.
- On Linux, Copilot sign-in and models are found, and Crucible starts `copilot` when no backend configuration names another command. Codex permissions and workspace trust use paths with their exact capitals.
- On Linux, Glassbox reviews work with the npm-installed `glassbox`. A review opens with `xdg-open`; without a desktop, use the address in the agent's answer.
- On Linux, agents get configured check commands their shell can run, and can pass `--name="a b"` options and run the project's own `vitest`.
- On Linux, a passing check is no longer reused after `sh`, `node`, `python` or a script tool changes. Checks with a custom npm script shell or a launcher script for Node or Python run fresh each time, as on Windows.
- On Linux, starting Crucible from inside a Core terminal no longer fails.
- On Linux, a worker or dashboard that runs for weeks no longer loses its records. Crucible kept them under `/tmp`, which Ubuntu empties of old files; they are now in `crucible-jobs` under your data folder (`~/.local/share` unless `XDG_DATA_HOME` says otherwise). If Crucible is running from an earlier build during this update, stop it first or restart the computer: the new version does not read the old records.
- Every change is now installed, updated (also with a goal running, and back from a failed update) and uninstalled on Ubuntu before it can be released, as it already is on Windows.
- On Linux, superagent wake-ups now work with the usual Ubuntu permission default (umask 002): setup creates the state folder so that only you can change it.
- Linux is now supported alongside Windows, with the same features and the same testing. You need glibc Linux on x64 or arm64 (tested on Ubuntu 24.04 x64), Git 2.44 or newer, and a systemd user session for the dashboard to start at boot; macOS is not supported, and the tray icon stays Windows only. 1.5.0 is the first stable release with Linux support. See the Linux requirements and limits in docs/INSTALL.md.
- Optional: when you open Herdr after a restart of the computer or of Herdr, Crucible opens all your superagent chats again, each in its old tab, as the same conversation with the options it was started with. One switch covers every superagent, now and later: `crucible superagent reopen on`, or answer yes when setup asks. It works for Claude Code, Codex and Copilot CLI chats, started the way you always start them. A chat that you closed yourself stays closed (#1063).
- A superagent's chat is easy to find in the Herdr window: its tab is named after what the superagent looks after, such as `🔥 webshop superagent` or `🔥 Global superagent`, unless you named the tab yourself (#1063).
- A requirement that planning leaves out of the plan no longer slips through as **Delivered**. The review that decides on Delivered now reads your request in your own words, and a stated requirement that is neither met nor settled by a later decision blocks with that sentence quoted. A goal of one ticket gives your words to its Developer as well (#1076).
- CI: a part no longer fails because one download of the Temporal CLI failed; `npm run update -- temporal-cli` tries it up to three times. On Linux, tests that ask about a worker or check whose processes have just ended get the same answer as on Windows (#1081).
- On Linux, the code graph (Codebase Memory) works on Ubuntu 24.04 and other systems without the newest glibc. Crucible chose a build that cannot start there, so agents worked without the graph. It now installs the statically linked build of the same release, and `crucible doctor` no longer warns about the graphs right after the install (#1083).
- The spending warning on top of the dashboard names the request by its title instead of its ID, says once what holds it, and goes away when the request has ended (#1085).
- The Projects page shows a project's setup notes as one line, "3 setup notes", that opens **Project details**, so the project map keeps the screen on a phone (#1086).
- A superagent chat that was connected before the update opens again with Herdr after a restart, like one that connected later: its next `crucible` command records the process it runs in (#1088).
- The project map shows ticket names in full or not at all (#1089). A busy project used to open at a zoom where every name was half faded, with the "Needs you" tag on top of it. A tag no longer covers the dot of another ticket, names stand out more from the lines behind them, and on a phone in full screen all five counts fit beside **Exit**.
- Installing a superagent again with `--launcher` changes how it is woken (#1090). It used to say that automatic waking is enabled and keep the old launcher, so wrong arguments could only be corrected by removing the superagent with its permissions.
- A failed automatic wake says why in the action log and in the pause: how the program ended and its last error line, without credentials (#1091).
- Removing a project also removes the budget warnings of its own requests. They stayed on the dashboard for the rest of the day with an ID that no page knew any more (#1093).
- Setup recommends dollar limits only. The token count shown beside them was several times too low, because a budget also counts cache reads: it would have held every request after its first role (#1094).
- The project map has more room on a phone (#1095). Its overview shows one or two columns that fill the width, with clear gaps and most names in full, and scrolls down. A small arrow on each request says that a tap opens it: a tap anywhere on it flies in, and the request then fits the width of the screen, except in a project with long chains of tickets. A request of one ticket opens its card in the same tap, and closing a card goes back to where you were. The card's button is larger and says **Open full ticket**, since it leads to every round, the Verifier's reasons and the event history. The counts on top no longer run off a small phone, and a tap on one brings its first ticket into view.
- On Linux the Factory worker no longer starts a program to ask whether an agent's processes still run. It did so several times a second for every agent and waited each time, which kept the processor busy and automatic parallelism at one agent on a small machine (#1096).
- A Developer that finds a contradiction can quote both sides from one acceptance criterion. Crucible refused such a report in every repair round and then asked the owner to decide without saying what the contradiction was; a refused report now carries the Developer's reason (#1097).
- When Crucible refuses the Orchestrator's plan, it names every fault with its ticket and each goal criterion that no ticket covers, so the next attempt can repair them together (#1098).
- On a touch screen the project map's names and tap targets now move with the picture while a finger drags or two fingers pinch (#1099). They used to stay behind by the length of the move, and a tap after a slow drag could open the wrong request.
- Page and section titles on the dashboard are set in a serif, Source Serif 4, which the dashboard serves itself (#1102). The layout and the colours stay as they were.
- The dashboard has a new loading screen (#1102): threads run from the Crucible logo into a dot whose ring fills, then the screen fades into the page. It covers the page only on the first load; a refresh keeps the header and the navigation in view. An app pinned to an iPhone starts with the logo at the same place. With reduced motion everything stands still.
- A Developer whose change makes a sentence of the README or a guide false also corrects it, and the final review of a split goal looks for such sentences. A README written while a split was under way kept saying that its later features did not exist (#1103).
- Dashboard warnings no longer lie as a red strip across the page (#1104). A bell in the header counts them and lists them with their time, **View event** and **Hide**, on the phone and on the desktop; the push settings for your devices, until now under **Notifications**, are in the same panel. When work can't run or the page can't be trusted, the count turns red and the header says **Worker down**, **Temporal down**, **Out of date** or **Offline** in place of **Online**, also on the phone.
- The warning about old state says since when ("The dashboard has not refreshed Factory state since 11:42"), and **Hide** on it now holds: its age changed every second, and each second counted as a new warning (#1104).
- On a Linux machine with several users, each user's dashboard now starts: without a recorded port it takes the next one when another user or a root process already listens on 8240. Before, every dashboard after the first stopped with "could not verify ownership of its listener" (#1108).
- A ticket no longer ends when its Developer or Verifier cannot reach Claude or Codex for a while, or when the provider answers that it is down or overloaded. It shows **No connection** with the time of the next try, tries again every few minutes for 2 to 3 hours, and goes on in the same session. Before, a short outage ended every running ticket as Blocked, and each had to be requested again (#1109). Copilot tickets still end (a tracked parity gap).
- Fixed: a request that names an issue sometimes stopped after the issue was read, with "Intake has no acknowledged Temporal planning run", and was shown as planning for 5 minutes. Its planning turn now always starts (#1111).
- When a plan starts, Crucible assigns its GitHub issues or Azure DevOps work items to your account. If a teammate already has one, nothing starts: the plan comes back to you with their name, and you start it anyway or discard it. Before, two people with their own Crucible could build the same issue without either being told (#1113).
- A ticket no longer ends as Blocked when the system ends its agent's process, for example because memory ran out. The Developer runs again in its worktree and continues its session, the Verifier runs again, and the third time in a row the ticket asks you, as after a power-off. Before, only a new request got it going again (#1115).
- Linux: setup no longer takes its own short-lived helpers for users of its folder. It sometimes refused a fresh installation as "in use" and named only a process number; now it names the program that is in the way (#1116).
- A ticket no longer ends as Blocked when an agent that continues a session is ended by the system before it has started: the next run continues where the first one stopped (#1120).
- The banner for an unreachable Temporal names the address you configured, not always 127.0.0.1:7233 (#1120).
- Waiting in the machine queue or for a raised budget no longer counts against the time an agent may wait for a lost connection (#1120).
- A request for a feature branch in a project that allows none now names the setting to add and the file it belongs in.
- A request that says "only plan this, do not start it" is no longer started by a "proceed" on its scope, and a superagent does not start its settled plan until the owner says so (#1125).
- On a busy machine a new question could be marked as handled the moment it was asked, so the superagent never answered it. It stays open now (#1126).
- A settled plan starts within about five minutes when the chat stopped the command that was starting it. Before, it waited 45 minutes (#1128). The plain console (`crucible chat --plain`) still waits for `/implement`.
- A failed check whose script runs other scripts, such as `npm run lint && npm test`, goes to the Developer for a repair. Before, it asked you to add a "missing step" that the check already ran. The question now comes only when the output names a script to run first or an artefact that is missing (#1129).
- A split request in which you cancelled the tickets that were left ends as, for example, "2 of 3 delivered, 1 cancelled". Before, it read "Delivery not confirmed" (#1130).
- What is active on the dashboard glows a little in its own colour, as on the project map (#1132): status dots, the counts on **Now**, section marks, a ticket's steps, the active menu item, the selected tab and the main buttons. What is queued, a draft or empty does not. Layout, words and animations stay as they were.
- Source files now belong to named modules with an enforced import order. Developer tooling only; nothing changes for owners.
- More source files placed by what they import, and the remembered project file has its own module. Developer tooling only.
- The source layout check also verifies paths built from a file's own folder, ahead of the module move. Developer tooling only.
- Source modules are regrouped and shared record types moved down, so fewer imports run the wrong way. Developer tooling only.
- The investigation route adds a profile's `mcp` read tools to the Orchestrator session on Claude, Codex and Copilot from the owner's own CLI configuration, and disables every other profile server on Codex and Copilot, which load the owner's servers by default; ask-first and write-tool servers are never attached, a project `.mcp.json` server needs the owner's approval, no credential is stored, and a missing server is named unavailable instead of failing the launch.
- A Codex server whose name `-c` cannot address (not `[A-Za-z0-9_-]+`) gets no exclusion and shows as unavailable. Codex headless turns now carry the exclusions, a leading BOM and space-separated datetimes in `config.toml` parse, an unparseable file is named in the launch output, every Orchestrator launch sweeps stale `crucible-env-mcp-*` directories, a throw during launch setup releases the owner reservation, and the `environments` line gives the reason a server is unavailable.
- An environment check that fails after every local check passed, at the check gate or after review, is now recorded as an escaped defect: a separate finding names the local checks that passed and asks the repairing Developer for one of the ticket's at most two `.factory/lessons.md` lines naming the local check that would have caught it, and the ticket records a suggested check, shown on the dashboard, for a local check that would catch it. Nothing is added to `checks` without the owner (#856).
- Four CodeQL alerts from the 1.4.1 release are fixed in code: the Git command description scans options one at a time instead of backtracking exponentially, the exclusive check owner record is staged with an exclusive create and mode 0600, Azure DevOps descriptions are stripped of tags until none remains, and the architecture word budget finds HTML comments by scanning for their markers.
- A project can now let the Verifier check the running app: the top-level `appEvidence` setting names a command that starts the app from the candidate and saves screenshots or text, and the Verifier reads them and cites them. It is off without the setting; `when` picks tickets under `paths` (default), all tickets or none, and `maxImages` (default 6) caps the screenshots.
- One pin file, `upstream.json`, names the exact versions (with checksums or digests where known) of Herdr Core, the Temporal CLI, Codebase Memory and the Temporal server, admin-tools, UI and PostgreSQL images. `ci.yml`, `npm run update`, the Herdr Core fixture and the Codebase Memory installer read it; `deploy/temporal/compose.yaml` carries the same pinned tags and digests, and a test fails when they differ (`npm run upstream:sync` rewrites them).
- Setup installs the pinned Temporal images and Codebase Memory instead of moving tags and the latest release (#901). In an installation that exists already, `npm run update -- codebase-memory` brings Codebase Memory to the pin, 0.13.0; a newer one is kept, and the command says so. The Temporal containers that setup created stay at the versions they have. Don't run `npm run update` without a step name there: it changes `package-lock.json`, and the next `crucible update` then stops (#1136).
- Windows CI records the Node, Herdr Core and backend CLI versions it ran, and each release's notes end with a **Tested with** section: what is pinned, and separately what Windows CI ran. Doctor and setup do not warn about version drift.
- `npm run upstream:check` lists pins with a newer upstream version (report only), for the weekly upstream bump described in AGENTS.md.
- A Temporal update compares the running server by `com.temporal.server.version` or its image tag (never the inherited `org.opencontainers.image.version`) and PostgreSQL by major only, and tells you to update Crucible to a release that pins the newer version.
- The Codebase Memory and Temporal CLI pins now hold a SHA-256 per release archive, and `npm run upstream:check` lists archives without one.
- A browser on the Factory machine can sign in to the dashboard from the signed-out page or the read-only note with **Sign in on this machine**, without running `crucible dashboard`. The dashboard grants it only for a loopback socket peer with no proxy header, the owner address as Host and Origin, and a single-use POSTed nonce; a remote origin, a phone or a proxied request still needs the link. The dashboard also confirms from the kernel's TCP table that the peer process runs as the dashboard's own operating-system user, and refuses another account, an unidentifiable peer or one Windows will not let it inspect, a superagent wake and a program started by a chat CLI (a worker or an agent). That last guard is not a boundary against code running as the same user: a detached same-user process or a same-user port forward (`ssh -L`, VS Code) passes, as such code could already read the owner key or run `crucible dashboard`; the boundary is the OS user. The account is read only when the button is used, without blocking the dashboard. It logs each such session and shows a dashboard notice for 24 hours that is stored with the session, so it survives a restart and `crucible dashboard --revoke` clears it. (#903)
- The dashboard autostart now queues one `Crucible: resume` digest for every connected superagent chat when the Factory boots after recorded downtime (a dashboard restart without downtime queues none), sent through the normal chat delivery (Claude, Codex and Copilot), so a chat learns of a restart without polling. It is sent once per absence: the chat's next heartbeat, reconnect or hold adds no second copy (a sent or read digest covers the absence before it), and an unreachable chat is logged, keeps the digest for its next contact and never fails the boot (public #55 item E, #905).
- `crucible update` records each applied update, and the resume digest says `Update applied: <from> -> <to>` and notes an expired dashboard sign-in (public #55 item D, #905).
- The boot digest measures the absence from the later of the chat's last delivery and its last `superagent resume --as`, and is not queued for a chat that read a digest after the downtime ended; the 5-minute autostart check no longer records detector silence on every run. (#905)
- A final review hold whose reviewer refused the same verdict again, even after its correction turn, on the same candidate, target and reviewer model and backend no longer offers a Re-check that would fail the same way (an unavailable reviewer, a wait for evidence and a Verifier stop to confirm keep Re-check): the dashboard shows no Re-check action, the superagent brief lists no `recheck` command, and a Re-check request is refused with the reason. The hold names what must change and keeps only the actions that can change the outcome (an amendment runs the review again, as does a different reviewer model or backend). Public #57 follow-up.
- CI: the `upgrade` job now updates a live install with a goal in flight. It installs the newest published release against a Temporal service started first, starts a goal on a scripted worker through that release's CLI, runs its `crucible update` to the candidate while the Developer works, and requires update to stop the worker and say the goal continues, the goal to keep its workflow id and run id and deliver on the candidate's worker, and the stuck-state oracle to stay clean after every step (#909).
- CI: `publish-public` now fails closed when it cannot list a CI run's artifacts, counts only the run's current attempt (`windows-legs-failed-<attempt>`, expired or not), and `--override-legs` adds a "Windows leg override" line to the release notes. The in-flight leg also stops the candidate worker unconditionally and treats a step that failed after recording `passed` as failed.
- CI: the `upgrade` job runs the owner CLI smoke (version, doctor, setup status, intake, superagent install and permissions with bare comma lists, schedule actions, dashboard, notify test) through the npm global `.cmd` and `.ps1` shims on one candidate install, once under pwsh 7 and once under Windows PowerShell 5.1, so shell quoting and shim problems reach CI before an owner (#910). Both legs are informational: a failed leg is named in a warning and the run summary, and `publish-public` refuses to promote past it without `--override-legs`.
- The Developer's fixed context for a one-file goal is measured and capped: `scripts/developer-context-size.mjs` prints a per-part size breakdown and `test/developer-context-budget.test.ts` enforces a ceiling (docs/ENGINEERING.md, Developer context budget).
- A Claude, Copilot or Codex Developer now lists only its own skills and the code graph skill instead of every bundled skill, drops the repeated raw check executable and arguments and a duplicated contribution-collection note from its assignment, and is told to read each file once and open a reference only when its trigger applies.
- Removing a project with `crucible project remove` (also with `--as <name>` under owner authority) now says when it keeps a superagent identity that was scoped to the project: the output reads `<name> is kept but has no projects now`, the owner action log records `scope ended`, and `crucible superagent list` flags the identity as having no projects until it is scoped again or removed. The same flag covers an identity whose project was never registered and a goal-scoped identity whose goal no longer exists (follow-up to #69).
- The Superagent page's action log is paged on the server (follow-up to #70): each dashboard refresh carries only the newest 50 rows and the entry count, the page asks `/api/superagent-log` for the entries it shows (20 at a time, **Show 20 more** reads the next page), and **Decisions and changes** / **Everything** filter on the server. A decision link to an older entry still opens it.
- Codebase Memory skips repositories with fewer tracked files (`git ls-files`) than `codebaseMemoryLimits.minTrackedFiles` (default 100; `0` indexes every repository). A skipped repository installs and indexes nothing, its roles are told no graph exists and read source with shell tools, and `crucible doctor` and `crucible setup status` report `skipped: small repo`.
- On Windows, a graph refresh runner orphaned by a hard worker crash (outside the worker's job object) is now found by the next worker for that invocation at its startup and at its exit and stopped, only when its recorded process id and creation time still match.
- A skipped graph refresh now reports the reason for its own lease attempt; concurrent attempts in one process can no longer read each other's reason.
- The Superagent page shows when the server last checked each superagent's reach (`Reach checked 12 s ago`) and marks the answer stale when that check, the page's last successful poll or the connection to the server is more than 30 seconds old (the age is measured against each response's own time, so an old snapshot served again after a failed refresh reads as stale), instead of presenting an old answer as current. The page still only renders the server's answer (follow-up to #72).
- Scope inference for an Azure DevOps tracker (public #79) also reads the work items linked to the repository's recent commits through their Development links (commit artifact links, one `GET commits` call with `includeWorkItems` from the remote-tracking tip, capped at 15 seconds and skipped on failure), not only pull request links and `#123`/`AB#123` mentions. Added a contract test pinning the `az devops invoke` shapes used by public #79-#81.
- A goal that ended before a superagent identity registered, and that the detector first observed after the identity's chat connected, is no longer listed as a missed chat message once past the pick-up time. Registration excludes earlier history for every listener, so the chat is no longer sent pre-registration endings (including failed or blocked ones) and is not owed them; each is recorded as skipped with that reason in the queue and the watcher log, and a later ending still reaches the chat once. An ending within two minutes of the registration counts as after it, because the ending's time comes from the Temporal server and the registration's from the host. Nothing needs clearing with `superagent brief` or `resume`. (public #83)
- The day-in-the-life random walk now overrides a ticket's decision with `crucible revoke --intake`, by the owner or by a superagent under owner authority (`--as`), waits for the revoked-decision hold to appear, and the stuck-state oracle reads the state after it; the ticket's way out ("Keep the acceptance" on that hold) is taken at the end of the walk. A seed that revokes replays a different walk after the revoke. (public #76)
- A chat turn that ends without answering your message is now held at most three times, then allowed to end, so a model that can't answer no longer loops and spends tokens. Your message stays open.
- The Verifier is asked for a file:line on a blocking finding where one exists, and for at most five follow-up notes. The dashboard shows five and says how many more there were.
- Add `REVIEW.md` for reviewers of Crucible's own pull requests: what failure means here, the known regression areas, the evidence a finding needs and what to skip. `AGENTS.md` points to it.
- Put a `REVIEW.md` at your project's root and the Verifier reads it at review time, from the base commit and the same on Claude, Codex and Copilot. It never lowers the blocking bar or the brief's acceptance.
- Role prompt audit: the Verifier contract, the planning contract and the native Orchestrator prompt are shorter (the Verifier contract drops the merge-review contract no production path assigns; the native Orchestrator no longer repeats its tools' own descriptions), freeing about 1,000 characters for the Verifier and 1,800 for the native Orchestrator under unchanged caps. `npm run prompt:budget` reports each capped prompt's size and room, and the prompt audit is re-run whenever the default worker model changes.
- A ticket resumed after an amendment (for example the owner keeping the acceptance after revoking a decision) no longer ends Blocked with "Amendment cannot reconcile unrelated publication ownership" when another goal is publishing to the same repository at that moment. The other goal keeps its publication slot and the amended ticket waits its turn (#946).
- Phone pushes are fewer and say what they are about (#952-#955): a warning pushes only after it has shown for two minutes and never if it clears first (starts and worker restarts no longer push "The Factory worker is down."), goals that end together and the idle notice are one digest push, escalations with the same reason queued together are one push, and every push names its goal and need (for example "Needs you: Use JSON" with the hold's reason and ticket) and opens that goal on the dashboard. **Hide goal names on the lock screen** in a device's notification settings keeps its text generic.
- The dashboard page shows the Temporal, worker, refresh-problem and not-answering warnings only once they have lasted a minute, and no longer adds a stale-state line beside the not-answering line (#958).
- Coming back to the dashboard tab or phone app after it was in the background no longer shows the not-answering line, the stale-state line or Offline while it reconnects: polls that failed while the page was hidden are not counted, the page says Connecting… until a poll answers (up to 15 s, then a server that is really down shows as Offline), and a page that fails to start says Offline only 15 s after it opened (#960).
- The public release script creates its scratch and tested-with download folders with `mkdtemp` (a new folder with a random name, mode 0700 on Linux and macOS, inside the per-user temp folder on Windows) instead of a predictable name in the temp folder. Code scanning no longer reports the vendored third-party skills, which stay byte-identical to their pinned upstream release, or file-data-to-request flows, which only read the owner's own settings and state.
- Internal: removed unused code (14 functions with no callers and the unused `src/temporal/replay.mjs`); no behavior changes (#970).
- Triage no longer applies anything on its own, and the setting for it is gone: `triage.autoApply`, its dry run, `crucible triage report`, the `autonomy` setting and the independent ruling review (the `rulingReview` role) were removed. The owner decides every ruling, split and narrowing the Orchestrator proposes, which saves one model turn per proposal. A tracker ticket found partly done keeps its whole acceptance instead of being narrowed automatically. A leftover `autonomy` or `triage.autoApply: false` is ignored; `triage.autoApply: true` is refused with a message naming the removal. Goals already running keep their old triage steps until they finish (#970).
- Internal: the ticket workflow is split into smaller modules; its Temporal-free decisions are plain functions with unit tests. Running goals replay unchanged (#971).
- Internal: the ticket workflow now states a running ticket's status (step, since, who it waits on, its hold) itself, and the portal shows that step instead of rebuilding it from events (#972).
- `crucible superagent answer <event>` answers every Needs you decision. Besides a hold's offered answers and rulings, it takes the item's ways out as `{"answer":"<way>","reason":"..."}`: `recheck` (needs the `recheck` permission, same fenced path as before), and `retry` (Run again) and `continue-dependants` (Continue), which are the owner's: a superagent needs owner authority for the project and the event's claim. The event is handled afterwards. The brief lists them under `ways`. Start, Dispatch as is, Discard and Dismiss stay their own commands.
- Removed: `crucible superagent recheck <event>`. Answer the event with a file that holds `{"answer":"recheck","reason":"<why>"}` instead.
- Now's **Work in progress** names a goal of several tickets by the goal's own title, with each live ticket's label before its stage, also when only one of its tickets is live (it showed that ticket's title).
- Now's **Up next** lists a goal whose plan is settled but waits for another goal to land, with that goal's title; it was only under Drafts. Both found by the portal walk (#974).
- New superagent skill `crucible-explore` (Claude, Codex and Copilot): on the owner's request or a reminder whose note names it, the superagent walks the journeys in a project's `docs/journeys.md` through a browser MCP server listed in one of its environment profiles, retries every suspected bug once from a fresh page, reports, and records each reproduced bug as a diagnosing-bugs request planned without starting. It only reads pages unless the profile is `unattended`, lists the browser tool as `write` and reaches an environment only the project uses (such as a local preview); `ask-first` profiles are never explored. Intake asks for or drafts `docs/journeys.md` for new apps with a user interface and keeps journeys current for user-facing features, with a scripted end-to-end test of each journey's main path. No new setting, role or scheduler.
- The dashboard is read-only: it shows every project, goal, ticket, Needs you and the superagents, and changes nothing. The owner acts through the superagent chat (or their own terminal), which runs the matching `crucible` command. Each Needs you card lists its ways out with their reasons, the recommended one first, and says "Answer in your superagent chat."
- Removed: the `/api/action` and `/api/project-removal` routes, Start work and its composer, reply boxes, Pause/Resume/Cancel, Approve/Decline, Override, Re-check, Run again, Dismiss and Discard buttons, Open Orchestrator, project archive and remove from the page, and every Superagent page control (pause, release, limits, permissions, owner authority, start grants, schedules, reset, remove). The `start-request` event is no longer raised, and `superagent complete --intake` is gone with it; registrations saved with that kind still load.
- Hiding a warning (**Hide**, was **Mark handled**) and dismissing release notes are kept in that browser only. `crucible notify handled <event>` closes a warning for everyone. Refusal and fix texts now name the CLI command instead of the dashboard page.
- The dashboard header shows **as of \<time>**: when it last read every ticket's status from its workflow, the same record the superagent reads (#977).
- **Needs you**, the first section of **Now**, names where to answer each item: **Answer in your superagent chat: \<Backend> chat “\<name>”** for the connected superagent chat that holds it, or **No superagent chat connected** with the `crucible superagent connect` command (#977).
- The dashboard's Superagent page opens with **Who answers for you**: each superagent's connection, chat, backend, when it last reached Crucible, permissions, owner authority and last three actions. While no superagent is connected or none reached Crucible in the last 24 hours, that one line sits on top of every dashboard page (#978).
- The dashboard's **Now** page lists the work in progress with one row per running goal: its stage, who works on it (agent role and model, the Runner for checks, Crucible for a merge, or nobody while it waits), how long it has been in that stage, and the goal's spend so far. It replaces the earlier per-ticket Running rows; a goal with several live tickets keeps one row that opens the whole goal (#979).
- A required check whose start Crucible observes now reads "running" in the ticket's status record, which the dashboard, the watcher and the stall checks share; before, the record kept saying "queued" until the check ended (#972).
- Stall checks decide whether a ticket waits on its owner or a pause from the ticket's status record; reports from a worker started before that record keep using their own fields (#972).
- The read-only dashboard shows **Since you last looked** on **Now**, right below Needs you: the goals delivered, the goals that failed and the actions a superagent took under owner authority since this browser last showed the page, each opening its goal or its action log row. The browser keeps its last look in local storage (a first look covers the last 24 hours); nothing is recorded on the Factory and there is no new setting.
- A push opens its goal with the need, the failure or the delivery at the top, on desktop and on a phone; a goal the dashboard no longer holds opens **Goal not found** (#981).
- The dashboard's ways out on a need no longer look like buttons, and leftover styles for removed controls are gone (#981).
- Crucible now supports a standard (non-admin) Windows account: setup and doctor print a `Windows account` INFO row (elevated or not) and, for a standard user, a "Needs an administrator" list with a request for IT per item (Docker Desktop and `docker-users`, long paths, Git, GitHub CLI), also in `doctor --json` (`rows` and `checks`), and an administrator's unelevated terminal is told to rerun elevated. The Docker engine fix names `docker-users`. Docker with bundled Temporal stays a supported option.
- Setup and `doctor --fix` offer, with the owner's yes, to install the pinned Herdr Core for the current Windows account, and the pinned Temporal CLI when Q3 is an unreachable loopback existing server (printing the `temporal server start-dev` command). See "Non-admin Windows account" in docs/INSTALL.md.
- The dashboard's Project page has a read-only **Rules** section (#989): rules by area with how each is enforced (check, pending or Verifier), one square per recent delivery (held, sent back then fixed, changed, not touched), each rule's page with evidence and history, Health over 30 days (sent back per week, who caught it, rules worth a real check, every configured check with its tool, runs, failures, flaky runs and time, coverage and mutation trends), Deliveries with a checks line per delivery, and a Changes feed of rule edits.
- Ticket check results now carry what coverage and mutation checks measured (line coverage, surviving mutants).
- The workflows keep only the current path of every replay marker and mark the markers deprecated, step one of retiring them (#990). Markers newer than 1.4.2 stay, so goals started on 1.4.2 or later carry over on update. A goal that no longer replays, because it started before 1.4.2 and reached a step changed since then, or because a late step took the old path during a dashboard read (#920), is named as a blocker by `crucible update`: let it finish or cancel it before updating.
- The superagent skills state each rule once: owner authority, start-grant re-approval (now also correct in the escalation guide and setup: with owner authority you re-approve it yourself), Re-check withheld, deferring a hold, chat connection, the resume digest and budget holds now live in one place and the other skills point there. The authority table leaves out "owner authority for all projects" where another grant also allows the command, and links its sibling references by name. Stale wording about dashboard buttons and a chat that cannot narrow is gone.
- The superagent has a quality setup guide (`skills/superagent/crucible-superagent/references/quality-setup.md`): which checks, invariants and evals to recommend for a project, in order of value, and how to set up an eval as an ordinary check. Setup, intake and the router link to it.
- A planned goal's final conformance review also reports `uncovered` behaviour: something the stage added that no configured check, invariant in scope or eval would catch if it broke. Each is filed as a follow-up ticket like drift.
- The Orchestrator gives a ticket that adds behaviour a model produces eval cases in its acceptance.
- Setup now offers the running-app check (`appEvidence`) for a repository with a user interface, next to lint and coverage, in `crucible init`, `crucible setup status` and the setup chat. It stays off until the owner says yes, and `"appEvidence": {"when": "off"}` declines it.
- When you ask for a pull request, the agent that opens it adds the running-app screenshots of the delivered version, through GitHub's or Azure DevOps's own upload. In a public repository it does so only when you ask for screenshots. GitHub needs GitHub CLI 2.99 or newer.
- `crucible status --intake <goal> <ticket>` and the Orchestrator's evidence name the running-app screenshots of the delivered commit.
- The README, introduction, install guide and reference describe the running-app check, what it costs and what it does not promise.
- Internal: shared types and helpers moved to lower modules, so the wrong-way imports between source folders are down from 81 to 8.
- Every source module now has its most costly rules written down, each with a test that fails when the rule is broken, and the linter covers more bug patterns and the dashboard's browser code. Developer tooling only; nothing changes for owners.
- Claude Opus 5.6 and Claude Sonnet 5.6 can be chosen for any role in Claude Code, and dollar budgets price them in Claude Code and Copilot. New setups propose Sonnet 5.6 for the Developer and Opus 5.6 for the Verifier, both at medium effort. They need Claude Code 2.1.354 or later; with an older version, setup proposes the 5.5 models. Cloud writers use Sonnet 5.6 when a request names no model. Existing projects keep their configured models.
- The bundled engineering skills from Matt Pocock are updated to 19 December. Grilling now asks for every fact to be looked up, and wayfinder for nothing to be left unspecified; Crucible still starts work once the request is settled. The Developer's test-first method now says that a mock may only do what the real dependency can, so tests are not written against behavior that does not exist.
- `npm run update:skills` no longer moves the bundled skills back to an older release when they are already past it.
- The Projects page draws a project as one graph to move and zoom, the same on a phone and on desktop. Each open request is a small graph of its own: its delivered tickets are one green start, then come the tickets at work and those that wait. The ring round a ticket grows with every step and closes when it merges. Planning, the final review and a question about the whole request have a dot of their own. Finished requests and the tracker's queue are one line each, so many small requests no longer stack into a tower and a long history no longer fills the screen. A tap on a ticket shows its step, repairs, waits and earlier attempts, and **Open full ticket** opens its story. Tabs switch between projects; **Hide delivered** and the stage columns are gone.
- The README opens with a **Features** section: what Crucible does in one line per feature, each with a link to more detail, and a **(1.5)** mark on what needs Crucible 1.5. Its four charts are redrawn with fewer boxes and one colour per kind of part, and stay readable in dark mode and on a phone.
- The README, the command reference and the other guides match the current product again, with new screenshots of the read-only dashboard. A test now fails when the words on a dashboard page no longer match its README picture.
- The setup command in the README and the install guide always names the stable release it ships with.
- New guide `docs/RULES-AND-CHECKS.md` ("Rule or check? How to choose"): what to record as an invariant, what to leave to a static check or test, with examples and a template. The README links to it, and so do the **Rules** tab and **This project's checks** on the dashboard's project page.
- The documentation and the dashboard now say when `full` checks run: on every change before the review, and again at merge. They said only at merge.
- Source files moved from one flat `src/` folder into one folder per module. Entry points and the files that installed releases reach by path stay where they were. A `crucible` command or chat bridge that was already running during the update may need a restart, and retained verification receipts are re-run once.
- On Windows, `crucible tray on` puts an icon next to the clock that shows whether the dashboard runs: green when it does, red when it does not. A click opens the dashboard, and starts it first when it is down. The icon is off until you turn it on. It starts again at every sign-in, updates with Crucible, and goes away with `crucible tray off` or `crucible uninstall`.
- With the experimental `CRUCIBLE_READ_GUARD=enforce`, the Verifier can open the screenshots, coverage and logs of the checks it reviews. Before, it was refused them and could review without the running-app evidence. In the default observe mode these reads no longer show up as would-be refusals.

### What to do after updating

- You don't have to cancel running goals: the update moves them to 1.5.0, or names the ones that must finish first. Close open Orchestrators before you update.
- Run `crucible superagent refresh-skill --tool <tool>` once for each tool your superagents use (`claude`, `codex` or `copilot`): it installs the new skills, and every superagent keeps its identity and scope. Then restart a superagent chat that was open during the update.
- Decide and steer in your superagent chat or a terminal: the dashboard only shows. Scripts that called its `/api/action` or `/api/project-removal` routes need the matching `crucible` command.
- If you use `crucible superagent recheck <event>` in a script, put `{"answer":"recheck","reason":"<why>"}` in a file and run `crucible superagent answer <event> <file>` instead.
- If a `crucible.json` or the global `config.json` holds `triage.autoApply: true`, remove it before you update: Crucible refuses a configuration with it, and with the global file that stops every project. A leftover `autonomy` setting is ignored.
- Projects keep the models they are configured with. To move one to Claude Opus 5.6 and Sonnet 5.6, update Claude Code to 2.1.354 or later and set the models in its `crucible.json` or in the [global CLI configuration](docs/REFERENCE.md#global-cli-backend-selection).
- Optional: `crucible superagent reopen on` opens your superagent chats again after a restart of Herdr or the computer, and `crucible tray on` shows on Windows whether the dashboard runs.
- Run `crucible doctor` and apply what it suggests.

## 1.4.2

### What changed

- `crucible intake`, `submit`, `delegate` and `run --intake` with `--as <name>` (or under delegated owner authority) now warn (in the text output and as `warnings` in `--json`) when the identity has no reachable chat, listening session (a running `crucible watch wait --as`) or automatic waking, and name the `crucible superagent connect --session "<current name>" --as <name>` step. They still start the goal. (public #85)
- When one of those commands starts work for an identity whose connected Claude Code chat is missing from a non-empty `claude agents --json` listing, Crucible records the chat as unreachable and makes the next delivery due at once, so the `chat-unreachable` banner (raised on the next poll) and hold routing no longer wait for a failed delivery; the watcher's own lookup then confirms it or clears it by delivering. An unreadable or empty listing, a timeout, the chat the command runs in, a chat that reconnected or received a message meanwhile, or a Codex or Copilot CLI chat (which have no listing) changes nothing. (public #85)
- The superagent skills tell the superagent to check that its identity is connected to the current chat before its first request or hold, to connect only when the status reason calls for it (not for a declined chat stage or a missing start grant), to find the session name itself, and to ask the owner before `--accept-messages`. (public #85)
- A `docs/invariants/*.md` file may now have intro text under its `# Title`; everything before the first `## ID` heading is ignored. Errors in these files name the real cause with the file and line: a mistyped heading such as `### LEDGER-001`, an invalid ID, or a file with no rule headings, instead of always saying "needs ## AREA-001 headings". (public #86)
- A candidate that changes a file in `docs/invariants/` and leaves the named rules unreadable is rejected by the Runner with the reason, so a delivery can no longer silently turn every named rule off. (public #86)
- One authority model (`src/superagent-authority.ts`) now says, for every command a superagent can run with `--as`, what it does, which grant runs it (a permission, owner authority for its project, owner authority on itself, owner authority for all projects) and its side effects. Authorization, the owner's notices and every refusal come from it: a refusal ends with "Who may run crucible <command> --as: …". (public #84)
- Owner authority is now separate from the listening scope. A project-scoped identity holds owner authority for other projects or all projects without widening where it listens, so acting once on another project (for example pausing another identity) no longer enrolls new events or raises scope notices. Outside the scope, owner authority reaches events only by ID and goals through `--intake`, and a revoke releases claims outside both the scope and the remaining owner authority. A start grant, also a self-approved one, stays inside the scope. Narrowing a scope no longer requires revoking owner authority first, and the dashboard's Owner authority list offers every project for a scoped listener too. (public #84)
- No self-lockout: under `--as`, an identity's revoke of its own owner authority must name `--project <id>` (or `--project "*"` for all projects), and removing its last owner authority needs `--confirm <name>`. Every permissions change prints the owner authority that remains (`owner authority: none` when it is gone). The owner's own `--revoke owner` without `--project` still removes all of it. (public #84)
- An identity closes the dashboard notices of its own owner-authority actions with `crucible notify handled <event> --as <name>` using any owner authority it still holds, also after narrowing back from all projects. (public #84)
- The superagent skills name every `--as` command at task level, and a new [authority reference](skills/superagent/crucible-superagent/references/authority.md) lists them all with who may run them and their side effects, plus the narrowing sequence, notices, default event kinds, missed events and the goal status fields. A test fails when a command or dashboard action has no model entry or no skill text, and ARCHITECTURE.md invariant 13 now requires that skill text. (public #84)
- A final reviewer whose verdict is refused for its own fields (a pass without its evidence arrays, conformance list or security section, an unnamed candidate) is asked once, in its own session where the backend allows it, to resubmit the verdict, before the final review holds. A ticket Verifier's verdict refused for its own fields gets the same single correction. (#61)
- A final review hold that still lacks the fields names them, the reviewer run and its verdict folder, and a reviewer pass with no findings that omitted only its evidence arrays offers **Integrate on the reviewer pass and the recorded evidence**, resting on the source review's recorded evidence. A Re-check that fails the same way now says so for every final review hold and points at that answer. (#61)
- **Integrate on the reviewer pass and the recorded evidence** is the owner's answer and is no longer recommended: a default superagent is not offered it and `crucible superagent answer` refuses it, while the owner and an identity with delegated owner authority over the project can choose it. The evidence it records reads "Accepted by owner on Verifier evidence of <ticket>: ...", and when the accepted pass no longer reads as passed on the second read, the next hold names why instead of quietly starting a fresh review. (#61)
- A multi-outcome goal's whole-goal final review offers the same answer, resting on each delivered outcome's recorded evidence, on the dashboard and through `crucible superagent answer`. (#61)
- The superagent brief now carries the final review hold's resume condition, so a Re-check that fails the same way is visible to the superagent; the production scenario for it asserted that text on the brief, which never had it, and failed on Windows. It runs on Windows only, where the contained check owner exists, and the same flow, including the goal-level one, is covered by Temporal tests that run on Linux. (#61)
- The verifier prompt again says to describe a class across examples and to keep method and revision details in `evidence`. (#61)
- The final review's Integrate answer reports `answer-accepted` instead of `recheck-requested` (#61).
- Codebase Memory graph calls (listing, indexing, deleting) no longer fail at a fixed 15 s or 60 s: they fail only when they stop making progress, with a stall limit that grows with the stored graphs and a generous ceiling. Configure them with `codebaseMemoryLimits` in the global config; setup and `crucible config` show the defaults. A failed existing-graph check is retried, and a worker whose graph is unavailable starts without the tools and is told so on every backend (#62).
- Retiring a finished goal's graph works on a large cache, and each cleanup sweep removes orphaned Factory graphs. `crucible doctor` reports the count and size of stored graphs and orphans, and `doctor --fix` removes the orphans (#62).
- The dashboard lists external branch tickets with a 60 s ref-listing limit instead of 4 s, so many refs no longer hide them (#62).
- A worker's startup graph indexing is also bounded by a quarter of the role's remaining deadline, so a slow index cannot use up a short role such as the final review (#62).
- A Codebase Memory call that is stopped ends its whole process tree on Windows with `taskkill.exe` without blocking, and falls back to a direct kill when `taskkill` fails. The CPU progress signal exists on Linux only; docs say so (#62).
- A role with no deadline of its own, such as the final reviewer, indexes at startup for at most 5 minutes instead of the full ceiling (#62).
- `crucible status` and `crucible status --intake <goal>` now show the goal's Orchestrator session IDs and whether each is live, and the superagent hold brief lists a ready `crucible send` line for an identity with owner authority (public #63).
- `crucible send <goal> <message.txt>` takes the goal alone: it picks the goal's one live Orchestrator session and names the choices when several are live. A goal on the Temporal route with no interactive Orchestrator answers that Ask the Orchestrator is unavailable and names the route that works (`crucible intake <project.json> <message.txt>`).
- `crucible send <goal> <message.txt>` derives its request ID from the goal, session and message, so re-running it after a pending answer never sends the message twice. `--request <uuid>` now works as documented and still sets the ID yourself (public #63).
- An Orchestrator session whose process identity cannot be read (a Windows failure) is reported not live instead of failing `status` (public #63).
- A new `crucible send` message that repeats earlier text ("continue") after the earlier one was delivered is sent as a new request instead of being reported accepted without sending; a re-run after a pending answer still reuses the request ID (public #63).
- A settled plan that waited on another goal keeps retrying its start after that goal is delivered, also when an update refused the first attempt, instead of ending as `Delivery admission stalled` (public #64).
- A stalled delivery start with no record of an issued workflow is issued again once before it ends, and its end names `crucible run --intake <goal>` (public #64).
- A planning event for a settled plan whose start ended carries a hold, and `crucible superagent answer` with `start` issues the start again; `crucible run --intake` does the same and otherwise names `crucible delegate` (public #64).
- `crucible run --intake` starts a settled plan whose start ended only for the owner or an identity with owner authority for the project; a superagent holding the default `restart` permission only restores the worker. A start the owner cancelled is not started again by `run`, a `start` answer or a superagent.
- A superagent's answer to the planning event of an ended start restarts it only when the decision is `start`; any other reply is refused.
- A start that waited for a goal and keeps failing after that goal landed no longer retries forever: retries keep the time of the first try, so it stalls, is issued again once and ends with the command that starts it. The window of an update in progress does not count against it.
- `crucible run --intake` with delegated owner authority refuses when the goal's project is not registered, instead of skipping the authority check. A superagent's `run --intake` on a settled plan whose start ended says the worker was restored but the start was not issued, and names the owner's `run --intake` and the `start` answer.
- `crucible land` accepts a delivered goal without a tracker whose settled ticket row has no tracker ticket, with and without `--outcome` when it is the only outcome (public #65). An outcome whose ticket binding is still pending is refused with a message saying so.
- `crucible doctor`'s consistency audit uses the dashboard's delivery check, so a squash-merged delivery (alone, stacked with other goals in one commit, or squashed with further edits that leave its lines intact) is no longer reported as missing (public #66). The two can no longer disagree on whether a delivery is on the target.
- A delivery that neither check confirms is reported as unconfirmed, possibly squash-merged together with other changes, with `crucible land <goal> <base>..<tip> --outcome <key>` to record it. A goal recorded that way is no longer reported by doctor or the dashboard.
- A worker recovering a goal's recorded deliveries settles a squash-merged delivery as well as one on the target by ancestry or patch ID.
- The audit and the worker's delivery recovery read the installation's main the same way the dashboard does, so a project whose target is not `main` no longer shows a delivery as confirmed in one and missing in the other.
- `crucible land --outcome <job id>` records a hand landing for a delivered conversation assignment, so the way out `crucible doctor` prints for one is accepted.
- A superagent with owner authority for a project can re-approve its own stale start grant and change its own permissions from its connected chat (`crucible superagent permissions <name> --grant start --project <id> --as <name>`, `--reason` optional), so a delivered goal that changed the checks no longer forces the owner out of the chat. There is no separate permission: owner authority for the project is enough, and the stale-grant notices name the route, or say the owner can grant owner authority (`--grant owner --project <id>`).
- A self-approval is never refused for what changed, including removed or weakened checks and a grant with no recorded check commands. It is refused only for another identity, for granting or revoking `owner`, for a project outside the identity's owner authority, and without `--as`. Because permissions are global, an identity changes its own permissions other than start only when its owner authority covers its whole scope (all projects, or exactly its one project). Every use is logged with its reason, the old and new values, the check commands before and after and any removed or weakened checks, and the owner sees a notice on the dashboard until it is marked handled.
- An identity with owner authority for one project can no longer grant itself `manage` (it pauses and resumes any superagent); only owner authority for all projects covers it, and the refusal names the owner's grant.
- A self-approval notice now starts with its action log entry, so a notice longer than the warning limit can still be marked handled; the self-approval hint carries `--state` like the owner's command.
- Removing a project with `--discard-unlanded` no longer runs `git reset --hard` in a worktree folder before Git has confirmed it is still that repository's own worktree. A registered worktree that lost its `.git` file (with the state folder inside another repository) is now reported as no longer a Crucible worktree and removal is refused, so an enclosing repository's uncommitted work is never read or discarded. Discarding now happens inside the guarded removal, under its lock.
- Untracked and ignored files in a worktree (a leftover `dist/`, `bin/`, an untracked source file) are listed in the preview and refused before any backup or step; `--discard-unlanded` deletes them too. `node_modules`, `.venv`, caches, `.runtime` and `.tools` still do not count.
- `crucible project remove <project-id>` removes a project completely, an archived one too (public #69): its registration, goals, tickets, holds, queued events, retained evidence, Crucible's worktrees and local `factory/*` branches, and the superagent grants, owner authority, reminders and scopes naming it. The repository, its files, other branches, remote, pull requests, tracker items and anything another project uses stay. `--dry-run` (with `--json`) lists what goes and what stays with counts and disk space and changes nothing.
- Removal is refused while a goal is planning, running, waiting or held, naming each goal and the command that ends it. Commits that exist only on a branch to be removed are listed in the preview and need `--discard-unlanded`. A database backup is saved first and its path printed. `--confirm <project-id>` repeats the ID. An interrupted removal is finished by running it again, and the ID can be registered again as a new project.
- A superagent identity scoped only to the project stays unless `--remove-identity <name>` (or the dashboard checkbox) names it. A superagent with owner authority for the project previews and removes it with `--as <name>`; the action log keeps that entry, and a connected chat without `--as` is refused.
- The dashboard has **Remove project** beside **Archive project**: it shows the same preview and asks the owner to type the project ID. The superagent skill asks the owner for an explicit yes after the preview.
- Removal deletes a worktree and branch in the repository the goal's own record names, refuses up front (before any backup or step) while a worktree has uncommitted changes unless `--discard-unlanded`, and keeps reminders and notes of other scopes that merely mention the project ID, listing them in the preview.
- The Superagent page keeps its right column short: open, claimed and escalated events come first and are expanded, handled events collapse into **Handled (n)** with one line each, and the action log is collapsed with its entry count and latest time. (#70)
- The action log shows the latest 20 entries grouped by day with **Show 20 more**, folds consecutive identical entries into one row (`watch list × 14`) and offers **Decisions and changes** (default, refusals always shown) or **Everything**. (#70)
- **Clear handled** hides handled events from the page and **Show cleared** brings them back, without deleting audit history or hiding an open event. Open sections, the filter and the scroll position survive a live refresh and a reload, and links to an event or decision open the section holding them. (#70)
- On Windows, stopping a refresh runner now terminates only the verified runner process instead of `taskkill /T`, which followed parent-pid lineage; what the runner started ends with the worker's job.
- The graph refresh after a Developer's commit no longer runs inside the commit hook with a 5.5 s budget. The hook records the refresh as running, starts a detached, lease-guarded process (inside the worker's job object on Windows) limited by progress and the ceiling like the other graph calls, and tells the worker which commit its graph is at against HEAD. The worker is never held up by it, and at exit it waits at most `hookRefreshSeconds` for a refresh still running and then stops it, so no process or lease outlives the worker. (#71)
- A refresh keeps its own receipt, `codebase-memory-refresh.json` (`running`, `refreshed`, `failed` with the error, `skipped`, and the commit the graph is at). The startup receipt stays as startup left it and now records its commit, so a graph that was ready at startup no longer reads `failed` after a refresh ran out of time. (#71)
- `hookRefreshSeconds` now defaults to 60 and only sets how long the worker waits at exit; `crucible config` and `setup status` say that the refresh after a commit runs in the background and report a value the ceiling caps. (#71)
- Workers are told the graph tool names as their CLI registers them and that each graph call carries the project named in the brief; the guard's reason for a rejected graph call names the project and the accepted arguments, and rejected graph calls are counted. Dashboard ticket and goal details show graph, native and shell reads per role, and `crucible doctor` warns when at least three recent workers had a ready graph and never queried it. (#71)
- The day-in-the-life test and stuck-state oracle cover a commit followed by a refresh, a refresh that runs out of time and a restart during one, and report a graph recorded as current at another commit than the worktree. The live run turns Codebase Memory on, adds a task where the graph is the natural tool, and reports graph calls per role with a finding when no worker queries a ready graph. (#71)
- A background refresh is alive, and stopped, only while the process with its recorded pid still has the identity recorded with it (and on Windows is inside the worker's job); a reused pid is never trusted or killed and the refresh reads as failed with the runner gone. Worker exit waits for the refresh no longer than the recorded deadline leaves, and stops it at once when no time is left.
- `crucible doctor` counts a superagent as reachable when its chat is connected and has reported no failed delivery, when it listens, or when it wakes automatically, using the same function as the Superagent page. A connected chat no longer fails **Superagent listeners** for lacking a heartbeat. The row says how each is reached (for example `1 of 1 reachable (chat connected)`) and, when goals run and none is reachable, names the fix for each superagent: resume, reconnect the chat, or connect a chat or run `watch wait`. `doctor --json` adds `superagents.reachable`. A chat that reported a failed delivery no longer defers the owner escalation of a hold (public #72).
- The coverage check now counts branches in coverlet Cobertura reports, which write `branch="True"`: the flag is read in any case, with `condition-coverage` of the form `50% (1/2)`. When the report summary declares `branches-valid` above zero but no branch lines can be read, the check says so instead of reporting missing branch data. The reader also accepts single-quoted attributes, a UTF-8 byte order mark and self-closing `<class/>` elements (public #73).
- `crucible setup status --verify-checks` runs a project's `mutation` check with `HERDR_MUTATION_FILES=[]`, as a delivery with no candidate does, and validates its stdout with the delivery's validator (one JSON array of strings, at most 64 KiB, within `maxSurvivors`), so a mutation command that exits non-zero without the variable is no longer reported failing. The result says it was verified with no changed files, not as a full mutation run. A declared `affected` check is verified with `HERDR_CHECK_BASE` and `HERDR_CHECK_CANDIDATE` set to the checked-out commit instead of failing for lack of them. Earlier recorded verification results of these two kinds are not reused (public #74).
- The dashboard's **Remove project** can remove a project whose worktrees hold only build output or other untracked, ignored or uncommitted files (public #75). The dialog shows a checkbox naming how many worktrees lose those files (and one for branches whose commits exist nowhere else), keeps Remove disabled until it is ticked, and sends the discard flag only then. The stray `null` under the preview is gone, and the preview text wraps on a phone.
- The removal preview no longer freezes the dashboard: folder sizes are read asynchronously, worktrees are inspected four at a time, and the dialog opens at once with "Building preview..." and waits up to three minutes instead of 30 seconds.
- Removing a project no longer times out after 30 seconds in the dashboard (it waits up to ten minutes) and surveys the project once instead of twice. A second Remove (click or command) while one removal of the same project runs is refused with "Removal of project ... is already running." Folder sizes are read by one bounded pool (8 entries at a time) instead of fanning out per folder. The dialog focuses the ID field, treats worktrees that are not Crucible worktrees any more as blocking, shows the preview again after a refused removal, and says what a non-JSON answer was.
- A superagent with owner authority now closes what the owner would click away (public #76). `crucible notify handled <event-id> [--reason <text>]` is the dashboard's **Mark handled** for a warning, notice banner or escalation: the owner runs it from a terminal, and an identity runs it with `--as <name>` under owner authority for the notice's project (installation-wide notices need owner authority for all projects). `superagent claim` and `superagent complete` also accept an escalation under owner authority for its project, including the identity's own escalations, which stay the owner's for an identity without it. Each is logged under the identity with `authority: "owner"`.
- Every owner action on **Needs you** and the **Superagent** page has a CLI route under owner authority. New: `crucible revoke --intake <goal> <outcome> <decision-id>` (Override), `crucible continue-dependants <goal>` (continue dependent tickets), `crucible schedule pause|resume <schedule>`, and `superagent release` of another identity's claim (logged under the identity with `authority: "owner"`). A test fails when a dashboard action has no mapped command (`src/dashboard-action-cli.ts`).
- Notices of a superagent's owner-authority commands and `idle` events no longer escalate to the owner for a missed pick-up: neither asks for a decision, and the notice stays on the dashboard until handled. A missed `idle` event closes once a newer one reaches the same identity (`supersede idle` in the action log), so they never pile up.
- A notice's project comes only from what Crucible recorded (the owner command's project, or a self-approval's project line), never from the identity's own `--reason`, so an identity cannot attribute its notice to another project; a banner naming another identity than its log entry is installation-wide. An escalation of a notice belongs to the notice's project.
- `superagent complete` on an escalation whose hold is still open closes it as the dashboard does, and now says that the hold is still open and how to answer it (`superagent answer` or Needs you); the log reason records it.
- A claim the connected chat made is accepted by `complete`, `answer`, `release` and `defer` from any of its shells after its lease lapsed, when nobody else claimed the event since (logged `renew claim`). Only the session that made the claim renews it: another chat or a wake of the same identity does not (the `expire claim` entry records a fingerprint of the session's run), and a renewed escalation claim keeps no handling deadline. A claim held by another session of the same identity is refused naming that session's run and lease, instead of "Claim this event in the current session before acting."
- `watch ack` on an escalation an identity's owner authority covers names the `notify handled` command that closes the owner's copy.
- A planning round of a human-facing skill route (grilling, grill-with-docs, to-questionnaire, wayfinder) is marked as the owner's: its `needs-owner` event carries `route` and `audience: "owner"`, the chat message shows `Route:` and `Audience: owner` lines, and the superagent brief carries `ownerRound` with the round's question numbers and leads its text with `Owner round: <route>, questions <n-m>.` Only the open question decides it: the Orchestrator now opens every routed round with `Route: <route>.` (markdown and case variants count), and a round that announces one of those routes, or asks in the grilling format (`❓ **Q1**`) without announcing another route, is an owner round. The request text, a route suggestion and its reply, and earlier rounds never make one, so a later to-spec round or a round with neither marker stays a plain planning question. Its question numbers are the `Q<n>` markers, else the numbered lines that ask something, never lists of facts or options. (#77)
- `crucible superagent answer` on an owner round takes only the owner's own decision for each question, `{"ownerDecisions":[{"question":1,"decision":"<the owner's own words>"}],"reason":"..."}`, one entry per question; a plain `decision`, a missing, extra or empty entry, continuing the request with `crucible intake ... <intake-id> --as <name>`, or `crucible send <goal> --as <name>` to its goal is refused, with or without owner authority, and the brief offers neither send nor a fresh intake while the round is open. ARCHITECTURE.md invariant 14, AGENTS.md and the parity section of `docs/REFERENCE.md` name the exception: owner authority relays the owner's decisions for a round, never makes them. The Orchestrator receives the decisions as `Q<n>: <decision>`, relayed by the named superagent. The owner's own answer is unchanged. (#77)
- The superagent holds and intake skills say to run an owner round with the owner in the chat: every question in full in the round's own format, never condensed into a summary or "accept all recommendations", then all decisions back in one answer. (#77)
- Every `crucible setup` command that saves `crucible.json` now also refreshes the stored project record, so a removed tracker or saved checks reach the dashboard and new goals (public #78). `crucible setup sync` resyncs the record after a hand edit, `crucible setup status` reports the difference as `repository.recordDrift` and names that command, and the tracker queue follows the project file's current `tracker` setting. A goal approved under older settings keeps them and no longer risks overwriting a newer record. `setup coverage`, `setup intake` and `setup sync` also start on a machine without the Windows installer.
- A setup command or `crucible setup sync` never moves the stored project's repository or target: a project file that names another one shows as `repository.recordDrift` with the fix (restore `repo` and `target`, or register a new project identity), and `setup sync` refuses it. Once a setup command has saved `crucible.json`, a record that cannot follow it is reported as a warning line instead of failing the command. `setup tracker scope` refreshes the record like the other setup commands, and a goal's refresh of an inferred record compares and writes in one transaction. (#78)
- An Azure DevOps tracker queue no longer lists every open work item of the shared project. It lists the tracker's scope (`tracker.scope`: a parent work item's subtree, an area path, a tag or a saved query) plus the work items this project's requests filed or bound; with no scope it holds only those, and the dashboard and `crucible setup status` say how to set one. (#79)
- `crucible init` infers the scope from the work items linked to the repository's pull requests and mentioned in its commits: their nearest common parent work item, else their common area path. `crucible setup status` shows it, and `crucible setup tracker scope <parent:<id>|area:<path>|tag:<tag>|query:<id>|infer>` confirms or changes it. (#79)
- Queued tracker items show the first line of their description in the Now queue's detail and tooltip. (#79)
- The Azure DevOps queue no longer puts work item ids on the `az` command line, where `cmd.exe`'s 8191 character limit on Windows made a scope of a few hundred items show as unavailable, and no longer drops items past 2000: the query is posted in a file through `az devops invoke` and the work items are read 200 at a time. The dashboard reads the filed or bound work items of the project's own goals only. (#79)
- Scope inference reads the linked work items in batches (one call per level of parents), takes a linked work item that the others sit under as their parent, prints its progress in `crucible init`, and gives up after 45 seconds. (#79)
- Azure DevOps ticket binding picks the work item type from the project's process instead of always creating `Issue` (public #80): `Product Backlog Item` on Scrum, `User Story` on Agile, `Requirement` on CMMI, `Issue` on Basic, or the `tracker.workItemType` in crucible.json (which must exist in the project). `crucible setup status` checks the type, the sign-in and the permission to create it at bind time (a validation call that creates nothing) and reports the fix under Tracker. A binding failure is reported once per goal with its fix; the goal's other tickets are not attempted and each stays local with a pointer to `crucible setup status`, not the tracker's error text.
- Azure DevOps work items close in their type's Completed state read from the project (`Closed` on Agile and CMMI, `Done` on Basic and Scrum) instead of always `Done`, and the queue leaves out Completed and Removed items; `tracker.closedState` still wins and `crucible setup status` checks that it is a state of the type. Acceptance after a close recognises the closed state. (#80)
- Only a definite binding failure stops a goal's other tickets: a missing CLI or extension, a type the project lacks (`VS402323`), a permission denial with its code (`TF237111`, `TF401027`) or a sign-in still missing after one retry. A passing error, also one mentioning permissions, fails that ticket only, and a failed read of the work item types is read again by the next ticket. (#80)
- `crucible setup status` limits each tracker `az` call to 15 seconds and reports a binding check it could not finish as `unverified`, not `missing`. (#80)
- Azure DevOps work items are created and updated through the REST API with the fields in a JSON file, never as command-line arguments (public #81). On Windows `az.cmd` runs through `cmd.exe` and its 8191 character line limit failed every long ticket body with "The command line is too long"; descriptions, comments and state changes now go through `az devops invoke --in-file`. A test creates and updates a work item with a description over 32 KB and asserts no argument is long, on every platform.
- The acceptance checkbox update names the project in its REST route like the other work item writes, and every `az devops invoke` body goes through one helper that writes it to a file. (#81)
- `crucible doctor` now warns on the "Codebase Memory use" row when at least three recent workers had a ready graph and made no graph call at all. Before, a worker that read no source counted as neither unused nor used, so eight ready workers with zero graph calls still reported OK. The warning names the projects and roles involved (for example `docs-site (Developer) x3`), so a small or Markdown-only repository can be told from a broken setup.
- The "Codebase Memory use" row now reads goal workers' receipts under the state's `native` folder, not only console turns, and names each worker by its goal's registered project instead of its worktree folder (always `work`). (#82)
- A connected superagent chat now receives every event its registration subscribes to, `goal-ended` included, in sequence. A delivered goal's ending was settled automatically as soon as it was raised, so it was never sent to the chat, and the chat's cursor then moved past it with the next message; the chat waited for delivery messages that never came. The ending is still settled at once and never escalates, but each subscribed identity's connected chat is now owed one message about it (as `State: delivered`, with its commit and nothing to claim), so every such chat gets it, and an identity without a chat is not offered it because another identity has one. (#83)
- A goal that ends while the chat is connected gets its own message; only a catch-up after a real absence folds endings into the `Crucible: resume` summary. (#83)
- The chat cursor never passes an event silently: an event in the chat's scope that is not sent is recorded with its reason in the queue and as a `chat-skipped` line in the watcher log. (#83)
- `crucible doctor` (Superagent listeners, `missed` in `--json`) and the dashboard Superagent page warn about a subscribed event older than the pick-up time that the connected chat never got, with the `superagent brief` and `superagent resume` commands that read it. Reading an event that way clears it from the warning; `superagent resume --as` lists them under *Never reached your chat*. Each chat lists its own oldest 200, and the dashboard warning keeps one key per identity. The superagent skills say so. (#83)
- A chat whose session cannot be found is not owed endings: they are recorded as skipped with that reason, so the chat route falls back and nothing waits forever. A paused identity's chat is sent its owed endings after the resume; an ending that has not reached its chat within 24 hours (paused time excluded) stops waiting and shows as missed. (#83)
- An event still open for the identity is never recorded as skipped when the chat cursor passes it, and an event closed by a pause says it was raised before the pause. An escalation the chat was already sent is not recorded as skipped when acknowledged. (#83)
- Updated dependencies: the Temporal TypeScript SDK 1.27 to 1.28, `@modelcontextprotocol/server` 2.4 to 2.5, `ws` 8.23.2 and other minor or patch updates, plus `playwright-core` 1.66 and `@types/node` for development. CI moves to `actions/checkout` and `actions/setup-node` v7, `upload-artifact` v7 and `download-artifact` v8.
- Development: a stuck-state oracle (`test/temporal/stuck-state-oracle.mjs`) checks after every step that each goal either moves or offers its holder a working way out, a three-day day-in-the-life test with a seeded random walk replays owner and superagent flows across nights, restarts, updates and pauses, and `scripts/day-in-the-life/live.mjs` runs the same storyline on real Crucible with real Claude workers. A clean live run is now required before a canary (docs/ENGINEERING.md "Day in the life").
- A Verifier or Developer killed by a power-off is run again and, for the Verifier, held for the owner, even when the new worker's dashboard reads arrive while the ticket recovers. The likely cause (our reading of the Temporal SDK, not a reproduced failure) is that a patch check made after a child's completion answers false in an activation the SDK flags as replaying, which ends the goal Blocked with no hold. These decisions, and the rerun of a vanished check and the retry of an incomplete final-review turn, are no longer asked of the patch check: the preparing Activity records them in the Review input of tickets, joint integrations, contributions, routed assignments and the final goal review, so a live task cannot take the old path (#920).
- A Developer can delete a scratch file it created: in change mode the worker guard admits `rm` (and on Windows `Remove-Item`, `del`, `erase`) of literal plain files (symlinks or junctions to directories are refused too) inside the assignment worktree, under the same target checks as a shell write (no globs, no directories or `-r`, no paths outside the worktree or in Git metadata). Other denied file operations now name the working route (the backend's own file edit tool, or `rm <file>`), so the Developer no longer reports a missing capability and ends the goal as a Crucible fault.
- A candidate whose project file (the one discovery picks: `crucible.json`, then the legacy `herdr-factory.json`, then `.factory/project.json`; matched case-insensitively on Windows) changed, or whose choice of file changed, must still load exactly as a start loads it before review: capture sends one that does not back to the Developer as a repairable finding with the error, so an invalid project file no longer reaches `main` and blocks every start. A candidate that deletes the project file, or leaves it with neither `checks` nor `bootstrap` (as a start refuses, unless the base already had neither), is sent back too. A project registered with an external config file is not gated, and one registered at a non-standard path inside the repository gates that file (#923).
- An invalid project check now names the check and the reason and lists the valid `kind` values (`test`, `affected`, `ci`); the Developer prompt lists them too.
- A superagent with owner authority now has the owner's parity (ARCHITECTURE.md invariant 14): with `--as <name>` it runs every command the owner can, when the owner asks for it in the chat. With owner authority for some projects it widens its own scope and owner authority itself (`crucible superagent scope <name> --all-projects --as <name>`, then `crucible superagent permissions <name> --grant owner [--project <id>] --as <name>`), so it no longer sends the owner to the Superagent page for a change it was asked to make. Refusals name those two commands.
- With owner authority for all projects it also changes other identities' permissions and owner authority, scopes, wake limits and sessions, removes identities (also with `project remove --remove-identity`), pauses and resumes listeners (lifting a wake safety stop), registers watchers and schedules for any registration, and runs the installation-wide `crucible pause`, `crucible resume` and `uninstall --stop-only`.
- Under owner authority for a project it answers worker prompts (`crucible superagent answer <event> <file> --as <name>` with `{"answer":"approve"}` or `{"answer":"decline"}`, as the dashboard's Approve or Decline; closes dev #904), closes tickets already satisfied or superseded on the tracker (`{"answer":"close"}` or `{"answer":"dispatch"}`), and grants its own first `start` grant for the project, not only re-approves it.
- Each owner command a superagent runs is logged under its name with `authority: "owner"`; a successful one that changes who may do what (permissions, owner authority, scopes, limits, identities, removed projects, watcher registrations, the installation-wide pause) also records `act as owner` with the command line and shows a notice on the Superagent page until the owner marks it handled. Superagents without owner authority are unchanged.
- On Linux and macOS, Codebase Memory setup now creates the runtime directory (mode 700) when `CBM_RUNTIME_DIR` names one that does not exist yet. Before, every graph call failed with "secure CLI coordination could not be created" and every role worked without the graph. Windows is unchanged.
- A superagent's event-free `crucible recheck --intake <goal> <outcome>` now claims and settles the open hold event like `superagent recheck <event>`, so it is refused while another identity holds the claim or a decision is pending.
- A required check whose process was killed by a power-off or a stop of the Runner (no result recorded) is no longer counted as a failed check, and the goal no longer sits at "Checks starting": the check runs again as a new invocation of the same candidate, at most twice more, before it counts as unavailable.
- At each worker start the owner records of serialized and exclusive checks whose owner process and job are gone are pruned, on Windows and Linux. A process that reuses the owner's PID after a reboot is not mistaken for the owner, and a record that a power-off left empty no longer blocks the check as "unproven; preserve it for reconciliation".
- The stuck-state oracle reports a goal that stays at "Checks starting" for more than ten minutes.
- The receipt of a check that ran again after its process vanished is accepted when the check's evidence is verified at publication, whether or not the check has a shared-resource admission. It was refused as a changed check contract, which left a goal whose checks had all passed Blocked with "Required check execution changed its contract".
- A Developer whose process was killed mid-turn by a power-off or a Windows stop now runs again in its retained worktree under a new invocation, for Claude, Codex and Copilot alike, continuing its stopped native session where one was recorded. The goal no longer ends Blocked with "The Developer ended interrupted with exit code unavailable, without a result" and no way out; the third interrupted run in a row holds for the owner with an offer to run the Developer again, and any run that ends with a result starts the count again.
- A Verifier whose process vanished after a restart runs again once; if it vanishes twice, the ticket holds for the owner with the offer "Run the review again", which runs only the review on the same candidate, with or without a goal route. The stuck-state oracle reports a goal that ended Blocked by an interrupted role with no hold.
- The planning turn lists the project's other open and recent goals (ID, title, status: planning, waiting, running, delivered, ended; at most 12) in its context, for every backend and the native Orchestrator. A request such as "once subtract is delivered, add divide" names that goal in `brief.dependencies` itself and waits for it, instead of asking the owner for a job ID every turn.
- A planning question that comes back after three identical answers in a row is no longer offered to a superagent: its brief says to escalate to the owner with `crucible notify escalate`, and `crucible superagent answer` refuses to repeat the answer, so the loop stops costing a full Orchestrator turn per round. The owner can still answer; a different answer starts the count again.
- A plan that names a goal of the project that is still planning, or waiting for its own go, as a dependency now waits for it like for a running goal and starts by itself once it is delivered. It returns to the owner only when that goal was dismissed, cancelled before starting, ended without delivering, or waits on the plan itself, directly or through other goals that wait on one another (a cycle of any length). The stuck-state oracle reports plans whose waits loop. A goal whose delivery start was cancelled shows as ended, not running, in the planning context.
- The repeated-answer cap counts the same answer to a question that stays unsettled whatever the question's wording (the live Orchestrator rewords it every round), and binds a superagent only: the owner's own brief and `crucible superagent answer` without `--as` keep offering and accepting the answer. The stuck-state oracle uses the same rule.
- The planning prompt again tells the planner to carry no facts over from another project, to leave tracker writes to the Factory, and to inspect project facts first and report them.
- A plan that waits for a goal it depends on is a success everywhere, not an error. `crucible superagent answer` (a `proceed` or `start` on a plan that depends on a goal that has not landed) exits 0, records the decision as handled and prints `<event> waiting on goal <id>` (`--json`: `status` `waiting`, `goal`, `title`, `message`); it used to exit non-zero with "Failed while applying the decision" although the plan then started by itself. `crucible delegate`, `crucible run --intake`, `crucible intake`, `crucible submit`, the dashboard Start and the native delegate tool return the same waiting receipt. A dependency that can no longer land still returns the plan to its owner as a refusal.
- The owner starting a plan that already waits on its dependency now answers the plan's go question, which used to stay open under a recorded answer.
- `crucible dashboard` and a concurrent owner `crucible intake` on a state with no dashboard record no longer both pick port 8240 and fail with "The dashboard could not verify ownership of its listener": a per-state launch lock makes the second launch wait and find the first dashboard.
- A planning reply that said it starts while still marking the owner pending (`start:true` with `ownerPending:true`) started delivery and left its go question open; the "start" answer from the owner or the admitting start grant then opened another planning turn on the running goal that never reached delivery, leaving "planning / Delivery not started yet". That answer now only closes the go question of a plan that already started.
- A settled plan whose reply does not start now always waits for the go, even when the reply called nothing pending, so it no longer settles as "Conversation settled" with nothing to answer.
- The stuck-state oracle reports a settled plan with no go, no start and no hold, and a go answer that opened no planning turn and no admission.
- `crucible superagent answer`, `recheck` and the other decisions no longer report a failure after they worked: when the answer itself closes the hold it was claimed for (the watcher clears the claim while the decision is applying), the decision counts as applied and is recorded as such. A claim taken over by the owner or another identity still fails.
- A planning hold that says "The Orchestrator could not write a case list after your answer" now takes another answer, from the dashboard's reply, `crucible intake` and a superagent's answer, which issues a new planning turn instead of refusing with the hold's own text. The hold stays open for a superagent after a repeated failure, and Dispatch as is and Discard remain.
- A superagent answer to a planning hold no longer reads the dashboard to look up answer ids it cannot offer, so a refused guess returns quickly and the claim's lease does not lapse before the correct answer.
- A Copilot Verifier whose process vanished (a power-off or a stop) was resumed in place with no limit, and with no launch record the resume failed for ever: the goal sat at "Verifier reviewing" with no running role and no hold, found by the day-in-the-life walk on Windows. It now resumes in place once; if it vanishes again it goes back to its ticket, which runs the review once more and then holds with **Run the review again**, as for Claude and Codex. A Copilot Verifier that ended with a recorded failure (its deadline, a stop during cleanup) or a stop still resumes its native session in place. A resume that finds a reviewer's manifest but no launch record, process or other launch evidence (a power-off between the two) has nothing to restore instead of retrying for ever, and keeps a required native predecessor binding. A relaunched check's receipt must carry a well-formed `-vanished-<uuid>` identity in its derived directory to match its required check.
- A superagent can claim, brief and answer an event in its registration's project and kinds even when the event was raised while it was not listening: it is enrolled at the identity's next command or heartbeat, a project it holds owner authority over is in scope, and a refusal names the scope rule and the identity (public #50).
- Crucible no longer sends a `Crucible:` chat message for an event the chat's `claim` would refuse (public #50).
- A connected chat's run comes from its chat session in every shell: `watchers.md` no longer tells chats to set `CRUCIBLE_SUPERAGENT_RUN`, and an explicit run that differs from the session's is refused at `claim` with a message naming the variable. Automatic wakes still set it (public #50, #55).
- A refused `claim`, `answer`, `release` or `complete` exits non-zero with `Refused, nothing changed: <reason>`; `--json` prints `{"status":"refused","reason":...}` (public #50, #55).
- A `goal-ended` event for a delivered goal is settled automatically as `auto: delivered, commit <commit>` (or `auto: delivered, as the Factory observed`) when the Factory observed the goal as delivered, is not sent to the chat as its own event and is never escalated (public #55).
- An escalation a superagent raises (`notify escalate --as S`) is never delivered to S as a claimable event. With no subscribed device it reaches S's chat once as a plain `Crucible: needs you` message without `claim` or `answer` commands; `notify escalate` and `doctor` warn about that, and `watch ack` prints `acknowledged <event>; owner copy kept open` (public #59).
- A `goal-ended` event for a delivered goal needs no pick-up, so it no longer escalates for a missed deadline, and an escalation whose source is such an ending closes on its own (public #50).
- `watch ack` and the superagent event commands apply one scope rule to escalations whatever their age, and a refusal now names what excluded the event, such as its project or goal (public #50).
- A superagent chat that connects with three or more waiting events gets one `Crucible: resume` message, the same digest as `superagent resume --as <name>`, instead of one message per event; each event stays claimable. Escalations, warnings, scheduled reminders, progress, start requests and resolved holds are never folded into it and arrive one by one, and a silence between a chat's own commands no longer triggers it: only recorded Factory downtime, an unreachable chat or a chat that connects after a long silence does, and `superagent resume --as` clears it (public #50, #55).
- `crucible update` and `update --dry-run` print `Still <step> (<elapsed> elapsed).` about every 15 seconds during long steps (preparing the target's workflow code to check running goals, activation), so a caller with a command timeout can tell progress from a hang. They end with one outcome line: versions, database backups and what restarted (public #51).
- `crucible update` prints a one-line summary of the changed files instead of the full list; `--verbose` restores the list (public #51).
- `crucible whatsnew` and the update output list the `changes/` entries added between the previous and the new canary, and point at the release page of the tag when nothing is listed, instead of "No release notes" for two canaries of one version (public #51).
- A Factory worker stopped by `crucible update` is recorded as an expected restart (`Stopped by crucible update to <version>`), so `doctor` no longer reports "exited with code 1, cause unknown" for it (public #51).
- A stale start grant now names what changed in the checks: `setup status`, `superagent list`, the dashboard and the intake refusal list each check added or removed, each changed command (`test command npm test -> npm run test:fast`) and each changed timeout or budget. New grants store the approved check policy; an older grant is matched against the last 50 commits of the project file on the target branch, else the status lists the current checks and says the approved commands were not recorded. Re-approval is still the owner's.
- A delivery whose commit changes the project's checks queues one escalation to the superagent holding the start grant and to the owner's dashboard, naming the goal, the change and how to re-approve, instead of the grant going stale silently. The delivery is not blocked.
- Checks the Runner passed in a Delivered goal now count as run in `setup status`. A check without a passing run is reported as having no passing run with its current command, and the readiness row for checks no longer says "Check commands are configured" while the check status says missing.
- The dashboard now sends pages opened at `127.0.0.1` or `localhost` to the per-install owner origin, so an owner session works from them; `doctor`, `setup status`, `dashboard --ensure` and setup/update output print that origin. `/api` and static files on loopback are unchanged.
- The signed-out page tells a wrong-origin browser where its session lives, shows a sign-in command that works (`crucible dashboard`), no longer renders a literal `nullnull`, and a browser without an owner session shows a read-only notice with owner actions turned off. `crucible dashboard --origin` accepts this computer's own owner origin.
- A superagent holding `recheck` re-checks a held ticket with `crucible recheck --intake <goal> <outcome> --reason <text> --as <name>` without an enrolled event; the action log records identity, goal, ticket and reason (public #56).
- A superagent with owner authority for a project asks the Orchestrator with `crucible send ... --reason <text> --as <name>`, and an identity releases its own claim made under an earlier run (public #54).
- Refusals name the missing permission or scope and the owner command or dashboard page that grants it; a changed start grant points to the dashboard one-click approval (public #54).
- Time the Factory was off or paused (the dashboard detector silent for more than three minutes, or `factory-pause.json` present) no longer counts against pick-up and handling deadlines, and a 15-minute grace period follows a boot or resume, so a next-day restart escalates nothing (public #55).
- A superagent that comes back after a real absence (recorded Factory downtime, an unreachable chat, or a chat that connects after more than 15 minutes of silence) gets one `Crucible: resume` message instead of one per queued event, and `crucible superagent resume --as <name> [--json]` prints the same read-only digest: Factory downtime, goals that ended with their verified commit, holds to decide oldest first with claim commands, holds that wait, stale start grants with the dashboard link, and the next action (public #55).
- The superagent skills tell a chat to run `superagent resume` first after a restart or an update and handle its digest top-down (public #55).
- A superagent that holds `recheck` can re-check a held ticket without an enrolled event even when it registered after the hold was raised or does not listen for that kind; another identity's live claim still refuses.
- `pause`, `resume` and `uninstall --stop-only` are refused from a chat connected to any named state, not only the default one.
- `resume` clears and restores every state the pause was written to, even when run with fewer `--state` names.
- A failed decision after its intent was recorded keeps its fence on an event-free `recheck`, and a decision superseded after it applied no longer prints "Refused, nothing changed".
- A final review held while another goal delivered to the target is no longer stuck on `Target moved while the final review waited for evidence`: Re-check now integrates the candidate onto the current target, re-runs the required checks on the integrated result and runs the final review once, with no owner action. Only a merge conflict that needs a decision becomes a hold, and it offers the Developer repair route. A Re-check that fails again for the same reason says what must change first. Public #57.
- A start refused because the plan depends on another goal no longer leaves the request showing "planning" forever. The request now shows `waiting on goal <id>` (`status --intake` reports `WAITING_ON_GOAL`), the start is retried automatically when that goal is delivered, and the request returns as a hold when that goal is cancelled, fails or never starts. The refusal names the goal ID and title, and an unstarted plan that depends on another goal is listed as waiting rather than under Needs you (public #58, #55 item G).
- A request that waits for a goal no longer starts a plan the owner never approved: a reply, amendment or other reset of the start ends the wait, the dashboard shows the wait only while the start is approved, and a re-planning request no longer logs an error every three seconds. The automatic retry also re-checks the start grant of the superagent that admitted the plan and returns the plan to the owner as a hold when it no longer holds, resolves dependencies from the store's delivered ticket settlement before the watcher's record, and opens one watcher queue per pass (public #58 review).
- `crucible pause` and `crucible resume` without `--intake` pause and resume the whole Factory without cancelling work (#60): goals are paused through their control signal, once-only steps are awaited by name, schedules and superagent listeners are paused, the autostart task is disabled (not deleted), and the worker, dashboard and Herdr worker terminal stop. `<state>/factory-pause.json` records the pause, `resume` restores only what `pause` paused, and `doctor` shows `Factory paused since <time> by <actor>`.
- `crucible uninstall --stop-only` no longer refuses with "Drain these goals": it pauses goals in flight like `crucible pause`, keeps the autostart task disabled, and `crucible resume` reverses it.
- Installation-wide `crucible pause`, `resume` and `uninstall --stop-only` are refused from a connected superagent chat; only a finished (`paused`) pause freezes deadline clocks and doctor; the pause record is written to and cleared from every `--state`, and each named state's dashboard stops.
- The README now opens with an architecture overview (superagent, CLI, dashboard, Temporal workflows, agent roles, Runner) and explains Crucible for the person running it: how superagents work (one overall superagent or one per project, how events reach them, what each permission allows, what always stays yours), a dashboard tour with screenshots, stable and canary releases, and the settings for quality gates (tests, lint, coverage, mutation), role models and personas, autonomy, budgets and capacity. Starting and steering work is described as the superagent's job.
- A connect-time chat summary no longer skips escalations, warnings, reminders or start requests that were raised before the summarized endings.
- A normal chat delivery clears the old silence gap, so a much later reconnect is no longer treated as a resume; `superagent resume --as` is documented as clearing the pending catch-up.
- A stable release can skip the Windows release smoke when the owner authorizes it: `publish-public --channel stable` now accepts `--override-smoke "<reason>"` like a canary, records the override and shows the reason in the release notes.

### What to do after updating

- Finish or cancel running goals before updating, as for any release.
- Run `crucible superagent install <name> --tool <tool>` for each superagent to refresh its skills; it keeps the identity.
- Run `crucible setup sync` once for each project whose `crucible.json` was edited by hand, so the stored project record matches it (public #78). `crucible setup status` reports any difference as `repository.recordDrift`.
- For an Azure DevOps tracker, set the queue's scope with `crucible setup tracker scope <parent:<id>|area:<path>|tag:<tag>|query:<id>>`, or let Crucible infer it with `crucible setup tracker scope infer`. Until then the queue lists only the work items Crucible filed or bound (public #79).
- Run `crucible doctor` and apply what it suggests, for example `crucible doctor --fix` to remove orphaned Codebase Memory graphs.

## 1.4.1

### What changed

- The dashboard still confirms a feature-branch delivery after the branch is merged into the integration branch and deleted.
- A redirected or rewritten feature branch, or a Git failure while checking it, stops the ticket for the owner instead of sending the Developer into a repair it cannot make. A changed policy file still goes back to the Developer.
- The Open Orchestrator button keeps its last prerequisite result while the minute-old result is rechecked.
- A failed `claude auth status` keeps its exit code and output as the error's cause.
- Give a new `intake` or `submit` request `--delivery-branch feature/json` to deliver locally on that branch. The project keeps its integration target. An owner can approve prefixes such as `"deliveryBranches": ["feature/*", "VR/*"]` once for a superagent's start grant. Repeat the branch name for follow-ups to the same pull request.
- A squash-merged delivery now counts as delivered instead of **Stopped** ("Delivery not confirmed") (public #39). The dashboard confirms it when a target commit after the delivery's base holds the whole delivered range: merging the delivered commit into it changes nothing. This also confirms several goals squashed into one commit, keeps the confirmation when later commits edit the same lines, and never writes to the repository (the trial merge uses a scratch object directory). Such tickets show **Delivered to <target> (squash-merged)**. `crucible land <goal> <base>..<tip>` also records hand landings for local tickets without a tracker; use `--outcome` when the goal has several.
- Stacked goals squash-merged together all show as delivered: when a later goal rewrote an earlier goal's lines, the earlier goal no longer stays **Stopped** ("Delivery not confirmed"). A delivered candidate of the same project that descends from it and is held by a target commit (merging it changes nothing) confirms it too (public #39).
- A connected Claude Code chat that is renamed keeps receiving events: each send reads the session's current name by its recorded session ID, retries once under the current name when Claude Code refuses the old one, and stores the name that worked.
- A chat whose session can no longer be found shows **Chat unreachable** on the Superagent page after the first failed send and raises one `chat-unreachable` banner with the exact `crucible superagent connect` command, instead of one "Pick-up deadline missed" escalation per event. Pick-up deadlines restart when the chat connects again or a send reaches it again, so a chat that comes back does not get a burst of escalations.
- Connecting again drops a replacement notice owed to the same chat under its old name, and a notice for a chat that no longer exists is dropped after one refusal instead of retrying for ever.
- `crucible update` and a restarted detector no longer report `goal-ended` again for a goal whose delivered state was already reported; only a real change of its final state is reported.
- An unreadable native ACL report during activation falls back to the PowerShell check, in the dashboard's periodic hook check as well as at registration, instead of raising a watcher ownership warning.
- Start work sent through the connected superagent keeps the Existing work item: the dashboard resolves it against the project's tracker as the direct route does (refusing what that route refuses), the `start-request` carries the resolved URL, and the chat message, the brief's `crucible intake ... --issue <URL>` command, the Superagent page and a missed request's direct send all carry it (#41, public #47).
- Start work and the other compose suggestions (Ask the Orchestrator, Re-plan) now go to the project's connected superagent when it holds the `start` grant. The composer offers **Send to <superagent>** and **Send to the Orchestrator directly**. The request is queued as a `start-request` event with its project, text and source ticket or goal, which the superagent completes with `crucible superagent complete <event> --intake <id>` so the dashboard links the request to the goal; only an intake that superagent started is accepted, and a request holding a credential is refused. Without a connected, reachable superagent the composer says why and sends to the Orchestrator; a missed pick-up deadline offers the direct send with the same text, which closes the request so a late pick-up cannot start it twice (#41).
- The goal's **Superagent decision** link now opens the decision: its card first, scrolled into view and focused, its Action log entry open and highlighted, with links to its event and goal. Links use a stable key (event and action) instead of a log position, an unknown decision says it is not in the recent action log, and the sign-in link keeps the page and query it was opened on (#41).
- After `/clear` in a chat window, `crucible setup status` now agrees with the owner-only guard: the same window is `chatHere: true` with the match kind (`chatMatch`), through one shared rule. The guard still treats a cleared conversation as the connected chat.
- An owner-only refusal from a connected chat names the identity and why the window counts as connected (session ID or process ancestry, including after `/clear`) and points to the dashboard Superagent page.
- The dashboard Superagent page grants a per-project `start` and re-approves a stale one with one click. The stale `fix` text and start refusals link to that page, with the CLI command as the alternative.
- A start grant approved while a project was a bootstrap repository is no longer stale only because the project's own delivered setup ticket declared its checks; any other checks change still makes it stale.
- Change an installed superagent identity's watch scope in place with `crucible superagent scope <name> [--project <id>|--all-projects] [--goal <id>|--any-goal] [--events <a,b>]`, or the dashboard's authenticated `superagent-scope` action. The token, permissions, connected chat and history stay. Narrowing releases the identity's claims and offers outside the new scope; widening offers the open holds it brings into scope. Only the owner can run it, and it refuses while owner or start authority remains outside the new scope. `watch register`, `watch unregister` and `superagent install` on an identity's registration now name this command instead of only `superagent remove`. (#43)
- Comma-list options (`--events` of `watch register` and `superagent install`, and `--grant` and `--revoke` of `superagent permissions`) accept commas, spaces or separate arguments, so an unquoted list pasted into PowerShell, which Node receives space-joined, registers instead of being rejected as an invalid event name. The error for an invalid event or permission now names the value it received, and a `--grant` or `--revoke` list that names nothing is refused (public #44).
- A goal that began in a repository without checks now gives its final review the checks its setup ticket declared, with the target as the review's base, so a passing review is a usable verdict.
- A final review verdict that cannot be used now says why (the candidate, the evidence, the conformance list, a moved target or worktree) instead of only "no usable verdict".
- A goal ticket's hold takes a free-form ruling from the owner, and now from a superagent with owner authority over the project, applied as the owner's. A scoped superagent's brief no longer offers a ruling there: it lists the accepted answers or Re-check and says to escalate the ruling.
- A superagent can park a claimed hold on purpose with `crucible superagent defer <event> --reason <text> (--until-goal <goal-id> | --until <time>)`. The goal must be running and the time must carry its zone. A deferred hold does not escalate as "Handling deadline missed", the dashboard shows "Deferred: <reason>", and a settled plan waiting on another goal moves out of Needs you and shows that goal. The hold returns as a normal event when the goal ends or the time passes (#46).
- A chat's identity can acknowledge an escalation it received with `crucible watch ack --name <name> <event> --as <name>`, so it is not delivered to that chat again; the owner's escalation and the hold it names stay open for the owner (#46).
- A request can name an existing issue or work item: `crucible intake ... --issue <id or URL>`, `crucible submit ... --issue <id or URL>` and the Existing work item field of Start work (public #47). With a tracker the goal binds that item of the project's own repository or organization, and the request text names it for the Orchestrator. With `tracker: none` Crucible stores and shows the URL as a link on the goal, without comments or state changes, and refuses a bare id.
- When the repository's remote supports a tracker but the project has `tracker: none`, setup status, the readiness findings and a fresh intake reply say the request will not be linked and how to configure it (public #47).
- The dashboard grids show a sortable Project column, filter Now by project, status and text, resize columns by dragging, and keep filters, sort and column widths across a page refresh (public #48).
- A ticket cannot dispatch while the project contract (`.factory/contract.yaml`, the plan's agreed copy first) has an open ambiguity naming it (#576). An open ambiguity has no `decision` and says what it leaves undecided with `about: input-format` or `about: state-model`. Planning settles it with a decision, confidence and alternatives, or asks the owner one question for that ticket; **Dispatch as is** releases it.
- Planning records a security-signals pass on the brief (`brief.security`: untrusted input reaching a model or shell, secrets, outbound network to arbitrary hosts, writes outside the workspace, public or private deployment, and `review: required|not-required` with the reason) (#576). When the review is required, a ticket Verifier's pass and the goal's final review count only with a `security` section covering every recorded signal.
- The final review of a planned goal is also its stage conformance review (#562): the Verifier reports drift, vacuous checks and scaling risks in `conformance`, and when the stage passes Crucible files each as a follow-up ticket in the project's tracker (local follow-ups without one). The dashboard lists them with the final review's follow-ups.
- New `crucible architecture check [directory] [--words <n>]` fails when `ARCHITECTURE.md` is over its word budget (`architecture.words`, default 500), so a project can run the budget as a fast check (#562). The architecture skill asks the foundation ticket for it, and for check scripts that enforce their own time budgets with a per-revision receipt (durations, peak memory, budget left) plus one growth estimate before a fixture implementation goes into unattended operation.
- `crucible triage report [--json]` measures the triage dry run: while `triage.autoApply` is off, every proposed rule, split or narrowing records whether Crucible would have applied it, next to the owner's actual answer, and the report gives the false-clear rate.
- Triage refuses a proposal whose text claims who settled it, contains invisible or bidirectional formatting characters the requirements don't use, or lists anything but line numbers in `amendsAcceptance`. A ruling review whose conflicts, overrules, cases or citations cannot be read no longer clears.
- The ruling reviewer receives the proposed amendment inside a fence it cannot close, marked as text under review.
- A project can declare its real environments once under `environments` in `crucible.json`: name, purpose, level (`unattended`, `ask-first` or `read-only`), the sign-in tool and account label, the tools that reach it and a cheap probe. Crucible stores only how to connect and refuses a profile that carries a password, token, key or connection string. `crucible env list [--json]` describes the profiles, `crucible env check <name>` runs the probe (an `ask-first` profile needs `--yes`, the owner's go), and `crucible doctor` shows each profile's probe. Superagents learn it from the new `references/environments.md` page once update refreshes their skill copy (`crucible superagent refresh-skill --tool <tool>` for an edited copy).
- A check can run against an environment profile with `"environment": "<profile>"`. The Runner runs it after the local checks pass: it proves the connection with the profile's probe, then runs the check's command from the candidate. A failing command is an ordinary finding for the Developer; an unreachable environment or a tool missing on the Runner is re-checked without using a repair round and then held for the owner's Re-check. Environment checks default to the full tier, run one at a time per profile, skip internal contributions, never run from setup status and refuse `ask-first` profiles. Their receipt is delivery evidence; Developers see them by name only and leave them to the Runner. The dashboard's project page shows them as `environment <name>`.
- New `investigation` intake route for a defect that shows in a declared environment. The planning turn lists each profile's level and read tools; the Orchestrator reads the environment through them and the probe only (never a write tool, and never an `ask-first` environment, which the owner checks), then replies with what it observed, what it ruled out and a proposed brief, usually a diagnosing-bugs ticket with an environment check that reproduces the defect.
- The dashboard's ticket detail shows a **Spend** section: the ticket's recorded spend and each repair round's, so an expensive repair loop shows before its round cap; a goal's detail shows the whole goal and each ticket. Dollars are marked estimated, with usage-unknown runs and runs in flight named.
- With a cost budget set, the Orchestrator's planning turn (and the interactive Orchestrator's context) names the limit and the spend so far, plans within what is left and says when a plan probably needs more.
- The superagent skills have a cost budgets page: where spend shows, what happens at 80 % and at the limit, and the owner's two ways out of a budget hold (raise the limit and Re-check, or stop).
- A goal's own row in the ticket lists is labelled **Goal** (a draft **Draft**) and named by its tickets' titles, never the Orchestrator's planning sentence.
- A goal shows Running only while one of its tickets is worked; with every remaining ticket queued or held it waits, named by that wait, and its row counts the queued tickets ("0 of 3 delivered · 3 queued").
- A finished owner hold step in a ticket's pipeline names the decision taken instead of "decided: a decision".
- The project graph opens at a readable size on a phone held upright; **Fit** still shows every node.
- The Superagent page keeps the same side margins as the other pages on a phone, and a superagent with automatic waking shows **Wakes automatically** instead of a grey "Not listening"; one that cannot be woken shows in red.
- The dashboard skips repeated credential scans for unchanged goal endings and defers routine history reads while nobody is viewing it. The watcher still checks live work, stalled work and unconfirmed deliveries. The first returning poll resumes history reconciliation.
- The dashboard can show goals while the Orchestrator startup checks are still running. A new Orchestrator waits for those checks.
- Dashboard launches and previews favor a smaller heap and avoid extra garbage collection while idle. The profiler uses the same settings and reports when CPU usage peaked. Rollback and test cleanup recognize the new launch options.
- The ticket pipeline explains every step. A step cut short while the ticket kept running now says why ("Stopped: your ruling arrived", "Stopped: the ticket waited for your decision", "Superseded by repair 2") and carries the ruling that stopped it, instead of a neutral dot.
- The pipeline has one lane per attempt ("Round 3 · repair 2"). Triage, ruling review, the owner's decision and a Re-check stay in the attempt they belong to; the separate Ruling, After your decision and Re-check lanes are gone.
- Worker activity describes shell commands in plain words (Running tests, Git diff, Reading src/a.ts) with worktree-relative paths, for Codex journal commands and Claude or Copilot commands without a description. The command as run is behind a Command toggle.
- The graph's ↻ badge reads "3rd attempt" and counts only runs that worked on the ticket; cancelled or never-started runs no longer count. Tapping it lists how each earlier attempt ended.
- Pause and resume a superagent listener from the terminal with `crucible superagent pause <name>` and `crucible superagent resume <name>`. A superagent identity can run them with `--as` once the owner grants the new `manage` permission (off by default). The action log names who paused or resumed each listener, and `crucible doctor` and the Superagent page show who paused it and when.
- Linux development (no change on Windows): check owner records move from `$TMPDIR/herdr-factory-checks` into the private job directory; lock and job files can no longer be left empty by a killed holder; abandoned locks are taken over by one waiter at a time; process identity uses the kernel boot ID instead of the wall-clock boot time; Herdr Core is found at its installer path before `PATH`; the Codebase Memory installer uses a private scratch directory; the npm path also fits `lib/node_modules` layouts; the verification policy hash covers the Linux job helper.
- Linux development: restart a running Crucible after updating, because Linux process identities changed format and locks or leases recorded by the old code look abandoned to the new code.
- A connected superagent chat can no longer act as owner by unsetting or changing Claude Code's `CLAUDECODE` and `CLAUDE_CODE_SESSION_ID` markers. `superagent connect` records the chat's Claude Code process, and owner goal, hold and permission commands without `--as` are refused below it whatever the environment says. Any command below a live Claude Code process without a session ID is refused while a chat is connected, and so is a Claude Code process that has `CLAUDECODE` but unset its session ID. Another Claude Code chat with its own session ID, a terminal and the dashboard still act as owner. A process detached from the chat stays outside this check.
- A Codex or Copilot CLI chat can now be connected as the superagent chat, like Claude Code (#779). Connect from the chat itself: Crucible reads its session ID from `CODEX_THREAD_ID` or `COPILOT_AGENT_SESSION_ID`, queues Codex messages with `codex queue --thread`, and delivers Copilot CLI messages through a user-level `crucible-chat` extension that connect installs (needs `copilot --experimental` and approving the extension once). Holds, the chat's own run, `setup status` and the connected-chat owner boundary work the same for all three CLIs; a Codex or Copilot CLI process above a command counts like a Claude Code one.
- `crucible send` now reaches Copilot CLI and Claude Code Orchestrator foregrounds as well as Codex ones, with the same request UUID binding and receipt checks (#786).
- `superagent install --tool copilot --launcher auto` now wakes one standing Copilot session with a built-in launcher (the same `--experimental --session-id` and `--prompt` flags Crucible's Copilot workers use, with the session journal as receipt), like Codex and Claude Code; no hand-written session-aware wrapper is needed.
- `superagent install` adds the standing superagent instructions for Codex (`AGENTS.md` in `CODEX_HOME`) and Copilot (`copilot-instructions.md` in `COPILOT_HOME`) as it already did for Claude Code, and `remove` takes them out. The block now applies only when the owner talks to the agent or it handles a watcher event, so Crucible's own sessions on that CLI ignore it; updating refreshes an existing Claude Code block.
- A wake whose launcher reports another session is now stopped instead of left running.
- Setup recommends models by one rule on every CLI: the general coding model for planning, triage and the Developer, and the CLI's strongest review model for the Verifier and ruling review, with effort following the model. Copilot's ruling review moves from `gpt-6.1-sol` at medium to `gpt-6.2-astra` (else Claude Opus 5.5) at high, its Verifier to high, and its default model to `gpt-6.2-sol`. Codex's Verifier prefers `gpt-6.3-astra` and starts at high. Claude Opus reviews at medium on Claude Code and Copilot alike. Saved setup answers are kept.
- Dollar estimates cover GPT-6.3 Astra, and GPT-6.1 Terra in Codex, and Copilot is now priced at GitHub's own AI Credit rates for its OpenAI, Claude, Gemini, MAI, Grok and Kimi models, so dollar limits now count Copilot Claude usage that was unpriced before. Setup status names the source of each estimate.
- Remote writers run on all three CLIs (#782). `remoteWriters.runner` chooses Claude cloud, Codex cloud or the Copilot coding agent (default Claude cloud); `remoteWriters.codexEnvironment` names the Codex cloud environment. Copilot writers get Crucible's guard as a cloud agent hook (`.github/hooks/crucible-guard.json`) and return their pull request branch with `crucible remote-run finished --branch`; Codex cloud writers return a diff with `--patch <file>`, which the Runner applies byte for byte on the run's guard commit. Codex and Copilot results are checked against the ticket's write scope again. Intake now also refuses submodule entries from any writer. Results from every runner pass the same history, protected-path and secret checks and local verification. Requests, the chat message, setup status and the dashboard name the runner.
- `HERDR_FACTORY_VERIFICATION_SLOTS` now takes effect. Checks launched through Herdr Core ignored the Runner's value and used the processor default (one long slot below 16 logical processors), so a raised slot count never let two checks overlap.
- `HERDR_FACTORY_DASHBOARD=off` now also stops a worker launched through Herdr Core from starting its own dashboard.
- Dashboard autostart survives a slow Temporal start, and doctor says why an unattended reboot can leave it down (#793). While Temporal is unreachable, `dashboard --ensure` retries with a backoff of 2 s up to 30 s for about 90 seconds per run, logging each retry to `<state>/dashboard/autostart.log`; the next five-minute run starts over. With bundled Temporal on Docker Desktop, doctor's **Docker start at boot** warning explains that Docker Desktop starts only at sign-in and names the fixes: a Docker engine that runs as a service, or the local Temporal binary as an existing server. A missing autostart task names the exact `crucible doctor --fix --install "<checkout>"` command.
- A prototype ticket on a project that has no checks yet is refused once instead of retrying forever (#794). Delegation refuses such a goal before any tracker ticket opens; a goal already running blocks that ticket with the refusal ("A prototype ticket cannot set up project checks; deliver the check setup first"), and its dependents wait as blocked, instead of the preparation retrying without end.
- Spend now tells runs that ended without reported usage from runs still in flight (#795). A worker or foreground turn that ends (passed or failed) with no usage from its provider, an invocation the Runner stops or cancels, and a settled remote writer are recorded as finished with usage unknown, and are no longer counted as admissions in flight; a resumed invocation counts as in flight again. `crucible status --json` reports `unreported` and `inFlight` counts, cost holds name both, and the Project page shows them as "runs usage unknown" and "runs in flight". Spend rows recorded before this change keep counting as unknown.
- Releases (pushes to `next` and `canary`) also run the full test suite, including the Herdr Core tests, on Linux in 8 shards. The result is informational; Windows CI stays the required check.
- Windows CI now enforces the coverage ratchet: `coverage-baseline.json` records lines 89% and branches 83.5% of `src/`, and a drop of more than 0.5 points fails the `ci` job.
- After an in-place target move, goals admitted before it keep their target: ticket comments and Run again read the goal's retained capture instead of the registered project, and worktree cleanup reclaims their worktrees against the branch they delivered to (also for feature-branch goals, including after the feature branch was merged and deleted).
- A plan approved before a target move but not started is refused at Start, bootstrap or not: start work again so it is planned on the new target. Console chat drafts record no target and follow the project.
- Run again and Continue dependent tickets on a goal from before a target move say the project moved, instead of a generic refusal.
- Setup status names the stale start grant of the asking chat's own identity first.
- Changelog entries go into their own files under `changes/`, so parallel pull requests no longer conflict on `CHANGELOG.md`. Canary notes include them, and `npm run changelog:fold` moves them into `CHANGELOG.md` before a stable release.
- Public Windows CI uses fewer runners per run: the dependency audit and the setup preview run in the `check` job and the coverage merge in the `ci` gate, so a run holds 19 job slots instead of 22 and waits for one runner fewer at the end.
- `node scripts/cloud-ci-export.ts --hotfix <commit>` puts an urgent fix first: it cancels the other container exports' CI runs, which rerun their cancelled jobs on their own once the hotfix run ends.
- A decision the owner revokes after its ruling was applied no longer lingers (#816, #817). Contributions that received the ruling rebuild their input without it before they run again, also after a resume, and the ticket's outcome lists only the amendments that still govern the delivery instead of reporting the revoked ruling as accepted.
- Canary publication accepts a passed `ci.yml` push run on the same tree as the staged commit (apart from the `PUBLISHED` marker), such as the CI export of the same private commit, instead of waiting for a second CI run on `next`. The release notes and release request name the reused run; stable releases still need the push run on `main`.
- A superagent can start the request its own `start` grant opened after the Orchestrator asks a route question. Before, its `proceed` settled the plan without starting it, the plan's hold told it to reply `start`, and Crucible then refused that reply as needing the owner. Now a planning reply from the identity whose start grant admitted the request, while the grant still holds the admitted checks and worker permissions, counts like the owner's: `proceed` or `start` starts the work. Other superagent replies still leave a settled plan for the owner. A planning hold's brief shows the `{"decision":...}` reply shape, and an answer ID on a planning hold is refused with that shape.
- The owner can delegate owner authority over goals to a superagent. `crucible superagent permissions <name> --grant owner --project <id>` from the owner's own terminal, or `--grant owner` for every project (also in the dashboard), lets that identity run goal and hold control under `--as <name>`. That covers starting, continuing and retrying requests, `delegate`, `amend`, `pause`, `cancel`, `land`, `project archive` and the rest. Its planning replies start work like the owner's. Each command is logged as `As owner` with its project. Under one project's delegation, a command must name that project, and the project file must still match the registration. Permissions, identities, watchers, schedules, the dashboard, setup and installation stay owner-only, so the authority cannot spread, and only the owner grants or revokes it. It is off by default.
- Delegated owner commands (`--as` under `--grant owner`) check the text their handlers read for credentials: JSON files after decoding escapes, `--retry-report` files too, and pipes or other non-regular files are refused. The reference now states that delegated `intake` and `submit` use the registered project file's current checks and worker permissions (#828).
- Commands run with delegated owner authority are attributed to the identity, not the owner: the holds they settle, the claims they override and their failures are logged under the identity's name with `authority: "owner"` (`as owner` in `crucible superagent log`), and the extra `owner … requested` row is gone. Refusals of owner commands in a connected chat are logged as `refused` (#828).
- The dashboard grants owner authority per project: the permission editor lists each registered project and "all projects" (a project-scoped listener only its own), instead of one checkbox that granted every project (#828).
- The owner's own `crucible superagent answer` without `--as` starts a settled plan, as `crucible delegate` does (#828).
- A superagent's planning start now also respects its listener's scope in the brief, and an answer to a dismissed planning conversation says it was dismissed instead of "The planning question changed" (#828).
- Starting a plan that waits for the go answers its question, so the goal leaves **Needs you** once it runs (#829, public #38). Before, **Start** in the dashboard, `crucible delegate` or chat `/implement` left the plan's "waiting for your go" reply as an open planning question on the running goal: the dashboard kept showing it under **Needs you**, the planning hold stayed open, and its superagent event stayed unhandled with no way to complete it. Now the owner's start closes the hold and every event raised for it, is recorded as the owner's answer, and sends a superagent holding the claim `hold-resolved`. A go-ahead reply such as `start` does the same when the Orchestrator still asks for the go. A refused start leaves the hold and its claim alone. A question the Orchestrator leaves open while it starts work on its own stays answerable, also after **Retry** of a failed start.
- Pausing and resuming a ticket while it waits on the revoked-decision question no longer drops the question: the ticket asks the owner again instead of continuing without an answer (#834).
- Dashboard actions that run a Crucible command (new goals, replies, starting or retrying delivery) are no longer refused as "would act as owner" when the connected Claude Code chat started the dashboard: the command drops the chat's Claude Code and superagent markers, since the dashboard's owner key already authorized it (#835).
- A superagent whose start grant admitted a request now starts its delivery when it answers `proceed` on a settled route question or `start` on a settled plan. Before, the plan was marked to start but no delivery workflow was admitted, so the goal later stopped as "Delivery admission stalled" (follow-up to public #37).
- New production scenario tests replay today's owner-reported flows end to end through the CLI, Temporal, the dashboard and the superagent's events: a start grant through route questions into delivery (public #37), the owner starting a plan the superagent was asked about (public #38), and moving a project with a running goal to a new target (public #34).
- A feature branch that is behind the integration branch no longer needs a merge before the next request on the same pull request or Run again. Crucible captures the commit where the branch forked and asks for a merge only when the integration branch changed a policy file (project file, architecture rules, `ARCHITECTURE.md`, coverage baselines) since then.
- A request refused after Crucible created its delivery branch removes that branch again, as long as nothing was committed to it.
- Delivery branches are checked against the registered project's `deliveryBranches`, which an owner's project file or a start grant records, instead of the copy a submission supplies.
- A failed Orchestrator prerequisite probe is rechecked after 5 s (backing off to a minute while it keeps failing) instead of a minute, and Open Orchestrator rechecks it at once.
- Setup and `dashboard --ensure` find the dashboard's listener on Windows builds whose netstat leaves it out (build 26220). Crucible now reads the TCP table through its Windows helper. A dashboard that still cannot be verified is stopped, so a retry no longer fails with `EADDRINUSE`, and the check waits up to 30 s for a slow first start (#863).
- When the dashboard fails, setup still registers dashboard autostart and installs the superagent skill, then exits 1 with the dashboard error. A setup that stops names the steps it did not finish; rerunning it with the same answers completes them (#863, #864).
- Setup run from a canary ref records the canary channel, so doctor shows it and `update` follows canary releases. The hand-over prints the channel (#864).
- `crucible init --github owner/name` on a repository whose origin already names that GitHub repository uses it and creates nothing. Init then registers the project, so `setup status <id>` and the start grant work right away. An origin that names another repository is refused before anything is written (#864).
- `setup status <id>` for an ID that is not registered yet reads the current repository when its `crucible.json` has that ID; otherwise it says the ID is unknown. A start grant for an unregistered project says that `crucible init` registers it (#864).
- New `crucible setup intake <suggest|auto|skip>` sets `intake.workflow`. Setup commands now say that they leave `crucible.json` uncommitted (#864).
- Setup is an interview that names every decision. A new question, Q16, asks whether the installed superagent may act as the owner for every project (cancel, pause, resume and re-plan goals, answer holds) before any chat connects; `all` grants it from the owner's terminal, and the default `ask` leaves it to each project's setup.
- Setup ends with **Setup decisions**: every answer with its source (asked, answers file, kept, stopped setup or default) and a line naming the defaults no one answered, also in `--dry-run` and when setup stops after it started installing. Setup refuses to grant owner authority from inside a connected superagent chat; an answer it could not apply keeps setup unfinished (exit 1) so the next run applies it.
- A setup that stops records its unfinished steps and the answers they still need. The next `setup` says where the last one stopped and offers those answers (the first project, the superagent and its owner authority) instead of silently skipping them.
- `crucible setup status` has a **Superagent owner authority** stage. Before the chat connects it asks for the owner's decision; once a chat is connected without it, it gives the command for the owner's own terminal or the dashboard. `crucible setup decline owner` records a no, and the chat stage asks to settle owner authority first.
- The superagent skills have a glossary of dashboard and `crucible status` words: how requests, intakes, goals, tickets and bound issues relate, every dashboard status label with its meaning and owner action, goal results, what happens to a cancelled goal's issues, event kinds and superagent permissions. The router tells the superagent to answer terminology questions from it instead of investigating, and a test fails when the dashboard gains a label, state, result, event kind or permission the glossary does not define.
- The intake skill no longer reads "Planning turn retained as intake <id>" as a failed turn: Crucible prints it before every planning turn. Only a reply starting "The planning turn failed:" with a non-zero exit is a failure to retry.
- The dashboard shows an attempt the Runner sent back before any review (uncommitted or untracked files, a broken Developer report, a check-policy repair) as a failed Developer step with its reason and duration, instead of a bare Developer step or a phantom Verifier rejection. The current step reads "Sent back before review; the Developer repairs its submission", and repair counts name it "sent back before review", never "rejected by Verifier".
- `crucible update` keeps running and paused goals. It replays every open workflow of each goal on the new release's workflow code (again just before the worker stops), then the new worker continues the goals; a role that was running starts again, and steps that may run only once are awaited first. A worker protocol change or a history that does not replay is reported as a blocker instead, and `--dry-run` runs the same check (#870).
- `crucible update` treats a release that contains the installed commit as an upgrade. Setup from a canary tag records that canary's version (such as `1.4.1-canary.20261211.5`) instead of package.json's `1.4.1`, which made the next canary look like a downgrade (#871).
- `crucible update` checks running goals, the dashboard port, command links, disk space and the release direction before changing anything and names every blocker at once. `crucible update --dry-run` runs those checks and changes nothing (#872).
- An update run from a newer release (`npx "github:VAR00000/crucible#<tag>" update --install …`) checks the dashboard port with its own code, so an older installed release's port check no longer blocks it (#872).
- A failed update says the previous release is still installed and how to restore its worker and dashboard. `crucible dashboard --ensure --no-open` is accepted (#872).
- The superagent skills say to report a submitted request and stop: Crucible messages the chat, and `crucible status` is the one supported progress check. They say how to retry a failed first planning turn (#865).
- A fresh setup now records the published canary it installed before its dashboard may record the release. The dashboard could record it first, from package.json alone, so a canary install showed `1.4.1` instead of its canary version (found by the upgrade-path CI, #875).
- Public Windows CI now tests the real upgrade path from published releases: the upgrade job also installs the latest canary from its tag (checking that setup records the published canary, not package.json's core), updates it to the candidate with that canary's own `crucible update` (dry run first), and runs the candidate's updater through `npx` from its Git tag against an installed stable. The dashboard must come back on the candidate after each update (#875).
- `publish-public` checks the release sequence on the real tag list before staging and tagging: a tag that does not sort above a published release on its path is refused, and it names the older releases whose own update needs the one-time `npx` route (#875).
- The dashboard shows a ticket without a tracker issue by its title once. It no longer repeats the title in the ticket number column in code font, which pushed the real title off the row.
- The **Running** and **In progress** chips explain themselves on hover, and the graph legend and glossary say the same: Running means an AI agent is working on the ticket; In progress means no agent is working right now while Crucible itself runs a step such as a check or a merge.
- Canary release notes list only the changes since the previous canary; the version's full list sits folded below them.
- Project limits follow linked worktrees; when several projects share one repository, the tightest of their caps applies. Busy reservations queue work, slot releases retry a busy reservation store, and timed-out checks have a bounded recovery window. Historical CI keeps the policy recorded for its delivery.
- The dashboard has a refreshed look on desktop and phones (the "Ember" design): warmer accent colour, larger metric cards with coloured section markers, rounded status chips and softer surfaces. On phones, ticket titles in Now wrap in full instead of being cut off, with status and time on their own line beneath. All controls and behaviour are unchanged.
- On Linux, store-only intake before Git setup now recognizes Git's file system boundary message. A broken Git pointer still blocks admission.
- Projects can keep named rules such as `## LEDGER-001` in `docs/invariants/*.md` alongside numbered rules in `ARCHITECTURE.md`. Moving a named rule between files preserves its identity.
- Crucible blocks startup when Claude’s sign-in command fails, even if its output reports success. A signed-out response still directs the owner to sign in.
- Linux checks now report the configured path of an unreadable Temporal CLI before running the test command.
- Crucible's messages reach the connected Claude Code chat without an approval prompt. Claude Code held each one because Crucible's headless sender and a chat that bypasses permissions are in different permission-mode classes. `crucible superagent connect --accept-messages`, which chat setup offers with the connection, sets `crossSessionInbound` to `accept` in the owner's Claude Code user settings when it is unset (this accepts messages between all their Claude Code sessions). It keeps an owner's `hold` or `refuse` and reports it instead. Connect without the flag, and `crucible setup status` run from the chat, say how to accept when the chat would still hold Crucible's messages. Existing installs: reconnect with `--accept-messages`, or run `/config` in the chat and set **Messages from your other sessions** to accept.
- A superagent start grant no longer goes stale silently, and a project can move to a new target branch in place. When the target, checks or worker permissions move after the owner granted `start` (for example the target changes from `main` to `dev`), `crucible setup status` stops reporting that the superagent may start work, and `superagent list` marks the grant `stale`. Both name each changed field and the owner's re-approval, so the owner acts before the next request instead of after it fails. Intake and grant refusals name the same fields (`target main -> dev`, `checks`, `worker permissions`). Re-approving moves the same project to the new target, goals included; goals admitted before the move keep delivering to their approved target, also after a restart. `intake` and `submit` pick the registered project whose id the project file names when several records claim the same `crucible.json`.
- Overriding an Orchestrator ruling right after it is made now removes it from the Developer's brief. Before, a ruling revoked before it reached the brief was still written to the ticket's findings ledger, so the Developer kept following it.
- On Windows, integration reuses a candidate's passing check again instead of running it a second time. The reuse probe now sees the same `PATHEXT` as the launched check, so their environments match.
- CI fails on high and critical advisories in production dependencies (`npm run audit:deps`) and reports development-only ones as warnings. `audit-allowlist.json` accepts an advisory that does not affect Crucible, with a reason and an expiry date at most a year ahead. A weekly `Security` workflow runs CodeQL `security-extended` scanning and fails the audit on a registry outage, which CI only warns about. Dependabot proposes weekly grouped npm and GitHub Actions updates in the development repository.
- Two patterns no longer hang on crafted input: the export-list scan behind ticket evidence (a file with an unclosed `export {` followed by runs of `*//*` took minutes) and the Git commit detection in the codebase-memory hook (repeated quoted `-c` options). `terser` is updated past a moderate advisory.
- Project setup offers lint and coverage. `crucible init`, `crucible setup status` (`checks.suggestions`) and the chat setup suggest a linter and a coverage command for npm, Python, .NET, Go and Rust projects. A suggestion names a tool the repository already declares, or says what a ticket must add first, so setup never saves a command that cannot run. A new top-level `coverage` setting runs a command that writes an LCOV, Cobertura or Go report. It can require `minLines` and `minBranches`, or ratchet against a `baseline` file read from the target branch, and saves with `crucible setup coverage`. The check retains `coverage.json` with total and changed-file coverage for the Verifier, and a ticket without it shows `coverage: not configured`. Nothing changes for existing projects until the owner opts in.
- CI now runs the Herdr Core tests instead of skipping them: the test harness installs a pinned, checksum-checked Herdr Core on hosted CI and fails the run when it cannot. `npm run update -- herdr-core` installs the same fixture locally.
- Role prompts and skills cover scoped invariants: the Developer is bound by a scoped rule wherever it touches that scope, standalone code review applies a rule only when the change touches its scope, and setup-mode architecture adds `scope:` lines. Crucible's own new invariant 13 requires every behavior change to update the prompts, skills, superagent references and owner docs in the same pull request.
- Crucible's own checks lint the code and measure test coverage. `npm run check` runs Biome's bug-catching rules (floating and misused promises, unused code, unreachable code, `==`), and Windows CI merges coverage of `src/` from all suite shards, uploads the report and fails when line or branch coverage drops more than 0.5 points below the committed baseline. `npm run coverage` measures locally.
- An architecture invariant can name the paths it applies to with a `scope:` line under it in `ARCHITECTURE.md` (directories end in `/`). The Developer gets every invariant with its scope; the Verifier gets the global invariants plus those whose scope matches the candidate's committed changes, under their original numbers, and the rest by number and scope. It must report each supplied invariant, and reports on the others are ignored. Files without scopes work as before, and an invalid scope warns and keeps its rule global. The dashboard shows each judged invariant's scope and the ones left out. The architecture skill drops its fixed "5 to 10" rules for as few reviewed rules as the project needs; rules a check fully enforces don't count.
- A stable release can be published without tag push or release rights too: after the release pull request merges, the publisher requests `v<version>` for the merged commit on `main`, and the Release request workflow checks its `main` CI push run, pushes the tag and creates the Latest release.
- A canary can be published without tag push or release rights. When the staged commit carries `.github/workflows/canary-release.yml`, `publish-public --channel canary` verifies the release, then pushes a `release-request/<tag>` branch holding only the scanned release notes. The public repository's Release request workflow checks the request and green CI again, fast-forwards `canary`, pushes the tag, creates the prerelease and deletes the branch; `--wait` follows it until the release exists.
- The release publisher uses only GitHub's REST API, so it can open, check and merge release pull requests and create releases where the GraphQL API is unavailable. It stops watching a release pull request at its first failed check, and it refuses a `CHANGELOG.md` with entries under `## Unreleased`, which release notes would leave out.
- Dollar spending limits now work for Claude workers: Crucible estimates Claude spend from token usage at Claude model prices, so goal and daily dollar limits warn and hold. Setup status recommends dollar limits for Claude models and says dollar spend is estimated, `crucible setup budget` refuses a dollar limit for a model without a price, and the dashboard labels dollar spend as estimated and warns once a day when a dollar limit meets usage it cannot price.
- A throwaway prototype no longer lands its code on the project's target branch. The Orchestrator marks the ticket `prototype:true`; the Developer builds and runs the prototype in its artifact directory, outside the worktree, and a candidate that changes anything but a decision note under `docs/prototypes/` is sent back for repair.
- The chat superagent picks grill-with-docs when the repository has a glossary or ADRs, answers a structure question with options and a scoped refactor brief, links the primary sources of a research answer, and records approved work in Crucible at once instead of keeping it in the chat.
- A Developer notes as a follow-up any input its ticket does not name: one a recorded rule decides follows that rule, and one nothing covers keeps its current behaviour instead of gaining an unrequested rule.
- Warning events carry the dashboard's own warning text and its key, so the chat can say which warning appeared.
- A Claude Code chat keeps one superagent claim across its commands without setting a run UUID, so a retry no longer locks itself out until the claim expires.
- A superagent with a start grant can retry its own request when the first planning turn never started, for example after the worker failed to launch, instead of opening a new one.
- A connected chat superagent can no longer act as owner. Without `--as`, goal and hold control (`amend`, `pause`, `resume`, `cancel`, `narrow`, `delegate`, `run`, `recheck` and similar), `superagent answer` and permission changes are refused in that chat, even after the person says yes there, and the refusal is logged. Other chats and terminals still act as owner. The check relies on Claude Code's session markers, so it stops the chat from slipping into owner context but is not an operating-system boundary.
- A ruling the person types in the chat can answer a held ticket: the superagent sends it as `{"decision":"..."}`, and Crucible records it and applies it as an amendment. This needs the new `amend` permission, which setup now recommends granting with `start`. **Breaking:** free-text ticket answers used to pass under `answer`; existing identities need `crucible superagent permissions <name> --grant amend`. The superagent brief says whether the identity can do it.
- The Verifier no longer rejects work for a failing run that cannot exist. For a new module, a stub that fails on its assertion counts. For a rule or invariant that already holds before the change, a labelled deliberate break of the finished code, shown failing and then passing, counts.
- Setup status names the installation's skills directory, so the chat superagent reads each intake route's method there instead of searching the disk and falling back to memory.
- Setup recommends `node --test` for a repository whose test files use Node's built-in test runner, even without a `test` script.
- A small request that names what to add and where, such as "Add sum(a, b) in src/math.js with a test.", starts without a scope confirmation.
- Granting a superagent `start` for a project without Codex workers no longer needs a signed-in Claude or Copilot CLI; the CLI only has to be installed.
- Setup status and the dashboard show why a config file fails validation, such as a missing `checks` list, instead of only `Error`. File system errors still show no path.
- The setup walkthrough describes a declined stage in plain words, such as "Tickets stay local." or "No spending cap."
- Setup status no longer reports the chat stage as done for a Claude Code chat that is not the connected one. It says that the project's holds go to another chat and how to move them to the current one. A superagent that tries to continue an intake with a start grant is pointed to the open hold to answer.
- A failing required check always gets at least one Developer repair, so a Developer's conflicting-requirements report reaches the owner as a decision instead of a Re-check prompt. A check stop that reaches the owner without a triage is triaged first, a missing tool as a setup problem, and Re-check confirms the worktree still holds the checked candidate.
- A ticket resumed after an amendment no longer fails because its instructions carry the findings ledger.
- When the superagent brief or the dashboard cannot read a goal's workflow, the goal is shown as unknown with the reason: the unreachable Temporal address, the missing run ID, or the first line of the read error. An admitted goal without a readable workflow is no longer shown as Starting.
- Final review now notices when a pytest test tagged for a contract invariant through a `@pytest.mark` marker is renamed or removed, and reviews that invariant, as it already did for JavaScript tests.
- The chat superagent routes build and fix requests through Crucible, including in fresh Claude Code chats.
- New project instructions identify the Crucible workers responsible for implementation and verification.
- Setup discovers the current Claude Code chat automatically and reports when the last verified message arrived.
- Setup saves and validates checks, spending limits, local ticket settings and declined stages.
- Chat uses plain-language updates and links to the project or ticket so you can follow progress.
- Setup status opens a path to the Project page by starting the dashboard when needed.
- Repositories with inferred checks and recorded invariants can finish setup in one confirmation.
- Publishing waits for GitHub to report a newly pushed tag and the release pull request's checks, and requires every check to pass instead of only required ones.
- When publishing fails after a push, it prints the exact command that resumes the release.
- Publishing refuses a canary that is not newer than the latest stable release and never numbers a same-day canary below one tagged on a later day.
- The release smoke names the role, its configured and expected model and effort, and the profile file when the smoke profile uses an unapproved model.
- Setup with Claude proposes Sonnet as Developer and Opus as Verifier and ruling reviewer, all at medium effort; cloud writer sessions run on Sonnet at medium effort.
- Owners can connect an installed superagent to chat without loading a token into the shell.
- Reinstalling a superagent with the same tool and scope refreshes its skills and keeps its identity.
- Setup status names the state directory and flags superagents without a connected chat so owners can remove unused identities.
- Project setup grants its superagent permission to start work and shows that grant in setup status.
- Intake refuses owner authority from a connected superagent chat that omits its scoped identity, including chats connected without a Claude Code session ID.
- Setup keeps bootstrap for empty repositories so the first ticket can declare checks alongside the code.
- Setup runs each newly saved local check once, reports its failing exit code, and does not mark a check done before it has run.
- Setup is not complete until the connected superagent may start work for the project.
- Codex and Copilot dollar limits use bundled Sol and Astra prices unless you configure different rates.
- Project setup recommends per-goal and per-day dollar limits and shows their token equivalents.
- Initialization can preview the files it will commit and the worker permission setting before writing.
- The A/B eval runs on Linux through the Claude CLI (`--provider claude`), with a Sonnet/Opus config and a catalog of ten harder tickets.
- The Developer guard no longer refuses ordinary commands in the assigned worktree: test runs with a quoted `a|b` test name pattern, `npm run test:<name>` scripts and `$env:NAME = 'value'` before a test run, output redirection to a worktree file or a null device, and `Move-Item`, `Copy-Item` and `git diff --output` between worktree paths. The same commands with a target outside the worktree are still refused in observe and enforce mode.
- Chat delivery recognises when Claude Code cannot reach the connected chat and shows the session names it suggests.
- A connected chat keeps receiving messages after Claude Code renames it; if the chat is gone, Crucible asks the superagent to reconnect.
- Remote writer requests in chat stay short; the superagent prints the writer brief with `crucible remote-run brief`.
- Chat delivery waits up to a minute for Claude Code to confirm a message.
- Superagent authentication errors identify an unset token, a mismatched token, or a missing registration in the selected state and show the token file path for an installed registration.
- The owner's `crucible superagent list` shows each registration's token file path alongside its listening state.
- The superagent defect guide points to Crucible's public issue tracker and explains how to file a neutral report when the owner asks.
- The test harness clears old scratch after confirming the run and its services have stopped.
- Doctor shows test scratch size and warns when the state or Temp volume is low on space.
- Use `crucible cleanup --scratch` or the harness `--reap` command to clear eligible scratch and see how much it freed.

### What to do after updating

- Finish or cancel running goals before updating, as for any release.
- If the install runs a 1.4.1 canary older than `v1.4.1-canary.20261212.2`, its own update cannot move to 1.4.1. Run the 1.4.1 updater once: `npx "github:VAR00000/crucible#v1.4.1" update --install $CrucibleInstall --state $CrucibleState`.
- Run `crucible superagent install <name> --tool <tool>` for each superagent to refresh its skills; it keeps the identity.
- For a Claude Code chat superagent, run `crucible superagent connect --session <name> --accept-messages --as <name>` so Crucible's messages arrive without an approval prompt.
- Run `crucible doctor` and apply what it suggests, for example `crucible doctor --fix --install $CrucibleInstall` for dashboard autostart.
- Review `crucible setup status`: it suggests lint and coverage checks and dollar spending limits for Claude workers, whose spend is now estimated from token usage.

## 1.4.0

- The superagent titles cloud writer sessions "Crucible writer: …" and archives them when their work is reported, so they do not stay in your session list.
- The guarded Codex launcher lets Verifiers start with native delegation disabled.
- Eval submit tickets send their acceptance cases in the format required by intake.
- Eval results and comparisons show Codex launcher refusals alongside guard refusals.
- Setup commits the approved project files at the end of each stage.
- Setup status lists uncommitted project files and shows which stages still need a commit.
- Intake warns when the project file differs from the target branch.
- Developer briefs use the captured check configuration to identify the bootstrap ticket and tell other Developers to preserve the project file.
- A dirty target worktree keeps delivery open, names the files to commit or stash, and lets you resume publication with Re-check.
- The read guard admits ordinary worktree inspection and pinned Git reads while keeping observe mode as the default.
- Project checks and tests such as `npm run check` can run without being treated as file writes.
- Commands that hide writes behind Git output options or shell redirection still follow write scope in observe mode.
- Eval reports show observed-only guard denials separately from blocked tool calls.
- Publish multiple canaries on the same day and ship stable releases as soon as the candidate passes CI and smoke testing.
- Answering a planning question no longer fails with "Stale intake revision" when the worker saves the same reply at the same moment.
- You can submit work from another shell when its PATH finds the same tools.
- When launch settings prevent work from starting, the refusal and worker log show the differing settings with credentials redacted.
- Doctor shows which launch settings differ from the running worker.
- Setup status shows why chat delivery failed, and superagents can recover pending cloud writer requests with `crucible remote-run list`.
- Cloud writers can run project tests and checks and use ordinary checkout reads and searches under the run guard.
- Cloud writer briefs give checkout-ready check commands and instructions for returning the commits.
- Cloud writer command logs stay outside the working tree so they do not block session completion.
- Reporting a cloud writer session as started or finished prints only the request ID, state, and session ID.
- Closing a goal releases its repository reservation.
- A waiting delivery reclaims a reservation left by an ended goal.
- Intake status and the dashboard show which goal holds a repository while delivery waits.
- After two minutes of repository contention, delivery opens a Re-check hold naming the blocking goal, ticket and candidate.
- The superagent walks you through adding a project in chat, resumes where you left off, and helps route your first request.
- Setup status reports repository readiness, configured checks and project settings without printing credentials.
- Setup status shows the settings it can read and identifies which checks, models, permissions, spending limits or tracker settings are invalid.
- Installing or refreshing the superagent installs a router and focused skills for setup, intake, holds and operating Crucible.
- The cloud skill tells the superagent how to start a hosted writer and report its result.
- Cloud writers get up to three hours when the project leaves its Developer timeout at the default.
- Hosted writers can push their commits back to the assigned run branch on origin.
- Claude blocks the tool call if the cloud writer guard fails to load or run.
- The built-in Claude chat sender can deliver large writer briefs intact.
- Cancelling or timing out a cloud writer tells the connected chat to stop the session and keeps late pushes out of the ticket branch.
- Setup status reports cloud writers as ready when they are enabled, a chat is connected, and origin is confirmed private.
- The superagent runs authorized commands and makes approved file edits itself during setup, intake, hold handling and recovery.
- Run the same seeded testbed tickets on two Crucible versions and compare delivery, reviews, usage and owner questions in a Markdown report.
- Eval runs count ticket satisfaction and supersession questions, apply matching scripted answers, and report when an owner answer is needed.
- Eval review totals exclude aggregate failures caused by outcomes blocked before review.
- Project coverage links open the passing check run in ticket detail or the tagged test result on the Project page.
- `crucible setup status` and `crucible doctor` show the same contract coverage, including when a repository uses a custom state directory.
- Final review checks invariants named in the brief, edited in the contract, or affected by changed checks or removed or renamed tagged tests, and flags missing evidence such as a removed check.
- The first prompt in a new Claude or Copilot session counts against its new goal's budget.
- Agents can start without a spending-ledger write when no budget is configured, and Crucible still records their usage.
- The test suite fails the affected test file when it finds an unreadable watcher queue.
- The test suite waits for each file's server cleanup before checking its retained databases in read-only mode.
- Every dashboard warning has a Mark handled action, including a warning shown on its own.
- Dashboard toast colours switch immediately so an error stays readable when it replaces a success message.
- Open a project from the dashboard to inspect its setup, readiness, and 7- or 30-day ticket and spending stats.
- Project Setup lists check names, stages, and executable names and hides credentials in tracker URLs.
- Project Readiness keeps its findings visible when the configuration cannot be loaded.
- Project Setup shows where a configuration could not be parsed or why it could not be loaded without exposing file contents.
- Project Stats use each ticket's own status when counting stopped and cancelled work.
- Project Stats show today's machine-wide spend against the machine budget.
- `crucible contract check` validates a project's contract file and reports which invariants its latest goal proved, in text or JSON.
- Contract coverage counts configured CI checks and uses their saved receipts to show when they pass.
- Contract coverage reads contracts and retained evidence larger than 1 MiB.
- Contract coverage shows the path and read error for unreadable evidence alongside the affected pending invariants.
- Crucible bundles eight more Matt Pocock skills and refreshes the existing methods from upstream.
- The Orchestrator can use Wayfinder to map decisions for very large requests and resolve the blocking questions in chat.
- Remote writer requests send the connected superagent chat the run branch, repository and writer brief for a hosted Claude session.
- Pending remote writer requests reach the connected chat after the superagent resumes.
- Superagents can report remote writer sessions as started, finished or failed, and Crucible can cancel outstanding requests.
- JSON status and dashboard data include remote writer request states and session links.
- Crucible records the token usage, model and effort reported for each agent invocation and marks missing usage as unknown.
- Owners can set goal, project and machine spending limits, set a share for a role and supply model prices for dollar limits.
- Crucible warns at 80% of a cost budget and holds new work at the limit until the owner raises the budget and chooses Re-check or stops the goal.
- `crucible status --json` shows spending by goal, ticket and repair round, daily project and machine totals, and budget states.
- Foreground Claude, Copilot and Codex turns count toward spending limits, and new turns are blocked at the limit.
- Codex and Claude workers wait for a budget Re-check before starting another turn when the limit is reached.
- Follow-up turns count toward the daily spending limit for the UTC day they start.
- Spending reports and budget holds label totals as partly unknown when the provider omits usage fields.
- With no spending limit configured, foreground Codex turns start directly and record usage after finishing.
- A handled warning stays hidden if the watcher records it later. If the warning clears and returns between dashboard refreshes, it reappears with a fresh age.
- Open Orchestrator tells you when the configured Crucible checkout is missing.
- Marking a warning handled closes only that warning and its escalations.
- Tickets landed by hand stay in Needs you while an approval or owner decision is outstanding.
- Warnings without a watcher event can be marked handled in the browser and keep their original time across reloads.
- Opening the current Orchestrator decision shows earlier decisions, including revoked ones.
- Warnings show when they appeared, and the owner can mark them handled for every watcher from Now or the command line.
- Recorded hand landings appear as delivered and count toward deliveries in the last 24 hours.
- Up next shows when a ticket is in progress elsewhere based on its branch or a hand landing record.
- The superagent brief shows the current phase of a running goal.
- Ticket timelines highlight every step running in parallel.
- Ticket timelines explain stops, number rounds once, and show rulings on the steps they affect.
- You can cancel queued delivery immediately. If its start was already issued, Crucible checks for the workflow and cancels it if found.
- Status distinguishes queued delivery, unconfirmed starts, and starts that have stalled.
- Checking a queued outcome from the command line reports “queued, start not issued” without contacting Temporal.
- Doctor reports unresolved delivery starts and leaves settled starts out of the consistency findings.
- The dashboard and status show when delivery has yet to start, and cancellation says when it happened before delivery started.
- Doctor shows why the worker log could not be read in both text and JSON.
- The worker and consistency audit can recover a delivery start whose workflow never reported back.
- You can cancel, discard or run again a delivery that never started.
- Needs you distinguishes stalled admissions from unconfirmed starts and delivery workflows that never started.
- Doctor keeps its other findings in text and JSON when it cannot read the changelog or another check fails.
- Connect a named Claude Code chat to receive its superagent's watcher events directly, with claim and answer commands.
- Connecting another chat tells the previous chat that it was replaced.
- Superagent shows why chat delivery failed while Crucible retries and keeps the event available to listeners. It flags attempts that used the wrong chat, changed the message, or sent it more than once.
- The global configuration can select a different command to deliver chat messages using the same confirmation format as Claude Code.
- Chat messages include an event ID so recipients can recognize duplicate deliveries.
- Superagent answer, recheck and complete report who already resolved a hold, when, and what they decided.
- The brief for a handled event includes who handled it, when, and what they decided, including scheduled reminders.
- Owner cards show when a superagent claimed the hold.
- A superagent receives one notice with the resolver, time and decision when someone else resolves its claimed hold.
- Approving or declining a worker request from the dashboard records the owner's decision in the watcher history.
- When a dashboard answer closes an escalation, its brief shows who answered the hold, when, and what they decided.
- The Runner finishes the candidate’s required checks before starting the Verifier and sends failures back with the check name, exit code and recent output.
- Missing, timed-out and crashed check commands fail the candidate gate.
- A missing prerequisite in any required check, including integration, goes back to the Developer after a bounded wait, even if it is restored during that wait.
- A project with an empty check list must explicitly enable bootstrap.
- Repeated required check failures trigger focused repairs and can go to the Orchestrator for triage under the same repair limit as Verifier rejections.
- A failed re-check with a pending narrowing request returns to the owner before another repair.
- The Verifier focuses on acceptance and design that passing checks leave open.
- Goals for projects without configured checks get a setup ticket that must land before feature work starts.
- Projects can configure a mutation check that rejects candidates with too many surviving mutants and lists them.
- Tickets show when mutation is unconfigured.
- Tickets keep suggestions for turning mechanical findings into checks, including suggestions from reviews of their contributions.
- Renaming a planned tracker ticket keeps its acceptance answer and any override for the same brief.
- Routed assignments use the acceptance cases approved for the ticket being dispatched.
- Developers start tickets only once their local briefs contain a valid list of acceptance cases or the owner approves an override.
- When a ticket needs clearer acceptance, Needs you shows one question for the owner to answer before work starts.
- Owners can choose Dispatch as is on the question or use a CLI flag, and the ticket timeline records their choice.
- After you answer an acceptance question, an unresolved ticket asks for a dispatch decision once.
- Routed assignments require the approved acceptance cases or an owner override.
- Developers keep the acceptance case list when a ticket is partly complete.
- Case lists beside HTML comments stay out of published tracker text.
- Projects can opt out of requiring acceptance case lists before dispatch.
- Remote writer results can be imported for local verification with their command log saved separately, blocked paths reported, and run-branch cleanup recorded.
- Remote writer intake saves appended command evidence outside the candidate and reports paths when a session rewrites the log or changes other run files.
- Remote writer intake protects a fixed set of CI and runner paths, including SourceHut manifests, and projects can protect additional paths.
- Remote writer intake rejects added or changed symlinks.
- Remote writer intake attempts branch cleanup even when fetching fails and reports cleanup failures.
- Now keeps tickets waiting for overlapping work in Running and marks them as waiting.
- Running rows keep their elapsed time visible as it updates.
- The phone header fits at 360 pixels with release notes and notification controls visible.
- Unanswered planning questions and drafts stay in Needs you on Now until answered or discarded.
- Acknowledged stalls disappear from the dashboard warnings.
- Recovered planning questions alert the owner once, even when the dashboard is off.
- The dashboard recognizes equivalent delivery patches from commits with no parent.
- A completed issue read with mismatched execution details becomes a failed draft you can discard.
- Handled or acknowledged superagent escalations disappear from dashboard banners and stay in the event history.
- The dashboard confirms delivery only after finding every delivered commit or an equivalent patch and labels cherry-picked deliveries as landed by hand.
- Now leads with what needs you, then shows running work with its current step and time, queued tickets in priority order, and deliveries from the last 24 hours.
- The four Now cards count their own rows and jump to their sections.
- Running tickets are marked Stuck when progress exceeds their stall threshold.
- Open warnings fold into one expandable line when there is more than one.
- On phones, Now uses compact rows that open ticket details.
- The phone header stays opaque on one line as you scroll.
- Safari loads the dashboard styles under the existing security policy.
- The worker recovers completed planning turns in the background and sends one owner event when a draft needs review or discard.
- The dashboard recovers completed planning replies or shows a failed draft you can discard if the reply is unavailable.
- Delivery can be confirmed from the installation’s own main branch when it lives in a separate clone.
- Older delivery receipts without a commit show “Delivered (not verified)” and count only after the workflow completes with delivery.
- The dashboard applies completed issue reads even when the worker is stopped and lets you discard drafts whose result is missing.
- Watchers keep receiving escalation events in order, with acknowledgement tracked separately for each watcher.
- The test audit lets fixture cleanup finish and reports locked databases promptly.
- The test audit leaves upgrade backups untouched, so rollback can remove them cleanly.
- The dashboard clears an escalation when its underlying hold closes.
- Crucible recovers completed work after a worker restart. Doctor checks delivery evidence before reporting a missing change and says when a delivery cannot be verified.
- A watcher’s acknowledgement leaves another watcher’s escalation order intact.
- Doctor loads after a fresh install, an upgrade, or a return to stable.
- Canary installs recognize same-day release tags such as `v1.4.0-canary.20261204.2` and update to them in order.
- Release publishers can ship a second canary on the same UTC day to fix a defect that stops deliveries, installs or upgrades once stable installs recognize the new tags.
- When a failing npm script needs another script, Crucible tells the owner which prerequisite the configured checks skipped.
- Missing build artefacts such as `bundle.js` get an owner hold even when the error gives only a file name.
- Build commands with flags show the project check to add when the worker guard refuses them.
- When a clean project check needs a build step that the configured checks skipped, Crucible tells the owner which step to add after Install.
- When the worker guard refuses a project build script, Crucible tells the Developer and owner how to add it as a project check.
- The guard records admitted change-mode shell commands verbatim, including Git chains with multiline commit messages.
- Rollback diagnostics show which activator and backup were checked and distinguish legacy backups without a schema hash from backups with a mismatched hash.
- Activation uses the selected release to start the dashboard and workers, and reports the startup error if a worker fails.
- Worker exit logs show native crashes even when a stop was requested and record the request separately.
- Activation can restart a supervised worker from the selected checkout while keeping its recent error output.
- Unexpected worker exits save the Windows exit code, recent errors, peak memory, uptime, and whether a stop was requested when available. The dashboard and Doctor show the recorded cause or say what evidence is missing.
- Worker exit logs include recent errors written directly by native code.
- The dashboard and Doctor show the exit code and say the cause is unknown when there is no evidence of a crash or other cause.
- Workers that stop before claiming ownership still record their exit code, recent errors, and time since launch when available.
- Resuming a superagent keeps its place in the watcher queue, including owner requests it already read.
- Watchers flag goal endings first seen after resume as already ended if the goal ended during the pause.
- Ticket updates from before a goal ending keep their original wording, even if the ending is read first.
- Each watcher reads a pending dashboard warning once per condition, even when released warnings are separated by other events.
- Extra Verifiers get one retry after a failure or crash, and status and dashboard data record how many completed and why any failed.
- A first review needs every configured Verifier to complete unless the project sets `review.allowPartialVerifiers` to `true`.
- Every candidate sent to review gets all configured Verifiers, including after a repair for leftover Git conflict markers.
- Developers and Verifiers see older rulings that still apply, with the ruling IDs listed when space runs out.
- Tickets store the full text of every distinct ruling, including exceptions at the end of long rulings.
- Tickets load saved rulings during preparation so the Developer can start and triage history can replay.
- Developers can merge or rebase onto the current project target during an assignment. Crucible rejects stale tracking refs and short names that resolve to an unrelated branch.
- Tickets stopped by a Crucible fault offer Run again in the dashboard and CLI to start a fresh assignment from the current target.
- Init and setup flag missing architecture invariants, decision records, check commands and tracker settings in existing repositories.
- The Verifier reads numbered rules in the root architecture document’s Invariants section.
- Existing repositories can finish setup when Crucible cannot infer their check commands.
- Interactive init and setup can ask the Orchestrator for drafts that you can review before applying and committing them.
- Doctor and the dashboard project page show unresolved setup warnings.
- Init asks before committing suggested check commands and lists them in unattended runs.
- Init and Doctor report empty check lists in existing projects that have tests.
- Setup diagnostics report when Git cannot list a repository’s files.
- Doctor lists the project’s missing steering documents alongside setup warnings.
- If Crucible cannot list a repository’s worktrees during the state move, the migration and Doctor show the Git error, and the next migration run retries the repair.
- Tickets can list the cases that block delivery and keep findings about other cases as follow-up notes.
- Superagents skip stale events on install and resume, wait quietly between wakes, retry automatically after wake limits, and keep one alert per event while clearing worker-down warnings on recovery.
- Public CI exports release their lock when an attempt ends. Waiting checks and Doctor show who holds the lock.
- Blocked tickets now wake the watcher while the rest of the goal runs, and cancelled tickets stay out of Needs you.
- Ticket checks can find relevant code from a plain-language description even when the ticket names no files.
- Status shows the revision to use for controls and reports the current one if yours is stale. You can amend, pause, resume, or cancel outcomes before they start. Cancelling one lets independent work continue and alerts you about any dependents it holds.
### What changed

- The dashboard alerts you when work stalls and clears the notice when work progresses or ends.
- The dashboard uses less CPU when nobody is viewing it and refreshes when you return.
- The project graph shows queued tracker issues and their dependencies alongside work already underway.
- Public CI recognizes failed external action steps as setup failures and can retry them once.
- Public CI failures show the failed jobs and steps with available log excerpts, and confirmed setup failures get one automatic retry.
- Before starting a ticket, Crucible checks the target for signs the work is still needed and shows the evidence it found.
- Dashboard filters, counts and ticket timelines stay in sync as work moves through review, checks and delivery.
- Activation restarts previously running workers and the dashboard using the selected release.
- Agents run focused tests while they work, and the required project checks run before delivery.
- A separate builder can opt in to one Crucible clone through its global `selfTarget` setting.
- Ticket workflows use one Verifier rejection ladder with focused repairs, one automatic Orchestrator triage turn, and two Developer attempts after an owner answer.
- Required checks retry an environmental failure once per candidate, then offer the owner Re-check with the failed check’s evidence without consuming a Developer repair round.
- The Verifier rejects only for an unmet stated acceptance criterion, a regression, a defect in ordinary use of the changed behaviour, or violation of a recorded project rule such as an architecture invariant or decision record. It records other concerns as nonblocking notes and reports environment and pipeline problems separately.
- Activation records fully initialized database schemas. Returning to 1.3.0 can restore a verified watcher backup when that release recorded the empty queue schema.
- Controlled intake gives the planning turn one short contract that states the start condition first. The Orchestrator hands off a settled request in its final reply, asks only what the owner must answer, and starts with stated assumptions when the owner says to proceed without further questions.
- The native Orchestrator and the follow-up turn on a running goal each get one short contract. The native Orchestrator's opens with how work starts and shares the planning turn's rules for questions, routes, briefs and scope word for word. Both describe the review loop as the Runner runs it and leave holds, scope changes and re-checks to the owner. Push, pull request and model-change procedures are a reference the native Orchestrator reads on request.
- The Developer gets one short contract that opens with what a finished ticket is and states one rule for checks: the Developer runs focused checks, runs a configured project check only through `checkScheduler`, and leaves the required checks to the Runner. It no longer describes result shapes that nothing reads.
- Developers can stage, commit, and inspect Git changes in their assigned worktrees. The read guard observes by default. The dashboard and Doctor report observed and enforced denials by release. Set `CRUCIBLE_READ_GUARD=enforce` to try experimental enforcement. A recorded enforced denial that blocks delivery appears as a Crucible fault with the denied command and rule.
- Publication checks for a real smoke delivery on the release revision. Stable promotion also checks for a delivery on the published canary without recorded Crucible-fault stops. The native hook regression test replays a seed corpus of legitimate worker commands.
- Hosted CI retries failed test files once in isolation and records recovered files in the job summary and artifacts. The aggregate check blocks files recorded as flaky in three or more runs in a week, with an exception for changes to the test or its source. Local retries are opt-in with `--retry-failed`.
- A resumed Copilot worker retains the journal error as its reported failure when shutdown also fails.
- Developers can stage, commit, and inspect Git changes in their assigned worktrees. The read guard observes by default. The dashboard shows would-be refusals as ticket information, and Doctor reports observed and enforced denials by release. Set `CRUCIBLE_READ_GUARD=enforce` to try experimental enforcement. A recorded enforced denial that blocks delivery appears as a Crucible fault with the denied command.
- The Orchestrator checks existing tracker tickets at planning and before dispatch. The first pipeline step shows the evidence, narrowing, or reason the check was inconclusive. Closing an already-satisfied ticket requires independent evidence for every criterion, passing project checks, and the same target commit at settlement. A linked replacement prompts one owner decision before closure.
- After an interruption, Crucible recovers pending ticket filings and settlement comments. Checking goal status retries a pending settlement or failed close and reuses a comment already posted for that settlement.
- The Temporal runtime moved to `src/temporal/`, its scenarios to `test/temporal/`, and role prompts to `prompts/roles/`. Worker, superagent, and third-party skills now have their own directories under `skills/`.
- The README describes using Crucible through a superagent, the recommended way.
- The dashboard web app delivers owner notifications through the browser's Web Push service. Each device controls which events it receives.
- `crucible notify test` sends a test to subscribed devices. `crucible doctor` reports subscriptions, the last delivery result, and expired wakes. Superagent escalation events wake subscribed phones. `crucible notify escalate` can also send an unhandled event directly.
- A required check that keeps failing on the same candidate goes through triage. The owner sees the failed check, exit code, output, and a Re-check action. Project configuration reports missing clean-checkout dependency installation steps.
- Declarative affected-check logs name the unmapped paths that triggered the default commands or all components. `npm run test:changed` prints its revision pair and why any changed path triggered the complete suite.
- Projects can require a [GitHub Actions check](docs/REFERENCE.md#hosted-ci-checks) on a current worker. CI supplies green-run acceptance evidence after source review and local checks. A run still queued at the deadline waits for Re-check and preserves the repair budget. Crucible retries tracker comments with run evidence. Branch removal retries require matching remote and branch prefix settings. Doctor gives the owner the saved remote and name of each pending branch. The project keeps control of remote merging.
- After successive reviews find distinct in-scope defects, triage can propose delivering a smaller ticket. Each cut requires independent clearance and is scoped to the approved brief revision. Filing retries recover the decision's follow-up. Delivery requires a final Verifier pass on every kept criterion at the delivered commit. The dashboard shows review rounds and links the follow-up.
- Overlapping verified tickets can form successive integration groups in one goal. A successful group delivers one independently reviewed merge after Runner checks. A pause, cancellation or withdrawal removes the ticket before publication, and a resumed ticket gets a fresh decision. After an interruption or delayed reply, the Runner checks the target branch and settles landed groups once by commit identity before any fallback. The dashboard shows deadlines and fallback reasons.
- Machine leases are experimental and off by default. When enabled, Crucible installs, workers, and heavy commands under one Windows account share an owner-only table at `%LOCALAPPDATA%\Crucible-Leases\machine-leases.sqlite`.
- `crucible lease run`, Factory checks, and test suites renew leases while their verified holders run. The list flags live holders that miss their renewal limit, and the account owner can release a stale lease with `crucible lease release <id> --stale`. Use `--urgent` on `lease acquire` or `lease run` to queue ahead of normal requests.
- Exclusive requests nested under contained work or a legacy worker lease fail before queuing. PowerShell and callers of `cmd /c call crucible.cmd` own reservations made through the shim. Batch builds keep their own reservations after their launchers exit.
- With the experiment enabled, a ticket paused by sustained pressure has first claim on a freed slot after CPU and memory recover.
- With the experiment enabled, full and fast suites take exclusive leases, and focused scenarios and browser tests take ordinary leases. Plain harness runs share an isolated Temp table, report their blockers and wait up to four hours for admission. File timeouts start after lease inheritance completes. Suite runs retain their own reports with a latest pointer. With leases off, suites use the fixed failure-log paths collected by CI.
- Local superagents have their own permissions, protected credentials, an action log, scoped event briefs and handover notes. Wake environment markers and Windows wake membership evidence block owner commands.
- Owners can grant `start` per project for `submit` and fresh `intake` using the registered project file. Approval binds the checks, qualified backend permissions, tracker destination, architecture house rules and triage auto-apply. Planning refuses added, removed or changed house-rule files and names the affected paths. Crucible refuses requests that contain any registered superagent token or an owner credential from the selected state before saving or filing them. [Superagent permissions](docs/REFERENCE.md#operating-crucible)
- Owners can replace a claimant's ruling while the hold is open. Retried rulings use the same update ID after a crash.
- The supervised dashboard runs cron and one-time reminders, detects missed superagent deadlines, and shows escalations, decisions and signed-in owner controls on the Superagent page in both layouts.
- A protected launcher wakes one standing session per superagent. The dashboard keeps pending events during a cooldown or pause, stops overlong runs, and records deadline and limit escalations in the watcher queue.
- Setup defaults to installing the selected tool's skill and a local superagent identity. Adopted watchers keep working without credentials and survive identity removal. The skill recognizes `cru` as a name for Crucible.

### What to do after updating

- Finish or cancel all goals, including owner-held tickets, before updating or activating, even with `activate --force`.
- Run `crucible superagent install <name> --tool <tool>` to install the identity and current skill. Choose the [automatic launcher](docs/REFERENCE.md#automatic-superagent-waking) or let the agent wait manually. Check the listener in `crucible doctor` and use **Superagent** to inspect and manage it. <!-- doctor: superagent-listeners -->
- If an agent reads the superagent skill directly from the checkout, point it to `skills/superagent/crucible-superagent/SKILL.md`.
- Re-approve existing project `start` grants after reviewing the expanded worker policy.
- On the phone, install the HTTPS dashboard as a web app, sign in, and open **Notifications** to enable it. On iOS and iPadOS, open Crucible from the Home Screen, then enable notifications. Run `crucible notify test` to verify delivery.
- Review any dependency warning from `crucible config` and add a setup step to the affected project's checks when needed.
- To try machine leases, set `CRUCIBLE_MACHINE_LEASES=1` and refresh the bundled superagent skill. Use `crucible lease run` for heavy commands that should share the Factory's lease table and `crucible doctor` to check it.
- Downgrading to an earlier release hides the recovery action for a re-run whose delegation failed before admission.

## 1.3.0

### What changed

- `crucible update` follows published stable releases by default. Switch to daily canaries or return to stable with `--channel`. Use `--check` to see the target without updating.
- The version command, dashboard footer and doctor show the installed channel. The footer and doctor also show newer releases from that channel when automatic checks are enabled.
- The CLI and dashboard show release notes after an update. `crucible whatsnew --json` gives agents the same release notes and actions.
- Windows can start the dashboard at boot, at logon and on a five-minute schedule for each registered state. `crucible dashboard --ensure` starts it when its Temporal namespace is reachable.
- Watcher hooks use a protected folder on Windows. Converting an older queue preserves wait registrations, unread events and acknowledgements.
- The Factory supplies evidence for final review and preserves waits for missing evidence. A required final review must pass before the goal is Delivered. The worker protocol is 104.
- The complete test suite runs in about 45 minutes instead of 90 to 110 minutes.
- Tests run on GitHub Actions for every pull request to the public repository.

### What to do after updating

- To enable start at boot, run `crucible doctor --fix`.
- When Crucible converts an older watcher folder, it removes command and webhook hooks registered before this version. Register those hooks again.

## 1.2.1

### What changed

- Update checks dashboard credentials, the port, command links and backup space before stopping services. A verified rollback removes that attempt's backups.
- Help and malformed flags print usage without starting work. Doctor flags a missing dashboard and inactive watcher detection.
- Init, doctor and the Orchestrator identify missing steering documents. Dashboard details and graphs show clearer progress, checks and retained output.
- The superagent skill requires redacted reports about Crucible itself.

### What to do after updating

- Review steering documents for each project. Run `crucible doctor` from its checkout to see what the project is missing. <!-- doctor: steering-documents -->

## 1.2.0

### What changed

- The desktop dashboard adds a sidebar, a searchable ticket table and a detail panel for pipeline, history and evidence.
- Both layouts show the same owner questions and holds, including their ticket or goal and the available actions.
- Small-screen warnings wrap. Both footers show the release, commit and activation time. The dashboard has new icons.

### What to do after updating

Nothing to do

## 1.1.1

### What changed

- Setup handles protected Windows processes and reports unavailable permission probes accurately.
- Windows PowerShell helpers keep their native module paths. Setup and doctor explain how to use Docker Engine in WSL2 or an existing Temporal server.
- Setup proposes production model defaults for the selected backend and role.

### What to do after updating

Nothing to do

## 1.1.0

### What changed

- Setup, doctor, update and uninstall manage installations. Setup can preview its actions with `--dry-run`.
- Version information includes the commit and activation time. Dismiss and discard clear finished work and unanswered plans from Needs you. Delivered tickets record their acceptance checks.
- Status reports unreachable Temporal endpoints first. One unreachable endpoint no longer hides healthy goals on the dashboard.
- The distribution includes the superagent skill. Versions distinguish fixes, features and releases that require owner action.

### What to do after updating

- If an agent operates Crucible, give it the `crucible-superagent` skill from the release's `skills/` directory. <!-- doctor: superagent-skill -->

## 1.0.2

### What changed

- The dashboard supervises missing workers with bounded restarts and records starts and exits in `worker.log`. It warns while a worker is needed and missing.
- The durable watcher can wake an owner by waiting, running a command or calling a signed webhook.
- Codebase memory recovers from transport failures, bounds queries and records lifecycle and query usage. Status still reads recorded state when the worker is down.

### What to do after updating

- If you want wake-ups for goal events, register a watcher with `crucible watch register`. <!-- doctor: watcher-registration -->

## 1.0.1

### What changed

- Ask for bounded rulings earlier. Blocked tickets can be re-checked, and checks retry when shared resources are busy.

### What to do after updating

Nothing to do

## 1.0.0

### What changed

- Initial public release.

### What to do after updating

Nothing to do
