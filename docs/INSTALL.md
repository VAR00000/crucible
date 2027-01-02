# Install Crucible on Windows or Linux

Windows and Linux are both supported. The sections marked for one system apply only there: on Linux, read [Run setup](#run-setup), [Linux](#linux), then [First request](#first-request) onwards, taking the Linux commands.

To let your coding agent do it, give it this prompt: "Install Crucible on this computer. Read https://raw.githubusercontent.com/VAR00000/crucible/main/docs/INSTALL-WITH-AGENT.md and follow the instructions."

## Run setup

1. Run the setup command in an interactive terminal: native Windows, or a shell on Linux. It installs the release that its tag names; the others are on the [Tags page](https://github.com/VAR00000/crucible/tags). From a prepared checkout, run `npm run setup` instead. Setup prints a table of prerequisites and then asks its questions. When a requirement fails, apply the fix printed in the table and run setup again.

   The command is the same in PowerShell on Windows and in a shell on Linux ([requirements](#linux)). Linux needs 1.5.0 or later.

   ```powershell
   npx "github:VAR00000/crucible#v1.8.4" setup
   ```
2. Answer the questions. Each comes with an explanation, its current default and the accepted forms. If setup detects an existing installation, choose an update or a separate installation. `setup --separate` installs a second Crucible with its own folder, state and ports, and prints its own command path. Q14 defaults to copying the skill for the selected tool and registering the local `superagent` identity. Q16 asks whether that superagent may act as the owner for every project; a connected chat cannot grant this to itself later, so decide it now. Its default `ask` leaves the decision to each project's setup. Setup ends with **Setup decisions**, listing each answer and its source (asked, answers file, kept, stopped setup or default); read the defaults line and rerun setup for any you want to change. [Question list](install-questions.yaml)
3. Expect the release, checkout, state, command and dashboard address at hand-over. Set `$CrucibleCommand`, `$CrucibleInstall` and `$CrucibleState` (in a Linux shell `CrucibleCommand=<path>` and so on) to the full paths printed by setup. Run `& $CrucibleCommand doctor --install $CrucibleInstall`, on Linux `"$CrucibleCommand" doctor --install "$CrucibleInstall"`. Expect exit 0 and PASS for required rows. Apply the printed fixes and rerun. `doctor` reads the worker's ownership record and the dashboard's health endpoint. It verifies normalized paths and reports the installed version, last worker exit, listeners and detector health. Use `--fix` to start a missing worker for a state that already has an intake route. `--deep` sends one small prompt per configured role.
4. For a superagent, open a new chat of your agent tool in the project's folder and write "Set up this project in Crucible." The installed skill (`crucible-setup`) asks each project decision, including owner authority before it connects the chat. Check **Superagent skill**, **Superagent listeners** and **Watcher detector** in doctor. Automatic waking uses a protected launcher chosen by the owner at install. Open the **Superagent** page to check the listener and its first reminder. [Superagent setup](../skills/superagent/crucible-superagent/references/watchers.md#install-and-start) · [Dashboard sign-in](REFERENCE.md#dashboard-sign-in)

Use `setup --yes` for current defaults. To supply answers, create a YAML mapping keyed by question ID and run `setup --answers <file>`. Omitted answers use the displayed defaults, and the closing **Setup decisions** summary names each one as a default. For example, on a machine with signed-in Codex:

```yaml
Q4: codex
Q6: false
Q8: 2
Q10: false
Q11: local
```

Setup installs the release that the tag or ref names. A canary ref (`#canary` or a current canary tag) installs that canary and records the canary channel, so `update` keeps following canary builds. A commit on the stable release branch records stable. The hand-over prints the channel.

If setup stops partway, it names the steps it did not finish and records them with the answers they still need (the first project, the superagent and its owner authority). Fix the reported problem and run setup again: it keeps the finished steps, offers the recorded answers as defaults (source `stopped setup`) and completes the rest. A dashboard that cannot start does not stop setup. Autostart and the superagent skill are still installed, setup exits 1 with the dashboard error, and `crucible dashboard --ensure` starts the dashboard once the problem is fixed. It never records owner authority that a connected chat asked for.

`--dry-run` previews filesystem, service and other planned changes. Updating config requires explicit approval in a real run and reports a timestamped backup next to the file. `--use-existing` authorizes a clean, idle `main` checkout. Run ordinary setup again to inspect current settings. Startup keeps a running Temporal deployment in place. If setup encounters an unverified listener, ask the owner whether to switch to it or choose different ports.

Setup offers to start the dashboard automatically (a scheduled task on Windows, a systemd user timer on Linux). Set `Q15: false` in an answers file to disable it. On an existing installation, run `doctor --fix` using its command path to register the task. Use `doctor --json` for the dashboard listener and task status. See [dashboard autostart](REFERENCE.md#dashboard-autostart). To see next to the Windows clock whether the dashboard runs, run `crucible tray on` on Windows. See [dashboard tray icon](REFERENCE.md#dashboard-tray-icon).

## Windows

| Prerequisite | Check and fix |
| --- | --- |
| Windows 10 22H2 or newer | Run `winver`. Update Windows through the owner's normal process. |
| Node.js | Run `node --version` and compare with `engines.node` in [package.json](../package.json). Install a supported [Node.js version](https://nodejs.org/en/download) and reopen the terminal. |
| Git for Windows and long paths | Run `git --version`. Follow setup's exact registry and Git commands after approval. Recheck in the project root for a scoped override. [Git for Windows](https://git-scm.com/download/win) |
| Docker and Compose | For bundled Temporal, run `docker compose version` and `docker info`. Use [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) on a supported Windows client, or [Docker Engine in WSL2](#docker-engine-in-wsl2) with the Windows Docker CLI. You can also choose an existing Temporal server in Q3. |
| Herdr Core | Run `hc ls --json`. Start Herdr, install the Core if missing, or point `HERDR_CORE_PATH` to its executable. |
| Agent tool | Use setup's native CLI and sign-in results. Run `codex login`, open `copilot.exe` and complete sign-in, or run `claude auth login` as applicable. A GitHub CLI login does not verify Copilot sign-in. |
| GitHub tickets | Run `gh auth status --hostname github.com`. For GitHub issue binding, install [GitHub CLI](https://cli.github.com/) and sign in with `gh auth login --hostname github.com`. Version 2.99 or newer can also put app screenshots into pull requests. |
| Azure DevOps tickets | Install the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), run `az extension add --name azure-devops` and sign in with `az login`. Answer setup's tracker question with the project's address, `https://dev.azure.com/<organization>/<project>`. |
| TCP ports | Setup checks the chosen ports. The defaults are 7233 for Temporal, 8233 for its web UI and 8240 for the dashboard. Ask the owner of any competing listener to free its port or select different ports. |

### Docker Engine in WSL2

On Windows Server with WSL2 available, run Docker Engine inside the Linux distribution. Install the Windows Docker CLI and Compose v2 with support for inline configs. Set `DOCKER_HOST` in the Windows terminal to the engine endpoint before running setup or doctor. The following commands use an engine already listening on a loopback-only endpoint forwarded by WSL2.

```powershell
$env:DOCKER_HOST = 'tcp://127.0.0.1:2375'
docker info
docker compose version
```

Verify that `docker info` reports a Linux server, and keep the WSL2 distribution and engine running while using bundled Temporal. The Compose deployment uses a named volume and an inline config. To use an existing Temporal server, set Q3 to `{mode: existing, address: host:7233, namespace: default}` with the address and namespace supplied by its owner.

## Linux

Crucible runs on glibc Linux (x64 or arm64) and is tested on Ubuntu 24.04 (x64).

| Prerequisite | Check and fix |
| --- | --- |
| Node.js | Run `node --version` and compare with `engines.node` in [package.json](../package.json). Install a supported [Node.js version](https://nodejs.org/en/download). |
| Git 2.44 or newer | Run `git --version`. Ubuntu 24.04 ships 2.43: run `sudo add-apt-repository ppa:git-core/ppa && sudo apt update && sudo apt install git`. |
| Docker and Compose | For bundled Temporal, install [Docker Engine](https://docs.docker.com/engine/install/) with the Compose v2 plugin, then run `sudo systemctl enable --now docker`. On `permission denied`, run `sudo usermod -aG docker "$USER"` and sign in again. The `docker` group grants root-equivalent access. You can also choose an existing Temporal server in Q3. |
| Herdr Core | Run `~/.local/bin/herdr-core ls --json`, or point `HERDR_CORE_PATH` to the executable. Setup and `doctor --fix` offer to install the pinned build into `~/.local/bin`; an existing file is never replaced. |
| Agent tool | Use setup's native CLI and sign-in results. Run `codex login`, open `copilot` and complete sign-in, or run `claude auth login` as applicable. A GitHub CLI login does not verify Copilot sign-in. |
| GitHub tickets | Run `gh auth status --hostname github.com`. For GitHub issue binding, install [GitHub CLI](https://cli.github.com/) and sign in with `gh auth login --hostname github.com`. Version 2.99 or newer can also put app screenshots into pull requests. |
| Azure DevOps tickets | Install the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), run `az extension add --name azure-devops` and sign in with `az login`. Answer setup's tracker question with the project's address, `https://dev.azure.com/<organization>/<project>`. |
| TCP ports | Setup checks the chosen ports. The defaults are 7233 for Temporal, 8233 for its web UI and 8240 for the dashboard. Ask the owner of any competing listener to free its port or select different ports. |

- **Folders.** Per-user data lives under `$XDG_DATA_HOME`, by default `~/.local/share`: the program in `Programs/Crucible`, the state in `crucible`.
- **Job records.** The records and locks of running processes are in `crucible-jobs/<machine id>` under the same folder, private to you; `CRUCIBLE_LINUX_JOB_DIRECTORY` names another. A process that sets a different `XDG_DATA_HOME` or `CRUCIBLE_LINUX_JOB_DIRECTORY` does not see the others' records, so set them alike for every start of Crucible.
- **Commands.** `crucible` and `herdr-factory` are links in `<npm prefix>/bin`. When npm's global prefix is not writable (a distribution's Node), they go to `~/.local/bin`; setup never runs `sudo` and says so when that folder is not on your `PATH`. Uninstall removes only links that point to the selected checkout.
- **Temporal credential.** A file only you can read (mode 0600) in a folder only you can enter (mode 0700).
- **Temporal without Docker.** For an unreachable loopback server, setup and `doctor --fix` offer the pinned Temporal CLI in `~/.local/share/Programs/temporal-cli` and print the command that starts its dev server.
- **Copilot.** The CLI is `copilot`, not `copilot.exe`.
- **Browser.** Setup opens the dashboard with `xdg-open`, and you sign in on the page with one click. Without a display or `xdg-open` it prints the address; run `crucible dashboard` for a signed-in link.
- **Start at boot** is a systemd user timer. It runs from boot once lingering is enabled (`loginctl enable-linger`; setup does this when no password is needed, and `doctor` names the command otherwise), else from sign-in. Without a systemd user session, run `crucible dashboard --ensure` after a reboot. See [dashboard autostart](REFERENCE.md#dashboard-autostart).

### Linux limits

- Crucible passes `--no-lazy-fetch` to Git, so it needs Git 2.44 or newer, and Ubuntu 24.04 ships 2.43.
- arm64 has no CI: every change is tested on Ubuntu x64 only.
- Start at boot needs a systemd user session. Without one (a container, or WSL without systemd) setup and everything else work, and you start the dashboard yourself.
- Releases without Linux support (stable 1.4.2 and earlier, the 1.4.3 canaries and the first 1.5.0 canaries) install only on Windows: their setup says so on Linux. On Linux, use stable 1.5.0 or later, or the canary channel. `crucible update` names such a release as a blocker and changes nothing.
- `crucible tray` (the icon by the clock) is Windows only.
- A wake or check is stopped with everything it started, also a program that detaches itself. Only one that detaches itself just before the command ends and also clears its environment is left running. On Windows that is stopped too.
- macOS is not supported.

## First request

Ask for the target repository and permission to initialize it. Run from that repository. `init` checks the Git root, shared worktree identity and the package and CLI markers that identify other Crucible clones. A Crucible repository cannot be a target. If checks cannot be inferred, ask for exact commands and provide them with repeatable `--check "name=command arguments"`.

```powershell
$Project = (Get-Location).Path
& $CrucibleCommand init $Project
```

Linux:

```bash
"$CrucibleCommand" init "$PWD"
```

Expect the config path, current delivery branch and detected checks. For a first example use a disposable Git repository the owner authorizes, with a known passing test and one small change to request. Confirm that checks install their own dependencies, work without outside services, use `exclusive: true` if they own a port, and have realistic budgets. Check that secret files are git-ignored with `git check-ignore -v -- <path>`. `init` also lists optional checks it does not turn on: lint, coverage and, for a repository with a user interface, [screenshots of the running app](REFERENCE.md#running-app-check).

To prepare a sample with an existing Git identity, run the following before `crucible init`. Expect one passing test and a clean Git branch. If a command fails, check Git identity, Node and the test output before continuing.

```powershell
$Sample = Join-Path ([IO.Path]::GetTempPath()) ('crucible-sample-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Sample | Out-Null
Set-Location $Sample
git init -b main
Set-Content -Encoding ascii package.json '{"scripts":{"test":"node --test"}}'
Set-Content -Encoding ascii greeting.cjs 'module.exports = () => "Hello";'
Set-Content -Encoding ascii greeting.test.cjs 'require("node:test")("greeting", () => require("node:assert/strict").equal(require("./greeting.cjs")(), "Hello"));'
npm.cmd test
if ($LASTEXITCODE) { throw 'Fix the sample test before continuing.' }
git add package.json greeting.cjs greeting.test.cjs
git commit -m 'Create sample greeting'
if ($LASTEXITCODE) { throw 'Set the sample repository Git identity and retry the commit.' }
& $CrucibleCommand init $Sample
```

Linux:

```bash
Sample=$(mktemp -d "$HOME/crucible-sample-XXXXXX")
cd "$Sample"
git init -b main
printf '%s\n' '{"scripts":{"test":"node --test"}}' > package.json
printf '%s\n' 'module.exports = () => "Hello";' > greeting.cjs
printf '%s\n' 'require("node:test")("greeting", () => require("node:assert/strict").equal(require("./greeting.cjs")(), "Hello"));' > greeting.test.cjs
npm test && git add package.json greeting.cjs greeting.test.cjs && git commit -m 'Create sample greeting' && "$CrucibleCommand" init "$Sample"
```

If the last line stops early, fix the sample test or set the sample repository's Git identity and retry.

For the first delivery after the planning smoke turn, an example request is “Change the greeting to ‘Hello, Crucible!’ and update the test to check the exact new text. Keep the existing API. Start after I approve the plan.”

Ask the owner to approve a request. From the project root, run this planning-only smoke turn using the `suggest` intake workflow that `init` writes. Check the project's `crucible.json` before using it.

```powershell
$ProjectConfig = Join-Path (Get-Location).Path 'crucible.json'
$RequestFile = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($RequestFile, 'Planning only. Describe the files in this repository. Wait for my approval before making changes.')
$Reply = & $CrucibleCommand intake $ProjectConfig $RequestFile --json | ConvertFrom-Json
$Reply.id
$Reply.messages | Select-Object -Last 1
$Reply.next
```

Linux:

```bash
RequestFile=$(mktemp)
printf '%s' 'Planning only. Describe the files in this repository. Wait for my approval before making changes.' > "$RequestFile"
"$CrucibleCommand" intake "$PWD/crucible.json" "$RequestFile" --json
```

Expect exit 0, an `id`, a final assistant message (`role` and `content`), and a `next` command. `lastError` reports a failed turn, `ready` means the plan is settled, and `started` indicates delivery began. If work starts during this planning-only turn, stop and inspect that intake in the dashboard. When the owner wants to start the draft, pass the arguments shown in `next` to the command (`& $CrucibleCommand`, or `"$CrucibleCommand"` on Linux). A normal implementation request starts once the brief is settled. Open the dashboard (the command with `dashboard`) and follow **Drafts**, **Now**, **Needs you**, then **History**. Relay a hold to the owner, submit their answer with the `crucible intake` answer command, and continue with the same intake ID. Check the dashboard and the local delivery commit before reporting delivery.

## Non-admin Windows account

Crucible runs on a standard Windows account. State, locks, the install registry and Herdr Core live under `%LOCALAPPDATA%`, and the dashboard task is per user. `crucible setup` and `crucible doctor` print a `Windows account` INFO row that says whether the run is elevated. For a standard user they also print a "Needs an administrator" list under the table (also `details` of that row in `doctor --json`), one request per item that you can send to IT.

What needs an administrator once:

- Docker Desktop and membership of `docker-users`, for bundled Temporal (setup question Q3, bundled). This route stays fully supported: after IT installs Docker Desktop and adds your account to `docker-users`, sign out and in. When Docker is installed but its engine is denied, the Docker engine row says to ask for `docker-users`.
- The `LongPathsEnabled` registry key. Without it deep worktrees can fail.
- Git, GitHub CLI and, for Azure DevOps, the Azure CLI, unless you install them per user: the Git for Windows installer offers "Only for me", and `gh` and the Azure CLI ship as zip releases to unpack into a folder on your PATH.

Without Docker, choose an existing Temporal server in Q3 and run `temporal server start-dev` on this machine. When Q3 names a loopback address that nothing answers, setup (and `doctor --fix`) offers to install the pinned Temporal CLI for this account into `%LOCALAPPDATA%\Programs\temporal-cli` and prints the command that starts the dev server on your port with its database under the state folder. Nothing starts it for you: run it in its own terminal, or register it yourself.

When Herdr Core is missing at its default path, setup and `doctor --fix` offer (default no; `setup --yes` approves this offer and the Temporal CLI offer above, so it installs both per-user; `--dry-run` only says what it would do) to install the pinned (`upstream.json`, never `HERDR_CORE_VERSION`), checksum-verified Herdr Core into `%LOCALAPPDATA%\Programs\herdr-core`. Crucible installs nothing else without an administrator: Node already runs setup, and Git, GitHub CLI and Docker are listed for you or IT.

Two differences at runtime. A standard account has no start at boot, so the dashboard and Temporal stay down after an unattended reboot until you sign in. And an installation first set up from an elevated shell owns an Administrators-owned lease table that an unelevated run refuses; set up the installation from the account that will use it.

## Update

Use the full command, checkout and state paths recorded during setup.

```powershell
& $CrucibleCommand update --install $CrucibleInstall --state $CrucibleState --list-states
& $CrucibleCommand update --check --install $CrucibleInstall
& $CrucibleCommand update --dry-run --install $CrucibleInstall --state $CrucibleState
& $CrucibleCommand update --install $CrucibleInstall --state $CrucibleState
```

Linux:

```bash
"$CrucibleCommand" update --install "$CrucibleInstall" --state "$CrucibleState" --list-states
"$CrucibleCommand" update --check --install "$CrucibleInstall"
"$CrucibleCommand" update --dry-run --install "$CrucibleInstall" --state "$CrucibleState"
"$CrucibleCommand" update --install "$CrucibleInstall" --state "$CrucibleState"
```

The release check uses `GH_TOKEN` or `GITHUB_TOKEN` when set to avoid GitHub's anonymous rate limit.

Each release is tested against exact upstream versions (Herdr Core, Temporal server and CLI, Codebase Memory and more) pinned in `upstream.json`. The release notes list them under **Tested with**, together with the Node and CLI versions CI ran. `crucible update` also brings the tools that are older up to those versions: the Temporal that setup started, Codebase Memory and Herdr Core. It never moves a newer one back, installs none that is missing, and leaves a Temporal server of your own alone. Run it when Crucible is already current and it still updates the tools. When Temporal or Herdr has to restart, it pauses Crucible first, as `crucible pause` does, and your goals continue afterwards; agents at work start their step again. Before Temporal changes, its data is copied to a Docker volume. If the new Temporal does not start, that copy and the previous version come back. A tool that cannot be updated is named with the reason, and Crucible itself stays updated. [What it does in detail](REFERENCE.md#pinned-upstream-versions-and-tested-with). Neither setup nor doctor warns when your installed tools differ.

An update runs the installed release's code, and 1.5.6 and earlier update Crucible alone. After the update from one of those, run `crucible update` once more to bring the tools along.

On Linux, 1.8.4 and earlier refuse to update once you have signed in to the dashboard: `The dashboard credential directory and files must be accessible only to your account.` Run `chmod 600 ~/.local/share/crucible-dashboard-*/sessions.json.lock`, then update again.

An update keeps running and paused goals, including goals with tickets held for the owner, when the new release can take them over. It lists every open workflow of each goal and its tickets, checks out the release and replays each workflow history on that release's workflow code, then checks again just before it stops the worker. The new release's worker continues each goal where it stopped; a role that was running starts again, as after any worker restart. A step that is running at that moment and cannot start again would be lost, so update waits up to five minutes for such steps to finish and otherwise asks you to run it again later. If that step is an agent that waits for a usage limit, run `crucible pause`, which ends the wait and keeps every goal, then the update, then `crucible resume`. Replay checks the workflow code; it does not check changed inputs of individual steps, which the release notes name. A release that changes the worker protocol, or a history that does not replay, is a blocker: let those goals finish or cancel them. Returning to an older release that restores the database also requires every goal to finish or be cancelled. `--dry-run` runs the replay too, in a temporary checkout of the release with its dependencies.

List the states first and close their Orchestrators. Repeat `--state <directory>` for additional legacy states. Get authorization for the selected release. Update checks running goals, the dashboard credentials and port, command links, available backup space and the release direction before stopping services or making backups, and names every blocker at once. `--dry-run` runs those checks, fetches the release and changes nothing in the installation. Update stops and restarts its own worker and dashboard; do not stop them by hand, because the worker relaunches its dashboard. A release that contains the installed commit is always an upgrade, also when the install's recorded version came from a canary checkout (`1.4.1` before `1.4.1-canary.*`). It reports each SQLite backup and the installed release or rollback outcome. Backups remain available after a successful upgrade. After a verified rollback, update removes the backups from that attempt. If rollback fails, it reports the retained backup paths and any manual worker restart command.

Use `--channel canary` to switch to the latest daily build. Use `--channel stable` to return to the last stable release. For an older stable release with no recorded schemas, update compares the databases with the backup made when leaving that release. If the schemas differ, update asks before restoring the backup. Restoring it discards database work done since the upgrade. To pin a published version, add its tag as the first argument after `update`.

Read the release notes printed after updating or open **What's new** in the dashboard. Run `crucible whatsnew --json` for structured actions and `crucible doctor` for their check status. [Release channels](REFERENCE.md#release-channels)

The installed release runs the upgrade. When the installed release's own update fails before it changes anything, for example on its dashboard port, run the target release's updater once: `npx "github:VAR00000/crucible#<tag>" update --install $CrucibleInstall --state $CrucibleState` (on Linux, quote the variables). It checks the dashboard port with its own code. If an update fails, the previous release stays installed; run `crucible doctor --fix --install $CrucibleInstall` and `crucible dashboard --ensure` if its worker or dashboard is not running. On Windows, when upgrading from 1.1.0 in PowerShell 7, run the update from Windows PowerShell or Command Prompt, or clear `PSModulePath` for the update command. Releases from 1.1.1 onward can run the update from PowerShell 7 with its usual environment.

From 1.3.0 or an earlier release with `crucible update`, update to 1.5.0 first (`crucible update v1.5.0`) and then to a later release. The updater of those versions starts the worker from a folder that releases after 1.5.0 no longer have, so a direct update installs the new release and then reports that the worker could not restart. If that happened, run `crucible doctor --fix --install $CrucibleInstall`. Channel switches to a release before 1.3.0 restore that release's CLI and dashboard behavior.

To upgrade a checkout that predates `update`, run the new release's entry point with the same `update --install` and `--state` arguments. Update warns before handing over to the older activator and attempts to restore any stopped worker left behind after success or rollback. The recovery command uses a retained intake. If that intake's repository is gone, choose a retained admission or issued planning turn for the currently selected project.

After moving an idle managed checkout, restore both command links to the new path and select it with `update --install <checkout>`. Update uses the retained state and refreshes the recorded dashboard task to run the new path.

## Uninstall

```powershell
& $CrucibleCommand uninstall --install $CrucibleInstall --state $CrucibleState --stop-only
```

Linux:

```bash
"$CrucibleCommand" uninstall --install "$CrucibleInstall" --state "$CrucibleState" --stop-only
```

`--stop-only` is `crucible pause` (see the [command reference](REFERENCE.md)): it pauses running goals without cancelling them, waits by name for a step that may run only once, disables the autostart task, and stops the worker, the dashboard and its Herdr worker terminal. Goals, state and Temporal are kept, and `crucible resume` starts everything again, autostart included. Use `crucible pause` and `crucible resume` directly for a temporary stop. For removal, get approval and omit `--stop-only`. Uninstall removes command links owned by the selected checkout, keeps the checkout and asks before deleting eligible owned state and its contents. Temporal and its local credential stay in place because exclusive use cannot be verified.

## Troubleshooting

| Result | Next step |
| --- | --- |
| Setup or update stopped at `npm` | Below its advice, Crucible prints what `npm` or the compiler said, without credentials. Act on that text first, for example `ENOSPC` (the disk is full), `E401` (the registry refused the sign-in) or `ECONNRESET` (the connection broke; run it again). A failed update keeps the previous release. |
| Docker start at boot warning (Windows) | Docker Desktop starts only when someone signs in, so bundled Temporal and the dashboard stay down after an unattended reboot. Run [Docker Engine in WSL2](#docker-engine-in-wsl2) as a service that starts at boot, or run `temporal server start-dev` as a service and select it as an existing Temporal server in Q3. |
| Docker engine unavailable | Windows: start Docker Desktop on a supported client or [Docker Engine in WSL2](#docker-engine-in-wsl2). Linux: `sudo systemctl start docker`. Check `DOCKER_HOST`. Run `docker info` before setup. If you have an existing Temporal server, select it in Q3. |
| A port is occupied | Run `Get-NetTCPConnection -State Listen -LocalPort <port>` (Linux: `ss -ltnp "sport = :<port>"`). Identify the owning PID before discussing shutdown. Choose another port for an independent install. |
| CLI installed but sign-in failed | Use the provider's login command and rerun setup. Copilot also needs its installed SDK available for the metadata probe. |
| Long paths disabled (Windows) | Ask the owner to run the registry fix elevated and the scoped Git fix as shown, then open a fresh terminal. |
| Defender flags a dependency or slows repeated builds (Windows) | Check the reported file and threat history. Ask the owner to review a specific, verified path with their administrator before considering an exclusion. |
| Dashboard says you are signed out | Have the owner run `& $CrucibleCommand dashboard` (Linux: `"$CrucibleCommand" dashboard`) to open a fresh owner session. Open owner links privately. |

## Appendix: manual installation

1. Confirm with the owner that the checkout and state are new. Read the repo's HTTPS clone URL from the public repository page and have the owner choose the program folder. Check for an existing install before proceeding.

   Windows:

   ```powershell
   $ReleaseRepository = Read-Host 'Public repository HTTPS clone URL'
   $CrucibleInstall = Join-Path $env:LOCALAPPDATA 'Programs\Crucible'
   $CrucibleState = Join-Path $env:LOCALAPPDATA 'crucible'
   $NpmPrefix = npm.cmd prefix --global
   $Links = @('crucible.cmd', 'herdr-factory.cmd') | ForEach-Object { Join-Path $NpmPrefix $_ }
   $Listeners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
     Where-Object LocalPort -in 7233,8233,8240
   if ((Test-Path $CrucibleInstall) -or (Test-Path $CrucibleState) -or
       (Test-Path (Join-Path $env:LOCALAPPDATA 'herdr-factory')) -or
       ($Links | Where-Object { Test-Path $_ }) -or $Listeners -or
       (Get-Command crucible -ErrorAction SilentlyContinue)) {
     throw 'Existing installation or listener. Ask the owner to update it or choose a separate installation.'
   }
   git clone --branch main -- $ReleaseRepository $CrucibleInstall
   if ($LASTEXITCODE) { throw 'Clone failed. Check the release URL and network.' }
   Set-Location $CrucibleInstall
   npm.cmd ci
   if ($LASTEXITCODE) { throw 'Dependency install failed. Check Node and registry access.' }
   npm.cmd run build
   if ($LASTEXITCODE) { throw 'Build failed. Check the build output.' }
   ```

   Linux:

   ```bash
   read -r -p 'Public repository HTTPS clone URL: ' repository
   data="${XDG_DATA_HOME:-$HOME/.local/share}"
   CrucibleInstall="$data/Programs/Crucible" CrucibleState="$data/crucible"
   prefix="$(npm prefix --global)"
   for path in "$CrucibleInstall" "$CrucibleState" "$data/herdr-factory" \
     "$prefix"/bin/{crucible,herdr-factory} "$HOME"/.local/bin/{crucible,herdr-factory}; do
     if [ -e "$path" ] || [ -L "$path" ]; then echo "Exists: $path"; fi
   done
   command -v crucible
   ss -ltn | grep -E ':(7233|8233|8240) '
   ```

   Expect no output. Anything printed is an existing installation or listener: ask the owner to update it or choose a separate installation. Otherwise:

   ```bash
   git clone --branch main -- "$repository" "$CrucibleInstall" && cd "$CrucibleInstall" && npm ci && npm run build
   mkdir -p -m 700 "$CrucibleState"   # automatic waking refuses a state folder that others can change
   ```

2. Use [the questions](install-questions.yaml) to collect the settings. Write a new `%LOCALAPPDATA%\crucible\config.json` (Linux: `~/.local/share/crucible/config.json`) with `version: 1`, the chosen `default`, any role overrides, `permissions.yolo` and the selected dashboard access. Keep secrets in local files. Review a diff and get approval before changing any existing configuration. For managed defaults, service ownership and recovery from an existing checkout, prefer `npm run setup -- --use-existing`.
3. Before manually starting bundled Temporal, inspect the configured ports and run `docker ps` against the selected Docker engine. If a deployment exists, stop and ask whether to connect to it or use separate ports. Leave its containers running. For a fresh bundled deployment, generate and retain the credential using [Temporal setup](REFERENCE.md#temporal-setup). For an existing server, set `HERDR_TEMPORAL_ADDRESS`, `HERDR_TEMPORAL_NAMESPACE` and optionally `HERDR_TEMPORAL_UI` in the launching environment using addresses supplied by its owner.
4. With the verified free npm command paths from step 1, run `npm run link-cli`. Expect both names to resolve to this checkout. Set `$CrucibleCommand = Join-Path $NpmPrefix 'crucible.cmd'` (Linux: `CrucibleCommand="$(command -v crucible)"`). Run `& $CrucibleCommand dashboard --state $CrucibleState` after initializing the state, then run `& $CrucibleCommand doctor --install $CrucibleInstall` (Linux: `"$CrucibleCommand"` with both paths quoted) and resolve any required failure. If linking fails, check the npm prefix and the command paths from step 1 and preserve entries owned by other installations.
5. Before manually migrating, enumerate the states and make a consistent SQLite backup of each `factory.sqlite`. Drain goals and close Orchestrators. Repeat `--state` for custom legacy states when listing them.

   ```powershell
   $States = @(& $CrucibleCommand update --install $CrucibleInstall --state $CrucibleState --list-states)
   if ($LASTEXITCODE) { throw 'Resolve state discovery before continuing.' }
   foreach ($State in $States) {
     $Database = Join-Path $State 'factory.sqlite'
     if (!(Test-Path -LiteralPath $Database)) { continue }
     $Backup = Join-Path $State ('factory-before-' + [guid]::NewGuid().ToString('N') + '.sqlite')
     node --input-type=module -e 'import {backup,DatabaseSync} from "node:sqlite"; const db = new DatabaseSync(process.argv[1], {readOnly:true}); try { await backup(db, process.argv[2]); } finally { db.close(); }' $Database $Backup
     if ($LASTEXITCODE -or !(Test-Path -LiteralPath $Backup)) { throw "Backup failed for $State." }
   }
   ```

   Linux:

   ```bash
   "$CrucibleCommand" update --install "$CrucibleInstall" --state "$CrucibleState" --list-states | while IFS= read -r state; do
     [ -f "$state/factory.sqlite" ] || continue
     node --input-type=module -e 'import {backup,DatabaseSync} from "node:sqlite"; const db = new DatabaseSync(process.argv[1], {readOnly:true}); try { await backup(db, process.argv[2]); } finally { db.close(); }' \
       "$state/factory.sqlite" "$state/factory-before-$(date +%s).sqlite" || echo "Backup failed for $state."
   done
   ```

   Follow [activation and migration](REFERENCE.md#activation-and-migration). For removal, get approval and run `node (Join-Path $CrucibleInstall 'scripts\crucible.mjs') uninstall --install $CrucibleInstall --state $CrucibleState` (Linux: `node "$CrucibleInstall/scripts/crucible.mjs" uninstall --install "$CrucibleInstall" --state "$CrucibleState"`). Check both command names again. Keep the Temporal deployment and its credential together.
