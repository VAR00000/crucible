# Crucible

Crucible is a local software factory for a Git repository. Give it a written request or links to existing GitHub issues. It turns the request into tickets, assigns coding work and brings verified changes to the project's local delivery branch.

Running several coding agents leaves someone to define scope, keep changes apart, review the combined result and decide whether it is ready to merge. Crucible gives each ticket an owner, keeps the review and check evidence with the work, and gives the project owner one dashboard for progress and unresolved decisions.

## A ticket in five steps

1. **Intake.** The Orchestrator reads the request and any linked issues. It clarifies choices that affect the outcome.
2. **Plan.** The runtime validates the plan's acceptance criteria and dependencies. A ticket can start once its prerequisites are delivered.
3. **Develop.** A Developer works in an isolated Git worktree. For work that can be divided, the Developer can assign contributions and assemble them into one committed candidate.
4. **Verify and repair.** Independent Verifiers assess the candidate. The runtime runs the project checks, including full checks at integration. Actionable failures go back to the Developer. The Orchestrator triages eligible holds and sends proposed rulings for independent review.
5. **Deliver.** The runtime confirms the verified change on the local target branch and tries to close its bound tracker ticket.

## The method

Crucible uses Matt Pocock's engineering skills for intake, test-driven development and review. Intake can settle a clear ticket directly, clarify a feature before writing a spec, or work through architecture and split the result into tickets. The project glossary gives the agents a shared vocabulary. Architecture decision records (ADRs) explain the choices, and numbered invariants in `ARCHITECTURE.md` state what must keep holding as the code changes. The Verifier checks acceptance, relevant decisions and each supplied invariant against the candidate. The runtime rejects incomplete or failing invariant verdicts and requires the project's checks to pass. [Pinned upstream skills](https://github.com/mattpocock/skills/tree/4ae2317ddb22b046e26455e4f9c9b3aaaf62212d)

## What runs it

- TypeScript on Node and SQLite for local state.
- Temporal workflows for durable coordination and activities for agent, Git and check execution.
- Git worktrees for isolation.
- Codex, Claude Code or Copilot CLIs for agent roles, with Herdr for terminal views.
- A browser dashboard with Tailscale sign-in for the owner on another device.

## During the demo

Open **Now** to see which ticket is running and tap it to follow its pipeline. Switch to **Projects** to see what depends on it. Open **Needs you** to see any question or hold and the actions the owner can take from a phone.
