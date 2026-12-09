# Reconcile external effects before replacement

Activity recovery uses a stable invocation identity to reconcile retained process and result evidence before replacement. Git target updates use a [repository ownership reservation](../../src/temporal/publication-ownership.mjs) for the exact effect and the [activity](../../src/temporal/activities.mjs) reads the target to establish whether it landed. This makes a lost acknowledgement recoverable without granting a second writer.

[Assignment controls](../../src/temporal/invocation-workflow.ts) distinguish durable pause acknowledgement from confirmed quiescence. Pause blocks new work and waits for the current operation to reach its safe boundary. Cancellation remains distinct from interruption. A failing project check returns evidence to the same owner for repair.
