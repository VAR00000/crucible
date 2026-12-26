# Static checks and invariants

[Quality gates](SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation) · [Invariant format](REFERENCE.md#architecture-invariants) · [Check settings](REFERENCE.md#project-checks)

This guide is for owners of a project that Crucible builds. It helps you decide what to write down as an invariant and what to leave to a static check or a test.

Use a static check for anything a tool can spot by reading the code. Use an invariant for a promise that must hold everywhere and would hurt to break. Back every invariant with a test when you can.

## The golden rules

1. **If a tool can see the break, use a check.** It gives the same answer every time.
2. **If breaking it would cost money, data or trust, and a new feature could break it by accident, make it an invariant.**
3. **Give the invariant a test too.** The test guards the cases you know. The invariant guards the ones nobody has thought of yet.
4. **If it matters for one feature only, it is not an invariant.** Put it in the request for that feature, and it gets an ordinary test.
5. **Keep the invariant list short.** All the invariants share limited space in the agents' instructions, so a long list weakens each one.

## What each one is

A static check is a spell-checker, a test is a rehearsal, and an invariant is a promise that every change must keep.

| | Static check | Test | Invariant |
| --- | --- | --- | --- |
| How it works | A tool reads the code without running it. | The code runs on an example and the result is compared. | The Developer gets the invariant before building. The Verifier, a separate AI agent, then judges the change against it. |
| Typical example | Lint, type check, secret scan | "A 20% code on $50 gives $40" | "An order total is never negative" |
| Where it lives | `checks` in `crucible.json` | `checks` in `crucible.json` | `ARCHITECTURE.md` or `docs/invariants/*.md` |
| When it runs | On each ticket's change, before the Verifier looks | On each ticket's change, before the Verifier looks | When the Verifier reviews the change |
| If it breaks | The work goes back to the Developer. | The work goes back to the Developer. | The work goes back to the Developer. |
| Blind spot | It knows patterns, not meaning. | It covers only the examples you wrote. | An AI judges it, so it can miss something. |

Crucible treats static checks and tests the same way: both are commands that pass or fail. An invariant is different because someone has to understand the code to judge it.

The Verifier must report on every invariant that applies to the change. A broken invariant or a missing report sends the work back, even if the Verifier passed everything else.

## How to decide

Ask these questions in order.

1. **Can a tool see the break just by reading the code?** Use a static check and stop here. It does not need to be an invariant as well.
2. **Does it matter for one feature only?** Put it in that feature's request and stop here. It becomes one of the ticket's acceptance criteria: the Developer writes an ordinary test for it, and the Verifier checks it.
3. **Would breaking it cost money, data or trust, and could a future feature break it by accident?** If so, make it an invariant. If not, an ordinary test is enough.
4. **Can you name one example that breaks the invariant?** If you can, turn that example into a test. If no test could catch it, write down why only a review can. If you cannot name an example at all, the invariant is too vague, so rewrite it.

Taste that no tool can check, such as the tone of error messages, belongs in `AGENTS.md`. The agents read it as guidance.

## Examples from an online shop

### Static checks

| What must hold | Why a tool is enough |
| --- | --- |
| No passwords or API keys in the code | A secret scanner such as gitleaks looks for them. |
| Compare with `===`, never `==` | A lint rule sees every one. |
| A value that can be missing is handled before it is used | A strict type checker refuses the code. |
| Pages never talk to the database directly | Imports are visible in the code, so a lint rule on imports catches it. |

### Ordinary tests

These come from the request for the feature. The Developer writes the test with the code.

| What must hold | Why a test is enough |
| --- | --- |
| A 20% code on a $50 order gives $40 | There is one input and one right answer. |
| The order export starts with a header row | It concerns one feature and is easy to check on a sample file. |

### Invariants with a test

| Invariant | What could break it later | The test |
| --- | --- | --- |
| An order total is never negative | A new discount, refund or gift card | A $20 code on a $15 order gives $0. |
| The same payment is charged once | A retry, a double click or a second payment route | Send the same payment twice and see one charge. |
| A customer sees only their own orders | Any new page, export or API | Customer A asks for customer B's order and is refused. |
| A sent invoice is never edited; a correction is a new invoice | An "edit invoice" button or a cleanup script | Try to change a sent invoice and see it refused. |

### Invariants only a review can judge

"Every change in how the shop works updates its help pages in the same change" is one. A test can notice that an entry is missing, but not whether the text is right. Keep invariants like this rare.

### Neither

| Idea | What to do instead |
| --- | --- |
| "The code should be clean" | Turn on lint for what a tool can see, and put the rest in `AGENTS.md`. |
| "The app is secure" | Split it into invariants that can break, such as "a customer sees only their own orders". |
| "We will add PayPal next month" | That is a plan, so send it as a request. |

## Why the important invariants need both

Here is how the two work together on "an order total is never negative".

1. You record the invariant, with a test that a $20 code on a $15 order gives $0.
2. A ticket changes discounts and breaks the invariant. The test fails, and the work goes back before the Verifier looks at it.
3. Later, a ticket adds refunds with its own calculation. The test still passes, because it only tries discount codes. Lint passes too, because the code is valid.
4. The Verifier has the invariant in front of it. It sees that a refund can push the total below zero and sends the work back.
5. The Developer moves the limit to the one place every total goes through and adds a refund test. From then on, a test guards that case too.

## How to add a static check

Ask your superagent: "Tell me which checks this project has and which you would add, and set up the ones I approve." To do it yourself, run the tool's command once to see that it passes, then add it in the project's folder:

```sh
crucible setup checks add lint -- npm run lint
```

This saves the check to `crucible.json`. Commit that file on your target branch. From then on, the check runs on every ticket's change. [Set up your project's checks](CHECKS.md) has every step.

