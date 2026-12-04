# Changelog

## 1.3.0

### What changed

- `crucible update` follows published stable releases by default. Switch to daily canaries or return to stable with `--channel`. Use `--check` to see the target without updating.
- The version command, dashboard footer and doctor show the installed channel. The footer and doctor also show newer releases from that channel when automatic checks are enabled.
- The CLI and dashboard show release notes after an update. `crucible whatsnew --json` gives agents the same release notes and actions.
- Windows can start the dashboard at boot, at logon and on a five-minute schedule for each registered state. `crucible dashboard --ensure` starts it when its Temporal namespace is reachable.
- Watcher hooks use a protected folder on Windows. Converting an older queue preserves wait registrations, unread events and acknowledgements.
- The Factory supplies evidence for final review and preserves waits for missing evidence. A required final review must pass before the goal is Delivered. The worker protocol is 104.
- The complete test suite runs in about 45 minutes instead of 90 to 110 minutes.
- Tests run on GitHub Actions for every pull request to the public repository.

### What to do after updating

- To enable start at boot, run `crucible doctor --fix`.
- When Crucible converts an older watcher folder, it removes command and webhook hooks registered before this version. Register those hooks again.

## 1.2.1

### What changed

- Update checks dashboard credentials, the port, command links and backup space before stopping services. A verified rollback removes that attempt's backups.
- Help and malformed flags print usage without starting work. Doctor flags a missing dashboard and inactive watcher detection.
- Init, doctor and the Orchestrator identify missing steering documents. Dashboard details and graphs show clearer progress, checks and retained output.
- The operator skill requires redacted reports about Crucible itself.

### What to do after updating

- Review steering documents for each project. Run `crucible doctor` from its checkout to see what the project is missing. <!-- doctor: steering-documents -->

## 1.2.0

### What changed

- The desktop dashboard adds a sidebar, a searchable ticket table and a detail panel for pipeline, history and evidence.
- Both layouts show the same owner questions and holds, including their ticket or goal and the available actions.
- Small-screen warnings wrap. Both footers show the release, commit and activation time. The dashboard has new icons.

### What to do after updating

Nothing to do

## 1.1.1

### What changed

- Setup handles protected Windows processes and reports unavailable permission probes accurately.
- Windows PowerShell helpers keep their native module paths. Setup and doctor explain how to use Docker Engine in WSL2 or an existing Temporal server.
- Setup proposes production model defaults for the selected backend and role.

### What to do after updating

Nothing to do

## 1.1.0

### What changed

- Setup, doctor, update and uninstall manage installations. Setup can preview its actions with `--dry-run`.
- Version information includes the commit and activation time. Dismiss and discard clear finished work and unanswered plans from Needs you. Delivered tickets record their acceptance checks.
- Status reports unreachable Temporal endpoints first. One unreachable endpoint no longer hides healthy goals on the dashboard.
- The distribution includes an operator skill. Versions distinguish fixes, features and releases that require owner action.

### What to do after updating

- If an agent operates Crucible, give it the `crucible-superagent` skill from the release's `skills/` directory. <!-- doctor: operator-skill -->

## 1.0.2

### What changed

- The dashboard supervises missing workers with bounded restarts and records starts and exits in `worker.log`. It warns while a worker is needed and missing.
- The durable watcher can wake an operator by waiting, running a command or calling a signed webhook.
- Codebase memory recovers from transport failures, bounds queries and records lifecycle and query usage. Status still reads recorded state when the worker is down.

### What to do after updating

- If you want wake-ups for goal events, register a watcher with `crucible watch register`. <!-- doctor: watcher-registration -->

## 1.0.1

### What changed

- Ask for bounded rulings earlier. Blocked tickets can be re-checked, and checks retry when shared resources are busy.

### What to do after updating

Nothing to do

## 1.0.0

### What changed

- Initial public release.

### What to do after updating

Nothing to do
