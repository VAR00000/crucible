# Crucible documentation

Start with the [README](../README.md): what Crucible does and how to install it.

| Document | Purpose |
| --- | --- |
| [Install with an agent](INSTALL-WITH-AGENT.md) | The instructions that your coding agent follows to install Crucible. |
| [Install, update and uninstall](INSTALL.md) | Setup in a terminal, requirements, updates and removal. |
| [Tested on three hard projects](test-runs/HARD-PROJECTS.md) | What Crucible delivered, graded with checks it never saw. |
| [Ten days of real use](test-runs/TEN-DAYS.md) | Everyday work on Azure DevOps and GitHub, with everything that can go wrong. |
| [Ten days again, on 1.5.4](test-runs/TEN-DAYS-AGAIN.md) | The same days on a new version: what was delivered and right, and a hard task built for the fifth time. |
| [All features](FEATURES.md) | What Crucible does, one line each. |
| [How Crucible works](HOW-IT-WORKS.md) | The parts, a ticket step by step, the engineering method and what steers the agents. |
| [Superagents](SUPERAGENT.md) | What your superagent does, how events reach it and what it may do. |
| [Scheduling](SCHEDULING.md) | Set up a one-time or recurring reminder, test delivery and troubleshoot a missed run. |
| [The dashboard](DASHBOARD.md) | Every page and status word. |
| [Phone and notifications](PHONE.md) | Open the dashboard on your phone and get a push when something needs you. |
| [Checks](CHECKS.md) | Set up tests, lint and coverage, and see that they can stop a bad change. |
| [Property tests](PROPERTY-TESTS.md) | Test a rule on hundreds of random inputs: set it up, see its own result, know what it means. |
| [Lean 4 proofs](LEAN.md) | Prove critical rules, and stop every later change that breaks one. |
| [Hosted CI](HOSTED-CI.md) | Make delivery wait for your GitHub Actions or Azure Pipelines run. |
| [Real environments](ENVIRONMENTS.md) | Connect a preview or test system, run checks on it and let the superagent try your app. |
| [Hosted Developers](HOSTED-DEVELOPERS.md) | Let Developers work in Claude cloud, Codex cloud or Copilot. |
| [Settings](SETTINGS.md) | Quality gates, models, budgets, limits and the configuration table. |
| [Operating Crucible](OPERATING.md) | Daily use, updates, stable and canary releases, and setup by hand. |
| [Worked example](WORKFLOW-EXAMPLE.md) | Follow one real feature from the request to the delivered commit, with pictures. |
| [Intake and engineering methods](SKILL-WORKFLOW.md) | How a request becomes tickets, with examples for [new projects](skill-workflow/NEW-PROJECTS.md), [features](skill-workflow/FEATURES.md), [bug fixes](skill-workflow/BUGFIXES.md) and [improvements](skill-workflow/IMPROVEMENTS.md). |
| [Checks, invariants and journeys](RULES-AND-CHECKS.md) | What to write down as an invariant for your project, what to leave to a check, what to describe as a journey, and how to add them. |
| [How to write an invariant](WRITING-INVARIANTS.md) | Find the promises worth writing down, word them, choose their scope and back them with a test. |
| [Engineering methods](ENGINEERING.md) | Who answers for what on a ticket, how your invariants are enforced and what counts as evidence. |
| [Bundled skills](SKILLS.md) | The methods Crucible's agents use. |
| [Configuration and command reference](REFERENCE.md) | Every setting and command. |
| [Integrations](INTEGRATIONS.md) | Agent terminals, Codebase Memory and ticket trackers. |
| [Cleanup and retained work](CLEANUP.md) | What Crucible removes by itself and what it keeps. |
| [Security notes](SECURITY.md) | What the worker read guard covers. |

How Crucible is put together, and why, is in [ARCHITECTURE.md](../ARCHITECTURE.md) and the [decision records](adr/).
