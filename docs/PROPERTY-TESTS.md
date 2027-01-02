# Property tests

[Back to docs](README.md)

An ordinary test checks examples that somebody picked. A property test states a rule, such as "refunds never add up to more than the payment", and tries hundreds of random inputs to break it. It finds the case that nobody thought of.

Each property test is a check of its own, like lint and coverage. You see its result separately on every ticket, next to the rule it protects.

## When it is worth it

| Good for | Not for |
| --- | --- |
| Amounts and limits: totals, refunds, stock | How something looks or reads |
| Permissions: who may see or change what | A rule that a tool can check by reading the code |
| States: cancel, retry, undo and redo, in any order | A handful of known cases. List them in an ordinary test. |
| Reading and writing data: what is saved comes back the same | |

## Set it up

| | You do | The ticket does |
| --- | --- | --- |
| 1 | Ask: "Back REFUND-001 with a property test: refunds never add up to more than the payment." | Adds the library when the project has none, such as [fast-check](https://fast-check.dev) for JavaScript or [Hypothesis](https://hypothesis.readthedocs.io) for Python. |
| 2 | | Writes the test and breaks the code on purpose once, to see that the test notices. |
| 3 | | Adds the test to `crucible.json` as a check of its own. It already runs on this ticket, and the ticket is delivered only when it passes. |
| 4 | [Approve the new check](CHECKS.md#4-commit-then-run-them-once) once, if your superagent may start work for the project. | |

You don't have to ask. When a request touches an [invariant](WRITING-INVARIANTS.md) that examples can't cover well, the plan can ask for a property test itself. You see it in the ticket's acceptance criteria.

Your superagent also recommends one when an invariant is added, if random inputs could find a break that examples miss. It does so when it proposes or records an invariant for you, and after a delivery for invariants that came in since the delivery before it, also ones you wrote by hand. It says which input examples would miss, and no work waits for your answer. If you say no, it notes that in the invariant's text, and nobody offers or plans one for it again.

`crucible setup status` suggests property tests, with the library for your stack, until the project has one.

## Or set it up yourself

This example is JavaScript. The steps are the same in any language.

**1. Add the library.**

```sh
npm install --save-dev fast-check
```

**2. Write the test** in a folder that your ordinary tests don't use, here `properties/refund.js`:

```js
import test from 'node:test';
import * as fc from 'fast-check';
import {refund} from '../refund.js';

const cents = fc.nat({max: 1000});

test('REFUND-001 refunds never add up to more than the payment', async () => {
  await fc.assert(fc.property(cents, fc.array(cents), (paid, requests) => {
    let refunded = 0;
    for (const asked of requests) refunded += refund(paid, refunded, asked);
    // Never more than was paid, and never less than the customer may get back.
    return refunded === Math.min(paid, requests.reduce((sum, asked) => sum + asked, 0));
  }), {seed: Number(process.env.TEST_SEED ?? 1), numRuns: 500});
});
```

The second half of the comparison matters. Without it, code that never refunds anything would pass too. Keep the `await`: without it, a broken rule can look like a passed test.

**3. Save it as a check.** Start the name with the invariant's ID, which links the two on the dashboard.

```sh
crucible setup checks add "REFUND-001 property test" --property -- node --test properties/refund.js
```

This adds an entry to `crucible.json`:

```json
{"name": "REFUND-001 property test", "kind": "property", "executable": "node", "args": ["--test", "properties/refund.js"]}
```

It takes the same [fields](REFERENCE.md#project-checks) as any other command, such as `tier` and `timeoutMs`. It needs the library, so an earlier check or the command itself has to [install your packages](CHECKS.md#2-add-tests-and-lint).

**4. Commit, verify and approve,** as for [every check](CHECKS.md#4-commit-then-run-them-once). Then [break the rule on purpose](CHECKS.md#5-see-that-a-check-can-fail) once and see it fail. With `Math.min(asked, paid)` in place of `Math.min(asked, paid - refunded)`, the test above answers:

```text
Error: Property failed after 1 tests
{ seed: 1, path: "0:1:0:0:...", endOnFailure: true }
Counterexample: [1,[1,1]]
```

A payment of 1 cent and two requests of 1 cent each: the smallest case that breaks the rule.

## Where you see the result

| Place | What it shows |
| --- | --- |
| The ticket, **Check results** | A line of its own, such as `REFUND-001 property test (clean checkout) · passed in 2 s`. |
| The project page, **Invariants** | The invariant REFUND-001 with the check behind it and its last result. |
| The project page, **Invariants**, **Health** | Each property test with its own label in the list of checks. The **Property tests** box says how often each one ran in the last 30 days and whether it failed. |
| The project page, **Invariants**, **Deliveries** | The property tests' result for each delivery, beside coverage and mutation. |

A project without one shows **Property tests: not set up for this project**.

## What the result means

| Result | What it means | What happens |
| --- | --- | --- |
| Passed | None of the inputs it tried broke the rule. | The ticket goes on. |
| Failed | There is a real input that breaks the rule. The check's output names it and the seed. | Nothing is delivered. The Developer repairs the code and keeps that input as an ordinary test. |
| Failed, and the input can never happen | The test tries something impossible. | The Developer corrects the inputs and says why. The Verifier has to agree. |

## Why it stands apart from the ordinary tests

- **It answers another question.** Ordinary tests say that the cases you know still work. A property test says that a rule holds for cases nobody listed. "Tests failed" would hide which of the two happened.
- **It belongs to a rule.** With its own result, you see for each invariant whether something tests it, and when that last passed.
- **It can't disappear quietly.** Removing the check, its test or a saved failing input, or trying fewer inputs, counts as [changing what the ticket is judged by](REFERENCE.md#changes-to-what-a-ticket-is-judged-by). The Verifier has to approve it.

The Verifier also judges the test itself: does it say what the rule means, and could its inputs break it?

## Why it doesn't fail at random

A test that fails only sometimes is worse than none. So the agents fix the starting number of the random inputs, the **seed**: the same commit always gets the same inputs and the same result. A failure prints the seed and the input, so it can be repeated.

The price is that the test tries the same inputs every time. While building, the Developer also tries other seeds. You can too: `TEST_SEED=7 node --test properties/refund.js`.

## What it does not show

It tries many inputs, not all of them. For the very few rules where one missed case would do real harm, add a [Lean 4 proof](LEAN.md). Its comparison with your real code can use random inputs too.
