# Crucible

## Priorities and scope

- The Factory never takes its own repository as a project. It refuses its running checkout, any worktree of it and any other clone; there is no override.
- Factory changes are made by a human or a directly driven coding agent in a separate worktree, verified with the test suite and merged to `main` by fast-forward.
- Never edit the live installation checkout in place.
- No automatic issue filing on the Factory's own repository, publication, self-update or self-restart of the Factory. Target-project tickets come only from the intake tracker binding.
- For human-authorized activation, run `npm run activate -- <commit-or-branch>` from the clean install checkout on `main`.
- Drain goals and close Orchestrators before activation. See [Updates](README.md#updates) for custom states and `--force`.
- Prioritize simplicity and reliable execution on other repositories. Fix execution behavior rather than rebuilding the Factory.
- Keep the accepted Orchestrator, Architect, DevLead and Developer delegation model, with one accountable Developer per atomic assignment and independent verification. Do not introduce extra permanent roles, approval rounds, repeated intake, preparation-only phases or tracking subsystems.
- Native Windows is the execution target. Support the accepted Copilot/Codex/Claude adapter and Temporal architecture without claiming unverified provider parity.
- Managed target repositories remain local-only unless publication is authorized by their own contract or the human.

## Development and verification

- The dashboard is first-class: the owner follows the Factory there. Any change to goal, assignment, outcome or ticket state keeps the dashboard correct and is covered by a test in `test/dashboard.test.ts`.
- Work test-first: observe a meaningful failing test before production changes. Exercise real temporary Git repositories and SQLite stores where relevant.
- During a change, run the focused test files through the harness, for example `npm test -- test/example.test.ts`. `npm run test:fast` (everything that needs no Temporal server) gates every change. The complete `npm test` is required before merging to `main` when the change touches the workflow or runtime paths (`experiments/temporal/`, `deploy/temporal/`, `src/` other than `src/dashboard*.ts`, `scripts/`, `package.json`), and at least once before an activation that follows several merged changes. A docs-, dashboard- or prompt-only change (`docs/`, `roles/`, `tools/dashboard/`, `src/dashboard*.ts`, Markdown) may be activated on `test:fast` plus its own focused or browser tests. `npm run test:changed` applies this rule to `git diff main...HEAD` and prints which one it used. The suites run files in bounded parallel pools (files holding a machine-wide resource run alone); never start a second test command beside them. `npm run check` and `npx tsc -p experiments/temporal/tsconfig.json --noEmit` must pass.
- Skip tests that lack a required SDK, CLI or sign-in and report the reason. Fix a test file that takes more than a few minutes without extending its timeout.
- GitHub Actions are disabled. Use local evidence; leave workflow files out of commits.
- For target projects, follow the [local verification contract](docs/REFERENCE.md#local-verification): the Runner alone executes required delivery checks, scoped to the captured project contract. Only observed target/check evidence permits Delivered.
- A project's configured `checks` are its only quality policy, in any language. Infer them only where obvious (for example npm scripts, `cargo test`, `go test`); otherwise ask for explicit commands. Measurements such as coverage are ordinary checks. A missing tool fails or waits; it never silently passes.

## Execution and recovery

- Maintain one writer per assignment, isolated concurrent worktrees, accountable integration ownership, fenced stale invocations and durable recovery. Preserve existing work, permissions and explicit pauses across restart.
- Reuse existing recovery mechanisms and evidence. Do not duplicate implemented fixes or relaunch successful work without a concrete regression.
- Never reset, overwrite or force-push over user or concurrent work.

## Resource and inference discipline

- Keep the development host responsive and inference economical. Avoid duplicate campaigns and stop superseded owned activity.
- Every model-backed Factory test, live acceptance run and inference probe must explicitly use `gpt-6-luna` with reasoning effort `low`, including all descendants; Claude backend fixtures use `claude-haiku-5-5` with effort `low` instead. This applies to tests, not ordinary development work.
- Use isolated, guarded test profiles. Verify actual provider/model/effort and executable/policy binding before inference and audit descendants afterward. Reject unsupported settings, unguarded fixtures and silent fallback. Preserve the user's normal model settings.
- Follow [live fixture instructions](test/live/README.md). Run only the smallest live scenario needed to close a specific evidence gap.
- Stop only verified owned processes using process identity and containment. Preserve unrelated processes and services. On pause, verify owned test activity has stopped. Follow [cleanup instructions](docs/CLEANUP.md), including Windows Temp and Temp\\2, when cleaning scratch.

## Reference

- Read [architecture](windows-herdr-factory-architecture/ARCHITECTURE.md) and [decisions](windows-herdr-factory-architecture/DECISIONS.md) for relevant runtime changes. Use the [backend adapter specification](windows-herdr-factory-architecture/CLI-BACKEND-ADAPTER-SPEC.md) and its [Claude extension](windows-herdr-factory-architecture/CLAUDE-BACKEND-SPEC.md) where relevant.

## Writing agent instructions

- Apply the bundled writing-for-agents skill when creating or editing AGENTS.md, role prompts, embedded provider prompts or skill adaptations.
- Keep instructions short, direct, current and actionable. Replace obsolete rules; never append dated overrides, incident history or completed milestones.
- Inline the minimum relevant rules and exact contracts from referenced documents when needed for routine execution. Do not embed whole documents, repeat shared guidance or require unnecessary reference reads.
- Define shared rules once in the common guidance actually supplied to the relevant agents; retain role-specific authority, tool contracts and output schemas. Do not assume a reference is automatically loaded.
- Remove redundant prose when adding instructions; preserve behavior and check affected prompt contracts.
