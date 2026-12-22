---
name: crucible-cloud
description: Launch, report, or stop a hosted writer on Claude cloud, Codex cloud or the Copilot coding agent. Recover a pending request after chat delivery fails. Explain remote writer availability and hosted checks.
---

# Cloud execution

For availability questions, run `crucible setup status [project] --json` and report `remoteWriters.available` and its reason. The local Runner performs delivery checks and independent verification. Configured checks can run in hosted CI.

## `remote-writer-request`

If chat delivery fails, run `crucible remote-run list --as <name>`. Each pending request includes its ID, runner (none means Claude cloud), repository, run branch, and writer brief.

The chat message carries the request ID, project, ticket, runner, model, run branch and repository, but not the writer brief. Print the brief with:

```text
crucible remote-run brief <request-id> --as <name>
```

Writer sessions run under the owner's accounts and appear in the owner's session or task lists, but they are not conversations with the owner. The owner talks to you; you talk to the writers. Never ask the owner to answer a writer.

1. Start the writer on the request's runner, with the complete output of `crucible remote-run brief` as its prompt or task:
   - **Claude cloud** (no runner named): use your Claude cloud session tools to create a session. Set the source repository to the requested repository, the source revision to the run branch, and the outcome branch to the same run branch. Title it `Crucible writer: <project> <ticket>` and tag it `crucible-writer`. Use the requested model, or Sonnet (`claude-sonnet-5-6`) when none is named, at medium effort.
   - **Copilot coding agent**: save the brief to a file, then run `gh agent-task create -F <file> --base <run branch> -R <owner/repo>`. The task's ID is its pull request number. The Copilot coding agent uses the repository's own model setting.
   - **Codex cloud**: save the brief to a file, then run `codex exec --cloud --env <codex environment> -m <model> --json -o <result file> - < <brief file>` from the project checkout. Leave out `--env` when the request names no environment, and `-m` when it names no model. The thread ID it prints is the session ID.
2. Report the session or task ID as soon as it starts. Use the request event ID for `<request-id>` and your registered superagent name for `<name>`.
   ```text
   crucible remote-run started <request-id> --session <id> [--url <url>] --as <name>
   ```
3. When the writer is done, report its result. If creation or execution fails, report the reason.
   - Claude cloud: the commit SHA on the run branch: `crucible remote-run finished <request-id> --commit <sha> --as <name>`
   - Copilot: its pull request branch, from `gh pr view <number> -R <owner/repo> --json headRefName`: `crucible remote-run finished <request-id> --branch <copilot/...> --as <name>`
   - Codex cloud: the result file from `-o`, whose single diff block holds the change (if it has none or several, ask the writer with `codex exec resume --cloud <thread> "<request>"` for one complete diff block): `crucible remote-run finished <request-id> --patch <result file> --as <name>`
   ```text
   crucible remote-run failed <request-id> --reason <text> --as <name>
   ```

4. Archive a Claude writer session as soon as you have reported `finished` or `failed`, so it leaves the owner's session list. Crucible deletes the run branch and a Copilot pull request branch after it takes the result, which closes that pull request.

When the owner asks to withdraw a pending request, run `crucible remote-run cancel-request <request-id> --as <name>` (owner authority for all projects); the writer's chat then gets `remote-writer-cancelled`.

On `remote-writer-cancelled`, stop the named hosted session or task and archive it (`gh agent-task` has no stop command: close its pull request with `gh pr close <number> -R <owner/repo> --delete-branch`). If the notice has only a request ID, stop any writer you started or are starting for that request. If Crucible rejects a report because the request was cancelled, stop the writer.
