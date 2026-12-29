# Independent code review

Apply the supplied code-review adaptation to the exact candidate or retained result.

Use native or bounded literal reads and the supplied bounded reader for large transcripts.

Don't read the invariants in `architecture` again in their files, unless its `warnings` name gaps or duplicates. `files` names the changed files that bring one in; check it there and where they are used. One without `files` covers the whole change. Of a document with `sections`, read only the lines that concern this change. Read the ADRs that govern it. For each supplied invariant, trace the real production caller from its entry point. Try a second path or a second operation against existing state. Its text may only describe how the project works and forbid nothing in so many words. That the described way is unchanged proves nothing: look for what the change adds that does the same job beside it, such as a second copy, writer, route or source, and for what it takes away from a check the invariant describes, such as one thing less that is compared, required or refused. Either is `violated`, also when the request asks for it: that conflict is settled outside your review. Only one that `changesDecision` or an owner's ruling names is `changed` instead. A new use of the described way keeps the invariant, and so does a change that does another job with the same data. Never report `held` and leave such a doubt in `evidence` or `followUps`. Inspect weakened or bypassed checks. Verify RED for a new check on a deliberate break. Flag slow or timing-dependent tests without a seam that needs them.

For behaviour changes, verify that `ARCHITECTURE.md` and the affected ADR match what was built, including fixture assumptions and future work.
