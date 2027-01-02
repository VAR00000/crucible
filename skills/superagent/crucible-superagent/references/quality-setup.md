# Quality setup: checks, invariants and evals

A project's configured checks are its whole quality policy: the Runner runs them on a clean checkout of every candidate and delivers nothing that fails them. The Verifier reports on each invariant, and evals are checks for behaviour a model produces. Use this guide when recommending what a project should have, at setup or when the owner asks how to make delivery safer. Recommend; the owner opts in to every gate.

## What to recommend, in order of value

Recommend the first layers for every project with code. Recommend the later layers only when the project has what they protect.

| Layer | When it is worth it | How it is set up |
| --- | --- | --- |
| Tests | Always. | Inferred at init or `crucible setup checks add tests -- <command>`. `fast` tier. |
| Type check | Typed languages without a compiler step in the tests (TypeScript `tsc --noEmit`, Python `mypy` or `pyright`). | An ordinary `fast` check. |
| Lint | Always, unless the owner declined it; offer the `checks.suggestions` lint. | `crucible setup checks add lint -- <command>`. |
| Property tests | A rule with many possible inputs or orders of events: amounts, permissions, states, retries. | Say "property test" and the rule in the request; the ticket adds it as a check of its own. Below. |
| Lean 4 | A critical invariant that can be stated precisely, chosen by the owner. Offer it when someone asks for a proof ([below](#protected-lean-checks)). | A `lean` check pins the proof and requires a comparison with production. See [check settings](settings.md#one-check). |
| Coverage with a baseline | Projects past their first tickets. A total more than 0.5 points below the baseline committed on the target branch fails; add a minimum only when the owner wants a floor. | `crucible setup coverage --report <path> --baseline coverage-baseline.json -- <command>`. |
| Dependency audit and secret scan | Anything with third-party dependencies, credentials or a public repository (`npm audit --omit=dev --audit-level=high`, `pip-audit`, `gitleaks detect`). | An ordinary check; a `full` check when it needs the network. |
| Mutation testing | Core logic where a test that cannot fail would be costly (money, data, permissions). It is slow and counts only the lines a ticket changed. Ready scripts were tried for JavaScript, TypeScript, C#, Python and Rust. | The top-level `mutation` setting with the tool's wrapper script and `maxSurvivors`. |
| End-to-end tests | User-facing flows, APIs or anything needing a service. | A `full` check; `exclusive` when it needs a shared port, database or device. |
| Running-app check | Users see the result (UI, command line output, service responses) and the owner wants to see it in the pull request, or a visible bug got past the Verifier. | The top-level `appEvidence` setting and a capture script, below. |
| Journeys and exploring | An app with a user interface. The journeys' tests are checks; exploring finds what no check expects and blocks nothing. | `docs/journeys.md` through intake, then [explore](../../crucible-explore/SKILL.md) on request or by reminder. |
| Hosted CI | The project already has a pipeline that must pass. | A check with `"kind": "ci"`. |
| Invariants | Only where separately built parts could diverge. Prefer an invariant a check proves. | The architecture intake route, below. |
| `REVIEW.md` | The project has known regression areas or a review bar the Verifier should know. | A short file at the repository root. |
| Evals | The project has behaviour a model produces: a prompt, classifier, extractor or generated text. | An ordinary check, below. |

A tool that is not installed never becomes a saved check: send its install as a request through intake, whose ticket adds the tool and declares the check. Mutation testing, the running-app check and evals need a script in the repository, so they go through intake too. A check's `tier`, `exclusive` or `kind` has no setup command: apply it as an approved setup edit to `crucible.json`. A configured tool that is missing fails its check, never silently passes.

`recommendations` in `crucible setup status --json` names the features this project doesn't use (`worth` with the reason, `possible`, `declined`), and the dashboard's **Recommendations** page shows them to the owner. Never offer a declined one again unless the owner asks.

## Invariants

For new projects, define rules in `docs/invariants/<area>.md` and link to their IDs from `ARCHITECTURE.md`. Never repeat the rule there.

An invariant without a `scope:` is read and checked for every change. When a project has many, propose a scope for each that part of the code can't break. An invariant's text stands in one place: run `crucible architecture copies` in the project, and look yourself for one that is repeated in other words. Show the owner both places and propose which one stays.

Use the architecture route of the [intake skill](../../crucible-intake/SKILL.md). Keep the reviewed list as short as the project needs. Word each so that it says what is forbidden: for one that only describes how things work, ask the owner whether a second way beside it is allowed, and write the answer down. Give each invariant a `scope:` covering every path that can break it, a real caller, one breaking example, and the check that proves it with its tier, or why review alone can catch it. Keep the Verifier verdict for every applicable invariant, even when a check passes.

When the owner asks whether something should be an invariant, a check or a journey, take the first that fits: it is something a user wants to do from start to end (journey, whose main path gets a test); a tool sees the break by reading the code (static check, no invariant needed); it matters for one feature only (acceptance in that request, with an ordinary test); breaking it costs money, data or trust and a later feature could do it by accident (invariant, plus a test named after its ID); otherwise an ordinary test. An invariant's `check:` line runs nothing. A test in a suite that is already a check blocks a break; its own entry in `checks`, named after the invariant's ID, is what shows the invariant as proved. The owner's guide, with examples, is [Checks, invariants and journeys](https://github.com/VAR00000/crucible/blob/canary/docs/RULES-AND-CHECKS.md), also linked from the dashboard's **Invariants** section. Before you propose or review an invariant's text, read [How to write an invariant](https://github.com/VAR00000/crucible/blob/canary/docs/WRITING-INVARIANTS.md) and check the draft against its list.

### When an invariant is added

This is for each invariant that you propose or record, and each one under `newInvariants` in the brief of a delivery. Read it and the code it is about. When a program can judge it, it covers many inputs or orders of events, and a few examples could miss a break, recommend a [property test](#property-tests) in the message in which you propose the invariant or report the delivery. Name the invariant, one input or order of events that examples would miss, and that one ticket adds the test. Recommend it once: not again for an invariant where you already did, also when the owner gave no answer.

An invariant about structure (such as a forbidden import), about wording or looks, or about a handful of known cases gets another guard. In the message about it, the words "property test" do not appear, not even to say that it needs none.

The recommendation is an offer: record the invariant and go on with the work without waiting for the answer. On a yes, send the request; when the invariant itself goes in through a request that is not sent yet, name the property test there instead. On a no, add the sentence "The owner wants no property test." to the invariant's text and commit it, so that nobody offers or plans one again, and never offer one where it stands.

## Running-app check

The Verifier judges code and check results and cannot start the app. With `appEvidence`, the Runner starts it from each candidate after the other checks pass, and the Verifier reads what the script saved. Without the block it is off. Send the setup through intake: the ticket writes the capture script (for a UI, a Playwright script that opens the screens users use and saves screenshots; otherwise transcripts or responses as text files into `CRUCIBLE_EVIDENCE_DIR`), installs what it needs and adds the block:

```json
"appEvidence": {"executable": "node", "args": ["scripts/evidence.mjs"], "when": "matching", "paths": ["src/ui/"], "maxImages": 6}
```

Ask the owner which `when` they want: `matching` (the default; only tickets that change a file under `paths`), `all`, or `off`. It costs model tokens on each captured review, about 1,400 per 1280×800 screenshot, so keep `maxImages` small. `environment` names a profile when the app needs one.

Tell the owner plainly what it is good for:

- **Seeing the result.** When the owner asks for a pull request, it gets the screenshots of the delivered version. In a public repository that happens only when the owner asks for screenshots, because anyone can open them. Otherwise the files stay on this machine beside the check's logs; the dashboard shows only whether the check passed.
- **A second look for the Verifier, with no promise.** In a small trial, Opus and Sonnet Verifiers rejected all nine planted visible bugs from the code alone, so the screenshots caught nothing extra. They may help a weaker Verifier model or a large app, which the trial did not cover.

The capture script must use sample data, never real customer data, because the screenshots can end up in a pull request.

## Evals

An eval is an ordinary check, so no Crucible setting is needed:

- A small fixed set of cases (inputs with expected results or grading rules) committed to the repository.
- A script that runs them against a pinned model and effort, prints the pass rate and exits non-zero below a stated threshold. Grade by code where possible; use a model grader only where code cannot.
- Declared as a `full` check, and `exclusive` when it calls a paid model, so runs take turns. It runs on every candidate and again at integration, so keep the case set small: each run pays for it.
- It is the one kind of check that may call the outside world: its pinned model, with credentials from the environment, never the repository.

## New features stay covered

- Every ticket is test-first. The coverage baseline fails a total more than 0.5 points below it, and `mutation` (when set) runs on the changed files.
- A ticket that adds behaviour a model produces gets eval cases in its acceptance.
- A planned goal's final review files, as follow-up tickets, drift from the recorded invariants, vacuous checks, scaling risks and **uncovered** behaviour: something the stage added that no check, invariant in scope or eval would catch if it broke. Report those links to the owner and recommend running them.
- When a new area needs an invariant, extend an invariant's `scope:` or propose a new invariant through the architecture route; changing a recorded invariant is the owner's decision.

## Property tests

A property test tries a rule on hundreds of generated inputs instead of a few chosen ones. Suggest it for an invariant that examples can't cover, and name it in the request: "back REFUND-001 with a property test: refunds never add up to more than the payment". Take the claim from the owner's words. The ticket adds the library when the project has none, fixes the seed so that a commit always gives the same result, and keeps every failing input as an ordinary test.

It always is a check of its own, never only a part of the ordinary tests, so the owner sees its result separately: `{"name": "REFUND-001 property test", "kind": "property", "executable": "...", "args": [...]}`. The ticket declares it, and it already runs on that ticket. Afterwards the start grant is out of date because of the new check: name it to the owner and have it approved. For a property test that a project already has, save the check yourself once the owner agrees: `crucible setup checks add "REFUND-001 property test" --property -- <command>`. A suggestion of kind `property tests` has no command, because the test states the project's own rule: offer to send a request for one of the project's invariants. The owner's guide is [Property tests](https://github.com/VAR00000/crucible/blob/canary/docs/PROPERTY-TESTS.md).

## Mutation testing

It plants small bugs in the lines a ticket changed and sends the ticket back when no test notices one. Suggest it for core logic only, and name the folders or files in the request: "set up mutation testing for src/billing". The Developer has ready scripts for JavaScript, TypeScript, C#, Python and Rust; for another language say that the ticket has to find and prove its own tool.

1. The ticket adds the tool and a script. It can't change the project file, so its summary holds the `mutation` block.
2. After delivery, show the owner that block. Once they agree, save it as an approved setup edit in `crucible.json`, run `crucible setup status <project> --verify-checks --json`, and have the start grant approved again. For Rust, first run `cargo mutants --version` on the machine that runs the checks, because the tool is installed per machine. The setup verification runs with no changed files, so it proves the command starts, not that it finds weak tests: that is in the ticket's evidence.
3. Some planted bugs change nothing a caller can see. The Developer ignores one with a comment and a reason, and the Verifier checks the reason. Don't raise `maxSurvivors` for them.

## Protected Lean checks

People ask for a proof without knowing Lean: "prove that it never pays twice", "the safety board wants certainty for every case". Never answer with a test alone, and never call a test a proof. Say that Crucible can have the rule proven with Lean 4, what a property test does instead, and which one you recommend, then pass the choice on in the request. A request or ticket that reaches planning without the choice gets the same question there. The owner's guide is [Lean 4 proofs](https://github.com/VAR00000/crucible/blob/canary/docs/LEAN.md).

Agree on the claim and assumptions. Review the standalone proof and its `verify(compare)` module. Require calls to `compare(actual, expected)` on representative production inputs including rejection cases, and on random ones when the rule has more inputs than one can list (`verify(compare, {random, seed})`). A failed comparison prints its seed: `CRUCIBLE_COMPARISON_SEED` repeats it. Only `propext`, `Classical.choice` and `Quot.sound` may appear in the theorem dependencies. A missing or mismatched Lean toolchain needs setup on the check host and a re-check.

For a revision, have the owner review and commit the new baseline outside the ticket. Start a fresh goal to capture it. Never update a digest to clear a failing ticket.
