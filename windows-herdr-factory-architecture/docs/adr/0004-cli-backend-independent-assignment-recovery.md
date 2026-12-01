# Preserve factory assignment continuity across CLI backends

Status: accepted design decision. Switching CLI at startup requires an immediate, fenced cutover that preserves assignments. Qualification remains pending.

A factory assignment owns its goal, scope, source changes, evidence, lifecycle and recovery state independently of the CLI executing a particular session. When the backend is unchanged, the adapter may safely resume its own native conversation. When the backend changes, the factory creates a new provider-native conversation from an authoritative, bounded checkpoint after reconciling processes and Git effects. Copilot and Codex sessions must not be treated as interchangeable IDs or as containers for portable hidden reasoning. This deliberately favors reliable work continuity over lossless native chat continuity.

On startup with a changed backend, interrupt the exact old-provider process without waiting for its assignment to finish. Preserve its workspace and retained evidence, reconcile unresolved effects and process ownership, then start a fresh provider session for the same factory assignment. If safe fencing or effect reconciliation cannot be established, retain the job unresolved rather than launch a concurrent writer. This is an immediate cutover request, not permission to discard unfinished work or to claim a partial operation succeeded.
