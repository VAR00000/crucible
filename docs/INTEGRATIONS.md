# Integrations

[Back to README](../README.md#what-it-is-built-on)

## Agent terminals

Herdr is a separate application. It supplies the panes for the interactive Orchestrator and views of running Developers and Verifiers. `crucible open <intake-id>` opens the running workers from the Windows host. Crucible selects the Codex, Claude Code or Copilot CLI per role and retains the execution binding. Each CLI uses its own sign-in. See [backend settings](REFERENCE.md#global-cli-backend-selection).

## Codebase Memory MCP

Crucible can supply agents with a structural index for locating symbols, callers and dependencies. The managed graph is tied to the worktree's source root. Startup can refresh the index before a role uses it. An unavailable index leaves the role to read the source directly. Set `"codebaseMemory": false` in the project file to disable it.

Listing, indexing and deleting graphs have no fixed short limit. A call fails only when it stops making progress (no output or cache-file activity, and on Linux no CPU activity; Windows has no CPU signal) for the stall limit, which grows by one second per stored graph, or when it passes a generous ceiling. A worker's startup indexing also stops after a quarter of the role's remaining deadline, so a slow index cannot use up the role's time. A role with no deadline of its own (a Verifier, including the final reviewer, whose window lives in the workflow) indexes for at most 5 minutes. Set `codebaseMemoryLimits` in the global `config.json`: `stallSeconds` (default 60), `perGraphSeconds` (1), `ceilingMinutes` (30; `HERDR_CODEBASE_MEMORY_INDEX_TIMEOUT_MS` overrides it for a worker), `attempts` (3, for the existing-graph check) and `hookRefreshSeconds` (60, how long a worker waits for a graph refresh at its exit and for a refresh still running when it ends; a value above the ceiling is capped and `crucible config` says so) and `minTrackedFiles` (100; a repository with fewer files in `git ls-files` is not indexed, because shell reads are cheaper there, and `0` indexes every repository). Setup, `setup status` and `crucible config` print the limits in force. When the graph check still fails, the worker starts without the graph tools and its brief says the graph is unavailable. Crucible records the attempt with invocation evidence and retires a graph when its goal's worktree is removed. Each cleanup sweep also deletes orphaned graphs: Factory-named graphs whose worktree is missing from disk and was inside a Factory state directory. Graphs you made for other paths are never touched. A skipped small repository installs and indexes nothing, its roles are told no graph exists, and `crucible doctor` and `crucible setup status` say `skipped: small repo`. `crucible doctor` reports the stored graphs, their size and the orphans, and `doctor --fix` removes the orphans. See [index implementation](../src/memory/codebase-memory-hooks.ts) and [cleanup](CLEANUP.md).

## Ticket trackers

| Tracker | CLI | What Crucible does |
| --- | --- | --- |
| GitHub | `gh` | Reads linked issues during intake. Binds existing issues or creates them under the project tracker. Comments on or closes bound issues as outcomes settle. |
| Azure DevOps | `az boards`, `az devops invoke` | Binds or creates work items (the type follows the project's process, or `tracker.workItemType`) and posts outcome updates; text travels in a file, not on the command line. Provide the work item's text in the request when it supplies requirements. |
| Local | None | Keeps ticket records with the goal in Crucible. |

The dashboard links to issues and work items from retained bindings. Delivery normally updates a local Git branch. Remote source publication needs separate authorization. See [tracker settings](REFERENCE.md#tickets-and-intake-route).

## Glassbox

An interactive Orchestrator can open a browser diff review when Glassbox is installed. Ask to review branch changes, a commit range or working changes. The runtime opens a captured comparison and records submitted comments with it. Feedback can be reconciled against current source and routed as follow-up work. See [review tooling](../src/checks/glassbox-review.ts).

A Developer's commit starts a graph refresh in the background: the PostToolUse hook only records `running` and starts a detached, lease-guarded process (inside the worker's Windows job object, so it ends with the worker), then tells the worker, in hook output, which commit its graph is at and which HEAD is (`Codebase Memory graph is from an older commit: graph aaaaaaaaaa, HEAD bbbbbbbbbb`). The refresh is limited by progress and the ceiling like every other graph call, not by the hook timeout, so `hookRefreshSeconds` no longer has to fit inside the 15 s hook timeout. Each worker invocation records two separate receipts: `codebase-memory-index.json` (what startup indexed, with its commit) and `codebase-memory-refresh.json` (`running`, `refreshed`, `failed` with the error, or `skipped`, with the commit the graph is at). A failed or interrupted refresh leaves the graph at its older commit and says so; the worker never waits for it, and at exit it waits at most `hookRefreshSeconds` for a refresh still running, then stops it so no process or lease outlives the worker. Dashboard ticket and goal details list graph, native and shell reads per role (and graph calls the guard rejected), and `crucible doctor` warns when at least three recent workers had a ready graph and none of them queried it.

Workers start by being told the exact tool names for their CLI (`mcp__herdr_factory_codebase_memory_mcp__search_graph` for Claude and Codex, `herdr_factory_codebase_memory_mcp-search_graph` for Copilot) and that every graph call carries the `project` named in the brief. A call without it, or with an argument outside the pinned contract, is recorded as a guard observation and counted as a rejected graph call; the guard's reason names the project and the accepted arguments.

