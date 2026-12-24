# Make delivery wait for GitHub Actions

[Back to docs](README.md)

If your project has a GitHub Actions pipeline, Crucible can wait for it. It pushes each finished change to a temporary branch, waits for the run and delivers only when the run passes. You need this when the pipeline tests something your computer can't, such as another operating system.

## Before you start

- The project has at least one [local check](CHECKS.md).
- Its Git remote, here `origin`, points to one GitHub repository, and `git push` works without asking for a password. On Linux, Crucible's background service can't use your SSH agent: use an HTTPS address with a saved sign-in (`gh auth setup-git`), or a key without a passphrase.
- For a private repository, Crucible needs a token of its own: see [step 2](#2-give-crucible-a-token-private-repositories-only). Being signed in with `gh` is not enough.
- Runs count against your GitHub Actions minutes: one for each finished change, and another after each repair.

## 1. Let the workflow run on Crucible's branches

In your workflow, for example `.github/workflows/build.yml`, add the branch prefix to `push`. Commit and push it to GitHub.

```yaml
on:
  push:
    branches: [main, "crucible/ci/**"]
```

Check that no step in this workflow deploys or publishes from these branches.

## 2. Give Crucible a token (private repositories only)

On GitHub, make a [fine-grained token](https://github.com/settings/personal-access-tokens/new). Choose every repository that Crucible works on, and these permissions:

- **Actions:** read-only, to read the result of the run.
- **Contents** and **Issues:** read and write. GitHub CLI uses this token too, in place of your own sign-in, as soon as it is set. Crucible needs these to push the temporary branch and to update your issues.
- **Workflows:** read and write, only if tickets may change files in `.github/workflows`.

Never put the token in `crucible.json`.

Crucible's agents and checks run in the background and don't see what you set in an open terminal. So save the token in your account and restart the computer once:

1. Save the token.
   - **Windows:** open **Edit environment variables for your account** from the Start menu and add a user variable `GH_TOKEN` with the token.
   - **Linux:** add the line `export GH_TOKEN=<your token>` to `~/.profile`, or to `~/.bash_profile` if you have that file. `~/.bashrc` does not work. Then run `chmod 600` on the file, so that only you can read it.
2. Run `crucible pause`. Running goals pause.
3. Restart the computer and sign in.
4. Run `crucible resume`. The goals go on.

## 3. Add the check

Add this to `checks` in `crucible.json`, next to your local checks. `workflow` is the file's name.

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

`timeoutMs` is how long to wait for the result, here 30 minutes. The default is one hour. Set it well above the pipeline's normal time, because a run that takes longer counts as failed and goes to the Developer for repair. Commit the file and run `crucible setup sync`. If your superagent may start work here, approve the changed checks again:

```sh
crucible superagent permissions superagent --grant start --project shop
```

## 4. Try the trigger

This makes the same kind of push that Crucible will make:

```sh
git push origin HEAD:refs/heads/crucible/ci/try-1
```

A run of your workflow should start on GitHub under **Actions**. If none starts, look at the branch pattern in step 1. Remove the branch afterwards:

```sh
git push origin --delete crucible/ci/try-1
```

## 5. Check it on a real ticket

Ask for one small change. After the local checks, its page on the dashboard shows **Waiting for CI** with a link to the run. When the run passes, the review starts. After delivery the temporary branch is gone from GitHub.

When the run fails, the Developer gets the failed jobs and the end of their logs, and repairs the change.

## When it waits or fails

| What you see | What to do |
| --- | --- |
| No run appears | Check the workflow's `push` pattern and that `workflow` is the exact file name. |
| The push is refused | The Git sign-in that Crucible uses may not create branches, or a rule on GitHub protects the prefix. |
| It can't read the result | The token is missing, has expired or may not read Actions, or the computer was not restarted after you saved it. |
| The run was still queued when the time was up | Ask your superagent to re-check the ticket when runners are free. Raise `timeoutMs` if it happens often. |
| Branches stay behind on GitHub | `crucible doctor --offline` names them. |

To stop using it, remove the entry from `checks`, commit and run `crucible setup sync`. More: [remote CI reference](REFERENCE.md#remote-ci-checks).
