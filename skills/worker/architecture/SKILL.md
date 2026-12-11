---
name: architecture
description: "Produce a grounded one-page ARCHITECTURE.md and decision records during intake, before to-spec and to-tickets, for a new project, a substantial feature or structural work."
---

# Grounded architecture

Factory-owned method. Run it in the intake conversation after the material product decisions are settled and before to-spec or to-tickets. Grounded means every consequential choice cites evidence: the repository, the human's constraints, or a primary source checked today. Model memory is not evidence.

## 1. Understand first

- **Mode.** New project (empty or bootstrap repository): design from the workload. Existing code: first record what is there (components, stack, data, entry points, check commands) from the source, then propose only the change the work needs. An `ARCHITECTURE.md` exists: draft the updated text of that document and supersede affected decision records; never draft a second document.
- **Purpose and workload.** What is being built and for whom; triggers and inputs; state and long-running steps; data and its volume; integrations; scale; hosting and organizational constraints; team conventions. Ask only what the request and repository do not answer, in one round with recommendations.
- **House rules.** Read the owner's house-rules files named in your context, if any. They are standing preferences that outrank your defaults; still verify their version-sensitive items.

## 2. Choose the stack and its idiom

From that understanding, choose the platform, language and runtime that fit, and the way that platform is meant to solve this kind of problem: its built-in feature before your own mechanism (for example durable orchestration for multi-step or long-running work on a function platform, not hand-rolled state), the current supported runtime, and the ecosystem's established libraries before new code.

Answer each question for the chosen stack:

1. Runtime and version: which is current and supported, and until when?
2. Hosting and deployment: which model, and its limits (timeouts, scale, networking)?
3. State and long-running work: what does the platform provide?
4. Data and storage: which store and format, and how is it migrated?
5. Integrations and auth: which identity mechanism, and where do secrets live?
6. Packaging and dependencies: build tool, lockfile, and the established library per needed capability (maintained, licence fits)?
7. Observability: logging, metrics, tracing.
8. Testing: test runner, test boundaries, and the exact check commands from the repository root. Each command succeeds from a clean checkout with nothing prepared; the Factory runs required checks in a clean checkout of the candidate by default. Tools the checks need are verified present on the host or bootstrapped into repository-owned directories, and generated environments, caches and runtime files are ignored and stay out of the candidate.
9. Security basics: input validation, least privilege, no secrets in source.

## 3. Research at intake

Answer the version- and capability-sensitive questions from primary sources with your web or documentation tools: official platform docs, release and support pages, package registries. Record each source URL with today's date. Without web access, say so and mark those items `unverified`; never present them as checked.

## 4. Use before build

Name the platform feature or maintained library that provides each capability. Write custom code only where neither fits, with a one-line reason. When an adopted engine or framework is the authority behind a boundary, state which published values are taken from it unchanged and which the boundary derives from recorded inputs, require a reconciliation check between the two, and give a measurable rule for extending it: documented extension points are allowed; monkeypatching, private internals and non-reproducible boundary state are not. Every abstraction layer also needs a one-line reason; prefer none. One deployable unit and domain-oriented modules until a demonstrated reason says otherwise.

- Plan the stateless or recompute-everything version when it meets the stage's needs. Give the optimization a later ticket with its own design and check whether it is still needed.
- For behaviour that carries state across runs or attempts (cache, incremental sync, resume, retry, restore, deduplication), model it before tickets. Record states, allowed transitions, what each transition may rely on, and an invariant a generated-sequence test can check. Acceptance examples need a model behind them.

## 5. Decide

Only for the few consequential decisions (hard to reverse, surprising without context, a real trade-off): give the options considered and the reason for the choice. Recommend; do not survey.

## 6. Draft, agree, hand over

Before showing the draft, check it once for authoritative versus derived values, clean-checkout checks, minimal foundation, stateful behaviour without a model, rules used but unstated, and measured versus assumed. Check each `scope:` against the rule's callers: a scope too narrow lets a ticket skip the rule.

Show both complete artifacts in the design reply, never a summary first. Agree them with the human. Intake hands off complete, unchanged files in the foundation outcome's `documents`. The factory commits them verbatim before the foundation Developer starts. The foundation Verifier checks that agreed rules, formulas and decisions survive.

`ARCHITECTURE.md` is the one-page entry point a newcomer reads before a ticket. Keep it within the agreed word budget (default 500 words).
1. Under `## Invariants`, give numbered rules only where separately built parts could diverge, and keep the reviewed list as short as the project needs: every reviewed rule costs review work on each ticket it applies to. Prefer an automated check to a review obligation. Keep every invariant in that one section as `N. **Title.** rule`; a later stage adds its rules there, continuing the numbers. Give each a real caller and one breaking example. For each invariant, name the check and its tier (`check: <test or lint> (<fast or full>)`) or explain why review alone can catch violations. State what remains for review (`review: <obligation and why>`), or `review: none (check-backed)` when the check fully enforces the rule; check-backed rules don't count toward the reviewed list. Prefer the stack's established check tools.
   A rule that governs only part of the code gets its own line `scope: <directory/>, <file>` under it: repository paths, a directory ending in `/`, any other path one exact file. Only tickets that change a path in its scope answer for it; a rule without `scope:` applies to every ticket. Scope a rule to every path that can break it, never only where it is implemented.
2. State the purpose and show a module map with owners and public interfaces. Mark what exists today, what is a fixture assumption, and what is deferred.

Detail belongs in decision records and tickets. Use the bundled domain-modeling ADR format in `docs/adr/` for consequential choices, versions, dated sources, `unverified` items and trade-offs. Put detailed boundaries and state models there as needed, with a Mermaid context/container diagram when it helps.

Record test strategy and non-functional requirements with the relevant decision or ticket. Run `fast` checks (unit tests, lints, architecture) on every candidate and `full` checks (integration where a seam needs it) before merge. Give each tier a time budget (default fast under 2 minutes, full under 10). Give a reason for changes.

## 7. Tickets

When to-tickets splits the work, the first ticket is the foundation. Include only what its dependents need, such as the skeleton, shared interfaces, check commands and budgets, agreed invariant checks and 3 to 5 observable validation scenarios. Its acceptance asks for RED evidence that each invariant check fails on a deliberate break. Every other ticket depends on the foundation. Anything provable independently is its own ticket (for example a load proof for a later-stage library). In existing code without a new skeleton, carry updated `documents` on the first outcome. For bootstrap, the foundation ticket writes the real `checks` into the project config (`crucible.json`, or `herdr-factory.json` where the repository has that).
