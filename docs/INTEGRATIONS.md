# Integrations

[Back to README](../README.md#what-it-is-built-on)

## Agent terminals

Herdr is a separate application. It supplies the panes for the interactive Orchestrator and views of running Developers and Verifiers. `crucible open <intake-id>` opens the running workers from the Windows host. Crucible selects the Codex, Claude Code or Copilot CLI per role and retains the execution binding. Each CLI uses its own sign-in. See [backend settings](REFERENCE.md#global-cli-backend-selection).

## Codebase Memory MCP

Crucible can supply agents with a structural index for locating symbols, callers and dependencies. The managed graph is tied to the worktree's source root. Startup can refresh the index before a role uses it. An unavailable index leaves the role to read the source directly. Set `"codebaseMemory": false` in the project file to disable it.

The index refresh has a bounded deadline, with `HERDR_CODEBASE_MEMORY_INDEX_TIMEOUT_MS` available as an override. Crucible records the attempt with invocation evidence and retires managed graphs with their worktrees. See [index implementation](../src/codebase-memory-hooks.ts) and [cleanup](CLEANUP.md).

## Ticket trackers

| Tracker | CLI | What Crucible does |
| --- | --- | --- |
| GitHub | `gh` | Reads linked issues during intake. Binds existing issues or creates them under the project tracker. Comments on or closes bound issues as outcomes settle. |
| Azure DevOps | `az boards` | Binds or creates work items and posts outcome updates. Provide the work item's text in the request when it supplies requirements. |
| Local | None | Keeps ticket records with the goal in Crucible. |

The dashboard links to issues and work items from retained bindings. Delivery normally updates a local Git branch. Remote source publication needs separate authorization. See [tracker settings](REFERENCE.md#tickets-and-intake-route).

## Glassbox

An interactive Orchestrator can open a browser diff review when Glassbox is installed. Ask to review branch changes, a commit range or working changes. The runtime opens a captured comparison and records submitted comments with it. Feedback can be reconciled against current source and routed as follow-up work. See [review tooling](../src/glassbox-review.ts).
