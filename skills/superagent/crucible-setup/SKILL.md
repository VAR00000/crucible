---
name: crucible-setup
description: Set up or resume a project in chat. Check setup for "start a new project", "build me …", "add … to …" and "fix …"; route changes to a registered project through intake.
---

# Set up a project

Read the [Crucible router](../crucible/SKILL.md) for the product change and reply rules. Use this walkthrough to register a repository or resume setup. Send requests for changes to a registered project through intake.

## Walkthrough

Run `crucible setup status [project] --json` first and on “Where were we?” Use the named project ID, repository directory, project file or current directory. Use only the state directory named by setup status. Pass its `state` as `--state` on subsequent commands. Ask only for a choice or fact the command and repository cannot supply.

When `readyWithDefaults` is true and setup is incomplete, offer one confirmation for the remaining defaults: register the repository, save the inferred check (for example `npm run test`) and run it once with `--verify-checks`, keep tickets local, run without a spending cap, grant `superagent` permission to start requests for this project, and connect this chat. Keep existing choices and recorded invariants. Use the effective models and leave optional stages at their defaults. Apply the whole approved plan on "yes", then report the observed result and invite the first request.

Otherwise, cover one stage per message. Explain its purpose in one sentence, make one recommendation in one sentence and apply it after the owner confirms. Run every command yourself and make approved file edits yourself. Use the authorized owner context for setup writes and the scoped superagent identity for its own connection. Keep credentials in their secure input or environment. Surface any permission decision in chat.

1. **Repository** — Run `crucible init <directory> --dry-run --json` when registration is needed. Recommend registration in one sentence naming the branch, the files the plan will commit (`crucible.json` and `AGENTS.md` for a new repository), and that workers run without approval prompts when the plan enables it. Apply with `crucible init <directory> --yes --json`.
2. **Checks** — When `containsCode: false`, keep `bootstrap` and say in one sentence that the first ticket declares the checks. Otherwise recommend checks from the repository evidence. Save the approved commands, removing `bootstrap` when saving the first checks, then run `crucible setup status <project> --verify-checks --json` and report any failure with its exit code. Then offer `checks.suggestions` in one message: lint and coverage for the detected stack, each with its tool. On yes, save an installed lint suggestion with `setup checks add lint` and an installed coverage suggestion with `setup coverage`, adding its report path to `.gitignore`, and verify them the same way. A failing lint check on existing code is a finding to report, not a reason to drop the check without asking. For a suggestion with `installed: false`, never save its command: offer to send its `install` text as a request through intake, whose ticket adds and configures the tool and then declares the check. Offer a coverage minimum or `--baseline coverage-baseline.json` only when the owner wants coverage to block delivery.
3. **Architecture and invariants** — Offer the architecture intake route to record the rules the Verifier should enforce.
4. **Tracker** — Bind the issue tracker for this project or confirm that tickets stay local.
5. **Models** — Confirm the effective backend, model and reasoning effort for each role.
6. **Budgets** — Offer `budgets.recommendation` in one sentence with the per-goal and per-day dollar limits and their token equivalents. On yes, save the recommended dollar limits to `costBudgets.goal.usd` and `costBudgets.projectDay.usd`. Say the dollar amounts are estimates from token usage. If `budgets.pricing.unpriced` names a model, Crucible refuses dollar limits: offer a token limit or a decline.
7. **Superagent connection** — Recommend reusing `superagent` for this chat and granting it permission to start requests and to apply the owner's rulings to held tickets for this project. After approval, use the matching registration or install `superagent` if absent, then run `crucible superagent permissions <identity> --grant start --project <project-id>` and `crucible superagent permissions <identity> --grant amend` in the owner context before connecting. A connected chat cannot change its permissions later. Connect from the named chat with `crucible superagent connect --session "<session name>" --as <identity>`. Check `superagent.agents[].grants` and the chat result before marking the stage complete. A grant with `changes` is stale (the target, checks or worker permissions moved since approval); report the changes and its `fix` as an owner action outside this chat. If another chat owns the registration, preserve it and use a separate identity for this chat. For other identities marked `unused`, offer to remove them with owner approval before connecting. Once this chat is connected it cannot change permissions or remove identities; those become owner actions in the dashboard or outside the chat.
8. **Remote writers** — Offer remote execution only when setup status shows support and the owner wants it.

Run the following in the project directory for approved configuration changes.

- `crucible setup checks add <name> -- <executable> [args...]` adds an agreed check. Pass each argument separately.
- `crucible setup coverage --report <path> [--min-lines <percent>] [--min-branches <percent>] [--baseline <file>] -- <executable> [args...]` saves the coverage check from a suggestion's `coverage` fields.
- `crucible setup budget --goal <limit> --day <limit>` saves either or both limits. Use a whole token count or `usd:<amount>`.
- `crucible setup tracker none` keeps tickets local. `crucible setup decline <stage>` records a decline, such as `budgets` for no cap.
- Use these commands for setup settings and let the CLI write and validate the project configuration.
- For architecture, follow the [intake skill](../crucible-intake/SKILL.md) in setup mode. For installation or chat delivery details, read [installation operations](../crucible-operate/SKILL.md).

For chat connection, take the state directory from setup status and use the registered identity or default to `superagent`. If needed, register it in the approved owner context with `crucible superagent install <name> --tool claude --project '<project id>' --state '<state directory>' --json`. In Claude Code, obtain this chat's own session name from the `ListAgents` result "This session is …". Never ask the owner for the state directory, identity or session name, and never invent a session name. If the session itself supplies no name, report chat as missing. Run `crucible superagent connect --session <name> --as <identity> --state <state> --accept-messages --json`. Include in the stage 7 recommendation that `--accept-messages` lets Crucible's messages arrive without an approval prompt by accepting messages from all the owner's Claude Code sessions; leave it out if the owner declines. If connect returns `warning` (or setup status shows `superagent.chat.inboundWarning`), tell the owner and give its step. Report completion only after setup status confirms delivery.

Holds and events reach only the connected chat. When setup status reports `chatHere: false` for the identity, say so plainly: this project's holds go to another chat, not this one. Recommend moving them here and, on yes, reconnect this chat with the command above. Never report the chat stage as done for this chat in that case.

When a stage changes project files, commit the approved files to the target branch with the message `Crucible setup: <stage>`. Stage approval covers the commit. Before editing an existing repository, verify that the target branch is checked out. Review the diff, stage only the approved paths, then commit with `git commit --only -m "Crucible setup: <stage>" -- <paths>`. Preserve unrelated edits and staging. Initialization already commits its generated files.

Run setup status again after each stage. Give one line with the observed result in plain words and link to the Project page using `dashboard.url`. If the URL is missing, give `dashboard.reason` in one sentence. For an unregistered project, link to Projects if `crucible dashboard --ensure --json` returns an address. Resume at the first missing or failing stage, preserving recorded declines and reporting unavailable capabilities. Say what a declined stage means instead of naming the status: "Tickets stay local." or "No spending cap.", not "Tracker: declined".

## First request

When the owner finishes the walkthrough, invite their first request. Read [intake](../crucible-intake/SKILL.md) and use the project's `intakeWorkflow` from setup status. On the first eligible request, give one route with a one-line reason for `suggest`, take that route and briefly state why for `auto`, or proceed directly for `skip`.
