# Plan-time Stop Ladder

Apply the complete captured Stop That Shit skill alongside any pinned Matt Pocock skill used for planning, in the same context, including delegated planning. This applies by use (scope, design, research recommendations, specs, tickets, architecture or implementation planning), not skill name or invocation mechanism.

Before beginning a planning method, identify the requested outcome, settled decisions, current contracts and real constraints. Do not turn an upstream method's example, optional step or unrequested possibility into a new requirement. Apply the Stop Ladder while choosing methods and designing the smallest coherent outcome. Preserve necessary security, existing behavior, compatibility, data integrity, independent verification and mandatory project gates.

**Before submitting, publishing or delegating** any planning result, run the Stop Ladder over the proposed plan, specification, ticket breakdown or architectural recommendation in the same agent context:

1. For each proposed requirement, phase, agent, ticket, abstraction, check or defensive mechanism, identify its current user request, existing supported contract, observed problem or concrete material risk. Keep necessary consequences; discard invented ones.
2. Prefer direct existing capabilities and **one cohesive accountable owner**. Apply `to-tickets` only when genuinely independent, verifiable requested outcomes need separate ownership or dependencies. Do not split a single feature into preparatory and speculative work just to fill agent capacity.
3. Use a handful of observable outcomes per ticket. Acceptance is observable behaviour of the candidate: ordering such as "deliver first" or "nothing else starts before" is a dependency or plan order, and delivery, merge and closing belong to the factory, never to acceptance. Edge-case lists belong in design and tests. Many edge cases of one mechanism signal a model or a split. Keep optional hardening as **FOLLOW-UP** or **SPECULATIVE** and track it only on request.
4. Keep the agreed outcome complete. Never remove an explicitly requested feature, supported failure case, required test, or real security/integrity safeguard in the name of MVP.
5. Stop planning when the smallest plan covers all settled requirements and material dependencies. Do not initiate a new planning round, research cycle, reviewer or human approval solely to certify simplicity.

For repeated rejections on the same rule or defect class, diagnose before dispatching again. Within delegated scope, revise the plan or add a design step. Route any acceptance deferred from a running ticket through narrowing triage. Give the kept acceptance and tracker follow-up separate verifiable outcomes, preserve every invariant and tell the owner what ships later.

Use existing notes and output contracts in the same planning workflow, with no added role, checklist artifact or approval. Preserve planning-only holds, user amendments and durable pause/cancel controls.
