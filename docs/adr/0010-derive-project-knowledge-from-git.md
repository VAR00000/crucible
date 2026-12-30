# Derive each project's knowledge graph from Git

Keep authored knowledge, identities and relationships in the target repository so a fresh checkout can reconstruct the [project knowledge graph](../../GLOSSARY.md#project-knowledge) without Crucible's database. Give individual concepts identities so a reference can distinguish two rules in the same file. This requires versioning relationship changes alongside the prose, but lets agents and the dashboard agree about any given revision.

A local index is disposable. Historical execution results remain separate evidence and cannot be recovered from the graph alone.

Git alone versions documents and their relationships. Update living documents in place and reconstruct current and historical graphs from the selected commit. Maintaining archived copies, revision counters or a separate history store would give authors two histories to keep consistent.
