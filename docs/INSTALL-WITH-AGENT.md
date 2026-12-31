# Install Crucible with an agent

These instructions are for a coding agent (Claude Code, Codex or Copilot) whose user, the owner, asked it to install [Crucible](https://github.com/VAR00000/crucible). To install it yourself in a terminal, follow the [installation guide](INSTALL.md).

Crucible is a software factory that runs on the owner's computer: it plans, builds, reviews, tests and merges the work they describe in their agent chat. You run every command here. The owner answers questions, approves software installs and signs in to accounts.

## Rules

- Work on the owner's own computer, on native Windows or Linux. On macOS, or in a cloud session, stop and say that Crucible cannot be installed there. In WSL, ask first whether Crucible should run in WSL or on Windows.
- Ask before you install software or change a system setting. Name the program, its source and the command, and put everything that is missing in one message.
- Leave sign-ins, passwords and `sudo` prompts to the owner: give them the command to run in their own terminal. Never ask for a password or token in the chat.
- Never delete or overwrite an existing installation, its state or its containers.
- If you have a sandbox, run the checks, installs, setup and `doctor` outside it. They need network access, Docker and folders outside the current project.

## 1. Look for an existing installation

Run `crucible version`. The command can be missing from `PATH`, so also look for the program folder: `%LOCALAPPDATA%\Programs\Crucible` on Windows, `${XDG_DATA_HOME:-$HOME/.local/share}/Programs/Crucible` on Linux. If an earlier attempt at these instructions stopped partway, continue with step 3. Otherwise, if either exists, Crucible is installed: report it, offer `crucible update`, and stop here unless the owner wants a [second, separate installation](INSTALL.md#run-setup).

## 2. Check what Crucible needs

| Needed | Check | If it is missing |
| --- | --- | --- |
| Node.js 24.12 or newer | `node --version` | Install [Node.js](https://nodejs.org/en/download) 24. |
| Git, on Linux 2.44 or newer | `git --version` | Windows: [Git for Windows](https://git-scm.com/download/win). Ubuntu 24.04 ships 2.43: `sudo add-apt-repository ppa:git-core/ppa && sudo apt update && sudo apt install git`. |
| Docker with Compose, running | `docker info` and `docker compose version` | Windows: [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/). Linux: [Docker Engine](https://docs.docker.com/engine/install/), and `sudo usermod -aG docker "$USER"` if access is denied. That group gives root-equivalent access to the computer, so say so when you ask. |
| Long paths, on Windows only | `(Get-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem).LongPathsEnabled` is `1` | The owner runs in an administrator PowerShell: `Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem LongPathsEnabled 1 -Type DWord`. |
| Claude Code, Codex or Copilot CLI, signed in | `claude auth status`, `codex login status`. For Copilot, ask the owner. | The owner signs in with `claude auth login`, `codex login`, or `/login` in `copilot`. |

If a program that was just installed is not found, your session still has the old `PATH`: ask the owner to restart you and give you the same prompt again. After a change to a Docker group, they must sign out of the computer and in again first.

If the owner cannot use Docker, stop here. They can run setup in their own terminal and choose an existing Temporal server, as the [installation guide](INSTALL.md) describes.

## 3. Preview the installation

The setup command is the same in PowerShell and in a Linux shell. It downloads and builds the release, so allow it ten minutes.

```sh
npx --yes "github:VAR00000/crucible#v1.7.3" setup
```

You have no interactive terminal, so always add options to it. First add `--yes --dry-run`, which changes nothing. It prints the questions (Q1 to Q16) with their defaults, and what setup would do.

If setup stops with a `FAIL` row or an error, in this step or later, apply the fix that it prints, under the rules above, and run the same command again. If it says that an installation, linked command or port already exists, ask the owner. Never stop another program to free a port; a [second, separate installation](INSTALL.md#run-setup) uses other ports.

If the preview says `Would offer to install Herdr Core <version>`, install that version once the owner agrees. Herdr Core runs the agents' terminals, and it installs for the current user only.

Windows, in PowerShell:

```powershell
$env:HC_VERSION = '<version>'
irm https://releases.herdr.dev/core/install.ps1 | iex
```

Linux:

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION=<version> sh
```

## 4. Ask the owner

Ask these four questions in one message, each with your recommendation, and wait for the answers. Q6, and `all` for Q16, need an explicit yes. List the other defaults from the preview below them in plain words, so that the owner can change any.

| ID | Question | Recommend |
| --- | --- | --- |
| Q4 | Which signed-in agent tool should do the work: `claude`, `codex` or `copilot`? | The tool you run in. |
| Q6 | May Crucible's agents run commands without asking for approval each time? They then have full access to this computer. | `true`. Claude and Copilot work only with `true`. If the owner says no, `false` works with Codex as the tool; otherwise stop. |
| Q15 | Should the dashboard start automatically? | `true` |
| Q16 | Should the owner's agent chat, their superagent, act as the owner in every project (`all`: it can then cancel, pause, resume and re-plan work), or should each project's setup ask (`ask`)? | `ask` |

Write the answers to a new YAML file in the temporary folder, for example:

```yaml
Q4: claude
Q6: true
Q15: true
Q16: ask
```

Add a line for every default that the owner changed. The [question list](install-questions.yaml) shows the accepted form of each answer.

## 5. Install

Run the setup command with `--answers <file> --dry-run`. Tell the owner which tool and models it names for the work (Q4) and for each role (Q5).

Then run it with `--answers <file>` alone. It can take ten minutes. If it stops partway, the next run continues from there.

Setup ends with the folders, the full path of the `crucible` command, the dashboard address and **Setup decisions**. Keep the program folder and the command path for the next step.

## 6. Verify and hand over

Run `"<command path>" doctor --install "<program folder>"`, in PowerShell with `& ` in front. Every required row must say `PASS`. If not, apply the printed fix and run it again.

Then tell the owner:

1. What was installed and where, which defaults were used, and any warning from `doctor`.
2. To open the dashboard, run `crucible dashboard` in their own terminal. If that command is not found, give them the full path.
3. To begin, open a **new** chat of the chosen agent tool in the folder of a project and write: "Set up this project in Crucible." The new chat has the Crucible skill; this one does not.
