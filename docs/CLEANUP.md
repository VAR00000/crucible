# Cleanup and retained work

[Operating Crucible](OPERATING.md)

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

## Temporary files and disk space

- `crucible-env-mcp-<pid>-*` directories in the user's Temp directory (`%LOCALAPPDATA%\Temp` on Windows) hold a Claude Orchestrator's temporary MCP server file. The session removes its own on exit and every Orchestrator launch removes those whose owning process (pid and creation identity) no longer runs, so a leftover from a crash may be deleted by hand once that process is gone. They can hold server credentials.
- `crucible doctor` reports free space on the state and Temp volumes and warns below 5 GB. Set `CRUCIBLE_DISK_WARNING_GB` to change the threshold.
- Its **Test scratch** row counts what test runs of Crucible itself left in the Temp directory. `crucible cleanup --scratch` removes the folders whose run has ended and which nobody has written to for 24 hours. It keeps any folder that holds Git metadata or a Factory database.
