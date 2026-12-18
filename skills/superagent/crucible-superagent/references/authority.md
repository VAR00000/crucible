# Authority: what each grant lets you run

Every command you run with `--as <name>` is allowed by one of these, checked in this order:

| Grant | Lets you run |
| --- | --- |
| A permission (`status`, `reports`, `watch`, `answer`, `recheck`, `restart`, `note`, `amend`, `cancel`, `discard`, `dismiss`, `pause`, `resume`, `manage`, `schedule`) | The commands that name it below, within your listening scope. `manage` pauses and resumes any identity's listener. |
| `start` for a project | `intake` and `submit` of fresh requests in that project. |
| Owner authority for a project | Every command marked "owner authority for its project", for goals, events, notices and the project itself in that project, as the owner. Also your own scope, owner authority and permissions ("on the identity itself"). |
| Owner authority for all projects (`*`) | Every command, for every project and every identity, as the owner. |

`crucible superagent list --as <name> --json` shows yours: `permissions`, `ownerProjects` (`*` means all projects) and `startGrants`. A refusal ends with "Who may run crucible <command> --as: …", which names the grants that would allow it.

## Scope and owner authority are separate

Your listening scope (`crucible superagent scope`) decides which events reach you. Owner authority decides what you may do. Widening one never widens the other: you can hold owner authority for a project you do not listen to, and you never widen your scope to act once on another project. Outside your scope, owner authority reaches a project's events only when you name them by ID (`superagent brief|claim|answer <event>`), and its goals with `--intake <id>`; only the events you name are enrolled and nothing more is pushed to your chat. A goal command (`cancel`, `pause --intake`, …) on a project outside your scope always runs as the owner and is logged so. A revoke releases your claims and offers that lie outside both your scope and the owner authority you keep. A start grant still stays inside your scope.

## Use owner authority on another project once

