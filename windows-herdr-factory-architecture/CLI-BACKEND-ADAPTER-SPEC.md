# Full Copilot CLI and Codex CLI backend adapter

Status: **implementation authorized and in progress**. The earlier design interview remains historical; no parity qualification or production release is claimed yet. The supporting decisions are [ADR 0004](docs/adr/0004-cli-backend-independent-assignment-recovery.md) and [ADR 0005](docs/adr/0005-global-cli-backend-configuration.md).

## Problem statement

Crucible currently depends on GitHub Copilot CLI for its native Orchestrator, role launch, session events, tool callbacks, model selection and child-agent observation. The user must be able to select **GitHub Copilot CLI or OpenAI Codex CLI** for all factory roles through one global JSON file when launching `crucible`, without changing the factory's quality, authorization, Git delivery or durable ownership rules. Switching the configured backend at startup must continue unfinished factory assignments without discarding work or duplicating a writer.

The D1-D6 autonomous orchestration and bounded Temporal completion gate has been satisfied. Preserve that qualified pipeline while implementing and qualifying the full adapter.

## User-visible behavior

1. As a factory operator, I can choose a default CLI and optionally override the Orchestrator, Developer and Verifier by editing one startup JSON file.
2. As a factory operator, I can run all roles with Copilot, all with Codex, or mix them, including durable source contributors inheriting the Developer role.
3. As a factory operator, I see the native Copilot or Codex TUI for each selected role in Herdr, with the same effective factory controls, delegated work visibility and concise status reporting.
4. As a factory operator, I can restart `crucible` with a changed global configuration and have affected sessions cut over immediately without losing the goal, edits or verified results.
5. As a factory operator, I can restart with the same CLI and continue its own native session when supported, retaining prior conversations without duplicating native invocations.
6. As a factory operator, I do not have to copy logins, edit the CLIs' own preferences or map model names from one provider to the other.
7. As an integration owner, I can delegate, collect independently checked contributions, correct requirements, pause/resume/cancel and recover from provider or host interruptions under either backend.
8. As a Verifier, I independently inspect and exercise the actual committed candidate under the configured checks and the same evidence contract, regardless of the backend used by the author.
9. As an operator, I receive an explicit unavailable/unsafe status if the requested backend, model, tool or process cutover is not proven safe. The factory never silently falls back or marks incomplete work Delivered.
10. As an operator, a factory instance in a different repository is not interrupted merely because another instance restarts and reads the global configuration.

## Global configuration

Use `%LOCALAPPDATA%\crucible\config.json` for one installation-wide backend configuration. Read and validate it **at every human factory startup** before modifying any running process or assignment. Do not use project-local role preferences or environment variables to override a configured backend/model. Existing project configuration remains responsible for repository, checks, source/quality settings and delivery target.

Illustrative shape (not a copy-ready production file):

```json
{
  "version": 1,
  "default": { "cli": "copilot", "model": "gpt-6.1-sol", "reasoning": "medium" },
  "roles": {
    "developer": { "cli": "codex", "model": "<installed-codex-model>", "reasoning": "<supported-effort>" },
    "verifier": { "cli": "copilot", "model": "gpt-6-luna", "reasoning": "max" }
  }
}
```

A role either inherits the entire default selection or supplies a complete CLI/model/reasoning tuple. Never implicitly translate a Copilot model into a Codex model. Resolve native child model/effort against its parent's active CLI policy. A configured role with an unavailable model is an error, not a reason to choose another.

When this global file is absent, preserve the existing qualified Copilot-only startup and legacy model preference behavior. When present, it supersedes old persisted project-model settings for the configured roles. Native model-picker changes affect a current conversation only, never the global file or the next startup's effective selection.

## Provider boundary

Use the existing Herdr process/terminal adapter, Git and quality boundaries. Add the *smallest* CLI-specific boundary needed for:

- Validated launch/configuration, selected native model/effort, TUI startup, session resume, interruption, termination and exact process identity.
- Foreground factory controls, human-turn capture/authorization, skills/instruction supply, delegated child creation and child lifecycle observation.
- Streaming of normalized user/assistant/tool/delegation events, root-turn completion, errors, model evidence and result payloads with native audit sources.
- Provider-scoped native session/thread identity and a bounded factory-owned restart checkpoint.
- Safe stop and recovery handoff between providers while preserving original file edits, committed source, retained artifacts and all source/acceptance fingerprints.

