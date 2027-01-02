# Settings

Read this when the owner wants Crucible to behave differently: slower or faster, stricter, cheaper, other models, more or less at once. Find the setting and say in plain words what would change.

## Change a setting

1. Say what changes and what it costs, and get the owner's yes first, also when you hold owner authority.
2. Use a command where the table names one. Otherwise edit the file: `crucible.json` in the project, or the global `config.json` (the `global` path `crucible config <project.json>` prints; create it with `"version": 1`).
3. After an edit of `crucible.json`, run `crucible setup sync`. It checks the file, updates the record that new requests use, and warns about a name Crucible does not know, also inside a check, `intake`, `holds` and `tracker`. The other settings refuse a misspelled key. Then commit it as [project setup](../../crucible-setup/SKILL.md#walkthrough) describes.
4. A start grant covers the project as it was approved. Any project setting except `costBudgets` and `setup`, and the global `default`, `roles` and `permissions`, makes it stale: re-approve it as [start a request](commands.md#start-a-request) says.

Requests already started keep the project settings they were approved with. Three count at once: spending limits, `cleanup`, and the `parallelism` caps on agents and checks, so lowering those helps a slow computer right away (`maxParallelTickets` only limits new requests). The global `triage` and `holds` also reach tickets of a running request that start later. A project setting wins over the same global one. `crucible config <project.json>` prints the models and permissions in force with where each comes from, and the budgets and Codebase Memory limits; the other settings are in the file, or at the default below. `docs/REFERENCE.md`, in the folder that holds the `skills` directory setup status names, has the full detail.

## Project settings: `crucible.json`

| Setting | Default | What it does and when to change it |
| --- | --- | --- |
| `id` | the folder's name | The project's ID. Do not change it. |
| `repo` | `.` | The repository, relative to this file. After moving the folder, run `crucible setup sync` there. |
| `target` | the branch at registration | The local branch that receives deliveries. [Move a project](../../crucible-operate/SKILL.md). |
| `deliveryBranches` | none | Branch prefixes such as `["feature/*"]` that a request may deliver to instead of `target`. |
| `reviewers` | none | Who Crucible asks for a review once a pull request of a delivery is open and no draft: GitHub logins or `owner/team`, or Azure DevOps addresses and groups, at most 10. Set it with `crucible setup reviewers`. |
| `checks` | none until approved | What must pass before delivery: [one check](#one-check). Add one with `crucible setup checks add`. |
| `bootstrap` | absent | `true` when the project was registered without checks. The first ticket sets them up and removes it; `crucible setup checks add` removes it too. |
| `coverage` | off | Coverage as a check: `executable`, `args`, `report`, minimums `minLines` and `minBranches`, a `baseline` file that must not drop, `timeoutMs`. Set it with `crucible setup coverage`. |
| `mutation` | off | Mutation testing of the changed files: `executable`, `args`, `maxSurvivors` (0), `timeoutMs`. |
| `appEvidence` | off | Runs the app and shows the result to the Verifier: `executable`, `args`, `when` (`matching`), `paths`, `maxImages` (6), `timeoutMs`, `environment`. [Quality setup](quality-setup.md#running-app-check). |
| `environments` | none | How agents reach real systems: `name`, `purpose`, `level`, `signIn`, `tools`, `probe`. [Environments](environments.md). |
| `costBudgets` | no limit | Spending limits in tokens or dollars: `goal`, `projectDay`, and `roleShares` per role. Set them with `crucible setup budget`. [Budgets](budgets.md). |
| `backend` | the global file | `default` and `roles` (`orchestrator`, `developer`, `verifier`, `triage`), each with `cli`, `model` and `reasoning`. Change it for other models or effort. |
| `review` | 1 reviewer | `firstPassVerifiers` (1 to 3) puts more reviewers on every candidate, repaired ones too: finds more, costs more. `allowPartialVerifiers` (`false`): `true` goes on when an extra one fails. |
| `maxRepairRounds` | 5 | Rejections a ticket may take before it comes to the owner. A repair that makes no progress stops the repairs earlier. Lower it to be asked sooner, raise it to let it try longer. |
| `triage` | 2 | `narrowingRounds`: reviews in a row with new defects before Crucible proposes to deliver less now. |
| `holds` | 168 | `ownerTimeoutHours`: how long a question waits for the owner before the ticket ends Blocked. |
| `intake` | `suggest` | `workflow`: `suggest` offers a planning route, `auto` picks one, `skip` goes straight to a ticket. Set it with `crucible setup intake`. |
| `planning` | `true` | `requireCaseBlock`: every ticket needs a closed list of cases. `false` makes it optional; a damaged list still holds its ticket. |
| `architecture` | `.factory/architecture.md`, 500 | `rules` names the file with house rules for designs; `words` is the length `crucible architecture check` allows `ARCHITECTURE.md`. |
| `tracker` | from `origin` | `type` is `github`, `azure-devops` or `none`. GitHub: `repo`. Azure DevOps: `organization`, `project`, `workItemType`, `areaPath`, `closedState`, and `scope` for the queue. Commands: `crucible setup tracker scope` and `crucible setup tracker none`. |
| `permissions` | unattended | `yolo` (`true`) runs agents without approval prompts, `network` lists the hosts a sandboxed Codex worker may reach, `approvalWaitMinutes` (30) is how long an approval waits. |
| `remoteWriters` | off | Hosted Developers: `enabled`, `runner` (`claude`, `codex`, `copilot`), `maxConcurrent` (4), `codexEnvironment`, `repository`. `repository` names a private GitHub repository to exchange the work through; a project in Azure Repos needs it, because the hosts open only GitHub repositories. The code is copied there, so ask first. [Cloud execution](../../crucible-cloud/SKILL.md). |
| `remoteWriterProtectedPaths` | none | Files and folders that hosted Developers may not change. |
| `parallelism` | `"auto"` | Fits the machine, for each project by itself: tickets up to half the processors, up to 3 agents per ticket by RAM, and nothing new after a minute above 85% CPU or below 2 GB of free RAM. Running work is never stopped (`docs/SETTINGS.md`, How much runs at once). For fixed caps, an object with `maxParallelTickets`, `maxAgentsPerTicket` and `maxLocalJobs`; lower them when the computer gets slow. |
| `concurrency` | no limit | How many tickets of this repository run at once, for a model account with little capacity. One ticket can still use several agents. Interactive planning needs at least 2. |
| `timeouts` | none; checks 1 hour | Milliseconds for `developer`, `verifier` (0 is no deadline) and `check` (3600000). Raise `check` for a slow suite. |
| `checkBudget` | 120 and 600 | `fastSeconds` and `fullSeconds`: a warning when the checks take longer. It never blocks. |
| `cleanChecks` | `true` | Checks run in a clean checkout. `false` runs them in the Developer's folder, for a project that cannot install itself. |
| `cleanup` | 3 | `retainDays`: how long the worktree of a Blocked or Cancelled ticket stays. |
| `stall` | 20, 30 and 45 | Minutes without progress before a stall warning: `ciMinutes`, `resourceMinutes`, `activityMinutes`. Raise one that warns too early. |
| `codebaseMemory` | on | Codebase Memory indexes symbols and calls for agents. `false` turns it off. |
| `setup` | written by Crucible | `declined` remembers the setup steps and recommended features the owner said no to. Use `crucible setup decline`. A person's own no to registering, owner authority or the chat stays on their computer instead. |

## One check

An ordinary entry of `checks` is a command with a `name`, an `executable` and its `args` as a list. [Which checks to have](quality-setup.md).

| Key | What it does |
| --- | --- |
| `kind` | `test` (default) runs the command. `property` runs it too and shows it as a property test, with its own result ([when](quality-setup.md#property-tests)). `affected` picks commands by changed files. `lean` protects selected Lean 4 theorems and compares production behaviour with their model. `ci` waits for a pipeline on GitHub Actions or Azure Pipelines. |
| `tier` | `fast` (default) or `full`. Both run on every candidate; `full` always runs again before delivery. |
| `exclusive` | `true` when it needs a shared port, database or device, so that runs take turns. |
| `timeoutMs` | This check's own limit instead of `timeouts.check`. |
| `environment` | The environment profile it runs against, after the local checks pass. |
| `runOnContribution` | `false` skips it for helper work inside a ticket; the ticket itself still runs it. |
| `runOnIntegration` | `true` always runs it again before delivery, also when its result could be reused. |
| `verificationClass` | `short` gives a quick command its own slot, so it does not queue behind long ones. |
| `crossBaseInputs` | `{"exclude": ["<path>"]}` names files it does not depend on, so its result can be reused after the target moved. |

A `lean` entry takes exactly `name`, `kind`, `proof` (relative .lean path), `theorems` (unique names), `conformance` (relative .mjs path) and `sha256`. The digest covers the UTF-8 JSON array of proof, comparison and lean-toolchain texts in order, with CRLF normalized to LF. It always runs at integration. The checker uses the first available project file in order of precedence, `crucible.json`, `herdr-factory.json`, then `.factory/project.json`.

An `affected` check has `components` (each with `paths`, `executable` and `args`), `sharedPaths` that select every component, and an optional `default` for files that no component covers. A `ci` check has `provider` (`github-actions` or `azure-pipelines`), `workflow` (the workflow's file name, or for Azure the path of the YAML file or the pipeline ID), `branchPrefix`, a Git `remote`, `timeoutMs`, and `export` when the pipeline runs on a public copy. It needs a local check beside it.

## Global settings: `config.json`

These apply to every project of this installation. An unknown name is refused.

| Setting | Default | What it does and when to change it |
| --- | --- | --- |
| `version` | required | Always `1`. |
| `default` | Copilot's presets | The CLI, model and effort of every role without its own. |
| `roles` | none | The same per role: `orchestrator`, `developer`, `verifier`, `triage`. |
| `permissions` | unattended | As in the project. |
| `costBudgets` | no limit | As in the project, plus `machineDay` for all projects together and `prices` for a model that Crucible has no price for. |
| `triage` | 2 | As in the project. |
| `holds` | 168 | As in the project. |
| `dashboard` | this computer only | `origins` lists outside addresses for the dashboard, such as its Tailscale one. `tailscaleUsers` lists the logins that count as the owner. |
| `codebaseMemoryLimits` | works for most | Codebase Memory limits: `stallSeconds` (60), `perGraphSeconds` (1), `ceilingMinutes` (30), `attempts` (3), `hookRefreshSeconds` (60), and `minTrackedFiles` (100), below which indexing is skipped. |
| `usageReport` | works for most | The dashboard's Usage report: `historyDays` (0, all recorded usage; it hides older days and deletes nothing), `comparisonDays` (60) and `minimumSamples` (8) for the earlier deliveries a ticket is compared with (`minimumSamples` also for the tickets of each Crucible version under Efficiency, **Versions**), `outlierMultiple` (2, times the median) and `verificationShare` (0.55) above which a ticket is flagged. |
| `projectDefaults` | from installation | What a newly registered project starts with: `parallelism`, `review`, `codebaseMemory`, `tracker`. |
| `superagentChatCommand` | Claude Code itself | `executable` and `args` of another program that delivers messages to a Claude Code chat. |
| `selfTarget` | none | Only for developing Crucible itself. Leave it alone. |
