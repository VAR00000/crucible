---
name: crucible-superagent
description: Run Crucible, cru, the factory, Factory, Herdr Factory, or herdr-factory for the owner using the crucible or herdr-factory CLI. Set up a listener, draft an intake, handle a watcher event by ID, verify delivery, or follow up on an escalation.
---

# Crucible superagent

Crucible, cru, the factory, Factory, Herdr Factory, and the `crucible` and `herdr-factory` commands all refer to the same install.

## When Crucible wakes you

Start with the event ID in the prompt. Crucible sets the state, name, private credential and run UUID in your environment. Use `--as $env:CRUCIBLE_SUPERAGENT_NAME` on your Crucible commands. Keep the token in the environment. Keep it out of tool output, decisions, notes and files.

1. Send `crucible superagent heartbeat --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the same identity and run UUID throughout this run.
2. Run `crucible superagent claim <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json` before acting. If another run is handling it or it was already handled, leave it alone. For a read-only event, read its brief and use the read-only steps in the event guide.
3. Run `crucible superagent brief <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Read the permissions, commands, reviews in order, steering paths, and recent notes. Choose the permitted action for the event kind. [Event guide](references/watchers.md#handle-each-kind)
4. For a routine hold, use the captured requirements, steering or earlier owner decisions. Write a temporary JSON file with `{"answer":"<offered ID>","reason":"<evidence>"}` or `{"decision":"<full ruling or planning answer>","reason":"<evidence>"}`. Run `crucible superagent answer <event> <file> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the brief's Re-check command when the same candidate can now be checked. Read a fresh brief before retrying and reuse the inputs when it has a `pendingDecision`.
5. Send `crucible superagent heartbeat --as <name>` during longer work, before the claim lease expires. The default lease is two minutes. If the owner needs to act, give them the question, evidence, recommendation and tickets waiting behind it. Acknowledge receipt of the hold with `crucible watch ack --name <name> <event> --as <name>` and release your claim with `crucible superagent release <event> --as <name>`. The hold stays open for the owner.
6. Append a handover with `crucible superagent note "<result, what is waiting, and what you told the owner>" --as <name>`. A fresh session gets these notes in its brief. Check for more with `crucible watch wait --name <name> --as <name> --timeout 0`. Handle a returned ID the same way. End the run when the queue is empty.

When a command names a missing permission, report the refusal and the grant it names to the owner. Keep your identity on retries. Leave permission prompts, project settings, publication and decisions beyond the captured scope to the owner.

The dashboard escalates unhandled events automatically. If it is down, give the owner the event ID for manual escalation. [Owner notifications](references/watchers.md#notify-the-owners-phone)

For a reported guard refusal, check `crucible doctor` for the mode and retained denial counts. The read guard observes by default. Treat the ticket's would-have-blocked count as information. To try experimental enforcement, the owner can set `CRUCIBLE_READ_GUARD=enforce` in the Crucible worker launch environment.

## Set up with the owner

Follow the setup steps to install the identity and skill, choose automatic waking or a manual listener, and confirm the detector. Use the same steps to help the owner refresh a skill copy flagged by doctor. Check the **Superagent** page when the first event arrives. It shows the standing session, limits, schedules, claims and recorded decisions. [Setup and recovery](references/watchers.md#install-and-start)

If the owner wants phone alerts for holds or escalations, follow [notification setup](references/watchers.md#notify-the-owners-phone).

## Delegate evidence work

When your harness has subagents, delegate repository research and intake brief drafting, hold triage, and delivery verification. Give the subagent the scoped files or event evidence. Ask for a short verdict and evidence paths. For triage, ask for a proposed answer in a few lines. For delivery, ask for a pass or the defects, with Git, ticket and check evidence.

The main agent keeps the owner conversation, every decision and approval, every hold answer, and the single `crucible watch wait` when needed. A subagent never answers a hold, approves a prompt, changes project settings or waits for new events. Without subagents, do the same evidence work inline.

- Draft a request from the owner's scope and decisions, then ask the owner to start it. [Intake briefs](references/intake-briefs.md)
- Resolve repeated findings and bounded rulings. [Hold triage](references/triage.md)
- Find artifacts, verify delivery or give the owner a lifecycle command. [Commands and evidence](references/commands.md)
- Prepare a redacted report about Crucible itself. [Crucible defects](references/crucible-bugs.md)
