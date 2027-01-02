# How to write an invariant

[Is it an invariant at all?](RULES-AND-CHECKS.md) · [Exact format](REFERENCE.md#architecture-invariants) · [Where to see them](REFERENCE.md#invariants-section)

An invariant is a promise that every change to your project must keep. This guide helps you find the promises worth writing down and word them so that the agents keep them. First read [Checks, invariants and journeys](RULES-AND-CHECKS.md) if you aren't sure whether you need an invariant or a check.

You don't have to write the file yourself. Tell your superagent the promise in plain words, and use this guide to judge what it shows you.

## What a good one looks like

This is `docs/invariants/orders.md`:

```markdown
# Orders

What must stay true about orders and their money.

## ORDER-001

**An order total is never negative.** Discounts, refunds and gift cards stop at zero.
Breaks when a $20 code on a $15 order gives -$5.
Exception: orders imported from the old shop keep the total they had there.
scope: src/orders/, src/refunds/, src/gift-cards/
check: ORDER-001 totals test (fast)
```

| Part | What it is for |
| --- | --- |
| `## ORDER-001` | The ID. Capital letters, a hyphen and digits. Checks, tickets and the dashboard refer to it, so it never changes. Use `##` for nothing else in the file: one wrong heading stops all the named invariants from loading, and Crucible reports it. |
| **The bold title** | The whole promise in one sentence. |
| The text | What the title can't hold: the cases it covers. |
| `Breaks when` | One real example of a break. |
| `Exception` | What is allowed all the same. Leave it out when there is none. |
| `scope:` | The folders and files whose changes must keep it. |
| `check:` | A note that names the test behind it. The line runs nothing. Leave it out until there is a test. |

Crucible acts on the ID, the title and the `scope:` line, and the dashboard shows the `check:` line. `Breaks when` and `Exception` are plain text for the agents.

## Find them

Start with three to five. Ask yourself:

- What would make you apologise to a customer, pay money back or call a lawyer?
- What went wrong before, and could go wrong again in a new place?
- What does everybody on the team know, but nobody has written down?
- Which data can you never get back once it is lost or changed?
- What do two parts of the app both rely on, such as how an amount or a date is stored?

A promise that you can only explain with "it's cleaner that way" is not an invariant.

## Write it in five steps

### 1. Put the whole promise in the title

For an invariant with a scope, the title is all that the Developer sees while it designs the change. It gets the full text when it hands in its work, before the review. In a project with many invariants, the plan is made from the titles too. So the title alone should stop both from going the wrong way.

| Weak title | Better title |
| --- | --- |
| **Mail rules.** | **Nobody who opted out gets a marketing mail.** |
| **Ledger integrity.** | **The ledger is append-only.** |
| **Handle payments carefully.** | **The same payment is charged once.** |

### 2. Say what must be true, not how to build it

"Call `clampTotal()` in checkout" stops being true with the next clean-up, and it says nothing about refunds. "An order total is never negative" holds however the code looks.

That can leave a gap. "Mails go out through the outbox" describes how the app works today. Does it also forbid a mail sent straight to the mail server, beside the outbox? Say so: "No mail goes out any other way, not even an urgent one." The Verifier treats a second way as a break in any case, but the Developer should know it before it builds.

### 3. Name one break and the exceptions

The example shows the Verifier what to look for. If you can't think of one, the promise is too vague.

Then look for the honest exceptions. "Orders are never deleted" blocks the feature that erases a customer's data on request. Think of a change you would want next year and ask whether the invariant would forbid it.

Words such as "always", "never" and "every" are fine, but only if you mean them. Most first drafts promise more than the app does today. Ask your superagent to compare each sentence with the code before you approve it. If the app breaks the promise today, that belongs in a request to repair it, not in the invariant's text.

### 4. Choose the scope

| Leave the scope out | Give it a scope |
| --- | --- |
| It concerns every part of the project, such as "secrets are never written to a log". | It concerns one area, such as orders, mail or sign-in. |
| Every ticket answers for it. Keep these few. | Only tickets that change a file in the scope answer for it. You can have many. |

- List every folder that could **break** the promise, not only the one that keeps it. A new export can show the wrong customer's orders, although the access rule lives in `src/auth/`.
- Better one folder too many than one too few. When a ticket breaks the promise outside the scope, nobody has to check it there.
- Name only folders and files that exist, spelled exactly, with commas between them. End a folder with `/`.
- The reviewer checks an invariant without a scope against the whole change, every time. With a scope it also learns which of the changed files matter.
- Correct the scope when folders move. A path that doesn't exist makes the invariant apply to every ticket, and the dashboard shows **Scope typo: applies everywhere**.

### 5. Back it with a test

Turn the example from step 3 into a test and give it an entry of its own under `checks` in `crucible.json`. Name it with the ID alone, or with the ID, a space and a few words:

```json
{"name": "ORDER-001 totals test", "executable": "npm", "args": ["run", "test:order-totals"]}
```

The name is what links the check and its results to the invariant on the dashboard. `ORDER-001: totals` and `ORDER-001-totals` link to nothing. For a numbered invariant in `ARCHITECTURE.md`, use `Invariant 3` as the ID. If your whole test suite is already a check, a test in it blocks a broken change without its own entry; the dashboard then only can't show which test belongs to which invariant.

Break the code on purpose once and watch the test fail. A test that can't fail guards nothing.

One example guards one case. When the promise is about amounts, permissions, states or the order of events, ask for a [property test](PROPERTY-TESTS.md) too: it tries hundreds of random cases, and the dashboard shows its result beside the invariant. Your superagent [recommends one](PROPERTY-TESTS.md#set-it-up) when a new invariant needs it.

Some promises can't be tested, such as "every change in how the shop works updates its help pages". Write down why only a review can judge it, and keep these rare.

## Before and after

| First draft | What is wrong | Better |
| --- | --- | --- |
| The app must be secure. | Nobody can say what breaks it. | **A customer sees only their own orders.** Breaks when a page, an export or the API returns an order of someone else. Exception: support staff, whose access is logged. |
| Use `sendMail()` for all mails. | It names the code, not the promise. | **Nobody who opted out gets a marketing mail.** Breaks when a new reminder goes to every customer. Receipts and mails about the account are not marketing. |
| Invoices are never changed. | It forbids correcting a mistake. | **A sent invoice is never edited.** A correction is a new invoice that names the old one. A draft may change. |
| Bookings are kept in the book. | It says how it works, not what would break it. | **The book is the only place that holds bookings.** Breaks when a screen writes its own list of today's bookings. |
| Prices are stored in cents, rounded half up, shown with two decimals and in the customer's currency. | These are four promises. If one breaks, it isn't clear which. | **Every stored amount is a whole number of cents.** Give the others their own invariant if they matter that much, or a test. |

## When a request goes against an invariant

Sooner or later a request and an invariant can't both hold. "Send every customer a reminder of their basket" meets "nobody who opted out gets a marketing mail". Crucible then asks you, or a superagent that you gave owner authority. There are three good answers:

- **Keep the invariant.** The request gets smaller: customers who opted out get no reminder.
- **Add an exception.** The promise was too wide.
- **Change it.** Your business has changed.

For the last two on a ticket that is already running, [name the invariant in your answer](REFERENCE.md#change-an-invariant-on-a-running-ticket). Without its name, the ticket may not change it.

If the same invariant gets in the way again and again, look at why. Either its text is too wide, or it is doing its job.

## Check it before you approve it

- [ ] The title alone says what must hold.
- [ ] It says what must be true, not which function to call.
- [ ] It says what is forbidden, not only how things work today.
- [ ] It makes one promise.
- [ ] It names one break that could really happen.
- [ ] Each case that you would allow although the title forbids it is named as an exception.
- [ ] It is true for the app as it is today, or a ticket makes it true first.
- [ ] Its text stands nowhere else. `AGENTS.md`, `REVIEW.md` and other files only name its ID. `crucible architecture copies` finds repeated text, but not the same promise in quite different words.
- [ ] The scope has every folder that could break it, and only ones that exist, or there is no scope on purpose.
- [ ] A test fails when you break it, or the text says why only a review can tell.

## Ask your superagent

To start from nothing:

> Read this project and propose three to five invariants that protect money, data or trust. For each one, give me the title, one way it could really break, the exceptions you found in the code, the folders that could break it and the test you would write. Tell me where the code doesn't keep the promise today. Follow the guide "How to write an invariant" and change nothing until I approve.

To add one:

> Add an invariant: an order total is never negative. Back it with a test.

To check the ones you have:

> Go through our invariants with the guide "How to write an invariant". Show me which titles are vague, which ones only describe and forbid nothing, which scopes miss a folder and which ones a check could replace.

After that, the **Health** tab on the project page shows how they do. [Keeping the list healthy](RULES-AND-CHECKS.md#keeping-the-list-healthy) explains what to do about it.
