# Worked example: CSV export

[Back to README](../README.md#documentation)

This walkthrough uses an example orders repository. Its target is `main`. The project has fast unit tests and a full integration check. Its tracker uses GitHub issues.

## 1. Write the request

> Add CSV export for completed orders. Include the order ID, completion date and total. Preserve the existing JSON export and order access rules. Implement this on the local delivery branch.

Put the request in `request.txt` in the target repository. You can also include the URL of an existing GitHub issue.

```powershell
crucible intake crucible.json request.txt
```

The Orchestrator can propose an engineering route or ask a question, such as which timezone the dates should use. Reply in the same intake using the ID it prints. An interactive Orchestrator or your superagent chat can also take the request.

## 2. Check the plan

Suppose the Orchestrator proposes two tickets. The first covers CSV generation, including escaping and authorization. The second exposes the download and depends on the first ticket's export interface. The runtime checks coverage and dependencies, then starts the settled implementation request. If you asked for planning only, use the returned `next` command when you want to start.

Open **Projects** to see the dependency edge. The second ticket waits for its prerequisite. That wait is visible even while another ticket is running.

## 3. Follow the candidate

The Developer for CSV generation works in an isolated worktree. The implementation can use focused tests for individual records, quoting and access rules. The runtime runs the project's checks on the candidate, fast and full. The independent Verifier then reads the candidate and checks it against the ticket. The full tier runs again at integration.

In **Now**, tap the ticket to see the current role, its recent activity and the pipeline. An actionable finding, such as missing CSV escaping, goes back to the Developer for repair and another assessment.

## 4. Answer a hold

If a required integration check repeatedly fails on unchanged source because a service appears unavailable, the Orchestrator can triage the stop. If the ticket remains held for a re-check, **Needs you** offers **Re-check**. Restore the service and ask the superagent to re-check (`crucible recheck`), which re-runs checks on the retained candidate. A decision hold instead shows the question and its available answers.

## 5. Read the outcome

Successful delivery records the observed commit on `main`. The associated issue receives an outcome comment and Crucible tries to close it. The dependent download ticket can then start. In **History**, open a finished ticket to see what was delivered and inspect its review and check evidence.
