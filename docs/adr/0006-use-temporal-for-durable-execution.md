# Use Temporal for durable execution

Use [Temporal](../../src/temporal/workflows.ts) as the lifecycle authority because goal and assignment execution must survive worker replacement. [Repository routing](../../src/temporal-route.ts) requires a drained repository before establishing the route. Legacy ownership can block startup, and Temporal is the sole execution route. Compatible workers replay retained histories. SQLite retains installation-side records and local artifacts hold transcripts and check evidence.

The managed deployment uses [Docker Compose and persistent PostgreSQL](../../deploy/temporal/compose.yaml) with native workers and Git effects on Windows. The [setup reference](../REFERENCE.md#temporal-setup) describes managed startup and the external-service option. Infrastructure upgrades and backups require their own operational procedures. Workflow history has no automatic rollover.

## Machine admission

Implemented when machine leases are enabled. Dispatch applies project caps using the Git common directory shared by assignment and check worktrees. Read-only ticket probes and independent reviews reserve project capacity for their outcome before running. Before a managed command starts, the native worker acquires a process-bound lease in the Windows account's shared SQLite table. Local test harnesses and setup use the same table. Contained tests and setup provisioning can reuse a compatible lease after verifying Job Object membership. An exclusive check or suite waits for local heavy work to drain and runs alone among local work. Agent turns remain eligible under their own capacity.

Ordinary leases use independent capacities for local heavy work and managed agent turns. Admission reads the limits file next to the lease database at each attempt and serializes the decision with held-lease accounting. Explicit overrides in setup and init update that file under a shared lock. Installation, removal and reinstallation leave the file under account ownership. Held leases keep their owners when capacities change. Hosted CI waits use the CI activities and have no machine lease. See the [machine lease reference](../REFERENCE.md#machine-leases) for configuration and status.

## Qualification

The [Temporal integration proof](../../src/temporal/README.md) records which boundaries its fixtures exercise. Controlled agents and isolated services establish fixture behavior. Native provider execution, outage recovery, lost acknowledgements and worker-upgrade replay each require evidence on the relevant deployment and profile.
