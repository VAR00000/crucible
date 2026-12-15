# Changelog

## 1.4.2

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
- Projects can require a [GitHub Actions check](docs/REFERENCE.md#remote-ci-checks) on a current worker. CI supplies green-run acceptance evidence after source review and local checks. A run still queued at the deadline waits for Re-check and preserves the repair budget. Crucible retries tracker comments with run evidence. Branch removal retries require matching remote and branch prefix settings. Doctor gives the owner the saved remote and name of each pending branch. The project keeps control of remote merging.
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
