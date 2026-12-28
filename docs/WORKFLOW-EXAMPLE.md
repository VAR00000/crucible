# Worked example: refunds in an order service

[Back to README](../README.md#documentation)

One feature, from the first message to the delivered commit. You see what you type, where Crucible stops to ask you, and what it checks before it touches your branch.

> This is a real run, recorded on 24 December 2026. The order service is a small sample project made for it. The chat, the dashboard, the commits and the numbers are from the run. The pictures show the parts that matter here.

## The project

A TypeScript service that takes orders for a web shop and captures their payments. Every movement of money is an entry in an append-only ledger. The team wrote down three [invariants](RULES-AND-CHECKS.md), which no change may break:

| Invariant | What it says |
| --- | --- |
| `ORDER-001` | Money paid back for an order never exceeds the money captured for it. |
| `PAY-001` | One business operation moves money at most once, also when a client retries. |
| `ACCESS-001` | A customer can see and change only their own orders. |

Four checks run on every change: `types`, `module boundaries`, `tests` and `PAY-001 charge once`, a test that guards one of the invariants. The project's `AGENTS.md` tells every agent to compare a request with the invariants first.

## 1. The request

You write to your **superagent**, the agent that runs Crucible for you, in a normal chat. The request asks for a refund endpoint, and for a goodwill bonus on top.

<p><img src="images/workflow-example/chat-request.png" alt="The chat. The request: add POST /orders/:id/refunds for support only, partial and repeated refunds, each recorded in the ledger, and up to 10 EUR more than the customer paid. The superagent answers that the goodwill rule conflicts with ORDER-001 and offers three choices: keep the invariant, change the invariant, or handle goodwill as a separate credit." width="820"></p>

The bonus breaks `ORDER-001`, so nothing is built yet. Which of the two gives way is your decision. The answer here: *"Option 1, keep ORDER-001. Back it with a test, including two refunds at the same moment."*

The last lines of the picture matter too. The request said nothing about retries or simultaneous refunds. The superagent added both, because `PAY-001` and `ORDER-001` require them.

## 2. Plan, build, review

The superagent sends the request with ten acceptance criteria. From here on, the agents work without you, and the dashboard shows each step:

<p><img src="images/workflow-example/dashboard-ticket.png" alt="The delivered ticket on the dashboard. The pipeline shows Planning 36 seconds, Developer 2 minutes 38 seconds, Verifier 1 minute 19 seconds, Checks with four passed checks, and Merged. The column on the right lists the spend and three findings of the Verifier." width="820"></p>

| Step | What happens |
| --- | --- |
| **Planning** | The **Orchestrator** turns the request into a ticket with a closed list of cases, such as "a refund that would exceed what is left is refused". |
| **Developer** | An agent writes the code, the tests and the documentation in its own Git worktree. Your branch does not change. |
| **Checks** | Crucible itself runs your four checks on the commit. An agent's word that they pass does not count. |
| **Verifier** | A second agent, which did not write the code, reviews it against the request, the cases and the invariants. |
| **Merged** | The commit reaches `main` only when the checks and the Verifier have passed. For another target branch the step is called **On** and that branch's name. |

A failed check or a rejected review sends the ticket back to the Developer. Here everything passed in the first round. The Verifier still left three notes under **Findings**, such as a missing test for a refused key that is sent again.

## 3. The report, and what it reveals

Six minutes after the first message, the superagent reports the delivery:

<p><img src="images/workflow-example/chat-delivered.png" alt="The chat. The superagent reports commit 74c146e, what changed, the checks it ran and the result of the Verifier. The first point says that a refund is recorded as a negative ledger entry with no provider call." width="820"></p>

The first point says **"no provider call"**. The ledger records the refund, but nobody pays the money back. The request never mentioned the payment provider, and all agents took it literally. That is why the report is worth reading: Crucible checks a change against what you asked for, and only you know what you left out.

## 4. The second request

So you say what is missing: call the provider, answer 502 when it fails, and let the client retry. This time the superagent stops at `PAY-001`:

<p><img src="images/workflow-example/chat-second-request.png" alt="The chat. The follow-up request asks to call PaymentProvider.refund before the ledger entry is written and to allow a retry with the same key after a 502. The superagent answers that this conflicts with PAY-001, because a retry after a timeout could refund twice, and offers three ways to handle it." width="820"></p>

If the provider pays and the answer gets lost, a retry pays twice. The answer: *"Option 1, keep PAY-001. The provider supports idempotency keys: it returns its first result for a repeated key. Pass ours on."*

The request also has to keep `ORDER-001` true while a call to the provider is running. The Developer solved it by holding the amount before the call starts:

```ts
const held = this.#held.get(order.id) ?? 0;
if (this.#ledger.balance(order.id) - held < amountCents) {
  throw new ServiceError(409, 'REFUND_EXCEEDS_CAPTURED', 'The refunds would exceed the captured amount.');
}
this.#held.set(order.id, held + amountCents);
```

One of the new tests starts a slow refund of 30.00 on an order of 40.00, sends a second one of 15.00 while the first is still running, and expects a 409 without a second call to the provider.

## 5. Delivered, with open points

Ten minutes later the second commit is on `main`. The project now has 27 tests instead of 8. On the project page of the dashboard, **Compare** under **Invariants** shows how each invariant did in both deliveries:

<p><img src="images/workflow-example/dashboard-rules.png" alt="The invariants under Compare on the dashboard. ORDER-001, PAY-001 and ACCESS-001 each have two green ticks, one per delivery. PAY-001 is guarded by the Verifier and a check, the other two by the Verifier." width="820"></p>

The Verifier judges every invariant. `PAY-001` is marked **Verifier + check** because a check with its name also runs on every change. `ORDER-001` has tests now too, but no check is named after it. [Give its test an entry of its own](WRITING-INVARIANTS.md#5-back-it-with-a-test) and it gets the same mark.

The Verifier passed the change and again wrote down what it would look at next:

<p><img src="images/workflow-example/dashboard-findings.png" alt="The findings of the Verifier: the same key used on two orders reaches the provider unchanged, so a provider that looks at the key alone would return the first result and the second refund would be recorded unpaid; the provider call has no timeout; a provider error leaves no log line." width="420"></p>

The first one is worth another message before this goes live: *"Send the order ID as part of the provider's key."* A passed review means that the change does what was asked and breaks no invariant. It does not mean that nothing is left to decide.

## The run in numbers

| | First request | Second request |
| --- | --- | --- |
| Your messages | 2 | 2 |
| Planning | 36 s | 1 min 17 s |
| Developer | 2 min 38 s | 6 min 29 s |
| Verifier | 1 min 19 s | 1 min 16 s |
| Repair rounds | 0 | 0 |
| Tokens | 1.3 million | 3.1 million |
| Estimated cost | US$0.29 | US$0.45 |

The agents ran on Claude Haiku 5.5, the smallest Claude model, at low effort. The cost is Crucible's estimate at list prices and leaves out the superagent chat. A larger project or model takes longer and costs more.

## What to take from it

- **Write your invariants down first.** Both conflicts were found before any code was written, because the invariants were in the repository.
- **Decide in the chat, follow along on the dashboard.** Crucible asks you only for decisions that are yours.
- **Read the report and the findings.** They show what your request left out.

To try it, [install Crucible](INSTALL.md) and tell your superagent: "Add an invariant: an order total is never negative. Back it with a test."

More: [invariants and checks](RULES-AND-CHECKS.md) · [what your superagent may do](SUPERAGENT.md) · [every page of the dashboard](DASHBOARD.md) · [a ticket step by step](HOW-IT-WORKS.md#how-a-ticket-flows)
