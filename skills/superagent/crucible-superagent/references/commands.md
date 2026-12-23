# Commands and evidence

Crucible runs on native Windows and on Linux. Use the state from setup or the state set in your wake environment. On Linux, read `%LOCALAPPDATA%` as `~/.local/share` (or `$XDG_DATA_HOME`).

| What | Where |
| --- | --- |
| Default state | `%LOCALAPPDATA%\crucible` |
| Native run artifacts | `<state>\native\<intake-id>\`, only for a goal with an interactive Orchestrator foreground. A Temporal goal has none: read `crucible status --intake <id>` (its `orchestrator` shows any session) and the dashboard. |
| Dashboard | the address from `crucible doctor --json` (`dashboard.url`), `setup status` or `dashboard --ensure`: the per-install `http://hf-<id>.localhost:<port>`, never a hand-typed 127.0.0.1 page (the owner session does not work there) |
| Dashboard data | `<dashboard>/api/dashboard` |
| Dashboard startup and restart log | `<state>\dashboard\dashboard.log` |
| Worker log | `<state>\worker.log` |
| Temporal | `127.0.0.1:7233`, UI on `:8233` by default |
| Captured project contract | `crucible.json` in the project root and the goal's retained project record |
| Your request and answer files | Keep drafts and decision files outside the project repository. |

## Start a request

