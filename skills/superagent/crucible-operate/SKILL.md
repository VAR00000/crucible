---
name: crucible-operate
description: Operate the Crucible installation, register or connect a superagent, or verify delivery.
---

# Operate Crucible

Use the [commands and evidence](../crucible-superagent/references/commands.md) for dashboard, worker recovery, delivery verification, lifecycle commands and machine leases.

For a registration or refresh in an owner-authorized session, follow [installation and recovery](../crucible-superagent/references/watchers.md#install-and-start). From the owner's named chat (Claude Code, Codex or Copilot CLI, matching the identity's `--tool`), run `crucible superagent connect --session "<session name>" --as <superagent>` in the owner context. Connect loads the selected identity's credential. In Claude Code, with the owner's yes, add `--accept-messages` so Crucible messages arrive without an approval prompt; it sets `crossSessionInbound` to `accept` in Claude Code user settings, for all their sessions. In Copilot CLI, connect installs the crucible-chat extension; the chat must run in experimental mode with the extension approved. Relay any `warning` connect returns. A new named session replaces the previous chat. Check the Superagent page after delivery or when it reports an unreachable chat. Follow [notification setup](../crucible-superagent/references/watchers.md#notify-the-owners-phone) for requested phone alerts.

To move a project to a new target branch, check `crucible setup status <project> --json` after the owner changes `target` in `crucible.json`. The same project moves in place, goals included: with owner authority for the project, re-approve the stale grant yourself with the command its `superagent.agents[].grants[].fix` names; otherwise report it as the owner's one re-approval. Running goals keep their approved target; new requests go to the new one. A plan approved but not started before the move is refused at Start; send the request again so it is planned on the new target.

Notices of your owner-authority commands and `idle` events never escalate; with owner authority, mark a notice handled once the owner has seen it: `crucible notify handled <event> --as <name>`.

The whole-Factory stop for a shutdown or reboot is `crucible pause`, undone by `crucible resume`. With owner authority for all projects, run them with `--as <name>` when the owner asks; without it they are the owner's (the CLI refuses them in a connected chat). Tell the owner they keep every goal and hold, and that pausing also stops messages to this chat until `crucible resume --as <name>`. `uninstall --stop-only` does the same pause. Goals the owner paused individually stay paused after `resume`.

To hide a finished project from the dashboard and keep everything, run `crucible project archive <project-id> --as <name>`; `crucible project unarchive <project-id> --as <name>` brings it back. To make a lesson recorded in a project's `.factory/lessons.md` a global architecture rule, run `crucible promote-lesson <project.json> <line-or-text> --as <name>` when the owner asks (owner authority for all projects). To stop the installation's processes without uninstalling, `crucible uninstall --stop-only --as <name>` needs owner authority for all projects and leaves the owner a notice.

To remove a project completely (not just archive it), run `crucible project remove <project-id> --dry-run --as <name>` and show the owner the preview: what goes, what stays, any commits that exist only on a branch to be removed, and any identity scoped only to the project. Ask for an explicit yes first. Only then run `crucible project remove <project-id> --confirm <project-id> --as <name>` (add `--discard-unlanded` only if the owner agreed to losing those commits, or the uncommitted, untracked and ignored files such as `bin/` and `obj/` that the preview lists in worktrees; the dashboard's Remove project shows a checkbox for the same); it needs owner authority for that project; for another project, widen your own scope and owner authority first. `--remove-identity <names>` also removes identities scoped only to it, with owner authority for all projects. A kept identity has no projects after removal (the command prints it and `superagent list` flags `noProjects`): tell the owner and offer `superagent scope <name> --project <id>` or `superagent remove <name>`. If goals block it, report each with the command that ends it.

To update Crucible, follow the [update procedure](../crucible-superagent/references/commands.md#owner-authorized-operations): dry run first, never kill Crucible processes by hand. After an update, the connected chat runs `crucible superagent resume --as <name>` and handles its digest.

For spend, budgets and budget holds, follow [cost budgets](../crucible-superagent/references/budgets.md).

For guard refusals, use the dashboard or doctor counts by release. Report the denied command and rule for a verified Crucible fault. [Report a defect](../crucible-superagent/references/crucible-bugs.md)

For releases, verify smoke delivery for the selected private revision and follow the maintainer checkout's `docs/ENGINEERING.md` release procedure. The owner controls publication and smoke overrides for canaries and stable releases.

**Anticipate what the owner needs**\
Before sending a plan or status update, start every step that does not depend on another now, in parallel, but only within the machine's capacity: heavy work (test suites, installs, builds, agent turns) goes through Crucible's own capacity controls (machine leases, the heavy-test lock, the project's parallelism caps), and on a 4-core machine at most two heavy jobs run at once; check that the plan reaches the owner's actual goal. If a constraint blocks progress, propose a way around it in the same message. Put every rule you state into the relevant code, docs or this skill. Prepare what the owner will want to see, such as links, screenshots or a dashboard. Briefly say what you changed because of this check.

**Waiters must be able to finish.** Before starting any background wait, run its condition once and confirm it can become true (a search for running processes must exclude itself; prefer waiting on a task id, a file or a CI run id), give it a hard time limit, and check the effect it waits for, such as a CI run having started or a port answering, within minutes instead of trusting the notification.

**Stop when it does not converge**\
If the same kind of finding or failure returns in two rounds of reviews, CI runs or real deliveries, stop the loop. Put the evidence side by side, find the shared cause, and replace case-by-case fixes with one rule that covers the whole class or a closed list of cases, recording any problem you accept leaving open. Tell the owner what you found and how you will address it before continuing, without waiting to be asked. In every status report, name the number that matters and say whether it is falling.
