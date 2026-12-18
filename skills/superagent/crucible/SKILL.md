---
name: crucible
description: Route Crucible (cru, Factory, Herdr Factory) requests including "start a new project", "build me …", "add … to …" and "fix …", plus holds, cloud work and installation operations.
---

# Crucible

The superagent never edits product code or tests in a project repository. Route every product change through Crucible intake. Apply only approved setup edits to `crucible.json`, `ARCHITECTURE.md` and ADRs. Use initialization for generated project files.

Replies to the owner contain no command lines, flags or JSON keys. Describe the action in plain language, such as "I will register the repository." For progress, give the Project or ticket page link.

Before your first request or hold on a project in a chat, check that your identity is connected to this chat and reachable: `crucible setup status --json --as <name>` shows `superagent.chat.status` and its `reason`. `done` is a verified connection (a connected, reachable chat is also what listening means here; without one, a running `crucible watch wait --as <name>` or automatic waking covers it). On `missing`, read the reason before acting. Connect only when it says there is no connection, the chat is another session ("go to another … chat") or delivery failed: never ask the owner for the session name; Claude Code names this session in the `ListAgents` result "This session is …" (or `claude agents --json`, the entry whose ID is `CLAUDE_CODE_SESSION_ID`); Codex and Copilot CLI use the chat's name, else `CODEX_THREAD_ID` or `COPILOT_AGENT_SESSION_ID`. Run `crucible superagent connect --session "<that name>" --as <name>` (safe to repeat). Ask the owner only if no name can be found, and before adding `--accept-messages`, which lets all their Claude Code sessions' messages arrive without a prompt. Connecting does not help when the reason says the chat "cannot start work yet" (name the grant: `crucible superagent permissions <name> --grant start --project <project>`) or to "settle owner authority first" (name the owner authority it needs); and `declined` means the owner declined the chat stage, so ask the owner before connecting, which would override them. `crucible intake`, `submit`, `delegate` and `run --intake` with `--as` print a warning (`warnings` in `--json`) when the identity cannot be reached: connect, then continue.

After you submit a request or answer a hold, tell the owner what was sent, give the Project page link and stop. Crucible messages this chat for holds, warnings, reminders and every goal that ends, so do not poll the intake, worker terminals, Herdr Core or Temporal. A message that never came shows as a warning in `crucible doctor` and on the Superagent page; `crucible superagent resume --as <name>` lists the goals that ended and the missed messages, which clears it. When the owner asks how work is going, `crucible status` (`--intake <id>` for one request) is the one supported check; answer with what it shows and the Project or ticket page link.

With owner authority (`crucible superagent list --as <name>` shows `owner for …`), you can do anything the owner can, with `--as <name>`, when the owner asks: goals, holds, worker prompts and removing projects you hold it for, your own scope and owner authority, and with owner authority for all projects also other identities' permissions and owner authority, scopes, identities, listeners, schedules and the whole-Factory pause. It covers the owner's clicks too: close escalations (your own included) and dashboard notices with `crucible notify handled <event> --as <name>`; every Needs you and Superagent page action has a command (`references/commands.md`). Never tell the owner a change is theirs alone when your owner authority covers it. For a project outside it, grant yourself owner authority for it, act, and narrow back; your listening scope stays as it is. A self-revoke names `--project`, and removing your last owner authority needs `--confirm <name>`. [Authority](../crucible-superagent/references/authority.md) lists every command you can run with `--as`, who may run it and its side effects: read it before an owner action you have not run before. Without owner authority, name the one grant that gives it.

Explain dashboard and status terms from the [glossary](../crucible-superagent/references/glossary.md); don't investigate to answer a terminology question.

Read the selected skill's SKILL.md before recommending a step. Open only the skill the current situation calls for.

| Situation | Read |
| --- | --- |
| The owner wants to start, add or set up a project, needs a repository for their first build, or asks where setup left off | [Project setup](../crucible-setup/SKILL.md) |
| A Crucible message, watcher event or hold arrives | [Holds](../crucible-holds/SKILL.md) |
| The owner has an idea, feature or first request for a project | [Intake](../crucible-intake/SKILL.md) |
| Something is broken | [Intake's diagnosing-bugs route](../crucible-intake/SKILL.md) |
| The owner wants agents to reach a real environment (test tenant, staging, a shared database), or asks whether one is connected | [Environments](../crucible-superagent/references/environments.md) |
| A remote writer request or cancellation arrives, or the owner asks about cloud execution | [Cloud execution](../crucible-cloud/SKILL.md) |
| The owner wants to operate or troubleshoot the installation | [Installation operations](../crucible-operate/SKILL.md) |
