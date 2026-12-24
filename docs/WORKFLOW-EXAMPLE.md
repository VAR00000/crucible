# Worked example: Mia's bakery gets a pickup day

[Back to README](../README.md#documentation)

Mia runs a small bakery with an order page. Customers pick a cake and leave their name and phone number. Then they call, because nobody knows when the cake is ready.

Mia wants to fix that, and she does not write code. She has a chat with her **superagent**, the agent that runs Crucible for her. This page follows her through one afternoon.

> This is a real run, recorded on 24 December 2026. Mia and her shop were made up for it. The agents, their answers, the dashboard and the delivered code are real. The pictures show the parts that matter here.

<p><img src="images/workflow-example/shop-before.png" alt="The order page of the bakery: three cakes to choose from, a field for the name, a field for the phone number and an Order button" width="460"></p>

## 16:14: Mia says what bothers her

She types it into the chat the way she would tell a colleague. The superagent sees that something is missing, and asks before anything is built.

<p><img src="images/workflow-example/chat-request.png" alt="The chat. Mia asks for a pickup day on the order form, never on a closed day, and a page with the cakes to bake for each day. The superagent asks which days the bakery is closed and lists four choices." width="800"></p>

Mia answers: *"Sundays and Mondays. And I need two days to bake a cake, so nobody can collect it tomorrow. Two weeks ahead is far enough."*

The superagent writes all of this into a request and sends it to Crucible.

## 16:15: Crucible has a question

Inside Crucible, the **Orchestrator** plans the work. It read Mia's shop and found a few things still open, such as how the baking page should group the cakes. So it suggests a round of questions first.

On the **dashboard**, the question waits under **Needs you**. It is in Crucible's own words, which mean little to Mia:

<p><img src="images/workflow-example/dashboard-question.png" alt="The Needs you page of the dashboard with one card: the Orchestrator suggests a route and lists the possible answers. The last line says to answer in the superagent chat named bakery." width="800"></p>

She does not need to understand it. The superagent brings the same question to the chat in plain words:

<p><img src="images/workflow-example/chat-question.png" alt="The chat. The superagent explains three choices: proceed with a few questions, which it recommends, skip planning so that Crucible makes the small choices itself, or take another route." width="800"></p>

Mia is in a hurry: *"You know everything now, so no more questions please: build it directly."* Remember this answer. It comes back later.

## 16:16: Crucible builds, Mia bakes

From here on, nobody needs Mia. When she is curious, she opens the ticket on the dashboard and sees how far it is:

<p><img src="images/workflow-example/dashboard-building.png" alt="The ticket on the dashboard. Planning and Developer have a green tick, the Verifier is reviewing, both checks passed, and Merged is still open. On the right is the list of cases, such as: a pickup on a Sunday or Monday is rejected." width="800"></p>

| Step | What happens |
| --- | --- |
| **Planning** | The Orchestrator turns Mia's words into a ticket with a list of cases, on the right in the picture. "Never a day we are closed" became "A pickup on a Sunday or Monday is rejected." |
| **Developer** | An agent writes the code and its tests, in a copy of the shop. The real shop is not touched yet. |
| **Checks** | Crucible itself runs the shop's own checks on the new code. |
| **Verifier** | A second agent, which did not write the code, compares it with what Mia asked for. |
| **Merged** | Only when the Verifier and the checks agree does the code go into the shop. |

If the Verifier or a check finds a problem, the ticket goes back to the Developer, and Mia still has nothing to do. This time both passed at the first try.

## 16:19: Delivered

Five minutes after her first message, the superagent reports back:

<p><img src="images/workflow-example/chat-delivered.png" alt="The chat. The superagent says that the cake pickup feature is delivered, what Mia can do now, and that the 16 tests and the form-label check pass." width="800"></p>

It also asks her to place a test order herself, so she does. The order page now offers a pickup day. Sundays, Mondays and tomorrow are not in the list, and the shop also refuses them when somebody sends them another way.

<p><img src="images/workflow-example/shop-after.png" alt="The order page with the new Pickup day field, set to Tuesday 29 December 2026" width="460"></p>

## 16:21: Something is not right

Then Mia opens the page with the cakes to bake.

<p><img src="images/workflow-example/shop-bake-list-first.png" alt="The bake list. The first day on it is Sunday 27 December 2026." width="460"></p>

**It tells her to bake on a Sunday.** The bakery is closed on Sundays.

Nothing is broken. Mia needs two days to bake, so Crucible counted back two days from the pickup on Tuesday. How this page should group the cakes was exactly what the Orchestrator wanted to ask at 16:15, and Mia told it to decide by itself.

Changing it takes one more message: *"I tried it. The form is perfect. But the bake list tells me to bake on Sunday, and on Sunday we are closed. List the cakes under the day the customer collects them instead, I count back myself. Build it directly."*

It becomes a request of its own, with its own Developer, Verifier and checks. The dashboard shows it next to the delivered one:

<p><img src="images/workflow-example/dashboard-second-request.png" alt="The Projects page of the dashboard: the request Group the bake list by pickup day is running, and below it stands 1 request delivered." width="800"></p>

## 16:22: Done

One minute later the superagent writes again:

<p><img src="images/workflow-example/chat-delivered-again.png" alt="The chat. The superagent says that the bake list fix is delivered: each cake now appears under the day the customer collects it. The 16 tests and the label check pass, and it asks Mia to look at the page once." width="800"></p>

Mia looks, and this time the list is what she had in mind:

<p><img src="images/workflow-example/shop-bake-list-final.png" alt="The bake list, now with the cakes under their pickup days: Tuesday 29 December, Thursday 31 December and Saturday 2 January" width="460"></p>

Mia wrote four messages and no code. From the first message to the second delivery it took eight minutes.

By Crucible's own estimate, the agents that planned, built and checked both requests used 2.1 million tokens, about 40 US cents at list prices. The chat itself is not in that number. This is a very small shop, and the agents ran on Claude Haiku 5.5, the smallest Claude model. A bigger project or a bigger model takes longer and costs more.

## What to take from Mia

- **Say what bothers you, not how to build it.** The superagent asks for what is missing.
- **Answer the questions when the details matter to you.** You can skip them, but then Crucible decides, and you may want a second round.
- **Watch the dashboard, answer in the chat.** The dashboard shows where everything stands. Decisions are made in the chat.
- **Try the result.** "Delivered" means that it does what the request said and that your checks pass. Only you know if it is what you had in mind.

## Your own first request

[Install Crucible](INSTALL.md), open your superagent chat and type what you would tell a colleague.

To go deeper: [what your superagent may do](SUPERAGENT.md) · [every page of the dashboard](DASHBOARD.md) · [a ticket step by step](HOW-IT-WORKS.md#how-a-ticket-flows) · [how a request becomes tickets](SKILL-WORKFLOW.md)
