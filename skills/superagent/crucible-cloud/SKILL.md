---
name: crucible-cloud
description: Launch, report, or stop a Claude cloud writer. Recover a pending request after chat delivery fails. Explain remote writer availability and hosted checks.
---

# Cloud execution

For availability questions, run `crucible setup status [project] --json` and report `remoteWriters.available` and its reason. The local Runner performs delivery checks and independent verification. Configured checks can run in hosted CI.

## `remote-writer-request`

If chat delivery fails, run `crucible remote-run list --as <name>`. Each pending request includes its ID, repository, run branch, and writer brief.

The chat message carries the request ID, project, ticket, run branch and repository, but not the writer brief. Print the brief with:

```text
crucible remote-run brief <request-id> --as <name>
```

Writer sessions run under the owner's account and appear in the owner's session list, but they are not conversations with the owner. The owner talks to you; you talk to the writers. Never ask the owner to answer a writer session.

1. Use your Claude cloud session tools to create a session. Set the source repository to the requested repository, the source revision to the run branch, and the outcome branch to the same run branch. Use the complete output of `crucible remote-run brief` as the prompt. Title it `Crucible writer: <project> <ticket>` and tag it `crucible-writer`, so the owner can tell it apart from their chats. Run it on Sonnet (`claude-sonnet-5-5`) at medium effort, the same split as the setup defaults: Sonnet writes, Opus at medium effort reviews.
2. Report the session ID as soon as the session starts. Use the request event ID for `<request-id>` and your registered superagent name for `<name>`.
   ```text
   crucible remote-run started <request-id> --session <id> [--url <url>] --as <name>
   ```
3. When the writer returns its commits on the run branch, report the resulting commit SHA. If creation or execution fails, report the reason.
   ```text
   crucible remote-run finished <request-id> --commit <sha> --as <name>
   crucible remote-run failed <request-id> --reason <text> --as <name>
   ```

4. Archive the writer session as soon as you have reported `finished` or `failed`, so it leaves the owner's session list. Its work is on the run branch and in Crucible; the session itself is not needed afterwards.

On `remote-writer-cancelled`, stop the named hosted session and archive it. If the notice has only a request ID, stop and archive any session you started or are starting for that request. If Crucible rejects a session report because the request was cancelled, stop and archive the session.
