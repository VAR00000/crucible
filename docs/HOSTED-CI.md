# Make delivery wait for GitHub Actions or Azure Pipelines

[Back to docs](README.md)

If your project has a pipeline on GitHub Actions or Azure Pipelines, Crucible can wait for it. It pushes each finished change to a temporary branch, waits for the run and delivers only when the run passes. You need this when the pipeline tests something your computer can't, such as another operating system.

## Before you start

- The project has at least one [local check](CHECKS.md).
- Its Git remote, here `origin`, points to one repository on GitHub or in Azure Repos, and `git push` works without asking for a password. On Linux, Crucible's background service can't use your SSH agent: use an HTTPS address with a saved sign-in (`gh auth setup-git` for GitHub; for Azure Repos turn on a Git credential helper, push once and give the token of step 2 as the password), or a key without a passphrase.
- For Azure Pipelines and for private repositories on GitHub, Crucible needs a token of its own: see [step 2](#2-give-crucible-a-token). Being signed in with `gh` or `az` is not enough.
- For Azure Pipelines, the organization needs a free agent: a Microsoft-hosted parallel job or an agent of your own.
- Runs count against your pipeline minutes: one for each finished change, and another after each repair.

## 1. Let the workflow run on Crucible's branches

Add the branch prefix to the pipeline's triggers, then commit and push the file.

**GitHub Actions**, for example in `.github/workflows/build.yml`:

```yaml
on:
  push:
    branches: [main, "crucible/ci/**"]
```

**Azure Pipelines**, for example in `azure-pipelines.yml`:

```yaml
trigger:
  branches:
    include: [main, crucible/ci/*]
```

A `trigger` with `paths` can skip a change, and Crucible would then wait for a run that never comes. In Azure DevOps, open the pipeline's **Triggers** and check that they are not overridden there.

Check that no step in this pipeline deploys or publishes from these branches.

## 2. Give Crucible a token

A public repository on GitHub needs none.

**GitHub:** make a [fine-grained token](https://github.com/settings/personal-access-tokens/new). Choose every repository that Crucible works on, and these permissions:

- **Actions:** read-only, to read the result of the run.
- **Contents** and **Issues:** read and write. GitHub CLI uses this token too, in place of your own sign-in, as soon as it is set. Crucible needs these to push the temporary branch and to update your issues.
- **Administration:** read-only, only if your repository has its own runners and you want to read that none of them is online. It works without this too.
- **Workflows:** read and write, only if tickets may change files in `.github/workflows`.

**Azure DevOps:** open **User settings** > **Personal access tokens** in your organization and make a token for that organization with these scopes:

- **Build:** read, to read the result of the run.
- **Agent Pools:** read, so that a waiting build can say that none of your build machines is online. It works without this too.
- **Code** and **Work items:** read and write. The Azure CLI uses this token too, in place of `az login`, as soon as it is set.
- **Project and Team:** read, so that `crucible doctor` can check the sign-in.

To let `crucible init --azure-devops` create repositories with it, choose **Read, write, & manage** for Code.

Never put the token in `crucible.json`.

Crucible's agents and checks run in the background and don't see what you set in an open terminal. So save the token in your account and restart the computer once:

1. Save the token.
   - **Windows:** open **Edit environment variables for your account** from the Start menu and add a user variable with the token: `GH_TOKEN` for GitHub, `AZURE_DEVOPS_EXT_PAT` for Azure DevOps.
   - **Linux:** add the line `export GH_TOKEN=<your token>` (GitHub) or `export AZURE_DEVOPS_EXT_PAT=<your token>` (Azure DevOps) to `~/.profile`, or to `~/.bash_profile` if you have that file. `~/.bashrc` does not work. Then run `chmod 600` on the file, so that only you can read it.
2. Run `crucible pause`. Running goals pause.
3. Restart the computer and sign in.
4. Run `crucible resume`. The goals go on.

## 3. Add the check

Add this to `checks` in `crucible.json`, next to your local checks. On GitHub, `workflow` is the file's name.

```json
{
  "kind": "ci",
  "name": "GitHub build",
  "provider": "github-actions",
  "remote": "origin",
  "branchPrefix": "crucible/ci",
  "workflow": "build.yml",
  "timeoutMs": 1800000
}
```

For Azure Pipelines, use the pipeline's YAML file with its folder, or the pipeline's ID (the number after `definitionId=` in its address):

```json
{
  "kind": "ci",
  "name": "Azure build",
  "provider": "azure-pipelines",
  "remote": "origin",
  "branchPrefix": "crucible/ci",
  "workflow": "azure-pipelines.yml",
  "timeoutMs": 1800000
}
```

`timeoutMs` is how long to wait for the result, here 30 minutes. The default is one hour. Set it well above the pipeline's normal time, because Crucible stops waiting for a run that takes longer and asks you. Commit the file and run `crucible setup sync`. If your superagent may start work here, approve the changed checks again:

```sh
crucible superagent permissions superagent --grant start --project shop
```

## 4. Try the trigger

This makes the same kind of push that Crucible will make:

```sh
git push origin HEAD:refs/heads/crucible/ci/try-1
```

A run should start, on GitHub under **Actions** and in Azure DevOps under **Pipelines**. If none starts, look at the branch pattern in step 1. Remove the branch afterwards:

```sh
git push origin --delete crucible/ci/try-1
```

If deleting is refused, builds still count, but every one leaves its branch behind. Give the account the right to delete these branches: on GitHub a ruleset or branch protection can refuse it, in Azure Repos the permission is **Force push (rewrite history, delete branches)**.

## 5. Check it on a real ticket

Ask for one small change. After the local checks, its page on the dashboard shows **Waiting for CI** with a link to the run. When the run passes, the review starts. After delivery the temporary branch is gone.

When the run fails, the Developer gets the failed jobs and the end of their logs, and repairs the change.

## When it waits or fails

| What you see | What to do |
| --- | --- |
| **Pushed at …, no build has started yet** | A build normally starts within a minute. If none comes, check the trigger's branch pattern and that `workflow` is the exact file name. At the time limit the ticket asks for a Re-check. |
| The build is switched off or paused | The ticket asks as soon as GitHub or Azure DevOps says so. Switch the workflow or pipeline on with the link, then choose **Re-check**. |
| **GitHub refuses the push** or **Azure DevOps refuses the push** | It stands under **Needs you** with the service's own answer: the Git sign-in is missing, the account may not write there, or a branch rule or policy protects the prefix. Put that right. Crucible tries again by itself until the time limit. |
| **Can't push to GitHub since …, trying again** | The service can't be reached. There is nothing to do. |
| It can't read the result | The token is missing, has expired or may not read Actions (GitHub) or builds (Azure DevOps), or the computer was not restarted after you saved it. |
| The run was still queued when the time was up | Ask your superagent to re-check the ticket when runners are free. Raise `timeoutMs` if it happens often. |
| The run took longer than allowed | Ask your superagent to re-check the ticket, or raise `timeoutMs`, commit it, then cancel and start the request again. Crucible doesn't send this to the Developer. |
| No hosted parallelism has been purchased or granted | The Azure DevOps organization has no Microsoft-hosted agent. [Ask for the free grant](https://aka.ms/azpipelines-parallelism-request) or register an agent of your own. Crucible doesn't send this to the Developer. |
| **Queued on GitHub** or **Queued on Azure Pipelines** for long | No build machine has taken the run. Open it. The pipeline may need a one-time permission for its agent pool, or no agent is online. |
| **No build machine of the pool … is online** (Azure DevOps), **No build machine with the labels … is online** (GitHub) | After five minutes it stands under **Needs you**. Switch such a machine on. The build then starts by itself and the line goes away. Crucible sees this only when the token may also read agent pools, or on GitHub the repository's runners (Administration). In a repository of a GitHub organization it never says so, because the organization can have more runners. Otherwise the line above stays. |
| **No build machine took it, so Azure DevOps gave up**, or **GitHub gave up** | After a while the service ends a build that no machine took, GitHub after 24 hours. Start a machine that the line names, then run the build again there. |
| Branches stay behind | `crucible doctor --offline` names them and the right that is missing. |

To stop using it, remove the entry from `checks`, commit and run `crucible setup sync`. More: [hosted CI reference](REFERENCE.md#hosted-ci-checks).