Copilot keeps its native extension and journal integration. Codex uses its own TUI in Herdr, a narrowly scoped local stdio MCP tool bridge and supported hooks/streamed events. Consider Codex app-server only if essential native foreground parity cannot be verified without it. Pin/qualify the actual Windows CLI and protocol version before relying on an experimental operation.

Claude Code is added as a third backend by the [Claude backend specification](CLAUDE-BACKEND-SPEC.md), which reuses these rules.

**No second scheduler, common fake TUI, new persistence service, mandatory manual approval phase or speculative agent-provider framework.** The only supported backends in this feature are `copilot` and `codex`. Existing factory state remains authoritative; provider-native context is an execution detail.

## Immediate startup cutover contract

1. Read the global config and validate the requested CLI executable, authentication readiness, model/effort, bridge compatibility and required provider capabilities **before stopping any existing worker**. Preflight should not consume live model inference.
2. Identify the selected instance's retained conversation, job tree, current roles, old backend bindings and active child process identities. Leave other running repository instances alone.
3. If an invocation's effective binding differs, durably record the requested cutover and immediately request interruption. Stop/fence the exact old provider-owned process tree, including nested execution where owned. Do not wait for the old assignment to finish.
4. Reconcile stopped process state, dirty/uncommitted edits, candidate snapshots, pending commands, checks, publication and other uncertain side effects. Preserve source and valid retained evidence; invalidate evidence made stale by changes.
5. If ownership or external effects cannot be established, retain an unresolved recovery state and **do not start a second writer**. Retry via existing recovery, not a new model planner. Never reset, force-push, silently overwrite or lose a user's file.
6. If safe, create/resume the configured provider-native session. Same-provider restarts may resume their existing native history when it still belongs to this assignment and selected model policy. Different-provider restarts must seed a **new** native session with a bounded factory checkpoint, not a foreign session ID.
7. Reopen the corresponding native Herdr pane, keep the same factory assignment and acceptance, and continue normal developer, verifier, integration and repair execution. Prior native sessions/transcripts remain available as evidence.
8. Apply an analogous safe change when the CLI stays the same but explicitly configured model/effort changes. A stale existing model choice must not silently override the global file.

A checkpoint contains the current goal, role/scope, settled decisions, current acceptance, latest material steering, relevant source/candidate IDs, retained evidence references, incomplete tasks and pending effects. It does not copy private chain of thought, credentials or entire old transcripts. Reference large sources by stable artifact identifiers.

## Capability and permission parity

Both providers must offer equivalent *factory outcomes* for foreground chat and controls, native descendants, detached durable assignments, result-only assessments, independent verification, role/skill provenance, graceful/recoverable interruption, process and workspace ownership, and model evidence. A native child stays within its parent's provider. Durable child roles may use a different configured CLI while preserving separate worktrees and ownership.

Each CLI uses its own existing user authentication and organizational policy; the factory never copies tokens or weakens provider restrictions. A tool that cannot be allowed under the provider's policy is unavailable, not automatically upgraded to broader permission. The Codex factory bridge may perform only the same explicitly authorized operations as the Copilot factory tool interface.

## Acceptance criteria

Treat each as required for delivery, not advisory:

