# Engineering methods

[Back to README](../README.md#develop-crucible)

## Ownership and review

| Responsibility | Evidence |
| --- | --- |
| Developer | Own the accepted ticket and any repair. Commit the integrated candidate and retain focused author evidence. |
| Contributor | Implement a scoped part in a separate worktree. Hand the committed result and its evidence back to the owning Developer. |
| Verifier | Review the exact candidate against acceptance and project standards. Return concrete findings with source or evidence references. |
| Runtime | Execute required project checks, retain results and confirm the update to the local target. |

For changed behavior, the Developer uses the adapted `implement` and `tdd` methods. Choose a public interface, observe the expected failure before editing when possible, and implement the smallest passing slice. Retain the command, tested revision and observed output. The Verifier reads those records. A failing run on the pre-fix commit or with only the fix reverted can establish RED after the edit. Other deliberate breaks establish that a check can detect the fault. The RED-first order comes from the role instructions and generated `AGENTS.md`. The runtime gates on independent review and required check results. Existing behavior can be verified in place. [Implementation skill](../skills/worker/implement/SKILL.md) · [TDD skill](../skills/worker/tdd/SKILL.md)

The Verifier applies the adapted `code-review` method, assessing standards and scope in the same review. The project can configure several independent first passes. The runtime combines findings and returns required repairs to the Developer. For a team, the assembled candidate gets its own review and required evidence. See [skill routing](skills.md#developer-and-verifier-routing).

## Architecture and invariants

An invariant is a numbered project rule that must keep holding as the code changes. It can cover a public contract, a state transition or a guarantee shared by several modules. Record it under `## Invariants` in the root `ARCHITECTURE.md`. The architecture skill asks for a real caller, a breaking example and the check and tier that would catch it, or a reason to rely on review. ADRs in `docs/adr/` explain consequential decisions. The architecture method also reads house rules from `architecture.rules` or `.factory/architecture.md`, then the owner's global architecture rules when present. [Architecture skill](../skills/worker/architecture/SKILL.md) · [Architecture reader](../src/architecture.ts)

### From the record to the assignment

| Format | Example | How the reader uses it |
| --- | --- | --- |
| Numbered list item | `1. **Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Reads the index and rule text from the invariants section. |
| Bold numbered paragraph | `**1. Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Normalizes the same index and title. |

The parser accepts a level-two or level-three `Invariants` heading, including a numbered heading such as `## 2. Invariants`. It can also pick up later bold-titled entries in either form when they continue the section's numbering. Use one section when writing new rules. The assignment may warn about gaps or duplicates.

Both the Developer and Verifier get an `architecture` field built from the assignment worktree. It contains the paths to `ARCHITECTURE.md` and the ADR directory when present, and an `invariants` array of `{index, rule}` entries. Short rules are inlined in full. Longer entries keep their number and title, plus a pointer to the complete Markdown. Each numbered rule remains listed. Both roles are instructed to read the source. [Assignment prompt](../src/copilot.ts)

If intake and the owner agree a new or updated architecture, the Orchestrator attaches the complete documents to the brief or foundation outcome. The runtime seeds those files before the Developer starts and passes the seeded commit and paths as `agreedDocuments`. The Developer builds from that text. The Verifier compares the candidate with the seeded commit and flags unauthorized changes to rules, formulas or decisions. [Document seeding](../src/temporal/root-assignment.ts)

### What review and the runtime check

| Step | Responsibility |
| --- | --- |
| Intake | If the request conflicts with a recorded invariant, ask the owner whether to keep the rule and adjust the request, or change the rule. Only an explicit decision change goes in `changesDecision` as an invariant number. Acceptance calls for updating the relevant record. |
| Developer | Read the full architecture and relevant ADRs, preserve applicable invariants and their checks, and reconcile the records with any behavior change. For a new invariant check, show it fails on a deliberate break. |
| Verifier | Trace a real production caller for each supplied rule and try another route or repeat an operation against existing state. Report `held`, `violated` or `changed` with code evidence. Flag a broken decision or a weakened or bypassed check. Assess a new check's sensitivity from retained evidence. |
| Runtime | Reject a missing invariant report or any `violated` status even if the verdict says `pass: true`. A `changed` status needs the index in `changesDecision` and a changed path at `ARCHITECTURE.md` or under `docs/adr/` in the candidate diff. The runtime uses the seeded commit as the comparison base when present. The Verifier judges the meaning of the change. |

Built-in invariant enforcement uses the rules supplied in the Verifier's assignment. The runtime reads the reported statuses and checks any required record path in Git. Executable architecture checks come from the project's configured `checks`. A project can include architecture lints, invariant tests or tagged test selections in those commands. [Verdict handling](../src/invariant-verdict.ts) · [Runtime assessment](../src/temporal/activities.mjs) · [Worked invariant example](SKILL-WORKFLOW.md#follow-an-invariant-from-intake-to-repair)

## Project guidance and repair history

| Artifact | How it is used |
| --- | --- |
| `CONTEXT.md` and `GLOSSARY.md` | Agents read project memory before substantial work and use the glossary's domain terms in decisions, code and tests. The Developer keeps `CONTEXT.md` current in the candidate. The Verifier checks material memory changes against the code. |
| `AGENTS.md` | `crucible init` creates it if missing. It lists the project commands, tells agents to add or update tests for changed behavior and observe a failing test before the fix, and points to `checks` for the actual project configuration. |
| Findings ledger | The runtime keeps findings and rulings in Factory state by bound tracker URL, or by intake and outcome for local tickets. Repair prompts give the Developer and Verifier a bounded history. Triage reads the ledger. A second rejection in the same classified mechanism asks for a class-wide fix. A third can stop source repair for replanning. A Verifier can reopen a settled point by citing the acceptance line or invariant the ruling contradicts. |
| `.factory/lessons.md` | Controlled intake points to this file when present. Worker prompts include its first 40 lines. Repair guidance asks for at most two actionable one-line lessons when a pattern or ruling generalizes. The Verifier reviews lessons for accuracy and usefulness. The runtime rejects a changed lessons file over 40 lines. |

[Project memory guidance](../prompts/roles/project-memory.md) · [Init template](../src/init.ts) · [Findings ledger](../src/findings-ledger.ts) · [Lessons](../src/lessons.ts)

## Project quality

The captured `checks` are the project's delivery policy. Coverage, mutation testing and other measurements are ordinary configured commands. The runtime reports missing required evidence as unresolved. A matching passing receipt can be reused after the runtime verifies its inputs.

Mark slower integration commands `full` and focused commands `fast`. The runtime checks the candidate and makes sure the candidate that reaches the target still has valid evidence. See [project checks](REFERENCE.md#project-checks) and [local verification](REFERENCE.md#local-verification).

Export a Temporal history with `temporal workflow show --workflow-id <id> --output json` and save it outside the repository.
Run `node scripts/replay-history.mjs <history.json> [...]` to replay the files using the current worker workflows.
Each file reports its workflow type, event count and replay result. Any failure sets a nonzero exit code.

## Continuous integration

GitHub Actions runs on public pull requests and pushes to `main`, `canary` and `next`. On Windows with Node 24, it runs the public scan, both type checks, 16 full-suite shards, setup and upgrade checks. The full suite includes every fast test and uses the checksum-verified Temporal CLI 1.10.0. Manual dispatch also runs the fast suite with one to five repetitions. The aggregate `ci` check requires check, suite, install and upgrade to succeed. Failed tests and upgrades upload their logs.

The last six-shard run took about 18 minutes. The fast job took 1,111 seconds, the shards took 236 to 543 seconds, and upgrade took 700 seconds. The new targets are about five minutes overall, four minutes for the slowest shard and three minutes for upgrade. Confirm them from hosted job and run durations after the change.

`test/ci-test-durations.json` records per-file seconds from hosted CI. The publisher and goal-history tests were split after a 485-second shard, so their weights divide the observed totals until the next run measures the new files. The harness assigns files timed at 180 seconds or longer their own shard while slots are available. When a green run finishes, download its `suite-timings-*` artifacts into one directory and refresh the table. The script requires exactly one timing for each full-suite file.

```powershell
gh run download <run-id> --repo VAR00000/crucible --pattern 'suite-timings-*' --dir <report-directory>
node scripts/refresh-ci-test-durations.mjs <report-directory>
```

Configure the public `main` and `canary` rulesets to require the GitHub Actions check named `ci`. Keep the owner's approval required on `main`. Require passing public CI before promotion and local verification before activation.

The `upgrade` job installs the latest stable tag with temporary state and command links. The stable setup reuses its bootstrap dependency install, and both transitions use the runner npm cache and run their own build. Setup uses fixture readiness for Herdr, Temporal and signed-in agents. The real dashboard is started and checked for listener readiness by setup and activation. The installed updater switches to a runner-local canary tag at the exact CI commit and back to the public stable tag, approving a verified SQLite backup restore if needed. The job checks `version` and `doctor` at each stage and compares the final database fingerprints with those from the initial installation. Its log includes timings for npm, setup, dashboard readiness and both activations.

## Publishing releases

Publish snapshots from private `main` to a separate public repository. Keep private terms in `CRUCIBLE_PUBLIC_DENYLIST` or `~/.crucible/public-denylist.txt`. Both channels apply `.publish-exclude` and scan their trees, history fixtures and release notes. Keep reports from canary machines redacted when filing public issues.

Use a clean clone of the public repository named in `package.json` with a local Git name and email. Every stable and canary release includes the version's `CHANGELOG.md` section under `## Changelog`.

### Pull request publication

Use this flow for stable and for canaries whose revision has not been staged.

1. Select the authorized revision from private `main` and apply the channel gates below. Switch the public clone to current `canary` for a canary or current `main` for stable. Start the first canary on current public `main` and pass `--first-publication` to start a branch's `PUBLISHED` history.
2. Run `npm run publish-public -- <revision> --public <clone> --channel <stable-or-canary> --dry-run` from the working repository. Review the export, then run the same command without `--dry-run` to open the public pull request. `PUBLISHED` records the source revision and the assigned UTC date.
3. Wait for the PR's `ci` check, obtain the owner's approval on `main`, and squash-merge the PR. Then wait for the `CI` push run on the merged commit on `canary` or `main` to succeed.
4. Run the publication command for the same revision and channel with `--tag` to create the tag and release. `--tag --json` reports the public commit, tag and CI run. A missing or non-green push run blocks tagging. The publisher identifies the commit and any matching run so you can resolve it and retry `--tag`.

`--merge` can submit the merge once the PR gates pass. If the push run still needs to finish, resume with `--tag` once it succeeds.

### Daily canary

On the selected revision, run `npm run test:fast` and `npm run check` and compare the dashboard at desktop and phone widths on a read-only copy of real state.

1. Right after activating an authorized candidate, preview the export with `npm run publish-public -- <revision> --public <clone> --stage --dry-run`. Review it for private information, then rerun without `--dry-run` to push to public `next` and print the public commit. Add `--first-publication` if the base has no `PUBLISHED` history. Staging records the source revision and staging date in `PUBLISHED`. Staging the same revision again returns the existing commit.
2. When hosted CI is green for that public commit and the real test delivery has passed, run `npm run publish-public -- <revision> --public <clone> --channel canary`. The publisher verifies the tree and CI for that commit, fast-forwards `canary`, and creates the prerelease using that same commit. Use `--wait` to watch a pending run. If release creation fails after the tag is pushed, retry with `--tag`.

The daily tag is `v<next>-canary.<yyyymmdd>` in UTC and the release is excluded from Latest. Run canary on development machines and retain observations required for promotion.

After today's canary is tagged on origin, add `--urgent-canary "<one-line reason>"` with `--channel canary` to publish an urgent fix in tomorrow's UTC slot. This takes tomorrow's ordinary slot. Repeat the flag when running `--tag` that day so the reason appears in the release notes. If CI passes after midnight UTC, use `--tag --message "Urgent canary, published a day early: <reason>"` to use the recorded date and include the reason.

Older installs require a canary tag that ends at the UTC date. The publisher will keep dating urgent releases a day ahead until a later release adopts sequenced tags such as `v1.4.0-canary.20261204.2`.

### Stable promotion

Promote the exact canary revision after at least a day running on the development machine without a new defect, a passing complete suite on that revision and green public canary checks. Include its version section with both headings in `CHANGELOG.md`. The publisher verifies the matching published canary tree and age. Promote to public `main` with tag `v<version>` and mark the GitHub release latest.

Use `--hotfix install|data-loss|security` for an authorized stable patch that fixes an installation or upgrade failure, possible data loss or a security defect. Keep the changelog and required checks for hotfixes.