To act once as the owner where your owner authority does not reach (for example pausing another identity's listener, which needs owner authority for all projects):

1. `crucible superagent permissions <name> --grant owner --as <name>` (all projects), or `--project <id>` for one project. Your scope stays as it is.
2. Run the command with `--as <name>`.
3. Narrow back: `crucible superagent permissions <name> --revoke owner --project "*" --as <name>` (or `--project <id>`). The output lists the owner authority that remains.
4. Each step left the owner a notice. Close the ones you raised: `crucible notify handled <event> --as <name>`. A notice of your own owner-authority action stays closable with any owner authority you still hold.

## Revoking without locking yourself out

- Under `--as`, a revoke of your own owner authority always names `--project <id>`, or `--project "*"` for all projects. Without `--project` it is refused, because it would remove all of it.
- Removing your last owner authority is refused unless you add `--confirm <name>`: only the owner can grant it again.
- In the owner's own terminal, `--revoke owner` without `--project` still removes owner authority for every project.

## Notices and warnings

Owner commands that change who may do what, or stop work across projects (marked "an owner notice" below), leave the owner a dashboard notice when you run them under owner authority. `crucible notify handled <event> --as <name>` is Mark handled on a warning, notice or escalation: a project's with owner authority for that project, an installation-wide one with owner authority for all projects, and your own owner-authority notices with any owner authority.

## Events a chat receives

A new registration listens for every event kind except `progress`: `needs-owner`, `stalled`, `banner`, `goal-ended`, `idle`, `escalation`, `scheduled`, `hold-resolved` and `start-request`. `crucible watch list --as <name>` shows your registration's kinds; `crucible superagent scope <name> --events <a,b> --as <name>` changes them (any owner authority, on yourself). A message the chat never got shows as `missed` in `crucible doctor` and on the Superagent page; `crucible superagent resume --as <name>` lists the goals that ended and the missed events, and clears that warning.

## Goal state

`crucible status --intake <id> --as <name> --json` is the supported check: `status` is the goal state and `outcomeReceipts[].deliveredCommit` the delivered commit of each outcome.

## Every command

<!-- authority table: generated from src/superagent-authority.ts; update it with npm run authority:table -->
| Command | What it does | Who may run it with `--as` | Side effects | Where |
| --- | --- | --- | --- | --- |
| `crucible status` | Goal and ticket state; `--intake <id> --json` gives `status` and `outcomeReceipts[].deliveredCommit`. | permission `status`; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible setup status` | Where a project's setup stands and what is missing. | permission `status`; owner authority for all projects | — | [skill](../../crucible-setup/SKILL.md) |
| `crucible env list` | The project's environment profiles. | permission `status`; owner authority for all projects | — | [skill](../../crucible-superagent/references/environments.md) |
| `crucible env check` | Runs an environment's read-only check. `--yes` (an ask-first environment's go) needs owner authority. | permission `status`; owner authority for all projects | — | [skill](../../crucible-superagent/references/environments.md) |
| `crucible conversation` | The planning history of a request. | permission `reports`; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible superagent brief` | One event with its question, options and answer commands. | permission `reports`; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible superagent log` | The identity's action log. | permission `reports`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent list` | The identity's permissions, `ownerProjects` and start grants (stale ones with their fix). | any identity, on itself; owner authority for all projects | — | [skill](../../crucible-superagent/references/authority.md) |
| `crucible superagent heartbeat` | Marks the identity alive. | any identity, on itself; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent note` | Adds a note to the identity's action log. | permission `note`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent connect` | Connects this chat, so Crucible messages it. | permission `watch`; owner authority for all projects | Replaces the identity's earlier connected chat. | [skill](../../crucible-holds/SKILL.md) |
| `crucible superagent resume` | With a name: resumes that listener. Without a name (any identity, on itself): the catch-up digest, with the goals that ended and the events the chat missed. | permission `manage`; owner authority for all projects | Clears the identity's missed-message warning (doctor `missed`). With a name, see `superagent pause`. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent pause` | Pauses a superagent listener (any identity's). | permission `manage`; owner authority for all projects | Its events wait until `superagent resume <name>`. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible watch wait` | Waits for the next event of the identity's registration. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible watch list` | The identity's registration: listening scope and event kinds. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible watch ack` | Acknowledges an event without handling it. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible watch register` | Registers a watcher. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible watch unregister` | Removes a watcher. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent claim` | Claims an event so no other identity handles it. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible superagent release` | Releases a claim; under owner authority, any identity's claim. | permission `watch`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible superagent complete` | Closes a claimed event with a reason. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent defer` | Defers a claimed event until a goal ends or a time. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible notify escalate` | Hands an event to the owner. | permission `watch`; owner authority for all projects | Raises an escalation on the dashboard. | [skill](../../crucible-holds/SKILL.md) |
| `crucible notify handled` | Mark handled on a warning, notice or escalation. | owner authority for its project; owner authority for all projects | An installation-wide one needs owner authority for all projects; a notice of the identity's own owner-authority action is closed with any owner authority it still holds. | [skill](../../crucible-superagent/references/authority.md) |
| `crucible schedule list` | The identity's schedules. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible schedule add` | Adds a schedule that wakes the identity. | permission `schedule`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible schedule remove` | Removes a schedule. | permission `schedule`; owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible schedule pause` | Pauses a schedule. | owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible schedule resume` | Resumes a schedule. | owner authority for all projects | — | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible remote-run list` | Pending remote writer requests. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-cloud/SKILL.md) |
| `crucible remote-run brief` | One remote writer request. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-cloud/SKILL.md) |
| `crucible remote-run started` | Reports a remote writer start. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-cloud/SKILL.md) |
| `crucible remote-run finished` | Reports a remote writer result. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-cloud/SKILL.md) |
| `crucible remote-run failed` | Reports a remote writer failure. | permission `watch`; owner authority for all projects | — | [skill](../../crucible-cloud/SKILL.md) |
| `crucible remote-run cancel-request` | Cancels a remote writer request. | owner authority for all projects | The writer's chat gets `remote-writer-cancelled`. | [skill](../../crucible-cloud/SKILL.md) |
| `crucible intake` | Starts a request; under owner authority also continues or retries one. | permission `start`; owner authority for its project; owner authority for all projects | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [skill](../../crucible-intake/SKILL.md) |
| `crucible submit` | Starts a settled brief. | permission `start`; owner authority for its project; owner authority for all projects | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [skill](../../crucible-superagent/references/commands.md) |
| `crucible delegate` | Starts a settled draft (the dashboard's Start). | owner authority for its project; owner authority for all projects | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [skill](../../crucible-superagent/references/commands.md) |
| `crucible send` | Asks the goal's live Orchestrator. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible superagent answer` | Answers a hold with a decision file. | permission `answer`; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible superagent recheck` | Re-checks a held review. | permission `recheck`; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible recheck` | Re-checks a goal or outcome. | permission `recheck`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-holds/SKILL.md) |
| `crucible run` | Restarts a goal's worker; under owner authority `--intake` also starts a settled plan that was never started. | permission `restart`; owner authority for its project; owner authority for all projects | Starting a plan may record the identity's chat as unreachable and warn that it cannot be reached. | [skill](../../crucible-superagent/references/commands.md) |
| `crucible land` | Records a delivery that landed outside Crucible. | permission `answer`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible amend` | Amends a running assignment. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible revoke` | Override: revokes a ticket decision; the ticket asks how to continue. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible narrow` | Narrows an outcome. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible retry` | Retries an outcome. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible cancel` | Cancels a goal or outcome. | permission `cancel`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible discard` | Discards a goal. | permission `discard`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible dismiss` | Dismisses a goal from Needs you. | permission `dismiss`; owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible continue-dependants` | Lets dependent goals continue. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-superagent/references/commands.md) |
| `crucible pause` | With `--intake`: pauses a goal. Without: pauses the whole Factory (owner authority for all projects). | permission `pause`; owner authority for its project; owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-operate/SKILL.md) |
| `crucible resume` | With `--intake`: resumes a goal. Without: resumes the whole Factory (owner authority for all projects). | permission `resume`; owner authority for its project; owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-operate/SKILL.md) |
| `crucible promote-lesson` | Promotes a lesson into the project's house rules. | owner authority for all projects | — | [skill](../../crucible-operate/SKILL.md) |
| `crucible project archive` | Archives a project. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-operate/SKILL.md) |
| `crucible project unarchive` | Unarchives a project. | owner authority for its project; owner authority for all projects | — | [skill](../../crucible-operate/SKILL.md) |
| `crucible project remove` | Removes a project (`--dry-run` previews). | owner authority for its project; owner authority for all projects | `--remove-identity` also removes identities. Under owner authority: an owner notice. | [skill](../../crucible-operate/SKILL.md) |
| `crucible uninstall` | `--stop-only` stops the installation's processes. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-operate/SKILL.md) |
| `crucible superagent permissions` | Grants or revokes permissions, start grants and owner authority. | any owner authority, on the identity itself; owner authority for all projects | Without `--as`, `--revoke owner` with no `--project` removes owner authority for every project. Under `--as` a self-revoke of owner authority needs `--project <id>` (`--project "*"` for all projects), and removing the last owner authority also needs `--confirm`. The output names the owner authority that remains. A revoke releases claims outside both the scope and the remaining owner authority. Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/authority.md) |
| `crucible superagent scope` | Sets the listening scope: project, goal and event kinds. | any owner authority, on the identity itself; owner authority for all projects | Only changes which events reach the identity; owner authority is separate and reaches events outside the scope only by ID. Events leaving the scope go to other identities; holds entering it are offered. Refused while a start grant lies outside the new scope. Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/authority.md) |
| `crucible superagent limits` | Sets wake limits. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent reset-session` | Forgets the standing wake session. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/watchers.md) |
| `crucible superagent remove` | Removes an identity. | owner authority for all projects | Under owner authority: an owner notice. | [skill](../../crucible-superagent/references/watchers.md) |
<!-- end of authority table -->
