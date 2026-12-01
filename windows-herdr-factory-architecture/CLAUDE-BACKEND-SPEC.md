# Claude Code CLI backend

Status: **Phases 1 and 2 implemented, live qualification pending**. This extends the [Copilot/Codex adapter specification](CLI-BACKEND-ADAPTER-SPEC.md). That document's configuration, cutover, parity and safety rules apply to `claude` unchanged unless this document narrows them. No parity qualification is claimed until the acceptance below is observed.

## Selection

`%LOCALAPPDATA%\crucible\config.json` accepts `"cli": "claude"` for the default or for any role. Models are Claude model IDs or aliases (`claude-opus-5-5`, `opus`, ...). Reasoning is a Claude `--effort` level: `low`, `medium`, `high`, `xhigh` or `max`. Models are never translated from another provider.

```json
{
  "version": 1,
  "default": { "cli": "copilot", "model": "gpt-6.1-sol", "reasoning": "medium" },
  "roles": {
    "developer": { "cli": "claude", "model": "claude-opus-5-5", "reasoning": "high" },
    "verifier":  { "cli": "claude", "model": "claude-sonnet-5-5", "reasoning": "high" }
  }
}
```

## Provider mechanisms

Claude Code is structurally closer to Copilot than to Codex: one native process per session, an explicit `--session-id`, per-session `--plugin-dir` hooks and skills, and an append-only JSONL transcript under `<config>/projects/<slug>/<session>.jsonl`. The adapter reuses those instead of adding an app-server bridge.

| Concern | Claude mechanism |
| --- | --- |
| Executable and version | `claude.exe` via `where.exe`, `claude --version` |
| Authentication readiness | `claude auth status --json` (`loggedIn`). No inference. |
| Model catalog | Claude has no inference-free model listing. Preflight checks against a pinned catalog of model IDs, aliases and effort levels. An unlisted model is an error. |
| Launch | `claude -p --output-format stream-json --verbose --session-id <invocation-uuid> --model <m> --effort <e>`. The role prompt goes on stdin. |
| Permissions | `--permission-mode bypassPermissions` (the counterpart of Copilot `--yolo` for workers). The factory guard below still denies out-of-policy tools, because PreToolUse hooks run before permission evaluation. |
| Guard hooks and skills | A per-invocation `--plugin-dir` holding `.claude-plugin/plugin.json`, `hooks/hooks.json` (PreToolUse scope guard, Codebase Memory session and search context, Read coverage, and Developer commit refresh through `mvp-hook-cli claude <policy>`) and the pinned `skills/`. |
| Codebase Memory | `--mcp-config` with the shared server definition, plus `--strict-mcp-config` so only Factory-supplied MCP servers load (no claude.ai connectors or personal servers). |
| Verifier isolation | `--disallowedTools Agent`. |
| Resume | `--resume <session>` when the retained checkpoint transcript belongs to the same assignment and workspace. |
| Completion | The terminal `result` stream event (`subtype: success`, `is_error: false`). Print mode waits for background agents before it emits this event. |
| Model evidence | `model` and `effort` on every main-thread assistant transcript row, and the `system/init` stream event. |
| Orchestrator | Interactive `claude` in the Herdr pane with `--session-id` or `--resume`, `--append-system-prompt-file` for the role prompt, and a per-session plugin whose `UserPromptSubmit` and `Stop` hooks call `native-bridge claude-hook` and `claude-stop`. Factory tools come from `claude-mcp` over `--mcp-config`; it serves only its bound parent process. The human attends this session, so it runs in the default permission mode with read tools and factory tools pre-allowed. `--yolo` selects bypass. |
| Background intake | Coordination and console intake turns use the print-mode worker; the final answer is the intake JSON. |
| Captured work takeover | A Temporal goal captures its role invocations when planned. At launch, `executeInvocation` records `backend-rebind.json` from the current startup selection beside the unchanged manifest, and the invocation worker launches the selected provider. Identity fences keep comparing the scheduled spec. A rollout from another provider is never resumed; the brief seeds a new Claude session. |

### Why workers use print mode

Interactive Claude shows a workspace-trust dialog for each new worktree and a confirmation for bypass mode. Both would stall an unattended worker pane. Pre-accepting them would mean editing the user's Claude configuration, which the adapter specification forbids. Print mode skips those dialogs. It still persists a resumable session and streams every event, so the Herdr pane renders the live stream and `stdout.log` keeps the normalized evidence. The worker is observable but not interactive. Interactive worker TUIs are Phase 3.

### Transcript semantics observed on 2.1.332

- With a background subagent outstanding, the main thread can emit an intermediate `end_turn` text ("waiting for completion"). The real answer follows a `<task-notification>` user row that carries the originating `tool-use-id`. Transcript-based completion therefore tracks every `run_in_background` tool call until its notification arrives. It never treats `stop_reason` alone as completion.
- Subagent transcripts live in `<session>/subagents/agent-<id>.jsonl` with a `.meta.json` (`finished`, `model`, `toolUseId`).

## Phases

1. **Worker roles (done).** Developer and Verifier on Claude. This covers the configuration and preflight, print-mode worker, normalized evidence, guard hooks, skills, Codebase Memory, model evidence, same-provider resume and cross-provider cutover through the existing fenced recovery. 
2. **Orchestrator and takeover (done).** Native Claude foreground, Claude intake turns, and rebinding of captured durable work to the current selection.

Worker reports reach the Claude Orchestrator when it next reads `factory-context`; unlike Codex, nothing is pushed into an idle Claude session.
3. **Interactive worker TUIs.** Only once trust and bypass dialogs can be satisfied without editing user configuration (for example through a supported `--settings` key) and that behavior is qualified.

## Acceptance

- Configuration: `claude` is accepted for every role. An unknown model or effort, a missing executable or an unauthenticated CLI fails before any worker is stopped.
- Takeover: captured Codex role invocations launch on the selected Claude backend with their original brief and unchanged manifest.
- Launch: deterministic tests prove the exact argument vector, the stdin prompt, plugin contents, the guard hook command and the Codebase Memory configuration.
- Guard: Claude tool names (`Read`, `Glob`, `Grep`, `Edit`, `Write`, `NotebookEdit`, `Bash`, `PowerShell`, `Agent`, `mcp__*`) are classified, and a denial uses the Claude PreToolUse response shape.
- Evidence: stream-json is normalized into the existing `stdout.log` role contract. Subagent output carries `agentId`. Completion requires the success `result` event.
- Resume: a same-provider restart resumes the retained session. A provider change seeds a new session through the existing backend cutover.
- Live: one scoped `claude-haiku-5-5`/`low` Developer and Verifier fixture delivers a candidate. Until that run is recorded, Claude is unqualified.
