# Memory

The Codebase Memory code graph that workers may use.

## MEMORY-001

**The graph is optional.** When its index fails at the start, its tools are withdrawn and the worker is told. A graph that is behind keeps its tools, with a notice to verify in the source. A graph problem never fails a ticket.
check: test/codebase-memory-limits.test.ts "the index call is capped by the caller budget and a failed index withdraws the tools for every backend"

## MEMORY-002

**Only Crucible's own orphaned graphs are deleted.** The owner's graphs and those of live worktrees are never touched.
check: test/codebase-memory-limits.test.ts "orphaned Factory graphs are pruned, user graphs and live worktrees are never touched"

## MEMORY-003

**A downloaded tool runs only after its checksum matches.**
check: test/codebase-memory.test.ts "a missing install installs the pinned release, verifies it against the published checksums and records the version"
