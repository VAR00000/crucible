# Engineering methods

[Back to README](../README.md#develop-crucible)

## Ownership and review

| Responsibility | Evidence |
| --- | --- |
| Developer | Own the accepted ticket and any repair. Commit the integrated candidate and retain focused author evidence. |
| Contributor | Implement a scoped part in a separate worktree. Hand the committed result and its evidence back to the owning Developer. |
| Verifier | Review the exact candidate against acceptance and project standards. Return concrete findings with source or evidence references. |
| Runtime | Execute required project checks, retain results and confirm the update to the local target. |

For changed behavior, the Developer uses the adapted `implement` and `tdd` methods. Choose a public interface, observe the expected failure before editing when possible, and implement the smallest passing slice. Retain the command, tested revision and observed output. The Verifier reads those records. A failing run on the pre-fix commit or with only the fix reverted can establish RED after the edit. Other deliberate breaks establish that a check can detect the fault. The RED-first order comes from the role instructions and generated `AGENTS.md`. The runtime gates on independent review and required check results. Existing behavior can be verified in place. [Implementation skill](../roles/skills/implement/SKILL.md) · [TDD skill](../roles/skills/tdd/SKILL.md)

The Verifier applies the adapted `code-review` method, assessing standards and scope in the same review. The project can configure several independent first passes. The runtime combines findings and returns required repairs to the Developer. For a team, the assembled candidate gets its own review and required evidence. See [skill routing](SKILLS.md#developer-and-verifier-routing).

## Architecture and invariants

An invariant is a numbered project rule that must keep holding as the code changes. It can cover a public contract, a state transition or a guarantee shared by several modules. Record it under `## Invariants` in the root `ARCHITECTURE.md`. The architecture skill asks for a real caller, a breaking example and the check and tier that would catch it, or a reason to rely on review. ADRs in `docs/adr/` explain consequential decisions. The architecture method also reads house rules from `architecture.rules` or `.factory/architecture.md`, then the owner's global architecture rules when present. [Architecture skill](../roles/skills/architecture/SKILL.md) · [Architecture reader](../src/architecture.ts)

### From the record to the assignment

| Format | Example | How the reader uses it |
| --- | --- | --- |
| Numbered list item | `1. **Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Reads the index and rule text from the invariants section. |
| Bold numbered paragraph | `**1. Replay is safe.** Importing the same batch twice leaves one record per external ID.` | Normalizes the same index and title. |

The parser accepts a level-two or level-three `Invariants` heading, including a numbered heading such as `## 2. Invariants`. It can also pick up later bold-titled entries in either form when they continue the section's numbering. Use one section when writing new rules. The assignment may warn about gaps or duplicates.

Both the Developer and Verifier get an `architecture` field built from the assignment worktree. It contains the paths to `ARCHITECTURE.md` and the ADR directory when present, and an `invariants` array of `{index, rule}` entries. Short rules are inlined in full. Longer entries keep their number and title, plus a pointer to the complete Markdown. Each numbered rule remains listed. Both roles are instructed to read the source. [Assignment prompt](../src/copilot.ts)

If intake and the owner agree a new or updated architecture, the Orchestrator attaches the complete documents to the brief or foundation outcome. The runtime seeds those files before the Developer starts and passes the seeded commit and paths as `agreedDocuments`. The Developer builds from that text. The Verifier compares the candidate with the seeded commit and flags unauthorized changes to rules, formulas or decisions. [Document seeding](../experiments/temporal/root-assignment.ts)

### What review and the runtime check

| Step | Responsibility |
| --- | --- |
| Intake | If the request conflicts with a recorded invariant, ask the owner whether to keep the rule and adjust the request, or change the rule. Only an explicit decision change goes in `changesDecision` as an invariant number. Acceptance calls for updating the relevant record. |
| Developer | Read the full architecture and relevant ADRs, preserve applicable invariants and their checks, and reconcile the records with any behavior change. For a new invariant check, show it fails on a deliberate break. |
| Verifier | Trace a real production caller for each supplied rule and try another route or repeat an operation against existing state. Report `held`, `violated` or `changed` with code evidence. Flag a broken decision or a weakened or bypassed check. Assess a new check's sensitivity from retained evidence. |
| Runtime | Reject a missing invariant report or any `violated` status even if the verdict says `pass: true`. A `changed` status needs the index in `changesDecision` and a changed path at `ARCHITECTURE.md` or under `docs/adr/` in the candidate diff. The runtime uses the seeded commit as the comparison base when present. The Verifier judges the meaning of the change. |

Built-in invariant enforcement uses the rules supplied in the Verifier's assignment. The runtime reads the reported statuses and checks any required record path in Git. Executable architecture checks come from the project's configured `checks`. A project can include architecture lints, invariant tests or tagged test selections in those commands. [Verdict handling](../src/invariant-verdict.ts) · [Runtime assessment](../experiments/temporal/activities.mjs) · [Worked invariant example](SKILL-WORKFLOW.md#follow-an-invariant-from-intake-to-repair)

## Project guidance and repair history

| Artifact | How it is used |
| --- | --- |
| `CONTEXT.md` and `GLOSSARY.md` | Agents read project memory before substantial work and use the glossary's domain terms in decisions, code and tests. The Developer keeps `CONTEXT.md` current in the candidate. The Verifier checks material memory changes against the code. |
| `AGENTS.md` | `crucible init` creates it if missing. It lists the project commands, tells agents to add or update tests for changed behavior and observe a failing test before the fix, and points to `checks` for the actual project configuration. |
| Findings ledger | The runtime keeps findings and rulings in Factory state by bound tracker URL, or by intake and outcome for local tickets. Repair prompts give the Developer and Verifier a bounded history. Triage reads the ledger. A second rejection in the same classified mechanism asks for a class-wide fix. A third can stop source repair for replanning. A Verifier can reopen a settled point by citing the acceptance line or invariant the ruling contradicts. |
| `.factory/lessons.md` | Controlled intake points to this file when present. Worker prompts include its first 40 lines. Repair guidance asks for at most two actionable one-line lessons when a pattern or ruling generalizes. The Verifier reviews lessons for accuracy and usefulness. The runtime rejects a changed lessons file over 40 lines. |

[Project memory guidance](../roles/project-memory.md) · [Init template](../src/init.ts) · [Findings ledger](../src/findings-ledger.ts) · [Lessons](../src/lessons.ts)

## Project quality

The captured `checks` are the project's delivery policy. Coverage, mutation testing and other measurements are ordinary configured commands. The runtime reports missing required evidence as unresolved. A matching passing receipt can be reused after the runtime verifies its inputs.

Mark slower integration commands `full` and focused commands `fast`. The runtime checks the candidate and makes sure the candidate that reaches the target still has valid evidence. See [project checks](REFERENCE.md#project-checks) and [local verification](REFERENCE.md#local-verification).

Export a Temporal history with `temporal workflow show --workflow-id <id> --output json` and save it outside the repository.
Run `node scripts/replay-history.mjs <history.json> [...]` to replay the files using the current worker workflows.
Each file reports its workflow type, event count and replay result. Any failure sets a nonzero exit code.

## Continuous integration

GitHub Actions runs on public pull requests and canary pushes. On Windows with Node 24, it runs the public scan, both type checks, the fast suite and six full-suite shards. The shards use the checksum-verified Temporal CLI 1.10.0. A separate job previews setup and runs offline doctor against temporary state. Tests report skips for missing Docker, Herdr Core and signed-in agents. Failed tests produce uploaded reports. Require passing CI before a manual merge and local evidence before activation.

## Publishing releases

Publish snapshots from private `main` to a separate public repository. Keep private terms in `CRUCIBLE_PUBLIC_DENYLIST` or `~/.crucible/public-denylist.txt`. Both channels apply `.publish-exclude` and scan their trees, history fixtures and release notes. Keep reports from canary machines redacted when filing public issues.

Use a clean clone of the public repository named in `package.json` and configure a local Git name and email. HTTPS and SSH URLs for the same repository are accepted. Pass `--first-publication` to start a branch's `PUBLISHED` history. Start the first canary from current public `main`. Preview the commands with `npm run publish-public -- <revision> --public <clone> --channel <stable-or-canary> --dry-run`. The preview scans the local committed blobs without fetching objects, writing files or calling GitHub CLI. Publication without `--merge` or `--tag` opens a pull request. `--merge` waits for required checks and tags the result. It verifies the canary pull request still targets `canary`, then squash-merges it on a protected branch or fast-forwards the unchanged canary tip where direct pushes are allowed. Stable merges use squash. `--tag` verifies an already merged pull request before tagging. `PUBLISHED` records the private revision and UTC build date.

### Daily canary

On the selected revision, run `npm run test:fast` and `npm run check` and compare the dashboard at desktop and phone widths on a read-only copy of real state. Publish to public `canary`. The daily tag is `v<next>-canary.<yyyymmdd>` in UTC and the GitHub release is a prerelease. Run canary on development machines and retain observations required for promotion.

Configure required checks named `complete-suite`, `clean-install` and `stable-upgrade` on public canary pull requests. The complete-suite check aggregates the shards. For the upgrade job, set up the previous released stable on a disposable Windows runner. Stage a temporary stable tag with the exact candidate tree and the previous stable as its parent. Use process-local Git `url.<scratch remote>.insteadOf` to route the installation's public repository URL to that remote. Run `crucible update v<candidate>` with the previous installation's command, then verify the candidate version, state, backups and dashboard. Keep the candidate tag and test state local to the job.

### Stable promotion

Promote the exact canary revision after at least a day running on the development machine without a new defect, a passing complete suite on that revision and green public canary checks. Include its version section with both headings in `CHANGELOG.md`. The publisher verifies the matching published canary tree and age. Promote to public `main` with tag `v<version>` and mark the GitHub release latest.

Use `--hotfix install|data-loss|security` for an authorized stable patch that fixes an installation or upgrade failure, possible data loss or a security defect. Keep the changelog and required checks for hotfixes.
