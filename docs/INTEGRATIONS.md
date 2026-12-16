# Integrations

[Back to README](../README.md#what-it-is-built-on)

## Agent terminals

Herdr is a separate application. It supplies the panes for the interactive Orchestrator and views of running Developers and Verifiers. `crucible open <intake-id>` opens the running workers from the Windows host. Crucible selects the Codex, Claude Code or Copilot CLI per role and retains the execution binding. Each CLI uses its own sign-in. See [backend settings](REFERENCE.md#global-cli-backend-selection).

## Codebase Memory MCP

Crucible can supply agents with a structural index for locating symbols, callers and dependencies. The managed graph is tied to the worktree's source root. Startup can refresh the index before a role uses it. An unavailable index leaves the role to read the source directly. Set `"codebaseMemory": false` in the project file to disable it.

Listing, indexing and deleting graphs have no fixed short limit. A call fails only when it stops making progress (no output or cache-file activity, and on Linux no CPU activity; Windows has no CPU signal) for the stall limit, which grows by one second per stored graph, or when it passes a generous ceiling. A worker's startup indexing also stops after a quarter of the role's remaining deadline, so a slow index cannot use up the role's time. A role with no deadline of its own (a Verifier, including the final reviewer, whose window lives in the workflow) indexes for at most 5 minutes. Set `codebaseMemoryLimits` in the global `config.json`: `stallSeconds` (default 60), `perGraphSeconds` (1), `ceilingMinutes` (30; `HERDR_CODEBASE_MEMORY_INDEX_TIMEOUT_MS` overrides it for a worker), `attempts` (3, for the existing-graph check) and `hookRefreshSeconds` (5.5, for the refresh after a commit and at exit). Setup, `setup status` and `crucible config` print the limits in force. When the graph check still fails, the worker starts without the graph tools and its brief says the graph is unavailable. Crucible records the attempt with invocation evidence and retires a graph when its goal's worktree is removed. Each cleanup sweep also deletes orphaned graphs: Factory-named graphs whose worktree is missing from disk and was inside a Factory state directory. Graphs you made for other paths are never touched. `crucible doctor` reports the stored graphs, their size and the orphans, and `doctor --fix` removes the orphans. See [index implementation](../src/codebase-memory-hooks.ts) and [cleanup](CLEANUP.md).

## Ticket trackers

| Tracker | CLI | What Crucible does |
| --- | --- | --- |
| GitHub | `gh` | Reads linked issues during intake. Binds existing issues or creates them under the project tracker. Comments on or closes bound issues as outcomes settle. |
| Azure DevOps | `az boards` | Binds or creates work items and posts outcome updates. Provide the work item's text in the request when it supplies requirements. |
| Local | None | Keeps ticket records with the goal in Crucible. |

The dashboard links to issues and work items from retained bindings. Delivery normally updates a local Git branch. Remote source publication needs separate authorization. See [tracker settings](REFERENCE.md#tickets-and-intake-route).

## Glassbox

An interactive Orchestrator can open a browser diff review when Glassbox is installed. Ask to review branch changes, a commit range or working changes. The runtime opens a captured comparison and records submitted comments with it. Feedback can be reconciled against current source and routed as follow-up work. See [review tooling](../src/glassbox-review.ts).
