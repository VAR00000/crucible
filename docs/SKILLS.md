# Crucible skills

[Back to README](../README.md#the-engineering-method) · [Intake routes and invariant example](SKILL-WORKFLOW.md)

## The three kinds of skills

| Kind | Who uses it |
| --- | --- |
| [Worker skills](../skills/worker/) | Crucible's Orchestrator, Developer and Verifier use these adaptations and Crucible-authored methods with their [role prompts](../prompts/roles/). |
| [Superagent skills](../skills/superagent/README.md) | Walk through project setup in chat, route requests, handle scoped watcher events, and verify delivery for the owner. |
| [Third-party skills](../skills/third-party/) | Crucible bundles pinned upstream methods for its workers. The upstream files, licences and pins live beside the skills. |

## Source and pin

Crucible bundles 24 skills from Matt Pocock under `skills/third-party/matt-pocock/`. The local catalogue records the upstream commit `9169c92c5e536f285f006f878095963b4afc675e`. `bundle.json` names the selected files and their Git blob hashes, including supporting references and the MIT license. The loader checks the hashes after normalizing line endings. [Pinned upstream](https://github.com/mattpocock/skills/tree/9169c92c5e536f285f006f878095963b4afc675e) · [Vendor attribution](../skills/third-party/matt-pocock/README.md) · [Bundle manifest](../skills/third-party/matt-pocock/bundle.json)

Crucible keeps its adaptations of `implement`, `tdd` and `code-review` under `skills/worker/`, beside its `architecture` and `codebase-memory` skills. The runtime captures the upstream files, effective skills, role guidance and role profiles under `instructions/<revision>/` in Factory state. The revision is a hash of the manifest, which contains each file's SHA-256. Resumed work uses its assigned capture. Required methods resolve to exact captured paths or prompt text. There is no upstream fetch at launch. [Capture implementation](../src/contracts/engineering-skills.ts)

## Skill catalogue

| Skill | What it does |
| --- | --- |
| `grill-with-docs` | Combine the decision interview and domain modeling to capture agreed terms and decisions. |
| `grilling` | Work through unresolved decisions in rounds, with recommended answers. |
| `domain-modeling` | Define shared domain terms and record consequential decisions in glossary and ADR formats. |
| `to-spec` | Turn a settled conversation into a spec covering behavior, implementation choices and testing. |
| `to-tickets` | Split a spec or request into independently verifiable slices with explicit dependencies. |
| `research` | Answer a specific factual question with primary sources and citations. |
| `prototype` | Use a throwaway UI or logic model to settle a design question. |
| `diagnosing-bugs` | Reproduce, narrow and explain a failure, then establish the regression check. |
| `codebase-design` | Design module interfaces and find the public seam through which to test them. |
| `improve-codebase-architecture` | Survey module boundaries, present improvements and explore the option the owner chooses. |
| `implement` | In Crucible's adaptation, own the scoped implementation, assemble contributions and return the committed result with evidence. |
| `tdd` | In Crucible's adaptation, work in small public-interface RED/GREEN slices and retain evidence. |
| `code-review` | In Crucible's adaptation, review acceptance and standards together against the exact committed candidate. |
| `pr` | Write a pull request description grounded in the diff, validation and merge risks. |
| `retro` | Review a coding session and identify changes that would improve later work. |
| `writing-for-agents` | Write concise, actionable guidance for agents and check where they receive it. |
| `ask-matt` | Explain which method to use and when to carry context forward. Upstream reference for Crucible's router work in #713. |
| `setup-matt-pocock-skills` | Inspect a repository and agree its tracker, triage labels and domain documentation layout in chat. |
| `wayfinder` | Map the open decisions and their dependencies for work too large to settle in one session. |
| `implement-spec` | Describe how to execute a spec's dependency graph on one integration branch. |
| `handoff` | Summarize the current conversation and point a fresh session to evidence and next decisions. |
| `wait-what` | Re-explain the last reply in plain technical language using the project's terms. |
| `triage` | Sort tracker requests, verify reported problems and prepare scoped briefs. |
| `to-questionnaire` | Draft questions for the person who has the facts or decisions the owner needs. |
| `architecture` | Write or update a grounded architecture document and ADRs, with numbered invariants and evidence requirements. Crucible-owned. |
| `codebase-memory` | Find definitions and trace callers through the optional worktree graph, then confirm evidence in source. Crucible adaptation of the Codebase Memory MCP skill. |
| `stop-that-shit` | Apply the Stop Ladder to keep planning and implementation tied to the requested work and real obligations. Separately pinned. |

### Changes at the current pin

These are the upstream method changes since `4ae2317d` for the skills in the current selection.

| Skill | Upstream change |
| --- | --- |
| `ask-matt` | Each fresh implementation session reads the ticket and its spec. |
| `code-review` | Review now includes staged, unstaged and untracked changes from the merge base. Both review briefs receive the tracked diff and untracked file list. |
| `domain-modeling` | Describe layout in terms of bounded contexts. Bold cross-references in glossary definitions. Write a new ADR when a decision changes, document the old approach there and remove the old ADR, with Git retaining history. |
| `grilling` | Drops the instruction to keep asking independent questions while a research helper is still working. |
| `handoff` | Timestamp the handoff and ask the next session to recheck mutable state. |
| `implement` | Fetch the spec with the ticket when one exists. Commit before review and commit review fixes on top. |
| `implement-spec` | Delegate hands-on debugging as well as implementation. Refresh the draft PR body and post the review before marking the PR ready. |
| `improve-codebase-architecture` | Load both grilling and domain modeling when the owner picks an option. |
| `prototype` | Put the artifact instructions in the linked logic and UI methods. |
| `retro` | Clarify that the writing guide applies to steering files. |
| `setup-matt-pocock-skills` | Choose the documentation layout by bounded contexts, clarify the optional PR intake flag and when to rerun setup, add GitLab MR guidance and document the GitHub sub-issue frontier query. |
| `to-tickets` | Make the parent section optional and give it the parent title and reference when present. |
| `wayfinder` | Use the linked prototype method for appearance or behavior decisions. |

The adaptation review keeps the Developer on the supplied brief and focused evidence, with the Runner responsible for required checks. Upstream `tdd` and its references are unchanged. The Verifier still reviews standards and acceptance together against the exact committed candidate. Intake continues to use the project's decisions, scoped briefs and configured tracker binding. The Wayfinder route retains its map in intake notes. The new references leave delegation, publication and tracker authority with the existing roles. [Worker adaptations](../skills/worker/) · [Planning contract](../prompts/roles/planning.md)

## Developer and Verifier routing

| Who | Embedded method | Exact references and role guidance |
| --- | --- | --- |
| Orchestrator, controlled intake | `architecture` | `grill-with-docs`, `grilling`, `domain-modeling`, `to-spec`, `to-tickets`, `diagnosing-bugs`, `research`, `prototype`, `codebase-design`, `improve-codebase-architecture`, `writing-for-agents`, `wayfinder`. The planning contract selects the route and preserves decisions for delegation. A follow-up on a running goal gets every method as a reference. |
| Orchestrator, native foreground | `architecture` | Same references, plus `code-review`, `pr` and `retro` for requested review, publication or retrospective work. It receives the planning contract's sections on questions, routes, briefs and scope, and reads the requested-operations reference before a push, pull request or model change. |
| Developer | Adapted `implement` and `tdd` | `diagnosing-bugs` for bugs, regressions or repeated failures, `codebase-design` for interfaces and testability, `domain-modeling` for terminology and decisions, and `writing-for-agents` for agent instructions. Repairs can supply required full-read paths in place of repeating the method text. |
| Verifier | Adapted `code-review` on current captures | The Verifier role prompt and independent review guidance. Review the candidate's acceptance, source, relevant project standards and retained evidence in one context. Report each supplied architecture invariant. |

The worker prompt builder assembles these role-specific methods and includes the ticket and project context. Native discovery is a separate path. Codex registers the captured skill root, and native Copilot and Claude plugin staging copies the effective skills. Discovery makes the catalogue available. The role prompt says which methods to use, and the role reports the action and evidence for each method it actually applied. Codebase Memory also has its own startup guidance when the index is available. [Role profiles](../src/contracts/engineering-skills.ts) · [Worker prompts](../src/agents/copilot.ts) · [Backend routing](../src/agents/backend-command.ts)

## Stop That Shit

Crucible separately bundles the English `stop-that-shit` skill and guard modules from `lennney/stop-that-shit`, tag `0.2.5`, commit `8bc1ac558167121e7f28d9fb0bec05c039952206`. The capture checks the file blobs in its pin. [Stop That Shit pin](../skills/third-party/stop-that-shit/pin.json)

The Orchestrator's planning contract adapts the Stop Ladder in its Scope section, which the planning turn, the native Orchestrator and the follow-up turn all receive. Keep work grounded in the request, existing guarantees, an observed problem or a material risk. Prefer a direct design and one accountable owner. Split only when independent outcomes need it, preserve required behavior and checks, and finish once the plan covers the settled requirements. The Developer contract adapts the same ladder for implementation scope and names the pinned skill as an exact reference. This planning guidance adds no approval round. [Pinned skill](../skills/third-party/stop-that-shit/SKILL.md) · [Planning contract](../prompts/roles/planning.md)

The Stop Ladder is prompt guidance. Separately, the worker guard uses pinned modules to screen supported tool calls against the invocation's mode and path scope. Native Verifier hooks restrict calls to source and evidence reads. Candidate review can return evidence-backed blockers and record optional findings as `FOLLOW-UP` or `SPECULATIVE`. The Verifier is asked for `file:line` on a blocker where one exists. It is asked for at most 5 follow-up notes, ranked by impact; the dashboard shows five and counts the rest. Notes never start repair work or tickets. [Worker hooks](../src/guard/mvp-native-hooks.ts) · [Guard](../src/guard/mvp-hook.ts) · [Verifier contract](../prompts/roles/verifier.md)
