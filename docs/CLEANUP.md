# Cleanup and retained work

[Back to README](../README.md#operating-crucible)

## Project worktrees

The Temporal worker watches for eligible cleanup after delivery or a safe stop. For a manual pass, run this from the project root:

```powershell
crucible cleanup
```

| Worktree | Cleanup rule |
| --- | --- |
| Delivered | Removes the worktree and branch if the target still contains the delivered branch tip and cleanup confirms it is safe. |
| Blocked or Cancelled | Keeps the worktree for `cleanup.retainDays` (default 3). A later delivery of the same ticket can make it eligible sooner. Its branch preserves the committed candidate. |
| Running, paused or unknown | Keeps the worktree when a writer can still own it or cleanup cannot confirm a safe stop. |
| Retired check checkout | Reclaims owned check scratch whose use has ended. |

Cleanup checks repository ownership, tracked edits and process identity. A held worktree cleanup lock or Codebase Memory graph lease defers removal. After removal, Crucible retires the matching graph when it owns it. Each cleanup sweep and `crucible cleanup` also delete orphaned Codebase Memory graphs (Factory-named, worktree gone from a Factory state directory); other graphs stay. Read the command's reason for each item it keeps or fails to remove.

Keep `%LOCALAPPDATA%\crucible` and any migration junction from `%LOCALAPPDATA%\herdr-factory` (on Linux, both are under `~/.local/share` or `$XDG_DATA_HOME`). SQLite records, registered worktrees and Temporal history can retain the old paths.

## Crucible development scratch

- Run a test file with `node test/run-tests.ts <file>`. The harness assigns each run an owned scratch directory and a job (a Windows Job Object on Windows). At startup it checks for abandoned services and prunes verified scratch after 24 hours without writes. Set `CRUCIBLE_TEST_SCRATCH_MAX_AGE_HOURS` to change the age.
- Scratch registries live under the active Temp directory and its sibling Windows session Temp directories, including `%LOCALAPPDATA%\Temp\2`. From a worktree root, cleanup also checks `.factory/test-scratch`. Set `CRUCIBLE_TEST_SCRATCH_WORKTREE=1` to put new harness runs there, or `0` to limit scanning to Temp.
- Run `crucible cleanup --scratch` or `node test/run-tests.ts --reap` from the worktree root to apply the same checks immediately. The output lists removed directories and the number of file bytes removed.
- `crucible-env-mcp-<pid>-*` directories in the user's Temp directory (`%LOCALAPPDATA%\Temp` on Windows) hold a Claude Orchestrator's temporary MCP server file. The session removes its own on exit and every Orchestrator launch removes those whose owning process (pid and creation identity) no longer runs, so a leftover from a crash may be deleted by hand once that process is gone. They can hold server credentials.
- Pruning requires an ended owner and verified shutdown. Scratch containing a reparse point, Git metadata, a Factory state database or a `retain-scratch` marker stays in place. Historical `hf-*` directories and separately run live fixtures stay in place when they lack harness ownership records.
- `crucible doctor` reports test scratch size, leftover services, and free space on the state and Temp volumes. It warns below 5 GB by default. Set `CRUCIBLE_DISK_WARNING_GB` to change the threshold.
- To stop a separately verified legacy Herdr test session in PowerShell, clear `HC_SOCKET` and `HC_TERMINAL_ID` from the shell environment, set `$env:HC_SESSION = '<factory-test-uuid>'`, then run `hc server stop`. In a POSIX shell, `unset HC_SOCKET HC_TERMINAL_ID` and `export HC_SESSION=<factory-test-uuid>`.
- Failed runs that complete teardown keep up to five reports of up to 1 MiB each in the scratch registry's `reports` directory. With leases enabled, each suite writes its own directory of per-file logs, a failure log and timings. The harness atomically publishes the relative run directory in the `directory` field of `*-latest.json`. With leases off, the harness replaces the suite's `*-latest` directory and adjacent `*-latest.log` on each run. CI collects `fast-suite-latest.log` and `full-suite-shard-*-latest.log`.
