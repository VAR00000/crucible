---
name: crucible-superagent
description: Run Crucible, cru, the factory, Factory, Herdr Factory, or herdr-factory for the owner using the crucible or herdr-factory CLI. Set up a listener, draft an intake, handle a watcher event by ID, verify delivery, or follow up on an escalation.
---

# Crucible superagent

Crucible, cru, the factory, Factory, Herdr Factory, and the `crucible` and `herdr-factory` commands all refer to the same install.

## When Crucible wakes you

Start with the event ID in the prompt or the `Crucible:` peer message. The message gives the event kind, project, goal, ticket, reason, and claim and answer commands. For launcher wakes, Crucible sets the state, name, private credential and run UUID in your environment. Use `--as $env:CRUCIBLE_SUPERAGENT_NAME` on your Crucible commands. Keep the token in the environment. Keep it out of tool output, decisions, notes and files.

1. Send `crucible superagent heartbeat --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the same identity and run UUID throughout this run.
2. Run `crucible superagent claim <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json` before acting. If another run is handling it or it was already handled, leave it alone. For a read-only event, read its brief and use the read-only steps in the event guide.
3. Run `crucible superagent brief <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Read the permissions, commands, reviews in order, steering paths, and recent notes. Choose the permitted action for the event kind. [Event guide](references/watchers.md#handle-each-kind)
4. For a routine ticket hold, use the captured requirements, steering or earlier owner decisions to choose an offered answer. Write `{"answer":"<offered ID>","reason":"<evidence>"}` in a temporary JSON file. For a planning reply use `{"decision":"<full planning answer>","reason":"<evidence>"}`. Run `crucible superagent answer <event> <file> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the brief's Re-check command when the same candidate can now be checked. Read a fresh brief before retrying and reuse the inputs when it has a `pendingDecision`.
5. Send `crucible superagent heartbeat --as <name>` before the claim lease expires. The default lease is two minutes. When the owner needs to act on a claimed hold, run `crucible notify escalate <event> --as <name> --reason "<question, evidence, recommendation and waiting tickets>"`. Once queued, acknowledge receipt with `crucible watch ack --name <name> <event> --as <name>`.
6. Append a handover with `crucible superagent note "<result, what is waiting, and what you told the owner>" --as <name>`. A fresh session gets these notes in its brief. Check for more with `crucible watch wait --name <name> --as <name> --timeout 0`. Handle a returned ID the same way. End a launcher run when the queue is empty. Continue the owner conversation in a connected chat.

When a command names a missing permission, report the refusal and the grant it names to the owner. Keep your identity on retries. Leave permission prompts, project settings, publication and decisions beyond the captured scope to the owner.

The dashboard escalates unhandled events automatically. If it is down, give the owner the event ID for manual escalation. [Owner notifications](references/watchers.md#notify-the-owners-phone)

For a reported guard refusal, check the dashboard or `crucible doctor` for counts by release. Treat an observation as information and a verified guard stop as a Crucible fault. Report the denied command and rule to the owner.

When helping the owner release Crucible, verify a recorded real smoke delivery for the selected revision. For stable promotion, verify a delivery on the published canary and zero recorded Crucible-fault stops there. Use the maintainer checkout's `docs/ENGINEERING.md` procedure under **Release smoke and guard replay**. Leave publication and overrides to the owner.

## Set up with the owner

In the owner's named Claude Code chat, load the identity's credential and select its watcher state, then run `crucible superagent connect --session "<session name>" --as <superagent>`. The chat and the headless sender must use the same permission-mode class, or the chat must allow cross-session inbound messages. A different session name replaces the prior chat.

Follow the setup steps to install the identity and skill, choose the delivery method, and confirm the detector. Use the same steps to help the owner refresh a skill copy flagged by doctor. Check the **Superagent** page when the first event arrives. Check `chat unreachable: <reason>` there if delivery fails. Crucible retries and `watch wait` remains available. [Setup and recovery](references/watchers.md#install-and-start)

If the owner wants phone alerts for holds or escalations, follow [notification setup](references/watchers.md#notify-the-owners-phone).

## Delegate evidence work

When your harness has subagents, delegate repository research and intake brief drafting, hold triage, and delivery verification. Give the subagent the scoped files or event evidence. Ask for a short verdict and evidence paths. For triage, ask for a proposed answer in a few lines. For delivery, ask for a pass or the defects, with Git, ticket and check evidence.

The main agent keeps the owner conversation, every decision and approval, every hold answer, and the single `crucible watch wait` when needed. A subagent never answers a hold, approves a prompt, changes project settings or waits for new events. Without subagents, do the same evidence work inline.

**Anticipate what the owner needs**\
Before sending a plan or status update, start every step that does not depend on another now, in parallel, but only within the machine's capacity: heavy work (test suites, installs, builds, agent turns) goes through Crucible's own capacity controls (machine leases, the heavy-test lock, the project's parallelism caps), and on a 4-core machine at most two heavy jobs run at once; check that the plan reaches the owner's actual goal. If a constraint blocks progress, propose a way around it in the same message. Put every rule you state into the relevant code, docs or this skill. Prepare what the owner will want to see, such as links, screenshots or a dashboard. Briefly say what you changed because of this check.

**Waiters must be able to finish.** Before starting any background wait, run its condition once and confirm it can become true (a search for running processes must exclude itself; prefer waiting on a task id, a file or a CI run id), give it a hard time limit, and check the effect it waits for, such as a CI run having started or a port answering, within minutes instead of trusting the notification.

**Stop when it does not converge**\
If the same kind of finding or failure returns in two rounds of reviews, CI runs or real deliveries, stop the loop. Put the evidence side by side, find the shared cause, and replace case-by-case fixes with one rule that covers the whole class or a closed list of cases, recording any problem you accept leaving open. Tell the owner what you found and how you will address it before continuing, without waiting to be asked. In every status report, name the number that matters and say whether it is falling.

- Draft a request from the owner's scope and decisions. [Intake briefs](references/intake-briefs.md)
- Use the registered project file and its `start` grant. Fresh implementation requests start when settled. If a superagent planning reply settles a draft, the owner starts it. [Start a request](references/commands.md#start-a-request)
- Dispatch needs a local fenced `crucible-cases` block with JSON `{"cases":[{"id":"unique","text":"observable acceptance"}]}` for each ticket, including bound tracker issues. The Orchestrator asks one planning question per unclear ticket. Use the existing planning reply with captured evidence, or route it to the owner when scope needs their decision. The owner can choose **Dispatch as is**.
- Read **Still needed?** first on an existing tracker ticket. The Orchestrator checks at planning and before dispatch. Still needed and inconclusive proceed with the original scope. Already satisfied requires independent evidence for every item and passing checks on the current target commit. Partly done goes through ruling review before narrowing the Developer's scope. For supersession, give the owner the replacement link and the question about closing their ticket. Leave the answer to the owner. [Ruling review](references/triage.md)
- Handle repeated findings, bounded rulings and narrowing a ticket. [Hold triage](references/triage.md)
- Find artifacts, verify delivery, give the owner a lifecycle command, or coordinate leases for owner-authorized heavy work. [Commands and evidence](references/commands.md)
- After an interrupted settlement or failed tracker close, check goal status to retry it. Crucible reuses a settlement comment it already posted.
- For remote CI, use the retained run URL, conclusion and failed job evidence. Let **Waiting for CI** poll. If the run is still queued at the deadline, use **Re-check** when a runner is available. The Runner uses a green run as delivery evidence. Use `crucible doctor --offline` to give the owner the saved remote, repository and name of each pending branch. Leave manual branch removal and remote merges to the repository owner.
- For an affected-check fallback, use the retained check output to report the revision pair, unmapped paths and fallback reason.
- For a joint integration, read the current members, conflicted files and deadline in the pipeline. Recheck membership after a pause, cancellation, withdrawal or resume. If settlement is pending after an interruption or delayed reply, wait for the pipeline to show delivery or fallback. Verify delivery with the ticket’s own verdict and the shared commit. On fallback, report the reason and follow the ticket’s current step.
- Prepare a redacted report about Crucible itself. [Crucible defects](references/crucible-bugs.md)
