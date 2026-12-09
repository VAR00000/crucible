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

Cleanup checks repository ownership, tracked edits and process identity. A held worktree cleanup lock or Codebase Memory graph lease defers removal. After removal, Crucible retires the matching graph when it owns it. Read the command's reason for each item it keeps or fails to remove.

Keep `%LOCALAPPDATA%\crucible` and any migration junction from `%LOCALAPPDATA%\herdr-factory`. SQLite records, registered worktrees and Temporal history can retain the old paths.

## Crucible development scratch

- Run a test file with `node test/run-tests.ts <file>`. The harness assigns its own temporary directory and Windows Job Object, and checks prior runs for abandoned services at startup.
- `crucible doctor` reports leftover test services and unverified scratch. From a Crucible checkout run `node test/run-tests.ts --reap` to stop jobs with complete ownership evidence for an ended harness run. Scratch stays available when a service survives outside its verified job.
- To stop a separately verified legacy Herdr test session in PowerShell, clear `HC_SOCKET` and `HC_TERMINAL_ID` from the shell environment, set `$env:HC_SESSION = '<factory-test-uuid>'`, then run `hc server stop`.
- Failed contained runs keep up to five reports of up to 1 MiB each in `herdr-factory-tests\reports`. With leases enabled, each suite writes its own directory of per-file logs, a failure log and timings. The harness atomically publishes the relative run directory in the `directory` field of `*-latest.json`. With leases off, the harness replaces the suite's `*-latest` directory and adjacent `*-latest.log` on each run. CI collects `fast-suite-latest.log` and `full-suite-shard-*-latest.log`.
- For historical scratch, inspect both `%LOCALAPPDATA%\Temp` and `%LOCALAPPDATA%\Temp\2`. Record free space before and after.
- Match any `hf-*` directory to the literal prefix in its test source and establish its ownership. Confirm that its exact process and containment have stopped.
- Resolve each removal target under the intended Temp root. Exclude Git worktrees and retained paused state. Leave reparse points, native provider homes and shared tool directories in place.
