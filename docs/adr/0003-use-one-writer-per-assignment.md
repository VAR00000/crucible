# Use one writer per assignment

Give each atomic assignment one accountable Developer with an isolated worktree and independent verification. Parallel and nested source work uses separately owned [durable contributions](../../src/temporal/assignments.mjs) based on the parent’s committed draft, trading an explicit collection step for independent work without competing writers. The [owning assignment](../../src/temporal/invocation-workflow.ts) collects the returned candidates and prepares the combined result.
