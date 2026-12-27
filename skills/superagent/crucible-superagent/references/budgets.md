# Cost budgets and budget holds

Crucible records what every agent turn spends and attributes it to the goal, ticket, role, repair round, project and UTC day. Dollar amounts are always estimates from reported tokens at list prices, never a bill. Budgets are optional limits in `costBudgets`: per goal (`goal`), per project per UTC day (`projectDay`) and per machine per UTC day (`machineDay`, global file only), in tokens, dollars or both. `roleShares` gives a role a fraction of the goal limit.

## Where the owner sees spend

- The ticket detail's **Spend** section: the ticket's spend and each repair round's, so an expensive loop shows before its round cap. A goal's detail shows the whole goal and each ticket.
- The Project page: spend over 7 or 30 days, today against the project and machine limits, and each goal against its limit.
- The dashboard's **Usage** page: tokens, estimated cost and agent time of every project in this installation by period, project, ticket, role, model and activity, with **Optimization** for tickets worth a look. It is read-only and uses only recorded data. When the owner wants an analysis, ask for its **Export → Full analysis (JSON)**. A flagged ticket is a reason to read its rounds, not proof that tokens were wasted. A ticket's **Usage** tab lists every run.
- `crucible status --json` → `cost`: the same numbers per goal, ticket and repair round.

Each total names runs that finished with **usage unknown** (the provider reported nothing, so the real spend is higher) and runs still **in flight** (not reported yet; **not finished** on the dashboard, also while one waits for its provider). A total marked **partly unknown** misses some usage too, for example the last output of a Claude worker that was stopped.

## Planning within a budget

With a limit set, the Orchestrator's planning turn names the limit and the spend so far. It plans within what is left and says in its reply when a plan probably needs more, offering a smaller first ticket or a higher limit. Pass that warning to the owner before the goal starts.

## At 80 % and at the limit

At 80 % of a limit the dashboard shows a warning that names the request, and watchers get a banner event. A request's own warning goes when the request ends. At the limit no new agent turn starts in that scope; running turns finish, and the goal is held for the owner under Needs you (**Cost budget reached**) with the spend so far and the reason. You get a `needs-owner` event for it; it has no offered answers, only the two ways out below. A `crucible intake` whose planning turn is held ends at once with the reason in `need`: the request is saved, so do not send it again. While a ticket waits for its budget and nothing of it runs, another request can take its place on the computer; after the Re-check it runs beside that one, so there can be one ticket more than the limit for a while.

When you report a budget hold, name the recorded spend, the usage-unknown runs and the in-flight runs, and offer the owner two ways out:

1. **Raise the limit and Re-check.** The owner raises the limit (`crucible setup budget --goal <limit> --day <limit>`; when they tell you the new limit in the chat and you hold owner authority for that project, run it with `--project <id> --as <name>`: the brief's `commands` hold it ready with the suggested number, and the answer below it; or `costBudgets` in `crucible.json`), then answer the event with `{"answer":"recheck","reason":"<the limit the owner raised>"}`. `crucible recheck --intake <goal> --reason "<the limit the owner raised>" --as <name>` does the same, with or without `--event <event>`. The held work resumes. Offer a number at once: the hold carries a **Suggested answer** (`crucible superagent resume`, the brief's `wayOut`, or `need.suggestedAnswer` of a held `crucible intake`), which is what is used now plus room for each request that waits. Two requests held by one daily limit get the same suggestion, so set it once and re-check both. When their answer carries a number, such as "raise the limit of each request to 1,500,000 tokens, then go on", set it and re-check at once, without asking again.
2. **Stop.** The owner cancels the goal; delivered tickets stay delivered.

Never raise a limit yourself, and never re-check a budget hold without the owner's new limit: the same limit holds again at once.
