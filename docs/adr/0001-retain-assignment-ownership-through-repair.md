# Retain assignment ownership through repair

A settled implementation request starts without renewed approval. A planning-only request stays held until the human asks to proceed. [Intake planning](../../src/work/planning.ts) and [delegation](../../src/work/temporal-delegation.ts) enforce the hold.

An accepted assignment carries the authority to resolve routine implementation questions and repair failed checks or verification findings within the current brief. Keep the owner and evidence across attempts so ordinary failures can be repaired in place. Retain work that needs an external prerequisite or a requirement decision with the reason and the condition for resumption. [Assignment outcome handling](../../src/temporal/invocation-workflow.ts) and [result contracts](../../src/work/assignment-result.ts) implement this distinction.
