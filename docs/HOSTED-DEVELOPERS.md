# Let Developers work in the cloud

[Back to docs](README.md)

Normally every agent runs on your computer. You can let the Developer's work run in Claude cloud, Codex cloud or with Copilot's cloud agent instead, so that your computer has less to do. Planning, your checks, the review and the delivery stay on your computer.

Your code goes to that provider, and the sessions run and are billed under your account there. It is off until you turn it on for a project.

## Before you start

- **A private repository on GitHub** through which the work is exchanged. Usually that is your `origin`, with one push address. If your code is in Azure Repos, [use an exchange repository](#if-your-code-is-in-azure-repos). Crucible pushes to it with your saved Git sign-in and refuses public repositories and internal ones of an organization.
- **GitHub CLI**, signed in with `gh auth login`. Crucible asks GitHub whether the repository is private. Your tickets can be GitHub issues, Azure DevOps work items or only on your computer.
- **A connected superagent chat.** It starts the cloud sessions, so it must be open while work is running. [Connect a chat](SUPERAGENT.md#set-it-up-and-keep-it-healthy)
- **An account with the provider**, set up for this repository:

| `runner` | What must work first |
| --- | --- |
| `claude` (default) | Claude cloud sessions can open the repository, and your superagent chat has the tools to start one. |
| `codex` | A Codex cloud environment for the repository. Note its ID. The `codex` command is signed in. |
| `copilot` | A paid Copilot plan whose cloud agent is not turned off for the repository. GitHub CLI 2.80 or newer, signed in with `gh auth login`. If you set `GH_TOKEN` for [hosted CI](HOSTED-CI.md), GitHub CLI uses that instead, so try `gh agent-task list` first. |

Start one small session by hand with the provider first. If that fails, Crucible can't start one either.

## 1. Turn it on

Add this to `crucible.json`:

```json
"remoteWriters": { "enabled": true, "runner": "claude", "maxConcurrent": 2 }
```

For Codex, use `"runner": "codex"` and add `"codexEnvironment": "<environment id>"`. `maxConcurrent` is how many may run at the same time. The default is 4. A ticket that waits for its hosted Developer takes no ticket place on your computer.

If some files must never be changed from the cloud, name them:

```json
"remoteWriterProtectedPaths": ["deploy/", "src/payments/"]
```

Commit the file and run `crucible setup sync`. If your superagent may start work here, approve the changed settings:

```sh
crucible superagent permissions superagent --grant start --project shop
```

### If your code is in Azure Repos

Claude cloud, Codex cloud and Copilot can open only repositories on GitHub. Crucible can use a private GitHub repository next to your own, only to hand work over and take it back:

1. Create a private repository on GitHub with at least one commit, for example with a README. Set up your provider account for this repository.
2. Name it in `remoteWriters`:

   ```json
   "remoteWriters": { "enabled": true, "runner": "claude", "repository": "acme/shop-exchange" }
   ```

For each ticket, Crucible pushes a temporary branch there, takes the result back and deletes the branch. That branch holds your code with its history, so check that your company allows a copy on GitHub. Your work items, pipelines and delivery stay in Azure DevOps.

## 2. Check that it is ready

```sh
crucible setup status
```

**Hosted Developers [done]** means that it is on, a chat is connected and the repository is private. Otherwise the line says what is missing. It can't test your account with the provider.

## 3. Try it on one small ticket

1. Ask your superagent for a small change.
2. While the Developer works, a new session or task appears in your list at the provider. That is the proof that the work runs in the cloud. You don't need to answer it. The Developer's step on the ticket's page names the cloud and links the session when its address is known.
3. When it is done, Crucible brings the change to your computer, runs your checks and reviews it like any other.
4. If no session appeared, open the ticket on the dashboard and look at the Developer's step. **Local fallback** gives the reason why the work ran on your computer.

## When it runs on your computer instead

Crucible does this when it can't ask for a cloud session at all. The work goes on.

| Reason | What to do |
| --- | --- |
| No chat was ever connected | [Connect one](SUPERAGENT.md#set-it-up-and-keep-it-healthy), then look at `crucible setup status`. |
| All places are taken | Nothing, or raise `maxConcurrent`. The ticket shows no note in this case. |
| Crucible can't confirm that the repository is private | Run `gh auth status`. For a project in Azure Repos, set `repository`. |

## When a cloud attempt fails

Once Crucible has asked for a session, it does not switch to your computer by itself. The attempt fails and the ticket says why.

| Reason | What to do |
| --- | --- |
| The provider refused to start a session | Start one by hand at the provider to see its message. |
| Your superagent chat was closed, so nobody started the session | Keep the chat open while work runs. Without an answer, the attempt ends after the Developer's time limit, three hours unless you changed it. |
| The result was refused | It changed a protected file or one outside its ticket. |

To stop using it, set `enabled` to `false`, commit and run `crucible setup sync`. More: [all settings](SETTINGS.md#configuration).
