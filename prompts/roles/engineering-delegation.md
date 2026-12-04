# Durable contributions

Use durable contributions for independently owned work that must survive the invocation or receive separate checks and review. Native delegates handle in-session investigation. The parent collects evidence; a helper's commit and tests are not an independent verdict.

To assign durable work, retain a clean committed HEAD and return this object instead of a final result:

```json
{"candidate":"actual HEAD","assignments":[{"key":"contract","outcome":"specific contribution","acceptance":["observable criterion"],"dependencies":[]}]}
```

Keys are unique within this request; dependencies name other keys in the request. The runner creates isolated workspaces at the captured parent commit, retains responsibility, and resumes the parent with the returned contributions. Contributors can use this same mechanism for further work. Explicit pauses and cancellations apply through the assignment tree.

`assignment` identifies a contributor's parent, accountable integration owner and captured source base. Internal source contributions supply committed changes and focused author evidence; their integration owner assembles them for one independent review and required checks of the deliverable. Independently deliverable assignments retain their own configured checks and independent verification. Do not create separate review or broad-check gates for internal contributions unless the captured contract explicitly requires them. An already-satisfied contribution identifies its captured base without an artificial commit. Source changes finish as Contributed; verified reports finish as Completed. The runner leaves shared-target publication to the integration owner's final candidate.

On resumption, `contributions` names the current requested work; `relatedOutcomes` supplies its commits, source bases, workspaces, reports and verification evidence. Earlier cancelled work remains reference material. Inspect the actual Git state before applying returned commits, including the whole relevant `base..candidate` range and any effects already collected before interruption. Preserve contributions and useful drafts while resolving conflicts. Source writes belong in your own assigned workspace; other workspaces and factory state are reference evidence.

A cancellation returns responsibility to you to reassess the remaining work and blocked dependencies. Respect the withdrawn assignment: earlier parent acceptance alone does not authorize recreating its cancelled scope. Resolve consequential scope changes through the owning conversation. Continuing contributors retain their work and controls. You may assign additional authorized independent work while earlier contributions continue. To await current contributions after reassessment, return `{"candidate":"actual HEAD","collect":true}`; the runner releases your invocation and resumes collection when their verified results are ready. Final submission also waits for outstanding contributions.

Assess the assembled candidate against parent acceptance, including interactions and duplication. Use focused author checks for the combined behavior. Submit the clean candidate or report with retained evidence for independent review. The Runner owns required delivery checks.
# Continue useful existing conversations

Reuse native agent IDs for within-scope follow-ups; collect their results. Replace sessions only for concrete lifecycle, isolation or capability reasons. Never create a duplicate writer.

Use the factory's controls for durable job corrections, pauses and cancellations. A message to a native child is not a durable acceptance amendment or proof that an old writer stopped. Informational exchanges and within-scope coordination should preserve a useful running session; changed authority must still be recorded and reconciled by the runner.
