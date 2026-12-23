# Crucible

## Priorities and scope

- Crucible refuses Factory clones by default. A separate builder installation can target one clone named by `selfTarget` in its global config. Its running checkout, that checkout's worktrees and its state directory are always ineligible as projects.
- A human or directly driven coding agent makes Factory changes in a separate worktree and merges to `main` by fast-forward after verification.
- Never edit the live installation checkout in place.
- No automatic issue filing on the Factory's own repository, publication, self-update or self-restart of the Factory. Target-project tickets come only from the intake tracker binding.
- For human-authorized activation, run `npm run activate -- <commit-or-branch>` from the clean install checkout on `main`.
- Drain goals and close Orchestrators before a direct activation; `crucible update` can instead move running goals to a release whose workflow code replays their histories. See [activation and migration](docs/REFERENCE.md#activation-and-migration) for custom states and `--force`.
- Prioritize simplicity and reliable execution on other repositories. Fix execution behavior rather than rebuilding the Factory.
- Keep the accepted Orchestrator, Architect, DevLead and Developer delegation model, with one accountable Developer per atomic assignment and independent verification. Do not introduce extra permanent roles, approval rounds, repeated intake, preparation-only phases or tracking subsystems.
- Crucible runs on native Windows and on Linux (glibc). Both are supported platforms with the same features and the same level of testing; [Linux limits](docs/INSTALL.md#linux-limits) lists the exceptions. Keep the accepted Temporal architecture.
- Copilot, Claude and Codex are equal first-class backends (ARCHITECTURE.md invariant 12). Give each CLI an equivalent, tested path, never drop or demote a CLI's route, and claim only parity that tests verify. Follow [backend parity](docs/ENGINEERING.md#backend-parity).
- Keep platform code side by side, selected by platform; never remove, weaken or degrade one platform's path for the other. Every change must pass the full Windows and Linux CI before it merges to `main`; neither result replaces the other.
- Managed target repositories remain local-only unless publication is authorized by their own contract or the human.

## Development and verification

- A superagent with owner authority can do anything the owner can (ARCHITECTURE.md invariant 14). Give every new owner command or dashboard action its `--as` route under owner authority, logged under the identity, with an owner notice when it changes who may do what, and its entry in the authority model (`src/superagent/superagent-authority.ts`) with superagent skill text, not only `docs/REFERENCE.md`. Never answer the owner with a change only they can make when owner authority could cover it. The one exception is an owner round (grilling, grill-with-docs, to-questionnaire, wayfinder): its answer carries the owner's own decision per question, which owner authority relays but never makes.
- Write every new feature or behavior change into the prompts, skills and owner docs in the same pull request (ARCHITECTURE.md invariant 13). Follow [prose with every change](docs/ENGINEERING.md#prose-with-every-change).
- The dashboard is first-class: the owner follows the Factory there. Any change to goal, assignment, outcome or ticket state keeps the dashboard correct and is covered by a test in `test/dashboard.test.ts`.
- Work test-first: observe a meaningful failing test before production changes. Exercise real temporary Git repositories and SQLite stores where relevant.
- A fix for an owner-reported bug (public issue) also adds a production scenario in `test/temporal/prod-scenarios*.test.mjs` (the newest file; start another before one nears the 15-minute per-file limit) that replays the reported steps end to end. See [production scenarios](docs/ENGINEERING.md#production-scenarios).
- Each module's most costly rules are in `docs/modules/<module>.md`. A change that adds or alters one updates that file and the test its `check:` line names. See [module invariants](docs/ENGINEERING.md#module-invariants).
- A new owner or superagent action, hold kind or way out joins the day-in-the-life random walk, and a reported stuck state becomes a stuck-state oracle rule. Before a canary, the live day-in-the-life run on the candidate ends with no findings: one run per canary candidate, not per change, which is the live scenario that closes a canary's evidence gap. Run the [portal walk](docs/ENGINEERING.md#portal-walk) (`scripts/portal-walk/walk.mjs`) with each candidate's live run, or on request, and triage every wrong answer: a dashboard bug gets a ticket and a scripted test; a question or grading bug is fixed in the script. See [day in the life](docs/ENGINEERING.md#day-in-the-life).
- Use `npm run test:changed` for focused development verification. Preview it with `npm run test:changed -- --dry-run`. If the selection is broad or misses the changed behavior, name focused files through the harness (`npm test -- test/example.test.ts`). Run one test command at a time.
- The Runner executes the fast and complete suite gates through configured checks, using hosted CI where configured. `npm run check` and `npx tsc -p src/temporal/tsconfig.json --noEmit` must pass. For manual pre-merge or activation verification, see [manual suite gates](docs/ENGINEERING.md#manual-suite-gates).
- Skip tests that lack a required SDK, CLI or sign-in and report the reason. Fix a test file that takes more than a few minutes without extending its timeout.
- Run GitHub Actions only in the public repository (`VAR00000/crucible`). Require passing public CI (Windows and Linux jobs) before merging to `main` and before promotion, and local verification before activation.
- For target projects, follow the [local verification contract](docs/REFERENCE.md#local-verification): the Runner alone executes required delivery checks, scoped to the captured project contract. Only observed target/check evidence permits Delivered.
- A project's configured `checks` are its only quality policy, in any language. Infer them only where obvious (for example npm scripts, `cargo test`, `go test`); otherwise ask for explicit commands. Measurements are configured commands too: coverage and mutation use the top-level `coverage` and `mutation` settings. Setup only suggests lint, coverage and the running-app check; the owner opts in. A missing tool fails or waits; it never silently passes.

## Execution and recovery

- Maintain one writer per assignment, isolated concurrent worktrees, accountable integration ownership, fenced stale invocations and durable recovery. Preserve existing work, permissions and explicit pauses across restart.
- Reuse existing recovery mechanisms and evidence. Do not duplicate implemented fixes or relaunch successful work without a concrete regression.
- Never reset, overwrite or force-push over user or concurrent work.

## Review

- Reviewers of a pull request to this repository read [REVIEW.md](REVIEW.md) first: what counts as failure here, the known regression areas, the evidence a finding needs and what to skip. Keep it short and current, and explain why for each rule.

## Resource and inference discipline

- Keep the development host responsive and inference economical. Avoid duplicate campaigns and stop superseded owned activity.
- Every model-backed Factory test, live acceptance run and inference probe must explicitly use `gpt-6.2-sol` for Codex and Copilot or `claude-haiku-5-5` for Claude, with reasoning effort `low` for every role and descendant.
- Use isolated, guarded test profiles. Verify actual provider/model/effort and executable/policy binding before inference and audit descendants afterward. Reject unsupported settings, unguarded fixtures and silent fallback. Preserve the user's normal model settings.
- Follow [live fixture instructions](test/live/README.md). Run only the smallest live scenario needed to close a specific evidence gap.
- Stop only verified owned processes using process identity and containment. Preserve unrelated processes and services. On pause, verify owned test activity has stopped. Follow [cleanup instructions](docs/CLEANUP.md), including Windows Temp and Temp\\2, when cleaning scratch.

## Weekly upstream bump

A routine run from Claude cloud (the owner schedules it; never create a scheduled task from here) keeps `upstream.json` current. Each week, in a work branch of a separate worktree:

1. Run `npm run upstream:check` and bump what it lists in `upstream.json` (Codebase Memory, Herdr Core with checksums from `releases.herdr.dev/core/<version>/manifest.json`, Temporal CLI, the four Temporal images with digests). Run `npm run upstream:sync`. Keep PostgreSQL on its major.
2. Check what the report does not cover: new 24.x Node patches (CI picks them up; flag a new LTS major for a deliberate bump), the newest Claude, Codex and Copilot CLI versions (run the backend tests against them), `npm run update:skills`, with `-- main` when the pin is already past the latest release (flag changed upstream originals of skills and worker adaptations for review), and new Claude models for `claudePrices` in `src/checks/cost-budget.ts`. When the default worker model changes, run the [prompt audit](docs/ENGINEERING.md#role-prompt-budgets-and-audit).
3. Include the open Dependabot groups (npm, GitHub Actions, compose images). A Dependabot compose PR changes `compose.yaml` but not `upstream.json`: update `upstream.json` in the same PR (`npm run upstream:sync` goes the other way), because `test/upstream-pins.test.ts` stays red until both agree. Run the full CI export, review with Opus, and merge on green under the normal ticket rules. The bump ships with the next canary. Doctor and setup never warn about version drift.

## Releasing a canary

Write each change's changelog entries as `- ` items in a new file `changes/<issue>-<short-name>.md`, never in `CHANGELOG.md`, so parallel pull requests never conflict and need no CI rerun after merging main. Fragments count as part of the top `## <version>` section (the version in `package.json`); there is no `## Unreleased` section. Before a stable release, `npm run changelog:fold` moves them into that section. After a stable release, bump the patch version and start its section in the same change.

Publish only when the owner asks. The full flow, stable promotion and the smoke steps are in [publishing releases](docs/ENGINEERING.md#publishing-releases). For an urgent small change (such as a new model) while `main` holds unfinished work, follow [canary without unfinished work](docs/ENGINEERING.md#canary-without-unfinished-work-on-main). For a canary of private `main`:

1. The top `## <version>` section of `CHANGELOG.md` plus the fragments in `changes/` must hold every change since the latest stable; the release notes read only those. The `package.json` version must be above the latest stable tag, and the new tag must sort above every published release on its path (the publisher's release-sequence check).
2. In a clean clone of the public repository on current `canary`, with a local Git name and email and the deny-list at `~/.crucible/public-denylist.txt`, run `npm run publish-public -- <commit> --public <clone> --stage --dry-run`, review it, then run it without `--dry-run`. This pushes the export to public `next`, whose push runs the full CI.
3. Run the release smoke on Windows on that commit. Without a Windows Runner, only the owner can authorize skipping it with `--override-smoke "<one-line reason>"`, which the release notes show.
4. Once the CI run on `next` is green, or a passed CI export already ran the exact staged private commit (the publisher reuses a passed `ci.yml` push run on the same tree, see `docs/ENGINEERING.md`), run `npm run publish-public -- <commit> --public <clone> --channel canary --wait`, adding `--override-smoke` if authorized (and `--override-legs "<reason>"` only when the owner authorizes promoting past a failed informational Windows CI leg; the release notes show it). It pushes a `release-request/v<version>-canary.<yyyymmdd>` (UTC day) branch, and the public Release request workflow fast-forwards `canary`, pushes the tag and creates the prerelease with its own token, so no tag push or release rights are needed where the publisher runs. `--wait` returns once the release exists and fails when the workflow run fails. If it failed, fix the cause and rerun the command, adding `--tag` once the tag is on origin; a fault in the workflow itself needs a new staged commit. A staged commit without `.github/workflows/canary-release.yml` is still tagged and released directly, which needs those rights. Stable releases (`--channel stable --merge`, then `--tag` if the push run was pending, with the owner's `--override-smoke` when no smoke ran) use the same workflow, so they also need no tag push or release rights.
5. Bring the public front page up to date, since `main` otherwise keeps the README of the last stable release. In a pull request to public `main`, take only `README.md` and `docs/images` from `canary`, make its relative links (not its images or `LICENSE`) point at `https://github.com/VAR00000/crucible/blob/canary/...`, and add one line at the top that names the canary and links to the README at the latest stable tag. A stable release replaces it all.

## Writing agent instructions

- Apply [writing-for-agents](skills/third-party/matt-pocock/writing-for-agents/SKILL.md) when creating or editing AGENTS.md, role prompts, embedded provider prompts or skill adaptations.
- Keep instructions short, direct, current and actionable. Replace obsolete rules; never append dated overrides, incident history or completed milestones.
- Inline the minimum relevant rules and exact contracts from referenced documents when needed for routine execution. Do not embed whole documents, repeat shared guidance or require unnecessary reference reads.
- Define shared rules once in the common guidance actually supplied to the relevant agents; retain role-specific authority, tool contracts and output schemas. Do not assume a reference is automatically loaded.
- Remove redundant prose when adding instructions; preserve behavior and check affected prompt contracts. Capped prompts are listed by `npm run prompt:budget`.
