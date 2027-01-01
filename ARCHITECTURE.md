# Crucible architecture

Crucible coordinates agent work on local Git projects from a Windows or Linux host. This page is the map. [Components in detail](docs/architecture/components.md) says how each part works today, [docs/adr](docs/adr/) records the decisions and [docs/invariants](docs/invariants/global.md) what must never break.

## Components

- **[Runner](docs/architecture/components.md#runner)** schedules the captured checks and is the only one that integrates and delivers. [GLOBAL-009](docs/invariants/global.md#global-009)
- **[Temporal workflows and activities](docs/architecture/components.md#temporal-workflows-and-activities)** run goals, assignments and invocations, and do every host-side effect in activities. [GLOBAL-001](docs/invariants/global.md#global-001), [GLOBAL-003](docs/invariants/global.md#global-003)
- **[Store](docs/architecture/components.md#store)** keeps the installation's records in SQLite. [GLOBAL-002](docs/invariants/global.md#global-002), [GLOBAL-010](docs/invariants/global.md#global-010)
- **[Dashboard](docs/architecture/components.md#dashboard)** shows recorded facts read-only, and watches for stalls.
- **[Guard](docs/architecture/components.md#guard)** decides each tool call of a worker by the policy of its invocation. [GLOBAL-006](docs/invariants/global.md#global-006)
- **[Experimental Council](docs/architecture/components.md#experimental-council)** lets several models debate a question in one chat.
- **[Backends](docs/architecture/components.md#backends)** turn role settings into launch commands for the Copilot, Claude and Codex CLIs, each inside a job. [GLOBAL-004](docs/invariants/global.md#global-004), [GLOBAL-005](docs/invariants/global.md#global-005), [GLOBAL-012](docs/invariants/global.md#global-012)
- **[Tracker](docs/architecture/components.md#tracker)** reads and writes tickets on GitHub and Azure DevOps. [GLOBAL-007](docs/invariants/global.md#global-007), [GLOBAL-015](docs/invariants/global.md#global-015)
- **[CI](docs/architecture/components.md#ci)** ties hosted builds to the exact candidate. [GLOBAL-008](docs/invariants/global.md#global-008)
- **[Ticket probes](docs/architecture/components.md#ticket-probes)** gather evidence from the target before a ticket starts.
- **[Installer and publisher](docs/architecture/components.md#installerpublisher)** prepare the host and export release trees. [GLOBAL-011](docs/invariants/global.md#global-011)
- **Superagent** acts for the owner from their own agent chat, with the authority the owner gave it. [GLOBAL-014](docs/invariants/global.md#global-014)

## Invariants

Each invariant has one place: its text, the paths that can break it and its tests stand together under its ID in `docs/invariants/`. The IDs above are those of the project-wide ones that shape a component. These concern every part:

- Records: [GLOBAL-002](docs/invariants/global.md#global-002)
- Platforms: [GLOBAL-011](docs/invariants/global.md#global-011), with the [Linux limits](docs/INSTALL.md#linux-limits)
- Agent CLIs: [GLOBAL-012](docs/invariants/global.md#global-012)
- Documentation: [GLOBAL-013](docs/invariants/global.md#global-013)
- Owner authority: [GLOBAL-014](docs/invariants/global.md#global-014)
- Repository hosts: [GLOBAL-015](docs/invariants/global.md#global-015)
