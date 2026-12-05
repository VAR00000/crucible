# Commands and evidence

Crucible runs on native Windows. Use the state from setup or the state set in your wake environment.

| What | Where |
| --- | --- |
| Default state | `%LOCALAPPDATA%\crucible` |
| Native run artifacts | `<state>\native\<intake-id>\` |
| Dashboard | `http://127.0.0.1:8240` or the owner's configured address |
| Dashboard data | `<dashboard>/api/dashboard` |
| Dashboard startup and restart log | `<state>\dashboard\dashboard.log` |
| Worker log | `<state>\worker.log` |
| Temporal | `127.0.0.1:7233`, UI on `:8233` by default |
| Captured project contract | `crucible.json` in the project root and the goal's retained project record |
| Your request and answer files | Keep drafts and decision files outside the project repository. |

## Start a request

Prepare the brief from the owner's requirements. Keep every superagent and owner credential out of the request, brief and acceptance criteria. Run `crucible superagent list --as <name> --json` and look for the project in `startGrants`. Use the registered project file path in `crucible intake <project.json> <request.txt> --as <name> --json` for a fresh conversation or `crucible submit <project.json> <brief.json> --as <name>` for a settled brief. Use the granted worker policy as-is. If Crucible refuses a credential, remove it before retrying.

If the grant is missing or the configuration changed, give the owner the refusal and the printed grant command. If planning refuses to start because a house-rule file changed, give the owner the affected paths and retained intake ID. Start a fresh request after the owner reviews the changes and re-approves the grant. The owner can restore the approved files and retry the retained intake. The owner also delegates retained drafts with `crucible delegate <intake-id> <revision>`. For a planning hold on an existing goal, use the brief's scoped answer command and keep any linked intake ID it returns.

## Read and verify delivery

Use `crucible status --intake <id> --as <name> --json` and the dashboard's ticket details. Read `crucible conversation <id> --as <name>` for the scoped planning history. The delivery commit must be on the requested target branch, the bound ticket must report the same outcome, and required checks and reviews must have passed for that candidate. Use retained Runner reports for check results. Give the owner a pass or the defects, with evidence paths. The owner handles publication.

If a final review is waiting on evidence, read the resume condition in the event brief. Use its Re-check command when the evidence is available. Report an unavailable review or a rejection with its recorded findings.

## Recover the worker

The dashboard supervises workers after a crash or reboot. Read its warning and `worker.log`. If it needs a restart, use the claimed warning event and the exact intake and state shown on the dashboard.

```powershell
crucible run --intake <id> --event <event> --reason "<evidence>" --as <name> --state "<directory>"
```

Confirm the command reports `"worker": "ready"` and the goal advances or shows its retained pause.

## Commands for the owner terminal

The owner can use `crucible doctor --json` to check the release, dashboard listener and autostart task. Use `crucible dashboard --ensure --json --state "<directory>"` to ensure the dashboard is serving. A `waiting` or `error` result names what to resolve. If an installation lacks the Q15 autostart task, the owner can register it with `crucible doctor --fix` using the installation's command path.

For an update, have the owner check `crucible update --check --json`, drain goals, close Orchestrators, and run `crucible update` with the approved channel or release tag. The updater reports SQLite backups. After the update, read `crucible whatsnew --json` and use `doctor --json` to verify the checkable actions.

## Coordinate heavy commands

When the owner enables `CRUCIBLE_MACHINE_LEASES=1`, wrap authorized heavy commands that share the Factory's table with `crucible lease run`. Start exclusive suites from an unleased shell. If Crucible cannot verify ancestry for a legacy worker lease, wait for the reported lease to end.

Use `--urgent` on `lease run` or `lease acquire` when the owner requests priority. Use `crucible lease list` to report queue order and stale holders. Give the owner the stale lease's ID, PID and timestamp for an override decision. The owner can run `crucible lease release <id> --stale` against the same table. For a plain harness lease, point both commands at the harness table with `CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY` set to `%LOCALAPPDATA%\Temp\Crucible-Test-Leases` or the run's configured directory.
