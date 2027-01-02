# Features

[Back to README](../README.md#what-it-does)

What Crucible does, one line each. Each name links to more detail.

## Ask and decide

- **[Superagent](SUPERAGENT.md#superagents):** ask for work in plain words, in your own Claude Code, Codex or Copilot chat. It starts the work, follows it and brings you what only you can decide.
- **[Permissions](SUPERAGENT.md#what-it-is-allowed-to-do):** you choose what the superagent may do on its own, up to acting fully as you. Everything it does is logged.
- **[Change of course](OPERATING.md#operating-crucible):** ask your superagent to pause, resume, re-plan or cancel running work, within the permissions you gave it.
- **[One superagent or several](SUPERAGENT.md#one-overall-superagent-or-one-per-project):** one chat for everything, or a separate one per project, each with its own permissions.
- **[Events, waking and reminders](SUPERAGENT.md#how-events-reach-it):** questions, warnings and finished work arrive in your chat, and a question that got lost comes again. With no chat open, Crucible can wake the superagent itself, and you can [schedule regular work](SCHEDULING.md) such as a daily health check.
- **[Guided setup](../README.md#get-started):** once the prerequisites are in place, one command installs Crucible, then your agent walks you through setting up each project.
- **[Exploring your app](ENVIRONMENTS.md#4-let-the-superagent-explore-the-app-optional):** on request or on a schedule, the superagent uses your app in a browser the way a user would, and plans a fix for each bug it can repeat, for you to start.
- **[Council](SUPERAGENT.md#experimental-council) (experimental):** let Codex and Copilot join a discussion in your Claude Code superagent chat, in a terminal or Herdr. Off until you turn it on. [Its limits](SUPERAGENT.md#limits)

## Plan

- **[Questions before work](HOW-IT-WORKS.md#intake-routes):** the Orchestrator settles what is unclear first, by asking you, looking up facts or trying a prototype, and writes down what "done" means.
- **[Tickets that fit together](HOW-IT-WORKS.md#how-a-ticket-flows):** a big request becomes several tickets with their dependencies, and independent ones run in parallel.
- **[New projects](REFERENCE.md#new-repositories-and-bootstrap):** start from an empty folder. The first ticket sets up the project's checks before feature work begins.
- **[Architecture invariants](HOW-IT-WORKS.md#what-steers-the-agents):** your written invariants and decisions guide every agent, and the Verifier reports on each invariant that applies.
- **[Issue trackers](INTEGRATIONS.md#ticket-trackers):** start from a GitHub issue or an Azure DevOps work item, which Crucible reads. Crucible assigns them to you when the work starts, asks first if a teammate already has one, shows on the issue or work item when it is started or blocked, and comments on them and closes them when the work lands.

## Build and review

- **[Separate worktrees](HOW-IT-WORKS.md#what-it-is-built-on):** every ticket is built in its own Git worktree, so parallel work never mixes.
- **[Test-first development](HOW-IT-WORKS.md#skills-by-role):** the Developer writes a failing test before the change and keeps the proof of both runs.
- **[Independent review](SETTINGS.md#roles-models-and-personas):** a separate Verifier judges the committed result against the ticket. Up to three can review the first attempt.
- **[Automatic repair](HOW-IT-WORKS.md#how-a-ticket-flows):** rejected work goes back to the Developer, up to a limit you set. A failed check is confirmed first, and repairs stop as soon as one brings the work no closer. A ticket that stays stuck comes to you with a proposed way forward.
- **[Any mix of models](SETTINGS.md#roles-models-and-personas):** give each role its own CLI, model and effort, so one provider's model can check another's work.
- **[Joint merges](REFERENCE.md#overlapping-tickets):** tickets that turn out to change the same files can be merged, reviewed and checked as one. Overlaps known at planning run one after the other.
- **[Security review](REFERENCE.md#security-review):** when planning calls for one, for example because the work touches secrets or untrusted input, the review must show evidence for each risk it named.
- **[No gaming the checks](REFERENCE.md#changes-to-what-a-ticket-is-judged-by):** when a Developer changes existing tests, a benchmark, or a build or check setting, the Verifier must approve that change by name.
- **[Your review guide](HOW-IT-WORKS.md#what-steers-the-agents):** a `REVIEW.md` in your project tells the Verifier where to look.
- **[Codebase Memory](INTEGRATIONS.md#codebase-memory-mcp):** an optional index helps agents find functions and their callers in larger repositories.
- **[Hosted Developers](HOSTED-DEVELOPERS.md):** optionally build in Claude cloud, Codex cloud or Copilot. The result is still checked on your machine.

## Check before delivery

- **[Your own checks](CHECKS.md):** the tests, lint, coverage, property tests and mutation testing you configure run on a clean checkout, and nothing that fails them is delivered.
- **[Property tests](PROPERTY-TESTS.md):** for a rule about amounts, permissions, states or order, the agents write a test that tries hundreds of random inputs. It is a check of its own, with its result beside the rule.
- **[Lean 4 proofs](LEAN.md):** prove your few critical rules in small models and compare your real code with them on every ticket. Off until you ask for it.
- **[Chosen for you](REFERENCE.md#chosen-for-you):** every delivery names what the agents settled without asking you, with the alternative, and marks what is hard to undo later.
- **[Hosted CI](HOSTED-CI.md):** delivery can also wait for your pipeline on GitHub Actions or Azure Pipelines to pass.
- **[Real environments](ENVIRONMENTS.md):** run checks against a test or staging system and investigate problems there, within the access you set.
- **[Running-app check](REFERENCE.md#running-app-check):** the Verifier also looks at screenshots or output of the running app, and a pull request you ask for can show the screenshots. Off until you turn it on.
- **[Final review](REFERENCE.md#stage-conformance-review):** a goal with several tickets ends with one review of the whole result, and up to five places where it drifted from your architecture become follow-up tickets.

## Watch

- **[Dashboard](DASHBOARD.md#the-dashboard):** every goal and ticket as it happens, with its current step, its full story and what it cost.
- **[Needs you](DASHBOARD.md#needs-you):** one list of everything that waits for your decision, with the possible answers. You answer in your superagent chat.
- **[Project map](DASHBOARD.md#projects):** each project as one graph you move and zoom, on desktop and phone: what is done, what runs now, what comes next and what waits for you.
- **[Knowledge graph](DASHBOARD.md#knowledge):** Crucible connects your project's areas, decisions, rules, checks, proofs, user journeys and terms using the files in your repository. See why a rule exists, which checks and proofs guard it and what a change affects.
- **[Recommendations](DASHBOARD.md#recommendations):** for each project, the features it does not use yet, what each one gives and what to tell your superagent.
- **[Usage report](DASHBOARD.md#usage):** where the tokens went, by project, ticket, role and model, with trends, comparisons and the tickets worth a look.
- **[Phone app and notifications](PHONE.md):** the same pages on your phone, with a push when something needs you.
- **[Agents in Herdr](INTEGRATIONS.md#agent-terminals):** when your superagent chat runs in Herdr, the Developers and Verifiers at work are listed under it, and a click opens their terminal.
- **[Project invariants](REFERENCE.md#invariants-section):** on each project's page, every invariant, how it is enforced and what it caught recently. [Invariant or check?](RULES-AND-CHECKS.md) helps you choose.

## Run it

- **[Survives restarts](REFERENCE.md#dashboard-autostart):** running work continues after a restart, a crash or a power cut. A step that was cut off runs again.
- **[Budgets and capacity](SETTINGS.md#budgets-capacity-and-time):** limit tokens or dollars per goal and per day, and how much runs at once. Work pauses at a limit.
- **[Feature branch delivery](OPERATING.md#deliver-follow-ups-to-one-pull-request):** collect several goals on one branch for a single pull request.
- **[Pull request on request](OPERATING.md#ask-for-a-pull-request):** say in your request that you want a pull request on GitHub or Azure DevOps. The dashboard says that it is still to come, then links it and shows when it is merged.
- **[Stable and canary releases](OPERATING.md#stable-and-canary-releases):** choose how early you get changes. An update carries running goals over, or names the ones that must finish first. Afterwards your superagent tells you what is new.
- **[Health check](REFERENCE.md#commands):** `crucible doctor` finds problems in the installation, and `--fix` repairs what it can.
- **[Standard Windows accounts](INSTALL.md#non-admin-windows-account):** Crucible runs without admin rights and lists the few one-time steps that need an administrator.
