# Bug fixes and recovery

[Back to intake methods](../SKILL-WORKFLOW.md)

## Routine bug with settled scope

> The total includes cancelled orders. Exclude them and preserve the treatment of completed orders.

Use `diagnosing-bugs` to find the failing behavior. The Developer records the failure with a focused test, commits the correction and supplies evidence. The Verifier reviews the result and the runtime runs configured checks.

## Hard or intermittent failure

State the triggering conditions, the observed result and any useful logs. Ask the Orchestrator to diagnose first when implementation authority depends on the diagnosis. In an active ticket, follow the original failures and subsequent attempts in its pipeline.

## Performance regression

Give a reproducible operation, inputs and expected behavior. If a measurement is required for delivery, declare the measuring command in the project checks. Examine it against the candidate. Timing warnings on the dashboard describe check execution time.

## Incomplete report versus ready assignment

Describe what evidence would make a diagnosis complete. A report-only request can use a result assignment. Its Verifier assesses the report and evidence. Source changes need a change assignment.

## Rejected review or repeated verification loop

A repairable finding returns to the Developer. If the ticket stops, the Orchestrator can triage an eligible hold. A named environmental hold can offer **Re-check** against the same candidate. If it needs an owner decision, **Needs you** lists the answers, and you give yours in your superagent chat. See [repair and re-check details](../REFERENCE.md#repair-rounds-re-checks-and-the-findings-ledger).

## Request already satisfied

Ask for evidence of the current behavior. A focused test or a report can demonstrate it. For changed behavior, use the [adapted TDD method](../ENGINEERING.md#ownership-and-review).
