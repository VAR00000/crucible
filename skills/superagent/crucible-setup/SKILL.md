---
name: crucible-setup
description: Walk the owner through adding a project in chat or resume its setup from observed state.
---

# Set up a project

Start this walkthrough when the owner says they want to start, add or set up a project. Keep setup in chat. An existing ticket goes through intake.

## Walkthrough

Run `crucible setup status [project] --json` first and on “Where were we?” Use the named project ID, repository directory, project file or current directory. Ask only for a choice or fact the command and repository cannot supply.

For each stage, explain its purpose in one sentence, make one recommendation and apply it after the owner confirms. Run every command yourself and make approved file edits yourself. Use the authorized owner context for setup writes and the scoped superagent identity for its own connection. Keep credentials in their secure input or environment. Surface any permission decision in chat.

1. **Repository** — Select the local repository and delivery branch so Crucible knows where approved changes belong.
2. **Checks** — Agree which checks the Runner must pass, using configured checks and inferred candidates as evidence.
3. **Architecture and invariants** — Offer the architecture intake route to record the rules the Verifier should enforce.
4. **Tracker** — Bind the issue tracker for this project or confirm that tickets stay local.
5. **Models** — Confirm the effective backend, model and reasoning effort for each role.
6. **Budgets** — Agree spending limits or confirm that the project should run without a cap.
7. **Superagent connection** — Confirm registration and connect the owner's chat so it can receive Crucible events.
8. **Remote writers** — Offer remote execution only when setup status shows support and the owner wants it.

Use `crucible init <directory> --yes --json` for an approved repository that needs initialization or registration. When confirming checks, save only the agreed commands and remove `bootstrap` when saving the first checks. For architecture, read the [intake skill](../crucible-intake/SKILL.md) and follow its architecture route in setup mode. For registration and connection, read [installation operations](../crucible-operate/SKILL.md).

Record an explicit decline in the project configuration under `setup.declined` as a list of the relevant names (`remote`, `checks`, `architecture`, `decisions`, `tracker`, `models`, `budgets`, `registration`, `chat`, `remoteWriters`). Use `tracker.type: none` for local tickets. Clear a decline when reopening its stage.

When a stage changes project files, commit the approved files to the target branch with the message `Crucible setup: <stage>`. Stage approval covers the commit. Before editing an existing repository, verify that the target branch is checked out. Review the diff, stage only the approved paths, then commit with `git commit --only -m "Crucible setup: <stage>" -- <paths>`. Preserve unrelated edits and staging. Initialization already commits its generated files.

Run setup status again after each stage. Give one line with the observed done, missing or declined result and link to the Project page. Use its dashboard URL, or get the address with `crucible dashboard --ensure --json` and append the Project path. If the project is unregistered, link to Projects and say when its page will appear. Resume at the first missing stage, preserving recorded declines and reporting unavailable capabilities.

## First request

When the owner finishes the walkthrough, invite their first request. Read [intake](../crucible-intake/SKILL.md) and use the project's `intakeWorkflow` from setup status. On the first eligible request, give one route with a one-line reason for `suggest`, take that route and briefly state why for `auto`, or proceed directly for `skip`.
