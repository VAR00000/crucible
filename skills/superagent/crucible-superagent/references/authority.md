# Authority: what each grant lets you run

Every command you run with `--as <name>` is allowed by one of these, checked in this order:

| Grant | Lets you run |
| --- | --- |
| A permission (`status`, `reports`, `watch`, `answer`, `recheck`, `restart`, `note`, `amend`, `cancel`, `discard`, `dismiss`, `pause`, `resume`, `manage`, `schedule`) | The commands that name it below, within your listening scope. `manage` pauses and resumes any identity's listener. |
| None: any identity, when its owner asks in the chat | Setting a project up (`init` and the `setup` commands), `dashboard --ensure`, `notify test`, `doctor` and `update`. They give you no right over the project. An automatic wake runs them only with owner authority for all projects, except `doctor` without `--fix` and `--deep`. |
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

Owner commands that change who may do what, or stop work across projects (marked "an owner notice" below), leave the owner a dashboard notice when you run them under owner authority. `crucible notify handled <event> --as <name>` closes a warning, notice or escalation: a project's with owner authority for that project, an installation-wide one with owner authority for all projects, and your own owner-authority notices with any owner authority.

## Events a chat receives

A new registration listens for every event kind except `progress`: `needs-owner`, `stalled`, `banner`, `goal-ended`, `idle`, `escalation`, `scheduled`, `hold-resolved` and `start-request`. `crucible watch list --as <name>` shows your registration's kinds; `crucible superagent scope <name> --events <a,b> --as <name>` changes them (any owner authority, on yourself).

