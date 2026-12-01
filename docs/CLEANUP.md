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

- The normal test harness places child `TEMP`, `TMP` and `TMPDIR` under `herdr-factory-tests\<run-id>\tmp` and uses a Windows Job Object. It verifies containment before removal. Direct `node --test` bypasses this harness.
- Failed contained runs keep up to five reports of up to 1 MiB each in `herdr-factory-tests\reports`. Full harness runs also keep their latest per-file logs and summaries there.
- For historical scratch, inspect both `%LOCALAPPDATA%\Temp` and `%LOCALAPPDATA%\Temp\2`. Record free space before and after.
- Match any `hf-*` directory to the literal prefix in its test source and establish its ownership. Confirm that its exact process and containment have stopped.
- Resolve each removal target under the intended Temp root. Exclude Git worktrees and retained paused state. Leave reparse points, native provider homes and shared tool directories in place.
