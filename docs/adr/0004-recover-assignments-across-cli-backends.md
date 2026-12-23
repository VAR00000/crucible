# Recover assignments across CLI backends

An assignment’s durable scope, source and evidence belong to Crucible. A provider change keeps that state and uses a fresh provider-native session. A same-provider restart may resume a matching native session. This preserves assignment continuity without making provider conversations portable.

[Startup preflight and foreground handover](../../src/work/startup-backend.ts) qualify the selected launch before handover. Startup cutover applies only to the initiating installation. [Invocation recovery](../../src/temporal/activities.mjs) and [backend rebinding](../../src/agents/backend-rebind.ts) retain the scheduled identity and admitted permissions. Unresolved process or effect ownership blocks a competing launch.

## Qualification

Backend support describes implemented paths. Full Copilot/Codex parity requires live evidence for foreground controls, nested work, same-provider restart, both cutover directions, and configured checks through independent verification and delivery. A deterministic fixture or a Developer-only cutover covers only its exercised path. Claude foreground and [print-mode workers](../../src/agents/claude-worker.ts) are implemented. Claude live qualification requires a scoped Developer and Verifier delivery, and interactive Claude worker TUIs remain future work subject to native trust and permission handling. See the [live fixture evidence limits](../../test/live/README.md).