## How to write a good invariant

You can ask your superagent for one in plain words: "Add an invariant: an order total is never negative. Back it with a test." The result looks like this, in `docs/invariants/orders.md`:

```markdown
# Orders

## ORDER-001

An order total is never negative. Discounts, refunds and gift cards stop at zero.
Breaks when a $20 code on a $15 order gives -$5.
scope: src/orders/, src/refunds/, src/gift-cards/
check: ORDER-001 totals test (fast)
```

Give the test its own entry under `checks` in `crucible.json`, named after the invariant:

```json
{"name": "ORDER-001 totals test", "executable": "npm", "args": ["run", "test:order-totals"]}
```

**The `check:` line does not run anything.** It is a note for readers. A check in `crucible.json` runs the test. If your whole test suite is already a check, a new test in it blocks a broken change. The separate entry is what lets the dashboard show that this invariant is proved, so start its name with the invariant's ID (`Invariant 3` for a numbered invariant in `ARCHITECTURE.md`).

- **Say what must be true, not how to build it.** Write "an order total is never negative", not "call `clampTotal()` in checkout".
- **Put the whole invariant in the first sentence.** Crucible gives the agents up to 600 characters per invariant and 9,000 for all invariants together. Past that it cuts later sentences first and points to the full text.
- **Name one way it breaks.** This shows the Verifier what to look for.
- **State the exceptions.** "Orders are never deleted" will block the feature that erases a customer's data on request, unless the invariant allows it.
- **Scope it to every folder that can break it,** not only the one where it is implemented. An invariant without a `scope:` line applies to every ticket.
- **Break the code on purpose once and watch the test fail.** A test that cannot fail guards nothing.

## Keeping the list healthy

The project page of the dashboard has an [Invariants section](REFERENCE.md#invariants-section). Its **Health** tab covers the last 30 days and shows when an invariant should move.

| What you see | What it means | What to do |
| --- | --- | --- |
| **Worth a real check** | No passing check proves the invariant, and it sent work back at least twice. | Ask your superagent for a check named after the invariant. |
| **Applied often, never sent anything back** | The invariant applied at least five times and caught nothing. | Ask whether you still need it. A quiet invariant may simply be working. |

If a static check now covers an invariant completely, ask to take the invariant off the invariant list. The check keeps enforcing it.

Changing or removing an invariant is your decision. When a request conflicts with an invariant, Crucible asks whether to keep the invariant or change it. If that shows up only while a ticket runs, the answer on its card names the invariant it changes, or you can [name the invariant yourself](REFERENCE.md#change-an-invariant-on-a-running-ticket).
