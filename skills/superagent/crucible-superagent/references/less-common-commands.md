# Less common commands and options

Look here for a command or option that the other skills do not cover. `crucible <command> --help` prints its exact syntax, and `crucible --help` lists every command. Check there before you guess an option.

These work on many commands: `--as <name>` acts as your identity, `--state <directory>` names another state folder, `--json` prints data to read (every command you run with `--as` takes it, except `uninstall`), and `--yolo` or `--no-yolo` overrides the owner's `permissions.yolo` for one launch (`crucible init` saves it in the project file), so only the owner chooses it.

| Command | What it is for |
| --- | --- |
| `crucible submit <project.json> <brief.json>` | Starts settled work without a planning conversation. The brief is `{"outcome": "<what to deliver>", "acceptance": ["<observable result>", "..."]}`. It takes `--issue`, `--delivery-branch` and `--pull-request` like `crucible intake`. |
| `crucible init` | Registers a repository. `--check "<name>=<command>"` declares a check, `--id` picks the project ID, `--backend-cli`, `--model` and `--reasoning` set the project's default agent. `--github` also creates a GitHub repository and pushes to it, `--private` (the default) or `--public`: ask first. `--azure-devops <organization/project[/repository]>` does the same in an existing Azure DevOps project; ask first there too. `--force` rewrites an existing project file and drops its other settings: never without the owner's yes. |
| `crucible setup checks add`, `crucible setup coverage`, `crucible setup budget`, `crucible setup decline`, `crucible setup tracker none`, `crucible setup tracker scope`, `crucible setup intake`, `crucible setup reviewers`, `crucible setup sync` | Change the project of the current folder. `--project <id or file>` names another one. |
| `crucible delegate <goal> <revision> --dispatch-as-is` | Starts a plan whose ticket has no usable case list, when the owner chose **Build it as the ticket says** or **Build it as described**. |
| `crucible recheck` | `--event <id> --reason <text>` settles the hold's own event with the Re-check. |
| `crucible open <goal>` | Shows the agents of a goal in Herdr. |
| `crucible watch <job>` | Follows one agent's output in a terminal; `--once` prints what there is and stops. |
| `crucible land <goal> --in-progress` | Shows in Up next that someone works on a goal's ticket outside Crucible. Add `--outcome <key>` when the goal has several. |
| `crucible contract check` | Reads the project's `.factory/contract.yaml` (interfaces, invariants and open questions the tickets agreed on) and says which invariants have a passing check. |
| `crucible architecture template <type> <name> [area]` | Print one suggested path and fragment only when the project needs new knowledge. Fill in the placeholders. Link to existing statements instead of copying them. |
| `crucible architecture knowledge [directory] [--id <id>] [--baseline <commit>] [--json]` | Read HEAD locally. Use `--id PAY-003` for one item with its links and findings. Use the candidate base to isolate new findings. JSON includes project text and relationships. Review near copies with both sources. These two commands write nothing and need no owner action. |
| `crucible architecture copies` | Names invariants whose text also stands in `AGENTS.md`, `REVIEW.md` or a second invariant, so agents read it twice. It reads files only and changes nothing; anyone may run it. Useful before you add invariants, and as a `fast` check. |
| `crucible architecture check` | Fails when `ARCHITECTURE.md` is missing or too long; `--words <n>` sets the limit. Useful as a `fast` check. |
| `crucible cleanup` | Removes finished worktrees now instead of waiting for the worker. A delivered one with a file that exists nowhere else, such as `.env`, stays without its `node_modules`; ignored build output does not keep it. `--scratch` removes leftovers of Crucible's own test runs. |
| `crucible release` | Frees a repository from this state folder, so another one can use it. Refused while work is unfinished. |
| `crucible version`, `crucible --version` | The active version, channel and commit. |
| `crucible config` | The backend, model and permission settings that apply to the project, and warnings such as a missing install step. It reads only. |
| `crucible whatsnew --since <version>` | Release notes of the versions after `<version>`: use it when the owner asks what changed. |
| `crucible dashboard` | Opens the dashboard with a sign-in link that works once, within five minutes. `--no-open` only prints it, `--origin <address>` makes it for an outside address listed in `dashboard.origins`, and `--revoke` signs out every browser. A Tailscale login keeps its access until it leaves `dashboard.tailscaleUsers`. The link gives owner access: hand it to the owner only. |
| `crucible doctor` | `--offline` skips everything that needs the network, Temporal or a running process. `--deep` also runs the model of each role once, which costs a little. |
| `crucible update` | `--channel canary` or `--channel stable` installs from that channel and stays on it, `--verbose` lists every changed file, `--list-states` prints the state folders that an update covers. |
| `crucible setup` | Installs Crucible or changes the installation's answers. It takes no `--as`: run it in a shell that has not loaded the superagent token. `--yes` takes the defaults, `--answers <file>` supplies answers, `--dry-run` previews, `--use-existing` adopts a checkout, `--separate` makes a second installation, `--install <checkout>` names the installation to change. `crucible uninstall --install <checkout>` removes one: only when the owner asks. |
| `crucible pause` | For the whole installation, `--timeout <seconds>` sets how long it waits for a delivery in progress (300). |
| `crucible notify handled <event>` | `--reason <text>` records why. |
| `crucible watch register` | A plain watcher for a script: `--goal` narrows it, `--wake <wait\|command>` names the method, `--command "<cmd>"` runs a program per event (`--log-output` keeps its first line), `--yes` approves rebuilding an old watcher folder, which removes its command watchers: register the ones it names again. |
| `crucible watch wait` | `--no-detector-check` waits also while the dashboard is not running. |
| `crucible superagent install` | `--goal` and `--events` narrow what it hears, `--daily-check` adds a reminder at 09:00 UTC, `--keep-skill` leaves the installed skills alone. Before an event escalates: `--pickup-seconds` (600) and `--handling-seconds` (3600). `--listening-seconds` (120) is how long you count as listening after your last contact, `--lease-seconds` (120) how long a claim holds without one. With `--launcher`: `--launcher-cwd` sets its folder, `--launcher-protocol` is for another compatible agent, and `--min-interval-seconds`, `--runs-per-hour`, `--runs-per-day` and `--max-run-seconds` limit it. |
