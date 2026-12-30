---
name: architecture
description: "Produce a grounded one-page ARCHITECTURE.md and decision records during intake, before to-spec and to-tickets, for a new project, a substantial feature or structural work."
---

# Grounded architecture

Use it in intake once product decisions are settled. Grounded means every consequential choice cites evidence: the repository, the owner's constraints, or a primary source checked today. Model memory is not evidence.

## 1. Understand first

- **Mode.** New project (empty or bootstrap repository): design from the workload. Existing code: first record from the source what is there (components, stack, data, entry points, check commands), then propose only the needed change. An `ARCHITECTURE.md` exists: draft its updated text and supersede affected decision records; never a second document.
- **Purpose and workload.** Users, inputs, state and long-running steps, data volume, integrations, scale, hosting constraints and team conventions. Ask only what the request and repository do not answer, in one round with recommendations.
- **House rules.** Read the owner's house-rules files named in your context. They outrank your defaults; still verify their version-sensitive items.

## 2. Choose the stack and its idiom

Choose the platform, language and runtime that fit, and use the platform's built-in feature before your own mechanism (for example durable orchestration for long-running work on a function platform, not hand-rolled state).

Answer for the chosen stack:

1. Runtime and version: which is current and supported, and until when?
2. Hosting and deployment: which model, and its limits (timeouts, scale, networking)?
3. State and long-running work: what does the platform provide?
4. Data and storage: which store and format, and how is it migrated?
5. Integrations and auth: which identity mechanism, and where do secrets live?
6. Packaging and dependencies: build tool, lockfile, and the established library per needed capability (maintained, licence fits)?
7. Observability: logging, metrics, tracing.
8. Testing: test runner, test boundaries, and the exact check commands from the repository root. Each command succeeds from a clean checkout with nothing prepared. Tools the checks need are verified present on the host or bootstrapped into repository-owned directories, and generated environments, caches and runtime files are ignored and stay out of the candidate.
9. Security basics: input validation, least privilege, no secrets in source.

## 3. Research at intake

Answer version- and capability-sensitive questions from primary sources (official docs, release and support pages, package registries), recording each URL with today's date. Without web access, mark those items `unverified`.

## 4. Use before build

Name the platform feature or maintained library that provides each capability. Write custom code only where neither fits, with a one-line reason. When an adopted engine or framework is the authority behind a boundary, state which published values are taken from it unchanged and which the boundary derives from recorded inputs, require a reconciliation check between the two, and give a measurable rule for extending it: documented extension points are allowed; monkeypatching, private internals and non-reproducible boundary state are not. Every abstraction layer also needs a one-line reason; prefer none. One deployable unit and domain-oriented modules until a demonstrated reason says otherwise.

- Plan the stateless or recompute-everything version when it meets the stage's needs. Give the optimization a later ticket with its own design and check whether it is still needed.
- For behaviour that carries state across runs or attempts (cache, incremental sync, resume, retry, restore, deduplication), model it before tickets. Record states, allowed transitions, what each transition may rely on, and an invariant a generated-sequence test can check. Acceptance examples need a model behind them.

## 5. Decide

For the few consequential decisions (hard to reverse, surprising without context, a real trade-off), give the options considered and the reason for the choice.

## 6. Draft, agree, hand over

Before showing the draft, check it once for authoritative versus derived values, clean-checkout checks, minimal foundation, stateful behaviour without a model, invariants used but unstated, and measured versus assumed. Check each `scope:` against the invariant's callers: a scope too narrow lets a ticket skip the invariant.

Show both complete artifacts in the design reply, never a summary first, and agree them with the owner. Intake hands them off unchanged in the foundation outcome's `documents`; Crucible commits them verbatim before the foundation Developer starts.

`ARCHITECTURE.md` is the one-page entry point a newcomer reads before a ticket. Keep it within the agreed word budget (default 500; `architecture.words` sets another), held by the `fast` check `crucible architecture check` or an equal project test.
1. In new projects, record invariants as links only in `ARCHITECTURE.md`. Link each ID from the relevant area. Write each rule once under its own `## LEDGER-001` heading in `docs/invariants/<area>.md`, keeping that ID across moves. Use `global.md` for project-wide rules and keep the reviewed list as short as the project needs. Prefer an automated check to a review obligation. Say what is forbidden, not only how it works: a second copy, writer or route beside the described one is what tickets add. Give each a real caller and one breaking example. For each invariant, name the check and its tier (`check: <test or lint> (<fast or full>)`) or explain why review alone can catch violations. State what remains for review (`review: <obligation and why>`), or `review: none (check-backed)` when the check fully enforces the invariant; check-backed invariants don't count toward the reviewed list.
   Keep each invariant's text in one place. `AGENTS.md`, `REVIEW.md` and other documents name its number or ID and add only what is new there, such as a command. `crucible architecture copies` names repeated text and can run as a `fast` check.
   An invariant that governs only part of the code gets its own line `scope: <directory/>, <file>` under it: a directory ends in `/`, any other path is one file. Only tickets that change a path in its scope answer for it; an invariant without `scope:` applies to every ticket. Scope an invariant to every path that can break it, never only where it is implemented. Until its commit touches the scope, the Developer sees only the title, so make the title say what must hold. The owner's Invariants page groups named invariants by file and ID prefix (the area) and numbered ones as Project-wide, and shows a check or test tag named after an invariant's ID (`Invariant <n>` for a numbered invariant) as its proof, so name each invariant's check after it.
2. State the purpose and show a module map with owners and public interfaces. Mark what exists today, what is a fixture assumption, and what is deferred.

Detail belongs in decision records and tickets. Use the bundled domain-modeling ADR format in `docs/adr/` for consequential choices, versions, dated sources, `unverified` items, trade-offs, detailed boundaries and state models (Mermaid diagrams welcome).

Record non-functional requirements with the relevant decision or ticket. Every candidate runs `fast` checks (unit tests, lints, architecture) and `full` checks (integration where a seam needs it); `full` checks run again before merge. Give each tier a time budget (default fast under 2 minutes, full under 10). Project check scripts enforce them: each run keeps a per-revision receipt (warm fresh-worktree durations, peak memory, budget left) and fails on an overrun. Promoting a fixture implementation to unattended operation needs one growth estimate against them.

## 7. Tickets

When to-tickets splits the work, the first ticket is the foundation. Include only what its dependents need, such as the skeleton, shared interfaces, check commands with their budget receipts, the architecture word-budget check, agreed invariant checks and 3 to 5 observable validation scenarios. Its acceptance asks for RED evidence that each invariant check fails on a deliberate break. Every other ticket depends on the foundation. Anything provable independently is its own ticket. In existing code without a new skeleton, carry updated `documents` on the first outcome. For bootstrap, the foundation ticket writes the real `checks` into the project config (`crucible.json`, or an existing `herdr-factory.json`).
