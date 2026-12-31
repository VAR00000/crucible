# Set up your project's checks

[Back to docs](README.md)

Checks are the commands that must pass before Crucible delivers anything: your tests, a linter, coverage, property tests. Crucible runs only the checks you configure. This guide adds them and shows that each one can stop a bad change. The examples use npm; any command works.

**In chat**, ask your superagent: "Look at the shop project, tell me which checks it has and which you would add, and set up the ones I approve." The rest of this page is the same by hand, from your own terminal in the project's folder.

## 1. See what you have

```sh
crucible setup status
```

The **Checks** part lists every configured check, and suggests lint, coverage and property tests for your stack. A line that starts with **Candidate** is only a command that Crucible found, such as npm's `test` script. It is not a check until you add it.

## 2. Add tests and lint

First run each command yourself. It must pass on the project as it is now.

```sh
crucible setup checks add tests -- npm test
crucible setup checks add lint -- npm run lint
```

Leave out the one you already have. During a delivery, a check runs on a clean checkout, without your installed packages. If your project needs an install step, let the command do it, for example with a script that runs `npm ci` and then the tests, or make the install the first check in `crucible.json`.

If a tool is not in the project yet, don't add its check now. Ask your superagent for it: "Add Biome to shop and make it a check." The ticket installs the tool and declares the check together.

## 3. Add coverage

Your coverage command must write a report: LCOV, Cobertura XML or a Go cover profile. Keep the report out of Git, for example with `coverage/` in `.gitignore`.

```sh
crucible setup coverage --report coverage/lcov.info --baseline coverage-baseline.json -- npm run coverage
```

The baseline is the level a change may not fall below. Commit a file `coverage-baseline.json` with the totals that your coverage tool prints now:

```json
{ "lines": 81.2, "branches": 70.4 }
```

Leave out `branches` if your report has none, as with Go. A change that lowers a total by more than 0.5 points fails. For a fixed minimum as well, add `--min-lines 80` or `--min-branches 70`.

### Property tests (optional)

A property test tries one of your rules on hundreds of random inputs. Ask for it: "Back REFUND-001 with a property test." The ticket writes the test and adds the check. If the project already has such a test, add it yourself:

```sh
crucible setup checks add "REFUND-001 property test" --property -- node --test properties/refund.js
```

`--property` marks it as a property test, so you see its result apart from the ordinary tests. A name that starts with an invariant's ID links the two. [How to write one, and what its result means](PROPERTY-TESTS.md)

## 4. Commit, then run them once

The commands above save to `crucible.json`. Commit that file on your target branch, then run every check once:

```sh
crucible setup status --verify-checks
```

**Checks [done]** means that all of them passed. Otherwise the line names the check that failed. Repair the cause and run the command again: it repeats only new checks and those that failed.

This runs in your own folder, with everything you have installed. A delivery starts from a clean checkout. To see that a check works there too, copy the project without your installed packages and run the check's command in the copy:

```sh
git clone . ../shop-check
cd ../shop-check
npm test
```

If that fails because something is missing, let the check's command install it. Delete the copy afterwards. A [hosted CI](HOSTED-CI.md) check or one against a [real environment](ENVIRONMENTS.md) runs only on a ticket.

If your superagent may start work for this project, its `start` grant is now out of date, because it covers the checks you approved before. `crucible superagent list` shows that. Approve the new checks:

```sh
crucible superagent permissions superagent --grant start --project shop
```

## 5. See that a check can fail

A check that never fails protects nothing. Break something on purpose without committing it, such as a wrong value that a test compares. Run the check's own command and see that it ends with an error. Undo the change.

On the next ticket, open its page on the dashboard. Each check is listed there with its result, and coverage, mutation testing and property tests say **not set up for this project** when you have none.

## Beyond the basics

| You want | How |
| --- | --- |
| Slow or end-to-end tests | Edit `crucible.json` and give the check `"tier": "full"`, so it also runs again just before delivery. Add `"exclusive": true` when it needs a port, database or device that only one run can use. Then commit, run `crucible setup sync` and approve the checks again as in [step 4](#4-commit-then-run-them-once). |
| Proof that the tests notice mistakes | Mutation testing plants small bugs in the lines a ticket changed and sends the ticket back when no test notices one. It is slow, so use it for core logic such as money, data and permissions. Ask your superagent for a ticket that sets it up, then approve the setting. Ready scripts were tried for JavaScript, TypeScript, C#, Python and Rust; other languages need their own tool. [How it works](REFERENCE.md#project-checks) |
| Mathematical proof of critical rules | [Protect it with a Lean 4 proof](LEAN.md) |
| Screenshots of the running app | Ask your superagent to set up the running-app check. [What it does and its limits](REFERENCE.md#running-app-check) |
| Your pipeline on GitHub Actions or Azure Pipelines | [Wait for hosted CI](HOSTED-CI.md) |
| A test against staging or a test system | [Connect a real environment](ENVIRONMENTS.md) |
| To know whether something should be a check at all | [Invariant or check?](RULES-AND-CHECKS.md) |

## When a check gives trouble

| What you see | What to do |
| --- | --- |
| It passes for you and fails in Crucible | It uses something that is not in Git, such as installed packages, a build result or a local settings file. Add the step that makes it. |
| It is reported as missing or never run | Commit `crucible.json` on the target branch, then run `crucible setup status --verify-checks`. |
| It passes at one time and fails at another | Make it `exclusive` if it shares a port or database. Otherwise ask for a ticket that repairs the test. |
| It runs out of time | Checks may take one hour. Set `timeoutMs` on the check to change that, then commit and approve the checks again. |
| Coverage fails with a missing or old report | The command must write the report on every run, to the path you named. |

Every field is in the [check reference](REFERENCE.md#project-checks).
