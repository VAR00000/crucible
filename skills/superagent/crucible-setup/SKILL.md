---
name: crucible-setup
description: Set up or resume a project in chat. Check setup for "start a new project", "build me …", "add … to …" and "fix …"; route changes to a registered project through intake.
---

# Set up a project

Read the [Crucible router](../crucible/SKILL.md) for the product change and reply rules. Use this walkthrough to register a repository or resume setup. Send requests for changes to a registered project through intake.

## Walkthrough

Run `crucible setup status [project] --json` first and on “Where were we?” Use the named project ID, repository directory, project file or current directory. Ask only for a choice or fact the command and repository cannot supply.

When `readyWithDefaults` is true and setup is incomplete, offer one confirmation for the remaining defaults: register the repository, save the inferred check (for example `npm run test`), keep tickets local, run without a spending cap, and connect this chat. Keep existing choices and recorded invariants. Use the effective models and leave optional stages at their defaults. Apply the whole approved plan on "yes", then report the observed result and invite the first request.

Otherwise, cover one stage per message. Explain its purpose in one sentence, make one recommendation and apply it after the owner confirms. Run every command yourself and make approved file edits yourself. Use the authorized owner context for setup writes and the scoped superagent identity for its own connection. Keep credentials in their secure input or environment. Surface any permission decision in chat.

1. **Repository** — Select the local repository and delivery branch so Crucible knows where approved changes belong.
2. **Checks** — Agree which checks the Runner must pass, using configured checks and inferred candidates as evidence.
3. **Architecture and invariants** — Offer the architecture intake route to record the rules the Verifier should enforce.
4. **Tracker** — Bind the issue tracker for this project or confirm that tickets stay local.
5. **Models** — Confirm the effective backend, model and reasoning effort for each role.
6. **Budgets** — Agree spending limits or confirm that the project should run without a cap.
7. **Superagent connection** — Confirm registration and connect the owner's chat so it can receive Crucible events.
8. **Remote writers** — Offer remote execution only when setup status shows support and the owner wants it.

Use `crucible init <directory> --yes --json` for approved initialization or registration. Run the following in the project directory for approved configuration changes.

- `crucible setup checks add <name> -- <executable> [args...]` adds an agreed check. Pass each argument separately.
- `crucible setup budget --goal <limit> --day <limit>` saves either or both limits. Use a whole token count or `usd:<amount>`.
- `crucible setup tracker none` keeps tickets local. `crucible setup decline <stage>` records a decline, such as `budgets` for no cap.
- Use these commands for setup settings and let the CLI write and validate the project configuration.
- For architecture, follow the [intake skill](../crucible-intake/SKILL.md) in setup mode.

For chat connection, take the state directory from setup status and use the registered identity or default to `superagent`. If needed, register it in the approved owner context with `crucible superagent install <name> --tool claude --project '<project id>' --state '<state directory>' --json`. In Claude Code, obtain this chat's own session name from the `ListAgents` result "This session is …". Never ask the owner for the state directory, identity or session name, and never invent a session name. If the session itself supplies no name, report chat as missing. Use the identity credential in the session environment and run `crucible superagent connect --session <name> --as <identity> --state <state> --json`. Report completion only after setup status confirms delivery.

When a stage changes project files, commit the approved files to the target branch with the message `Crucible setup: <stage>`. Stage approval covers the commit. Before editing an existing repository, verify that the target branch is checked out. Review the diff, stage only the approved paths, then commit with `git commit --only -m "Crucible setup: <stage>" -- <paths>`. Preserve unrelated edits and staging. Initialization already commits its generated files.

Run setup status again after each stage. Give one line with the observed done, missing or declined result and link to the Project page using `dashboard.url`. If the URL is missing, give `dashboard.reason` in one sentence. For an unregistered project, link to Projects if `crucible dashboard --ensure --json` returns an address. Resume at the first missing stage, preserving recorded declines and reporting unavailable capabilities.

## First request

When the owner finishes the walkthrough, invite their first request. Read [intake](../crucible-intake/SKILL.md) and use the project's `intakeWorkflow` from setup status. On the first eligible request, give one route with a one-line reason for `suggest`, take that route and briefly state why for `auto`, or proceed directly for `skip`.
