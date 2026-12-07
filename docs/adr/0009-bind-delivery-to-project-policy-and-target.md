# Bind delivery to project policy and target

Use the [captured project contract](../../src/project.ts) for checks and the delivery target to keep the Runner independent of project language and toolchain. Source candidates stay local for integration. Configured [remote CI](../../src/remote-ci.ts) provides check evidence for the candidate and has a separate effect from delivery.

The [Runner](../../src/temporal/activities.mjs) binds evidence to the candidate, base and policy, and reconciles the actual target before recording delivery. See [local verification](../REFERENCE.md#local-verification) and [engineering methods](../ENGINEERING.md) for the retained check and review contracts. A tool mapping or a fixture pass qualifies only the path exercised.
