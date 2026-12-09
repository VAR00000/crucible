---
name: crucible-cloud
description: Launch, report, or stop a Claude cloud writer. Recover a pending request after chat delivery fails. Explain remote writer availability and hosted checks.
---

# Cloud execution

For availability questions, run `crucible setup status [project] --json` and report `remoteWriters.available` and its reason. The local Runner performs delivery checks and independent verification. Configured checks can run in hosted CI.

## `remote-writer-request`

If chat delivery fails, run `crucible remote-run list --as <name>`. Each pending request includes its ID, repository, run branch, and writer brief.

1. Use your Claude cloud session tools to create a session. Set the source repository to the requested repository, the source revision to the run branch, and the outcome branch to the same run branch. Use the complete writer brief as the prompt.
2. Report the session ID as soon as the session starts. Use the request event ID for `<request-id>` and your registered superagent name for `<name>`.
   ```text
   crucible remote-run started <request-id> --session <id> [--url <url>] --as <name>
   ```
3. When the writer returns its commits on the run branch, report the resulting commit SHA. If creation or execution fails, report the reason.
   ```text
   crucible remote-run finished <request-id> --commit <sha> --as <name>
   crucible remote-run failed <request-id> --reason <text> --as <name>
   ```

On `remote-writer-cancelled`, stop the named hosted session. If the notice has only a request ID, stop any session you started or are starting for that request. If Crucible rejects a session report because the request was cancelled, stop the session.
