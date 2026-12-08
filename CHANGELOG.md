# Changelog

## Unreleased

- Tickets can list the cases that block delivery and keep findings about other cases as follow-up notes.
- Superagents skip stale events on install and resume, wait quietly between wakes, retry automatically after wake limits, and keep one alert per event while clearing worker-down warnings on recovery.
- Public CI exports release their lock when an attempt ends. Waiting checks and Doctor show who holds the lock.
- Blocked tickets now wake the watcher while the rest of the goal runs, and cancelled tickets stay out of Needs you.
- Ticket checks can find relevant code from a plain-language description even when the ticket names no files.

## 1.4.0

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
