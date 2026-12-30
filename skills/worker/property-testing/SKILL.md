---
name: property-testing
description: Use to plan, write or review a test that checks a rule on many generated inputs, such as an invariant about amounts, permissions, states or the order of events.
---

A property test states a rule and tries to break it with many generated inputs. It fits a rule with many possible inputs or orders of events and an answer a program can judge. A structural rule stays a static check, a few known cases stay ordinary tests, and wording or looks need a review.

## State the claim

- Take the claim from the request's or the invariant's own words and assert exactly that. "Redo repeats what undo took back" is not shown by "all clients agree".
- Ask which useless program would also pass. An importer that drops every record never makes duplicates, so assert too that valid records arrive.
- Compare with something independent of the code under test: the rule itself, an operation undone, a slow and simple version, or a proven model. Never copy the implementation into the test.

## Write it

1. Use the property-testing library the project already has, else the usual one for its language, such as fast-check for JavaScript and TypeScript or Hypothesis for Python. When the ticket may not add a dependency, a loop over a small seeded generator in the project's test framework is enough. [Settings that were tried per language](languages.md) make the result repeat.
2. Generate what really arrives, and make the dangerous cases common: zero, the exact limit and one beside it, equal and repeated values, refused requests, and for states a sequence of operations. Generate valid input directly instead of discarding most of it. Count how often the interesting case occurs once, and correct the generator when that is rarely.
3. Make the result repeat: the same commit gives the same answer. Fix the seed in the test, and let an environment variable or option set another. Leave clocks, network and unordered output out of it. While you develop, also run it with several other seeds and more cases.
4. Make sure that a failure really fails the test. Some libraries return a promise, which the test has to await or return.
5. Print the seed and the smallest failing input on a failure. Keep a library's local cache, such as `.hypothesis/`, out of Git; commit the failing inputs that a library saves to try again, such as proptest's `proptest-regressions`.
6. Keep it within seconds. A few hundred cases of a fast function are usually enough.

## Make it a check of its own

The owner sees each property test with its own result, never folded into the ordinary tests.

1. Put it in a file that the ordinary test command does not pick up, such as `properties/refund.js`. If the runner can't leave it out, it may run in both.
2. Declare it in the project file (`crucible.json`), one entry per rule. Start the name with the invariant's ID, which links the result to the invariant:

   ```json
   {"name": "REFUND-001 property test", "kind": "property", "executable": "node", "args": ["--test", "properties/refund.js"]}
   ```

3. Run that exact command. The Runner also runs a new `property` entry on the ticket that adds it. It starts from a clean checkout, after the project's other local checks, so the command may rely only on what those install or on what it installs itself. Until the owner approves it, it runs no longer than the project's time limit for checks.
   Once delivered, it guards the later tickets of the same goal as it stands: they can't remove or change it.
4. Leave the other checks as they are. After the delivery the owner approves the new check once; say so in `summary`.

Where this ticket may not change the project file, because the file is outside the repository or the work is delivered to another branch than the project's target, keep the test among the ordinary tests and give the entry that the owner has to add in `summary`.

## Show that it can fail

Show RED on a deliberate break of the finished code, where possible one that the ordinary examples miss, and name the seed and the input that found it in `evidence`.

## When it fails

Repeat it with the printed seed first. If the input is valid, the code is wrong: repair the cause, and add the smallest failing input as an ordinary test with a fixed value. If the input can never arrive, correct the generator and say why in `evidence`. Never change the seed, narrow the inputs (also not with a precondition such as `fc.pre` or `assume`), delete a saved failing input or lower the number of cases to make a failure go away. When the same break exists on the base commit, the rule was already broken: say so in `summary`.

## Review it

- Read the assertion beside the invariant's text. A weaker or a neighbouring claim does not cover it.
- Read the generator. Name one ordinary input that breaks the rule in a plausible faulty version, and check that this input can be generated and is not rare.
- Check that a failure can be repeated, and that each failure found on the way has its own ordinary test.
- Check that it is a `property` check of its own whose command runs this test and no empty selection. When the ticket adds one inside the ordinary tests only, that is a finding, except where the ticket may not change the project file.
- A changed seed, fewer cases, narrower inputs or a removed saved input in an existing property test change what the ticket is judged by.

The rejection bar stays the same: a missing property test blocks only when acceptance or the owner's own request asks for one.
