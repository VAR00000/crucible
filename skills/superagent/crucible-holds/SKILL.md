---
name: crucible-holds
description: Claim and handle a Crucible watcher event or hold within its grants.
---

# Crucible holds

Follow the [Crucible router](../crucible/SKILL.md) rules for owner replies when reporting a hold or progress.

## When Crucible wakes you

Start with the event ID in the prompt or the `Crucible:` peer message. The message gives the event kind, project, goal, ticket, reason, and claim and answer commands. For launcher wakes, Crucible sets the state, name, private credential and run UUID in your environment. Use `--as $env:CRUCIBLE_SUPERAGENT_NAME` on your Crucible commands. Keep the token in the environment. Keep it out of tool output, decisions, notes and files.

1. Send `crucible superagent heartbeat --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the same identity and run UUID throughout this run.
2. Run `crucible superagent claim <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json` before acting. If another run is handling it or it was already handled, leave it alone. For a read-only event, read its brief and use the read-only steps in the event guide.
3. Run `crucible superagent brief <event> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Read the permissions, commands, reviews in order, steering paths, and recent notes. Choose the permitted action for the event kind. [Event guide](../crucible-superagent/references/watchers.md#handle-each-kind)
4. For a routine ticket hold, use the captured requirements, steering or earlier owner decisions to choose an offered answer. Write `{"answer":"<offered ID>","reason":"<evidence>"}` in a temporary JSON file. For a planning reply use `{"decision":"<full planning answer>","reason":"<evidence>"}`; planning questions have no offered IDs. On a request your start grant opened, your planning reply starts the work like the owner's: answer `proceed` to a route question, or `start` when the plan is settled and waits for the go. When the owner gives a ruling that no offered answer carries, such as what counts as a failing run, write their ruling as `{"decision":"<the owner's ruling>","reason":"<what they said and why>"}`. Crucible records it and applies it as an amendment to the held ticket. It needs the `amend` permission, which the brief's `ruling` line reports. Run `crucible superagent answer <event> <file> --as $env:CRUCIBLE_SUPERAGENT_NAME --json`. Use the brief's Re-check command when the same candidate can now be checked. Read a fresh brief before retrying and reuse the inputs when it has a `pendingDecision`.
5. Send `crucible superagent heartbeat --as <name>` before the claim lease expires. The default lease is two minutes. When the owner needs to act on a claimed hold, run `crucible notify escalate <event> --as <name> --reason "<question, evidence, recommendation and waiting tickets>"`. Once queued, acknowledge receipt with `crucible watch ack --name <name> <event> --as <name>`.
6. Append a handover with `crucible superagent note "<result, what is waiting, and what you told the owner>" --as <name>`. A fresh session gets these notes in its brief. Check for more with `crucible watch wait --name <name> --as <name> --timeout 0`. Handle a returned ID the same way. End a launcher run when the queue is empty. Continue the owner conversation in a connected chat.

When a command names a missing permission, report the refusal and the grant it names to the owner. Keep your identity on retries. A "yes" in the chat never lets you run a command as owner: drop `--as`, unset your credentials or your chat CLI's markers, or run an owner-only command (`amend`, `pause`, `resume`, `narrow`, `delegate`, `superagent permissions` and the like), and a connected chat is refused. Ask the owner to grant the named permission or to act in the dashboard. Bring permission decisions and decisions beyond the captured scope to the owner.

The dashboard escalates unhandled events automatically. If it is down, tell the owner in the chat. [Owner notifications](../crucible-superagent/references/watchers.md#notify-the-owners-phone)

For repeated findings, bounded rulings and narrowing, use [hold triage](../crucible-superagent/references/triage.md). Read the current members, conflicted files and deadline for a joint integration. Recheck membership after pauses, cancellations, withdrawals or resumes. Verify each ticket against its verdict and the shared commit, or report its fallback step.

A cost-budget hold names recorded spend, runs that finished with usage unknown (the provider reported nothing, so the real spend is higher) and runs still in flight (not reported yet). Name all three when you report the hold to the owner, with the two ways out in [cost budgets](../crucible-superagent/references/budgets.md).

For remote CI, use the retained run URL, conclusion and failed job. Let **Waiting for CI** poll. Use **Re-check** at the deadline when a runner is available. For an affected-check fallback, report the retained revision pair, unmapped paths and fallback reason.

Check goal status after an interrupted settlement or failed tracker close. Crucible reuses its posted settlement comment. [Commands and evidence](../crucible-superagent/references/commands.md)

When your harness supports delegation, ask a scoped subagent for a verdict and evidence paths. Keep the owner conversation, decisions, hold answers and single queue wait in the main agent.