A connected chat that listens for `goal-ended` also gets the `progress` events that carry news, without listening for `progress`: [what to do with each](watchers.md#handle-each-kind).

## Goal state

`crucible status --intake <id> --as <name> --json` is the supported check: `status` is the goal state and `outcomeReceipts[].deliveredCommit` the delivered commit of each outcome.

## Every command

Owner authority for all projects runs every command, so a row names it only when nothing else allows the command.

<!-- authority table: generated from src/superagent/superagent-authority.ts; update it with npm run authority:table -->
| Command | What it does | Who may run it with `--as` | Side effects | Where |
| --- | --- | --- | --- | --- |
| `crucible status` | Goal and ticket state; `--intake <id> --json` gives `status` and `outcomeReceipts[].deliveredCommit`. | permission `status` | — | [commands](commands.md) |
| `crucible setup status` | Where a project's setup stands and what is missing. | permission `status` | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible version` | The installed version. | any identity, on itself | — | [less-common-commands](less-common-commands.md) |
| `crucible --version` | The installed version. | any identity, on itself | — | [less-common-commands](less-common-commands.md) |
| `crucible whatsnew` | What the installed version changed. | any identity, on itself | — | [operate](../../crucible-operate/SKILL.md) |
| `crucible config` | The effective backend, model and permission settings of a project. | permission `status` | — | [less-common-commands](less-common-commands.md) |
| `crucible contract check` | Checks a project's contract file. | permission `status` | — | [less-common-commands](less-common-commands.md) |
| `crucible env list` | The project's environment profiles. | permission `status` | — | [environments](environments.md) |
| `crucible env check` | Runs an environment's read-only check. Refused for an ask-first environment, whose check needs the owner's own terminal. | permission `status` | — | [environments](environments.md) |
| `crucible conversation` | The planning history of a request. | permission `reports` | — | [commands](commands.md) |
| `crucible superagent brief` | One event with its question, options and answer commands. | permission `reports` | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible superagent log` | The identity's action log. | permission `reports` | — | [watchers](watchers.md) |
| `crucible superagent list` | The identity's permissions, `ownerProjects` and start grants (stale ones with their fix). | any identity, on itself | — | [authority](authority.md) |
| `crucible superagent heartbeat` | Marks the identity alive. | any identity, on itself | — | [watchers](watchers.md) |
| `crucible superagent note` | Adds a note to the identity's action log. | permission `note` | — | [watchers](watchers.md) |
| `crucible superagent council` | Runs an experimental Council from this identity’s connected Claude Code chat. `on` or `off`: whether this installation has Council and its message cards. Without a value: the setting. | any identity, on itself | Shares only the agreed discussion with guests. Guest turns consume provider usage. Ending Council leaves the chat and factory work open. `on` and `off` apply to the whole installation: they need owner authority for all projects, never run in an automatic wake, and change only when the owner asks. | [council](council.md) |
| `crucible superagent connect` | Connects this chat, so Crucible messages it. | permission `watch` | Replaces the identity's earlier connected chat, and names its Herdr tab after its scope. A chat that already is another identity needs `--confirm <name>` to be this one as well. | [holds](../../crucible-holds/SKILL.md) |
| `crucible superagent reopen` | `on` or `off`: whether Crucible opens all superagent chats again when the owner opens Herdr after a restart. Without a value: the setting. | permission `watch` | Applies to every superagent on this installation, so change it only when the owner asks. | [watchers](watchers.md) |
| `crucible superagent resume` | With a name: resumes that listener. Without a name (any identity, on itself): lists everything that waits, the goals that ended and the events the chat missed. The list answers, claims and changes no request. | permission `manage` | The list only marks what it shows as read: the reminders to this chat and the missed-message warning (doctor `missed`) stop. With a name, see `superagent pause`. | [watchers](watchers.md) |
| `crucible superagent pause` | Pauses a superagent listener (any identity's). | permission `manage` | Its events wait until `superagent resume <name>`. | [watchers](watchers.md) |
| `crucible watch wait` | Waits for the next event of the identity's registration. | permission `watch` | — | [watchers](watchers.md) |
| `crucible watch list` | The identity's registration: listening scope and event kinds. | permission `watch` | — | [watchers](watchers.md) |
| `crucible watch ack` | Acknowledges an event without handling it. | permission `watch` | — | [watchers](watchers.md) |
| `crucible watch register` | Registers a watcher. | owner authority for all projects | Under owner authority: an owner notice. | [watchers](watchers.md) |
| `crucible watch unregister` | Removes a watcher. | owner authority for all projects | Under owner authority: an owner notice. | [watchers](watchers.md) |
| `crucible superagent claim` | Claims an event so no other identity handles it. | permission `watch` | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible superagent release` | Releases a claim; under owner authority, any identity's claim. | permission `watch`; owner authority for its project | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible superagent complete` | Closes a claimed event with a reason. | permission `watch` | — | [watchers](watchers.md) |
| `crucible superagent defer` | Defers a claimed event until a goal ends or a time. | permission `watch` | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible notify escalate` | Hands an event to the owner. | permission `watch` | Raises an escalation on the dashboard. | [holds](../../crucible-holds/SKILL.md) |
| `crucible notify handled` | Closes a warning, notice or escalation for everyone. | owner authority for its project | An installation-wide one needs owner authority for all projects; a notice of the identity's own owner-authority action is closed with any owner authority it still holds. | [authority](authority.md) |
| `crucible schedule list` | The identity's schedules. | permission `watch` | — | [watchers](watchers.md) |
| `crucible schedule add` | Adds a schedule that wakes the identity. | permission `schedule` | — | [watchers](watchers.md) |
| `crucible schedule remove` | Removes a schedule. | permission `schedule` | — | [watchers](watchers.md) |
| `crucible schedule pause` | Pauses a schedule. | owner authority for all projects | — | [watchers](watchers.md) |
| `crucible schedule resume` | Resumes a schedule. | owner authority for all projects | — | [watchers](watchers.md) |
| `crucible remote-run list` | Pending hosted Developer requests. | permission `watch` | — | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible remote-run brief` | One hosted Developer request. | permission `watch` | — | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible remote-run started` | Reports a hosted Developer start. | permission `watch` | — | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible remote-run finished` | Reports a hosted Developer result. | permission `watch` | — | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible remote-run failed` | Reports a hosted Developer failure. | permission `watch` | — | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible remote-run cancel-request` | Cancels a hosted Developer request. | owner authority for all projects | The connected chat gets `remote-writer-cancelled`. | [cloud](../../crucible-cloud/SKILL.md) |
| `crucible intake` | Starts a request; under owner authority also continues or retries one. | permission `start`; owner authority for its project | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [intake](../../crucible-intake/SKILL.md) |
| `crucible submit` | Starts a settled brief. | permission `start`; owner authority for its project | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [commands](commands.md) |
| `crucible delegate` | Starts a settled draft (Start on Needs you). | owner authority for its project | Starting work may record the identity's chat as unreachable and warn that it cannot be reached. | [commands](commands.md) |
| `crucible superagent answer` | Answers a Needs you item with a decision file: an offered answer, a ruling, or a way out (a `recheck` answer needs permission `recheck` instead of `answer`, and on a ticket that contradicts itself also `amend` or owner authority; `retry`, `continue-dependants` and `not-now` need owner authority, and so does an offered answer that narrows or splits the ticket, revokes a decision, changes a recorded invariant or integrates without the reviewer's evidence). | permission `answer` | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible recheck` | Re-checks a goal or outcome. On a ticket that contradicts itself, permission `recheck` also needs `amend` or owner authority. | permission `recheck`; owner authority for its project | — | [holds](../../crucible-holds/SKILL.md) |
| `crucible run` | Restarts a goal's worker; under owner authority `--intake` also starts a settled plan that was never started. | permission `restart`; owner authority for its project | Starting a plan may record the identity's chat as unreachable and warn that it cannot be reached. | [commands](commands.md) |
| `crucible land` | Records a delivery that landed outside Crucible. | permission `answer`; owner authority for its project | — | [commands](commands.md) |
| `crucible pull-request` | Records the pull request of a goal by its address, that the owner asked for one (`--wanted`), or that none is wanted (`--none`). | permission `watch`; owner authority for its project | The dashboard shows it, and the worker follows its state. Nothing changes on GitHub or Azure DevOps. | [commands](commands.md) |
| `crucible amend` | Amends a running assignment. | owner authority for its project | — | [commands](commands.md) |
| `crucible revoke` | Override: revokes a ticket decision; the ticket asks how to continue. | owner authority for its project | — | [commands](commands.md) |
| `crucible narrow` | Narrows an outcome. | owner authority for its project | — | [commands](commands.md) |
| `crucible retry` | Retries an outcome. | owner authority for its project | — | [commands](commands.md) |
| `crucible cancel` | Cancels a goal or outcome. | permission `cancel`; owner authority for its project | — | [commands](commands.md) |
| `crucible discard` | Closes a plan or conversation that nothing was started for. A request under way is called off with `crucible cancel`. | permission `discard`; owner authority for its project | — | [commands](commands.md) |
| `crucible dismiss` | Dismisses a goal from Needs you. | permission `dismiss`; owner authority for its project | — | [commands](commands.md) |
| `crucible continue-dependants` | Lets dependent goals continue. | owner authority for its project | — | [commands](commands.md) |
| `crucible init` | Registers a repository, writing and committing `crucible.json` when it has none. | any identity, when its owner asks in the chat | An identity limited to a project registers only that one. `--force` and `--yolo` need owner authority for all projects: they replace settings the owner chose. | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup checks add` | Adds a check the owner approved. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup coverage` | Sets the coverage check. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup tracker none` | Keeps tickets local. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup tracker scope` | Sets the part of an Azure DevOps project that is this repository's queue. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup intake` | Sets how a request picks its route. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup reviewers` | Sets who is asked to review the pull requests of a project. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup decline` | Records that the owner declined a stage or feature. | any identity, when its owner asks in the chat | `registration`, `owner` and `chat` are the person's own answers: they stay on this computer and out of `crucible.json`. | [setup](../../crucible-setup/SKILL.md) |
| `crucible setup sync` | Brings the stored project record up to date with its file or folder. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible dashboard` | With `--ensure`: starts the dashboard if needed and gives its address. Every other option needs owner authority for all projects. | any identity, when its owner asks in the chat | — | [setup](../../crucible-setup/SKILL.md) |
| `crucible doctor` | Checks the installation; `--fix` repairs what it can. | any identity, when its owner asks in the chat | An identity limited to a project or goal runs it without `--fix`. An automatic wake runs it without `--fix` and `--deep`. | [less-common-commands](less-common-commands.md) |
| `crucible update` | Updates Crucible when the owner asks. | any identity, when its owner asks in the chat | Not for an identity limited to a project or goal. | [commands](commands.md) |
| `crucible notify test` | Sends a test notification to the owner's devices. | any identity, when its owner asks in the chat | — | [watchers](watchers.md) |
| `crucible setup budget` | Sets the spending limits of a project (`--goal`, `--day`, `--project <id>`). It edits its `crucible.json`; a held ticket goes on after a re-check. Without owner authority it sets only a first limit, where none applies yet. | owner authority for its project | — | [budgets](budgets.md) |
| `crucible pause` | With `--intake`: pauses a goal. Without: pauses the whole installation (owner authority for all projects). | permission `pause`; owner authority for its project | Under owner authority: an owner notice. | [operate](../../crucible-operate/SKILL.md) |
| `crucible resume` | With `--intake`: resumes a goal. Without: resumes the whole installation (owner authority for all projects). | permission `resume`; owner authority for its project | Under owner authority: an owner notice. | [operate](../../crucible-operate/SKILL.md) |
| `crucible project archive` | Archives a project. | owner authority for its project | — | [operate](../../crucible-operate/SKILL.md) |
| `crucible project unarchive` | Unarchives a project. | owner authority for its project | — | [operate](../../crucible-operate/SKILL.md) |
| `crucible project remove` | Removes a project (`--dry-run` previews). | owner authority for its project | `--remove-identity` also removes identities. Under owner authority: an owner notice. | [operate](../../crucible-operate/SKILL.md) |
| `crucible tray` | Turns the icon next to the Windows clock on or off. It shows whether the dashboard runs. | owner authority for all projects | — | [commands](commands.md) |
| `crucible uninstall` | `--stop-only` stops the installation's processes. | owner authority for all projects | Under owner authority: an owner notice. | [operate](../../crucible-operate/SKILL.md) |
| `crucible superagent permissions` | Grants or revokes permissions, start grants and owner authority. | any owner authority, on the identity itself | Without `--as`, `--revoke owner` with no `--project` removes owner authority for every project. Under `--as` a self-revoke of owner authority needs `--project <id>` (`--project "*"` for all projects), and removing the last owner authority also needs `--confirm`. The output names the owner authority that remains. A revoke releases claims outside both the scope and the remaining owner authority. Under owner authority: an owner notice. | [authority](authority.md) |
| `crucible superagent scope` | Sets the listening scope: project, goal and event kinds. | any owner authority, on the identity itself | Only changes which events reach the identity; owner authority is separate and reaches events outside the scope only by ID. Events leaving the scope go to other identities; holds entering it are offered. Refused while a start grant lies outside the new scope. Under owner authority: an owner notice. | [authority](authority.md) |
| `crucible superagent install` | Installs an identity, or refreshes its skills; with `--launcher` also changes how it is woken. | owner authority for all projects | `--launcher` on an installed identity ends a waking pause, so a connected chat needs `--as` for it. A plain skill refresh leaves no notice. Under owner authority: an owner notice. | [watchers](watchers.md) |
| `crucible superagent limits` | Sets wake limits. | owner authority for all projects | Under owner authority: an owner notice. | [watchers](watchers.md) |
| `crucible superagent reset-session` | Forgets the standing wake session. | owner authority for all projects | Under owner authority: an owner notice. | [watchers](watchers.md) |
| `crucible superagent remove` | Removes an identity. | owner authority for all projects | Under owner authority: an owner notice. | [watchers](watchers.md) |
<!-- end of authority table -->
