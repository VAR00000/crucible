---
name: crucible-cloud
description: Explain which Crucible work runs locally or in hosted CI and whether remote writers are available.
---

# Cloud execution

Run `crucible setup status [project] --json` and report `remoteWriters.available` and its reason. Crucible runs its workers and repository writes on the local Windows installation. The Runner can use hosted CI for checks configured in the project contract.

Remote writers are unavailable until Crucible wires them up (#702). Cloud machines cannot take Crucible assignments or write changes for a project through this installation. Keep work on the local installation and report any configured hosted checks separately.
