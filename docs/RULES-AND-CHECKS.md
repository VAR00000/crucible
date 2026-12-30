# Checks, invariants and journeys

[Quality gates](SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation) · [How to write an invariant](WRITING-INVARIANTS.md) · [Check settings](REFERENCE.md#project-checks)

This guide is for owners of a project that Crucible builds. It helps you decide what to leave to a check, what to write down as an invariant and what to describe as a journey.

- **Checks** block. Use a static check for anything a tool can spot by reading the code, and a test for anything an example can prove. A [property test](PROPERTY-TESTS.md) tries a rule on hundreds of random inputs and shows its own result.
- **Invariants** are the rules. Use one for a promise that must hold everywhere and would hurt to break. Back it with a test when you can.
- **Journeys** describe what a person wants to do in your app, such as finding a product and paying for it. Use them for an app with a user interface. They are not rules: each gets a test, and your superagent can walk them as a user would.

- **Proofs** are for the very few rules where even one missed case would do real harm. [Lean 4](LEAN.md) then proves the rule for every case of a small model, and your code is compared with it.

![A pyramid. From the wide base to the narrow top: static checks, tests, invariants, proof.](images/checks-pyramid.svg)

Each layer adds to the ones below it and replaces none of them. A proven rule still needs its invariant and its tests, because the proof covers only the model. Most projects need no proof at all. Journeys stand beside the pyramid: they look at the whole app instead of one rule.

## The golden rules

1. **If a tool can see the break, use a check.** It gives the same answer every time.
2. **If breaking it would cost money, data or trust, and a new feature could break it by accident, make it an invariant.**
3. **Give the invariant a test too.** The test guards the cases you know. The invariant guards the ones nobody has thought of yet.
4. **If it matters for one feature only, it is not an invariant.** Put it in the request for that feature, and it gets an ordinary test.
5. **Keep the list of invariants for the whole project short, and give the others a scope.** Every ticket answers for an invariant without a scope, so a long list weakens each one. One with a scope costs only the tickets that touch it.
6. **If only a person using the app would notice, let the app be explored.** No check is written for a fault that nobody expected.

## What each one is

A static check is a spell-checker, a test is a rehearsal, and an invariant is a promise that every change must keep.

| | Static check | Test | Invariant |
| --- | --- | --- | --- |
| How it works | A tool reads the code without running it. | The code runs on an example and the result is compared. | The Developer gets the invariant, or its title when it applies to only part of the code, before building. The Verifier, a separate AI agent, then judges the change against it. |
| Typical example | Lint, type check, secret scan | "A 20% code on $50 gives $40" | "An order total is never negative" |
| Where it lives | `checks` in `crucible.json` | `checks` in `crucible.json` | `ARCHITECTURE.md` or `docs/invariants/*.md` |
| When it runs | On each ticket's change, before the Verifier looks | On each ticket's change, before the Verifier looks | When the Verifier reviews the change |
| If it breaks | The work goes back to the Developer. | The work goes back to the Developer. | The work goes back to the Developer. |
| Blind spot | It knows patterns, not meaning. | It covers only the examples you wrote. A [property test](PROPERTY-TESTS.md) tries many more. | An AI judges it, so it can miss something. |

Crucible treats static checks and tests the same way: both are commands that pass or fail. In the pyramid, property tests belong to the tests. They are a check of their own, so you see apart from the ordinary tests whether a rule held on inputs that nobody picked. An invariant is different because someone has to understand the code to judge it.

The Verifier must report on every invariant that applies to the change. A broken invariant or a missing report sends the work back, even if the Verifier passed everything else. A second way beside the one an invariant describes breaks it too, such as a second copy of the data, also when the text doesn't forbid it, unless you let that request change the invariant.

## Where journeys fit

Checks and invariants look at a change. A journey looks at the whole app through the eyes of the person who uses it. It says who they are, what they want, where they start, what done looks like and what must never happen. [An example](ENVIRONMENTS.md#4-let-the-superagent-explore-the-app-optional) shows the few lines it takes. Journeys live in `docs/journeys.md`, three to ten of them. Your superagent asks for them when you start a new app with a user interface.

A journey works in two ways:

| | Its test | Exploring |
| --- | --- | --- |
| What happens | A script goes through the main path of the journey. | Your superagent uses the app in a browser as that person would, reads what the pages say, and comes back later. |
| What it finds | A path that no longer works. | What nobody thought of: a text that is too long or unclear, something that is out of date when you come back, two pages that contradict each other, a page that doesn't fit a phone. |
| When | On each ticket's change, as one of the project's `checks`. | Only when you ask for it or schedule it. |
| If something is wrong | The work goes back to the Developer. | You get a report. It never holds up a delivery. Each bug that happens twice becomes a planned request, and you decide whether to start it. Texts that are only unclear or too long stay in the report until you ask for a repair. |

A fault found while exploring gets a test with its repair, so from then on a check guards it. If it broke a promise that other features could break too, make that promise an invariant.

## How to decide

For a rule, ask these questions in order. What a user wants to do from start to end is a journey, not a rule.

1. **Can a tool see the break just by reading the code?** Use a static check and stop here. It does not need to be an invariant as well.
2. **Does it matter for one feature only?** Put it in that feature's request and stop here. It becomes one of the ticket's acceptance criteria: the Developer writes an ordinary test for it, and the Verifier checks it.
3. **Would breaking it cost money, data or trust, and could a future feature break it by accident?** If so, make it an invariant. If not, an ordinary test is enough.
4. **Can you name one example that breaks the invariant?** If you can, turn that example into a test. If the rule has many possible inputs, add a [property test](PROPERTY-TESTS.md), which tries hundreds of random ones. If no test could catch it, write down why only a review can. If you cannot name an example at all, the invariant is too vague, so rewrite it.
5. **Is it small and exact, and would one missed case do real harm?** Then a [Lean 4 proof](LEAN.md) can be worth its price, on top of the invariant and the test. You read and approve what it proves.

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
| "A visitor can find a product and pay for it" | That is a journey. Put it in `docs/journeys.md`. |
| "The app is easy to use on a phone" | No check can say so. Ask your superagent to explore the app at phone size. |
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

For a property test, ask: "Back REFUND-001 with a property test." The ticket writes it and adds it as a check of its own. [Set it up step by step](PROPERTY-TESTS.md#set-it-up)

## How to add an invariant

Ask your superagent in plain words: "Add an invariant: an order total is never negative. Back it with a test." It becomes a ticket like any other, and the invariant ends up in a file in `docs/invariants/`.

[How to write an invariant](WRITING-INVARIANTS.md) has a full example and shows how to find the right promises, word them, choose their scope and back them with a test. It has a list to check a draft against.

## Keeping the list healthy

The project page of the dashboard has an [Invariants section](REFERENCE.md#invariants-section). Its **Health** tab covers the last 30 days and shows when an invariant should move.

| What you see | What it means | What to do |
| --- | --- | --- |
| **Sent back often** | The invariant sent at least two deliveries back in 30 days. | Open it to see why. Then ask your superagent for a check named after it, or for a clearer text. |
| **Applied often, never sent anything back** | The invariant applied at least five times and caught nothing. | Ask whether you still need it. A quiet invariant may simply be working. |

If a static check now covers an invariant completely, ask to take the invariant off the invariant list. The check keeps enforcing it.

Changing or removing an invariant is your decision. When a request conflicts with an invariant, Crucible asks whether to keep the invariant or change it. If that shows up only while a ticket runs, the answer on its card names the invariant it changes, or you can [name the invariant yourself](REFERENCE.md#change-an-invariant-on-a-running-ticket).
