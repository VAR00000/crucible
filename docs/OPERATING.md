# Operating Crucible

[Back to README](../README.md) · [Command reference](REFERENCE.md#commands)

Ask your superagent to start, change, re-plan, pause, resume or cancel work; it acts within the permissions you gave it and tells you what it did. It also answers holds and approvals and overrides an applied decision for you; the dashboard only shows them. `crucible project archive` hides an idle project (**Show archived** brings it back on the dashboard) and `crucible project remove` removes it completely, after a preview and the typed project ID. After a timed-out check exhausts its recovery window, restore the environment and use **Re-check** on the existing ticket. When a ticket waits for a program, a service or an access, provide it and choose **Go on**: the same work continues with the same acceptance.

The dashboard normally listens on port 8240, or on the port you gave setup; a dashboard without a recorded port takes the next free one when another program or user has 8240. It is opened at its per-install address `http://hf-<id>.localhost:8240` (127.0.0.1 and localhost pages move there). `crucible dashboard` opens a one-use owner link. On a phone, use Tailscale Serve on the host and allow your login under `dashboard.tailscaleUsers` with the matching HTTPS origin. See [dashboard sign-in](REFERENCE.md#dashboard-sign-in) for setup and revocation.

Setup offers dashboard autostart (a scheduled task on Windows, a systemd user timer on Linux). On an existing installation, use `crucible doctor --fix` to register a missing task and `crucible doctor --json` to check the task and dashboard. `crucible dashboard --ensure` is the background start that leaves a serving dashboard in place. See [dashboard autostart](REFERENCE.md#dashboard-autostart).

On Windows, `crucible tray on` adds an icon next to the clock: green while the dashboard runs, red when it does not. A click opens the dashboard. See [dashboard tray icon](REFERENCE.md#dashboard-tray-icon).

Run `crucible --help` for the available commands and their arguments. Use `--state <directory>` with project commands to select a different state. The [command reference](REFERENCE.md#commands) explains goal controls, dashboard sign-in and listeners.

State normally lives in `%LOCALAPPDATA%\crucible` (Linux: `~/.local/share/crucible`). The worker removes eligible delivered worktrees and later reclaims safely stopped worktrees after their retention period. See [cleanup and retained work](CLEANUP.md).

Temporal limits the size of one goal's history, by default to 50 MB or 51,200 events, and Crucible does not continue a goal in a new history when it gets there. Request very large work as several goals.

## Updates

Run `crucible update --check` to see the next release and `crucible update` to install it. Use `crucible update --channel canary` for canaries or `crucible update --channel stable` to return to the last stable release. You can also name a published version tag. Close a planner chat of 1.5.0 or older (`crucible chat`) before updating. Running goals keep running: update checks that their histories replay on the new release and moves them to it, or names why they must finish first. It also brings Temporal, Codebase Memory and Herdr up to the versions the release was tested with, with a short pause when one has to restart. [Update procedure](INSTALL.md#update)

`crucible version`, the dashboard footer and `crucible doctor` show the installed channel. The footer and doctor show available updates from that channel. Set `"checkForUpdates": false` in the installation's `.factory/installation.json` to turn off automatic checks. [Release checks](REFERENCE.md#release-channels)

After updating, your superagent tells you in its chat what is new. You can also read the release notes in the terminal or open **What's new** on the dashboard. Use `crucible whatsnew --json` to read the notes and actions as data. [Changelog](../CHANGELOG.md)

## Versions

Crucible uses major.minor.patch versions. Patch releases contain fixes only. Minor releases add commands or features and existing installations upgrade without extra action. Major releases require the owner to act when the state or configuration format changes.

## Stable and canary releases

Crucible publishes on two channels. You choose one per installation and can switch at any time.

| | Stable | Canary |
| --- | --- | --- |
| What it is | A tested release such as `v1.5.0`, the newest release on the repository's `main` branch. | A prerelease such as `v1.5.0-canary.20261222` from the `canary` branch. Fixes and features reach it first, often the same day they are made. |
| How often | When a series of canaries has proven itself and the version is promoted. | Whenever there is a fix or feature worth shipping. A second canary on the same UTC day gets a sequence number, such as `v1.5.0-canary.20261222.2`. |
| What it has passed | Everything a canary passed, plus the release pull request's checks on `main`. | The full CI on the exact published tree (every test shard on Windows and on Linux, the setup checks and a real upgrade on Windows from the latest stable and canary releases), then a live end-to-end run of real projects with real agents that must end with no findings (the owner can waive the Windows release smoke, and the release notes say so). |
| Release notes | The full changelog of the version. | Only what changed since the previous canary of the same version, with the full list folded below. |
| Choose it when | You want the fewest surprises. | You reported a bug and want the fix now, or you want new features early. |

Setup installs stable. Installing from a canary tag (`npx "github:VAR00000/crucible#<canary tag>" setup`) records the canary channel instead. Find the tags on the [Tags page](https://github.com/VAR00000/crucible/tags).

```powershell
crucible update --check                 # show what the next update would install
crucible update                         # install it
crucible update --channel canary        # switch to canary and install the newest one
crucible update --channel stable        # go back to the newest stable release
crucible update v1.5.0                  # install a named version
```

A stable release is promoted from a published canary (or a staged revision) of the same version, with the changelog folded into one version section, after the complete test suite and CI on the exact commit pass. A version number is shared by its canaries and its stable release, so `1.5.0` canaries lead up to stable `1.5.0`.

Each update first backs up the Crucible database and the watcher queue. Going back to an older release restores that backup only if the database format differs, after asking you. Restoring discards database work done since the upgrade and needs all goals finished or cancelled first.

## Ask for a pull request

Crucible delivers to a branch on this computer. Your superagent pushes that branch and opens the pull request, on GitHub or Azure DevOps, when you ask for one.

1. You need a Git remote named `origin` and a signed-in `gh` (GitHub) or `az` (Azure DevOps).
2. In chat, ask for the work and add what comes after it: "When it is delivered, push the branch and open a pull request."
3. Open the ticket on the dashboard. It says "You asked for a pull request. It comes after the delivery."
4. After the delivery it says "The pull request you asked for is not open yet." Within a few minutes after it is opened, by your superagent or by you, it names the pull request with a link and its state: open, open as a draft, merged or closed.

If the page still says "not open yet" although the pull request exists, tell your superagent its address, or run `crucible pull-request <goal> <address>`. Crucible finds it by itself only when it comes from the one branch in `origin` that holds the delivery. If you no longer want one, run `crucible pull-request <goal> --none`. The dashboard then stops naming one, and the tickets wait for a push to the main branch instead. To have your reviewers asked by itself, name them once: `crucible setup reviewers <names>`. Crucible asks them when the pull request is open. When colleagues comment on it or on the ticket, your superagent tells you and asks whether to apply it. Crucible never opens, merges or closes a pull request by itself. [How it is followed](REFERENCE.md#pull-requests)

## Deliver follow-ups to one pull request

Keep `target` as it is. Configure `"deliveryBranches": ["feature/*"]` and use `--delivery-branch feature/json` on each fresh `intake` or `submit` for that pull request. The branch stays local. [Branch rules and start grants](REFERENCE.md#feature-branch-delivery)

1. Add `"deliveryBranches": ["feature/*"]` to `crucible.json` on the target branch, commit it and run `crucible setup sync`. If your superagent may start work here, approve the change: `crucible superagent permissions superagent --grant start --project <project>`.
2. In chat, ask: "Deliver this to feature/json: …" Say the branch again for every further request that belongs to the same pull request.
3. When the first goal is delivered, run `git log --oneline main..feature/json`, with your own target branch in place of `main`. The delivered commit is listed there, and `main` has not moved.
4. When all goals are delivered, ask for the pull request, or push the branch and open it yourself.

## Manual setup

Use native Windows or Linux with Git (2.44 or newer on Linux), Node.js 24.12 or newer, Docker with Compose, Herdr and the signed-in agent CLIs you configure. Install the target project's own tools. For GitHub issues, install and sign in to `gh`. For Azure DevOps work items, install the Azure CLI and its `azure-devops` extension and run `az login`.

Only run these commands in a new, authorized release checkout after checking for an existing installation. Follow the [manual installation steps](INSTALL.md#appendix-manual-installation) for the path, state and command checks.

```powershell
npm ci
npm run build
npm run link-cli
```

The link installs `crucible` and the deprecated `herdr-factory` alias.

Start Docker. For a new bundled deployment with free ports, set the local database credential as described in [Temporal setup](REFERENCE.md#temporal-setup), then run this from the Crucible checkout. If a deployment is live, ask its owner whether to connect to it or choose separate ports.

```powershell
docker compose -f deploy/temporal/compose.yaml up -d --wait
```

The Compose project is named `herdr-factory-temporal`. The default server and UI ports are `7233` and `8233` on loopback.

Change to the root of the target repository. This example assumes a Node project with tests and a configured Git identity. Use that project's actual check command.

```powershell
crucible init --check "tests=node --test" --backend-cli codex --model gpt-6.2-sol --reasoning low
```

`init` creates `crucible.json`, adds `AGENTS.md` if missing and commits the setup files. It uses the current branch as the target. If your directory is empty and you omit `--check`, it can start in [bootstrap mode](REFERENCE.md#new-repositories-and-bootstrap).

If `init` lists missing steering documents, ask the Orchestrator for the Architecture intake route to record them.

Here is a minimal `crucible.json` for a repository targeting `main`. The Verifier inherits the default CLI and model and overrides the effort.

```json
{
  "id": "my-tool",
  "repo": ".",
  "target": "main",
  "checks": [
    { "name": "tests", "executable": "node", "args": ["--test"], "tier": "fast" }
  ],
  "backend": {
    "default": { "cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low" },
    "roles": { "verifier": { "reasoning": "medium" } }
  }
}
```

Save the request in `request.txt`. Describe the expected behavior and any constraints, or paste the URLs of GitHub issues or Azure DevOps work items and say what to do with them.

```powershell
crucible intake crucible.json request.txt
crucible dashboard
```

Normally your superagent runs these commands for you. `intake` prints the Orchestrator's reply and the next command. A settled request that authorizes implementation can start delivery immediately.