Prepare the brief from the owner's requirements. Keep every superagent and owner credential out of the request, brief and acceptance criteria. If the session has no credential, load the identity's `tokenFile` using [installation and recovery](watchers.md#install-and-start) in the state named by setup status. Run `crucible superagent list --as <name> --json` and look for the project in `startGrants`. A grant with `stale` will be refused: `stale.changes` names what moved (for example `target main -> dev`, `checks`, `worker permissions`) and `stale.fix` is the owner's re-approval. A target move keeps the same project; the re-approval moves it. Use the registered project file path in `crucible intake <project.json> <request.txt> --as <name> --json` for a fresh conversation or `crucible submit <project.json> <brief.json> --as <name>` for a settled brief. Use the granted worker policy as-is. If Crucible refuses a credential, remove it before retrying.

For a feature branch, add `--delivery-branch <branch>` to a fresh `intake` or `submit`. Use a prefix approved in `deliveryBranches`. For another request on the same pull request, repeat the branch name from the earlier goal's `temporalProject.target`; a branch behind the integration tip needs no merge unless Crucible's refusal asks for one. Omit the flag for replies and retries. Keep the project target and existing commits in place. A local delivery grants no push permission.

When the owner names an existing issue or work item, add `--issue <id or URL>` to a fresh `intake` or `submit`. With a GitHub or Azure DevOps tracker the goal binds that item of the project's repository or organization (a bare id or `#12`/`AB#12` works); a plan with several outcomes binds it only to the outcome the Orchestrator names. The start assigns the plan's items to the owner's account. When someone else has one, the start is refused and the plan asks `#12 is assigned to <name>`: tell the owner the name, and answer `start` again only when they say to start it anyway. An Azure DevOps queue on the dashboard lists the tracker's scope plus the items Crucible filed or bound; to put a work item you create yourself in the queue, create it inside that scope (under the scope's parent, in its area or with its tag) or bind it with `--issue`. With `tracker: none` give the item's full https URL: Crucible stores and shows it as a link on the goal and never comments on or changes it; a bare id is refused. A reply starting with a note that the remote supports a tracker but the project's tracker is `none` means the request is not linked: report it, and that `--issue <URL>` links it as a link only while a `tracker` in `crucible.json` binds it fully.

If the grant is missing, stale or the configuration changed, report what changed and the printed fix before the next request, not after it fails. With owner authority for the project (`ownerProjects` in `superagent list --as <name> --json` contains it or `*`), re-approve your own start grant yourself: `crucible superagent permissions <name> --grant start --project <id> --as <name>`, adding `--reason "<why>"`. Removed or weakened checks are not refused but are named in the log and the owner's notice, so say in your reason what changed and why. Without owner authority, re-approval is an owner action in the owner's own terminal; say the owner can grant owner authority (`--grant owner --project <id>`). Because permissions are global, you change permissions other than start only when your owner authority covers your whole scope. What else owner authority covers, and how to widen and narrow it, is in the [router](../../crucible/SKILL.md) and [authority](authority.md); worker prompts take `{"answer":"approve"}` or `{"answer":"decline"}`, and a superseded or satisfied ticket `{"answer":"close"}` or `"dispatch"`. If the worker failed to launch and `crucible status --intake <id>` shows no run, fix or report the cause, then retry that intake yourself with `crucible intake <project.json> <request.txt> <intake-id> --as <name> --json` and the original request text. Do not open a new request for the same work. If a house-rule file changed, report the affected paths and retained intake ID. After approval, restore the approved files and retry the retained intake, or renew the grant and start a fresh request with the changed files. A settled draft is started by the owner with `crucible delegate`; the connected chat runs `crucible delegate` only under delegated owner authority. For a planning hold on an existing goal, use the brief's scoped answer command and keep any linked intake ID it returns.

## Steer a goal

These act on one goal. Each needs the permission named in [authority](authority.md) or owner authority for the goal's project; read the control revision and request IDs from `crucible status --intake <id> --as <name> --json` first.

- Ask the goal's live Orchestrator a question: `crucible send <intake-id> <message.txt> --reason "<why>" --as <name>`.
- Change running instructions: `crucible amend --intake <intake-id> <revision> <request-id> <message.txt> [outcome] --as <name>`.
- Pause or resume one goal or outcome: `crucible pause --intake <intake-id> <revision> <request-id> [outcome] --as <name>`, and `crucible resume` the same way. Without `--intake` these act on the whole Factory and need owner authority for all projects ([Operate](../../crucible-operate/SKILL.md)).
- Withdraw a goal or outcome: `crucible cancel --intake <intake-id> [outcome] --as <name>`. It cannot be undone; do it only when the owner asks.
- Run a failed outcome again: `crucible retry --intake <intake-id> <outcome> --as <name>`. Ask for narrowing at the next eligible Verifier rejection: `crucible narrow --intake <intake-id> <outcome> --as <name>`.
- Override a ticket decision (the ticket then asks how to continue): `crucible revoke --intake <intake-id> <outcome> <decision-id> --as <name>`.
- Re-check a goal or outcome: `crucible recheck --intake <intake-id> [outcome] --as <name>`; for a held review answer its event with `{"answer":"recheck","reason":"<evidence>"}`: `crucible superagent answer <event> <decision.json> --as <name>`.
- Continue dependent tickets after a delivered rerun: `crucible continue-dependants <intake-id> --as <name>`.
- Close an unanswered plan or settled conversation before delivery starts: `crucible discard <intake-id> --as <name>`. Remove finished work from Needs you, keeping its history: `crucible dismiss <intake-id> --as <name>`.

## Read and verify delivery

Use `crucible status --intake <id> --as <name> --json` and the dashboard's ticket details. Read `crucible conversation <id> --as <name>` for the scoped planning history. The delivery commit must be on the requested target branch, the bound ticket must report the same outcome, and required checks and reviews must have passed for that candidate. Use retained Runner reports for check results. Give the owner a pass or the defects, with evidence paths. The owner handles publication.

When the owner has you open or update the pull request of a project with the running-app check, add the delivery's screenshots to it. Follow **Add screenshots to a PR** in `prompts/roles/engineering-operations.md`, in the folder that holds the `skills` directory setup status names, and read `evidence.screenshots` from `crucible status --intake <id> <outcome> --as <name> --json` where it says `evidence_for`.

A squash merge of the delivered range counts as delivered, also when several goals were squashed into one commit, including stacked goals where a later goal rewrote an earlier goal's lines; the dashboard says **Delivered to <target> (squash-merged)**. When a delivery still shows **Delivery not confirmed** although its change is on the target, record the landing with `crucible land <goal> <base>..<tip> [--outcome <key>] --as <name>`; it also works for local tickets without a tracker, also when their ticket row is already settled as delivered. `crucible doctor` reports such a delivery as unconfirmed (possibly squash-merged together with other changes) and names the same command; after the landing neither doctor nor the dashboard warns. A landing for an outcome whose ticket binding is still pending is refused until it settles.

If a final review is waiting on evidence, read the resume condition in the event brief. Answer it with `{"answer":"recheck","reason":"<evidence>"}` when the evidence is available. If the target moved while the review waited, Re-check integrates the candidate onto it and re-runs the checks itself; do not ask the owner or the Orchestrator. A merge conflict hold names the Developer repair route: take that, not another Re-check. A hold that repeats its reason says what must change first. When the brief's `recheckWithheld` is true, do not retry Re-check; [holds](../../crucible-holds/SKILL.md#when-crucible-wakes-you) says what to do instead. When a reviewer that passed omitted only its evidence arrays, the hold offers the owner's answer to integrate on the reviewer pass and the recorded evidence. It is not recommended and only the owner, or an identity with delegated owner authority over the project, is offered it (for a whole goal as for one ticket): without that, Re-check or escalate with the resume condition from the brief. Report an unavailable review or a rejection with its recorded findings.

## Recover the worker

The dashboard supervises workers after a crash or reboot. Read its warning and `worker.log`. If it needs a restart, use the claimed warning event and the exact intake and state shown on the dashboard.

```sh
crucible run --intake <id> --event <event> --reason "<evidence>" --as <name> --state "<directory>"
```

Confirm the command reports `"worker": "ready"` and the goal advances or shows its retained pause.

## Owner-authorized operations

In the authorized owner context, run `crucible doctor --json` to check the release, dashboard listener and autostart task. Use `crucible dashboard --ensure --json --state "<directory>"` to ensure the dashboard is serving. A `waiting` or `error` result names what to resolve. With approval, register a missing Q15 autostart task with the `crucible doctor --fix --install "<checkout>"` command its doctor row names. On Linux, run it from the owner's usual shell (the unit records its `PATH` and proxy variables), and pass on a `loginctl enable-linger` command the row names: without lingering nothing starts until sign-in. Autostart retries an unreachable Temporal for about 90 s per run and logs each retry to `<state>/dashboard/autostart.log`. A **Docker start at boot** warning means bundled Temporal stays down after an unattended reboot until someone signs in; report its two fixes to the owner.

When the owner wants to see on Windows whether the dashboard runs, run `crucible tray on --as <name> --state "<directory>"`. It puts an icon next to the clock: green while the dashboard runs, red when it does not, and a click opens the dashboard. Windows may put the icon behind the **^** arrow; tell the owner to drag it onto the taskbar. `crucible tray off --as <name>` removes it and `crucible tray --as <name>` says whether it is on. Never turn it on unasked. The dashboard needs no Windows service: the autostart task starts it.

For Claude startup failures, check that `claude auth status --json` exits successfully and reports `loggedIn: true`. Report a probe error separately from a signed-out result. Keep account metadata out of the report.

For an update, run `crucible update --check --json` and then `crucible update --dry-run` in the owner context. The dry run lists every blocker at once (goals that cannot move to the release, a dashboard port it cannot verify, command links, disk space, a release older than the installed one) and changes nothing. Running goals do not block by themselves: update replays them on the new release and moves them there. Only when the dry run says a goal cannot continue (a worker protocol change or a history that does not replay), let it finish or, with the owner's approval, cancel it. With approval, close Orchestrators and run `crucible update` with the approved channel or release tag. Update stops and restarts its own worker and dashboard: never kill Crucible processes by hand, because the worker relaunches its dashboard. If the installed release's update fails on its own dashboard port, run the target release's updater once with `npx "github:VAR00000/crucible#<tag>" update --install <checkout>` and the same options. If an update fails, the previous release stays installed; restore a stopped worker with `crucible doctor --fix --install <checkout>` and the dashboard with `crucible dashboard --ensure`. The updater reports SQLite backups. After the update, read `crucible whatsnew --json` and use `doctor --json` to verify the checkable actions.

If the authorized owner context is unavailable, report the blocked action and the authority it requires. Keep the scoped identity on watcher commands.

## Coordinate heavy commands

When the owner enables `CRUCIBLE_MACHINE_LEASES=1`, wrap authorized heavy commands that share the Factory's table with `crucible lease run`. Start exclusive suites from an unleased shell. If Crucible cannot verify ancestry for a legacy worker lease, wait for the reported lease to end.

Use `--urgent` on `lease run` or `lease acquire` when the owner requests priority. Use `crucible lease list` to report queue order and stale holders. Give the owner the stale lease's ID, PID and timestamp for an override decision. After approval, run `crucible lease release <id> --stale` against the same table. For a plain harness lease, point both commands at the harness table with `CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY` set to `%LOCALAPPDATA%\Temp\Crucible-Test-Leases` or the run's configured directory.