- **Configuration:** Missing file preserves legacy Copilot operation; valid JSON controls all roles at startup; invalid or unsupported CLI/model/reasoning fails before stopping any workers; no hidden project/env override or silent provider fallback.
- **Provider parity:** All-Copilot, all-Codex and mixed-role runs demonstrate native foreground controls, real named worker TUIs, durable development, result-only work, delegation trees, skill provenance, independent review, checks and verified local delivery.
- **Same-provider restart:** Copilot and Codex separately recover the same assignment and supported native conversation without a duplicate invocation or loss of captured source.
- **Cross-provider cutover:** Copilot to Codex and Codex to Copilot both interrupt a real running developer during source edits, preserve dirty/committed work, fence old processes and continue the same assignment under the new backend without a second writer.
- **Unsafe cutover:** A held/uninterruptible process, lost acknowledgment, unknown Git/publication effect, stale journal event or failed provider preflight does not permit another writer or a fabricated pass. Explicit pauses/cancellations remain authoritative.
- **Native children:** A parent and nested child on each backend run with observed model/effort and captured instructions; a child does not covertly switch providers or inherit incompatible production/test model settings.
- **Actual proof:** Both Python and SDK-style C# examples run real configured checks, applicable coverage/complexity/duplication/mutation measurements, independent acceptance and correct target identity. Fake model doubles may qualify orchestration but not provider functionality.
- **Foreground:** A human can correct work while the Orchestrator is active, inspect status, interrupt and restart without losing latest steering, and observe current roles and progress through each native TUI. Source edits and controls cannot be applied from stale turns.
- **Isolation:** Unrelated repository instances continue unmodified. User provider configuration and credentials remain unchanged by tests.
- **Cost:** Deterministic tests use no model inference. Live Copilot fixtures use explicit `gpt-6-luna` with `low` reasoning. Codex fixtures use their own explicitly chosen eligible low-cost profile. Evidence proves the selected model and effort; no silent fallback.
- **Compatibility:** Existing Copilot-only qualification, current D1-D6/Temporal functionality, user projects, persisted jobs, all required quality gates and published integrations remain operational.

## Testing approach

Read-only inspection of Codex 0.166.0, its generated protocol and official hooks documentation found no qualified hook/MCP-only mechanism for immediate idle notifications plus current reasoning-effort observation. `queue` success does not prove the conversation resumed. Qualify a factory-owned app-server and the real native TUI through `--remote`, retaining instance-local process containment and factory authority. This uses the specification's conditional app-server option; it does not create another scheduler or claim native parity before acceptance. Model/auth catalog probes on both installed CLIs complete without inference. Copilot and Codex both expose `gpt-6-luna` with `low` reasoning for isolated tests; actual root/child execution evidence remains required.

Codex 0.166.0's direct `mcpServer/tool/call` does not supply the engine actor metadata used by model-originated MCP calls. The owned stdio bridge rejects that metadata-free path. An engine turn using `gpt-6-luna` with `low` reasoning verified the root MCP transport by reading the bound factory context. Require a live parent creation identity, matching authoritative store/binding session and transport actor metadata before handling tools. Never promote model-authored actor arguments or a metadata-free direct call into captured-human authority. Child enrollment, model controls, human input and full role outcomes remain separate delivery gates.

Native trust preflight must request `hooks/list` with the exact target `cwds`, rather than relying on a loaded thread's inventory. Codex 0.166.0's thread inventory can defer plugin-content verification. Its startup review predicate includes every modified/untrusted hook, including disabled hooks; diagnostics are retained separately. Preserve that native review flow and existing approvals. A trusted declaration alone cannot establish permission for changed plugin contents. See the [pinned startup implementation](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/tui/src/startup_hooks_review.rs) and [plugin verification](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/hooks/src/engine/plugin_trust.rs).

Prefer a single provider-independent end-to-end acceptance seam at the factory/Herdr boundary, supplemented by narrow parser, model policy and process-recovery unit tests. Reuse real temporary Git repositories, the existing SQLite/Temporal stores, Windows process identity checks, the current runner control tests and live native session journals. Retain raw provider evidence separately, annotate normalized events with provider identity, and never count a simulated provider as live Codex qualification.

Exercise both interrupted invocations and already verified candidates to ensure switching neither discards useful verified results nor reuses stale evidence. Test cleanup must stop only owned processes and retain diagnostics on failure.

## Out of scope

Other CLIs, changing provider without restarting `crucible`, cross-provider hidden reasoning transfer, pixel-identical TUIs, swapping a native child across CLIs within the same parent session, automatic provider fallback, repository-specific backend settings, model-cost optimization engine, credential migration, new project languages, remote deployment/merge behavior, replacing Temporal and rewriting Git/quality/delivery infrastructure.

## Delivery priority

The accepted implementation sequence puts the full Copilot/Codex adapter before Glassbox, skill freshness, security review and automated retrospectives. The preceding autonomous orchestration and bounded Temporal pipeline is complete. No partial adapter may claim parity or unblock dependent work.
