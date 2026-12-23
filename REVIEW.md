# Review guide

For the reviewer of a Crucible pull request. It says what to look for and why, so you can judge cases it does not list. Crucible's own Verifier reads a `REVIEW.md` like this one at the root of a managed project (`docs/REFERENCE.md`); this file is for pull requests to Crucible itself.

## What failure means here

A finding is blocking when the change does one of these. Each rule exists because the owner cannot repair it afterwards.

- **A Windows or Linux path is removed or degraded** ([invariant 11](ARCHITECTURE.md#invariants)). Both are supported, production runs on Windows, and neither platform's results stand in for the other. Platform behavior sits side by side, chosen by platform.
- **A backend parity gap** (invariant 12). Claude, Codex and Copilot are equal. A capability that works for one CLI and silently not for another is a defect the owner meets on whichever CLI they chose.
- **A feature without its prose** (invariant 13). The superagent and the owner learn behavior only from role prompts, skills and docs, so a change whose prose is missing or stale is unfinished. A README picture of a page that changed is stale prose too.
- **A broken module invariant.** Read `docs/modules/<module>.md` for each module the change touches. A change that alters a rule updates it and the test its `check:` line names.
- **An owner command without an owner-authority route** (invariant 14). A superagent with owner authority must be able to do what the owner can. Check `--as`, the entry in `src/superagent/superagent-authority.ts` and the skill text.
- **A fix for an owner-reported bug without a production scenario** that replays the reported steps.

## Known regression areas

Look here first, because each has broken before and fails quietly.

- **Workflow activity calls removed, reordered or added without `patched()`.** Running goals replay their recorded histories. A changed call order fails the replay and strands the goal. A marker is retired over two releases (`retiredPatch` where `patched()` was, then deletion), never removed in one; see docs/ENGINEERING.md "Workflow layout and versioning".
- **Verifier input that depends on the candidate, built outside `prepareSourceVerification`.** `job.candidate` is unset when role inputs are built, so the input is wrong or empty. Candidate-dependent input is built at review time in `src/temporal/contribution-input.mjs`.
- **Cost ledger rows that are never ended.** An open row keeps counting spend and blocks budget decisions.
- **`t.after` close order in tests on Windows.** Closing a store or server before the process holding its files makes the cleanup fail with a locked file, on Windows only.
- **Workflow-bundled modules importing `node:fs`.** The workflow sandbox cannot load it. File reads belong in activities.
- **Prompt character budgets.** Role prompts have hard limits that tests enforce. Shorten other wording instead of dropping the update.

## Evidence

- Give a repository-relative `file:line` for every finding. A finding without one cannot be checked or fixed.
- Skip lockfiles, changelog fragments in `changes/` and anything CI already checks (lint, types, the suites). Reviewing them adds noise and no signal.
- Report at most 5 nits, after the blocking findings. More than that hides what matters.
- The guide never lowers the blocking bar and never overrides the ticket's acceptance criteria.
