# New features and changes to ongoing work

[Back to intake methods](../SKILL-WORKFLOW.md)

## Small feature with settled scope

> Add a plain-text copy button to the existing receipt screen. Copy the same fields we show on screen and retain the existing print behavior.

Give the Orchestrator the behavior and constraints. The Developer can take one ticket through implementation and focused tests. The Verifier assesses the changed behavior, and the runtime runs the declared checks.

## Substantial feature with several outcomes

> Add scheduled report export. Settle the schedule rules first, then implement generation, scheduling and the existing settings screen integration.

Use `grill-with-docs` to settle behavior and `to-spec` if the choices need a combined brief. The Orchestrator can apply `to-tickets` once independently verifiable outcomes and dependencies are clear. Follow dependencies in **Projects**.

## UI or state-model uncertainty

Ask for a `prototype` to answer one question, such as what happens when the owner switches projects during editing. State whether the request ends at evaluation or authorizes production changes. An evaluation is a `prototype:true` ticket: its code stays in the Developer's artifact directory and the target gets at most a decision note under `docs/prototypes/`. A production ticket still needs defined acceptance and its required checks.

## An external fact blocks the feature

Ask for the missing decision or fact to be recorded, along with the work it affects. If the choice remains open during execution, use **Needs you** to see what Crucible needs and answer the hold where offered.

## The issue is already ready

Include the GitHub URL and say whether to implement it. Crucible reads the issue as planning context and can bind the delivery to that issue through the configured tracker. See [ticket binding](../REFERENCE.md#tickets-and-intake-route).

## Amend a feature already in progress

State the changed behavior and the affected ticket. Use the Orchestrator, or `amend --intake` with the current control revision and a stable request ID. The runtime rechecks evidence against the amended instructions. See [control arguments](../REFERENCE.md#commands).
