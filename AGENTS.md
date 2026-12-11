# Crucible

## Priorities and scope

- Crucible refuses Factory clones by default. A separate builder installation can target one clone named by `selfTarget` in its global config. Its running checkout, that checkout's worktrees and its state directory are always ineligible as projects.
- A human or directly driven coding agent makes Factory changes in a separate worktree and merges to `main` by fast-forward after verification.
- Never edit the live installation checkout in place.
- No automatic issue filing on the Factory's own repository, publication, self-update or self-restart of the Factory. Target-project tickets come only from the intake tracker binding.
- For human-authorized activation, run `npm run activate -- <commit-or-branch>` from the clean install checkout on `main`.
- Drain goals and close Orchestrators before activation. See [activation and migration](docs/REFERENCE.md#activation-and-migration) for custom states and `--force`.
- Prioritize simplicity and reliable execution on other repositories. Fix execution behavior rather than rebuilding the Factory.
- Keep the accepted Orchestrator, Architect, DevLead and Developer delegation model, with one accountable Developer per atomic assignment and independent verification. Do not introduce extra permanent roles, approval rounds, repeated intake, preparation-only phases or tracking subsystems.
- Native Windows is the production platform: install, activation, operations and deployment run only there. Linux is supported for developing and testing Crucible itself, never for operations. Keep the accepted Temporal architecture.
- Copilot, Claude and Codex are equal first-class backends (ARCHITECTURE.md invariant 12). Every capability must work the same for all three CLIs. Build CLI-specific behavior behind the backend binding with an equivalent path and tests for each CLI; never ship, recommend or document a capability for one CLI alone. Never drop or demote a CLI's route. When a CLI cannot support a capability yet, file a ticket for the gap and say so where the capability is documented; never claim parity that tests have not verified.
- Never remove or degrade a Windows code path for Linux. Put Linux behavior beside the Windows path, selected by platform. Every change must pass the full Windows CI before it merges to `main`; a Linux result never replaces it.
- Managed target repositories remain local-only unless publication is authorized by their own contract or the human.

## Development and verification

- The dashboard is first-class: the owner follows the Factory there. Any change to goal, assignment, outcome or ticket state keeps the dashboard correct and is covered by a test in `test/dashboard.test.ts`.
- Work test-first: observe a meaningful failing test before production changes. Exercise real temporary Git repositories and SQLite stores where relevant.
- Use `npm run test:changed` for focused development verification. Preview it with `npm run test:changed -- --dry-run`. If the selection is broad or misses the changed behavior, name focused files through the harness (`npm test -- test/example.test.ts`). Run one test command at a time.
- The Runner executes the fast and complete suite gates through configured checks, using hosted CI where configured. `npm run check` and `npx tsc -p src/temporal/tsconfig.json --noEmit` must pass. For manual pre-merge or activation verification, see [manual suite gates](docs/ENGINEERING.md#manual-suite-gates).
- Skip tests that lack a required SDK, CLI or sign-in and report the reason. Fix a test file that takes more than a few minutes without extending its timeout.
- Run GitHub Actions only in the public repository (`VAR00000/crucible`). Require passing public Windows CI before merging to `main` and before promotion, and local verification before activation.
- For target projects, follow the [local verification contract](docs/REFERENCE.md#local-verification): the Runner alone executes required delivery checks, scoped to the captured project contract. Only observed target/check evidence permits Delivered.
- A project's configured `checks` are its only quality policy, in any language. Infer them only where obvious (for example npm scripts, `cargo test`, `go test`); otherwise ask for explicit commands. Measurements such as coverage are ordinary checks. A missing tool fails or waits; it never silently passes.

## Execution and recovery

- Maintain one writer per assignment, isolated concurrent worktrees, accountable integration ownership, fenced stale invocations and durable recovery. Preserve existing work, permissions and explicit pauses across restart.
- Reuse existing recovery mechanisms and evidence. Do not duplicate implemented fixes or relaunch successful work without a concrete regression.
- Never reset, overwrite or force-push over user or concurrent work.

## Resource and inference discipline

- Keep the development host responsive and inference economical. Avoid duplicate campaigns and stop superseded owned activity.
- Every model-backed Factory test, live acceptance run and inference probe must explicitly use `gpt-6.2-sol` for Codex and Copilot or `claude-haiku-5-5` for Claude, with reasoning effort `low` for every role and descendant.
- Use isolated, guarded test profiles. Verify actual provider/model/effort and executable/policy binding before inference and audit descendants afterward. Reject unsupported settings, unguarded fixtures and silent fallback. Preserve the user's normal model settings.
- Follow [live fixture instructions](test/live/README.md). Run only the smallest live scenario needed to close a specific evidence gap.
- Stop only verified owned processes using process identity and containment. Preserve unrelated processes and services. On pause, verify owned test activity has stopped. Follow [cleanup instructions](docs/CLEANUP.md), including Windows Temp and Temp\\2, when cleaning scratch.

## Writing agent instructions

- Apply [writing-for-agents](skills/third-party/matt-pocock/writing-for-agents/SKILL.md) when creating or editing AGENTS.md, role prompts, embedded provider prompts or skill adaptations.
- Keep instructions short, direct, current and actionable. Replace obsolete rules; never append dated overrides, incident history or completed milestones.
- Inline the minimum relevant rules and exact contracts from referenced documents when needed for routine execution. Do not embed whole documents, repeat shared guidance or require unnecessary reference reads.
- Define shared rules once in the common guidance actually supplied to the relevant agents; retain role-specific authority, tool contracts and output schemas. Do not assume a reference is automatically loaded.
- Remove redundant prose when adding instructions; preserve behavior and check affected prompt contracts.
