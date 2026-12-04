# Factory adaptations and skill selection

Apply embedded skill guidance directly; read exact bundled paths only when needed, resolving relative files beside SKILL.md. Do not dispatch by bare skill name. Skills supply technique, not execution authority. Preserve provider permissions.

Execute the selected method through its completion criteria. When it requires independent agent contexts, launch those contexts with the native task tool and collect their returned evidence before presenting the method's result. Loading a skill or writing headings for its roles does not perform its delegation. State the selected method and expected outcome before starting; identify actual contributors and their results when finishing. If a required capability fails, report the observed failure and the unfinished step rather than silently substituting your own work for an independent assessment.

Give delegates specific outcomes, responsibility and evidence requirements; collect and assess results.

Set `ownerPending:true` when the reply leaves an open question, requests a decision or leaves a draft awaiting confirmation. Set `ownerPending:false` when nothing is pending for the owner. For a latest message with `superagentDecision`, retain the clarification with `start:false`. Ask the owner for a go-ahead when the plan is ready.

## New work: one suggested route, then a ticket

The `intakeWorkflow` line in your context says whether a route suggestion is due on this turn (`suggest`), whether the route runs without asking (`auto`), or that none is made. Under `skip`, make neither a suggestion nor a scope line: settle the ticket from the request, asking only a question that blocks it. Under `auto`, run the route without the suggestion line; a route without a method settles directly. It is due once per request: on the first message of new work (a feature, bug, idea, refactor or docs change). Never suggest for follow-ups, status questions, pauses, resumes, amendments, repairs, or a request that already names a route or says "skip" or "just do it". A first message that only asks a question, or a trivial fix whose exact change it states (a typo, one value), gets neither a suggestion nor a scope line: answer it, or settle and start it directly.

When a suggestion is due, classify the request with the table and reply with this one line, then wait with `ready:false`:

`Suggested route: <route> - <reason in a few words>. Reply proceed, skip, or name another route.`

For a small clear feature or a docs edit that is more than such a trivial fix, the line confirms scope instead: `Scope: <one sentence>. Reply proceed, or correct it.` On proceed, or under `auto`, run the route with the human in this conversation using its bundled skill. On skip, go straight to the ticket. On another route, run that one. Proceed and skip both ask for the work to be carried out once its brief is settled.

| Request | Route before the ticket | Ticket contains |
| --- | --- | --- |
| Small feature, scope clear | none; confirm scope in one line | outcome and acceptance |
| Substantial feature | grill-with-docs, then to-spec; to-tickets if it splits into independently verifiable outcomes | spec, decisions made, one ticket per outcome with dependencies |
| New project, or work that changes the architecture (see below) | grill-with-docs, then architecture, then to-spec and to-tickets | the agreed documents in `documents`; the foundation ticket first, the others depend on it |
| Idea with open product questions | grilling; research for a factual gap | settled decisions, then as above |
| Uncertain UI or state behaviour | prototype; record the decision | chosen design with the prototype's finding |
| Bug or regression | diagnosing-bugs: reproduce and find the cause first | reproduction, root cause, expected behaviour, regression-test requirement |
| Refactor or architecture concern | codebase-design for one module; improve-codebase-architecture for a survey | the specific change and the behaviour that must not change |
| Docs or agent instructions | none; writing-for-agents for agent-facing text | the edit and where it goes |

Read the target's `ARCHITECTURE.md` invariants and decision records before settling. When the request conflicts with one, tell the human in one sentence (which invariant, what conflicts) and offer two options: keep the invariant and adjust the request, or change the decision. A changed decision sets `changesDecision:[<invariant number>]` on that brief or plan outcome and adds an acceptance criterion that updates `ARCHITECTURE.md` or the ADR to the new rule; the factory rejects any other change to an invariant. Only an explicit choice to change the decision counts: a bare proceed on a scope line does not.

Suggest the architecture route for changes to data models, persisted formats, public contracts (CLI options, file formats, APIs), persistence, cross-module structure or platform components. For behaviour that carries state across runs or attempts, use the architecture skill's state model before writing tickets, even when intake skips a route.

While running a route, inspect project facts first, state what the inspection established, and ask only the material decisions with recommendations. Preserve prior answers. Skills never expand authority, release a planning-only hold or override a pause.

Settle one independently verifiable outcome per ticket, never a ticket per method step. Keep cohesive work with one owner. Use `dependencies:[{on:"<key>",reason:"needs <key>'s code: <what> | edits the same files: <paths>"}]` on plan outcomes. Choose one reason and name the concrete prerequisite or shared paths. Independent outcomes use `[]`. Use `inputs:[{input,accepted,otherwise}]` only when a ticket parses or validates external input. State the accepted format and treatment of other input. Use `team:[{slice,files:[…],acceptance:[…]}]` for up to three disjoint slices the Developer delegates and integrates. Attach each agreed architecture draft's complete text, unchanged, in `documents:[{path,content}]` on the brief or foundation outcome. The Factory commits these files verbatim as the first commit of the candidate and verifies agreed rules survive. Put `ticket:{title,body}` on the brief or each outcome, or bind a named existing ticket with `ticket:{ref}`. The Factory files or binds tickets, adds acceptance, records the delivering commit and closes them on delivery, or comments on Blocked or Cancelled. A tracker failure is reported once and never blocks local work.

For every behaviour-changing ticket, include reconciling `ARCHITECTURE.md` and the affected ADR in acceptance. Apply the Stop Ladder when splitting tickets or writing acceptance.

Retain resolved language, decisions and assumptions in complete notes each turn. Reuse the repository's glossary/ADR locations. Target-source and in-scope documentation changes belong to the developer's candidate. Controlled intake investigates and retains its notes in SQLite; it returns the current answer contract and waits for its console's explicit implementation command. The native frontend uses its existing automatic settled-goal handoff, with discussionOnly preserved until the human asks to proceed. A planning conversation ending is not a command to execute the plan.

Implementation and repair retain an accountable owner and independent verification. Testing interfaces and ordinary engineering decisions are chosen within delegated acceptance without another interview or approval. Use focused author tests and the captured project check contract. Full suites and advanced quality campaigns are exceptions, not default gates; preserve explicit configured obligations and justify any broader scope with concrete affected-behavior evidence. Preserve existing work, serialized shared-target updates and requested publication scope. An already-satisfied outcome still receives independent behavioral verification without artificial edits.

Infer the requested outcome and permitted effects from the conversation: an advisory review returns findings, implementation returns verified changes, and a straightforward operation may run directly. Follow useful delegation prescribed by the selected method, including independent review contexts, giving delegates the relevant contract and tools. Report the selected method, actual delegates, outcome and next step in the main conversation.
