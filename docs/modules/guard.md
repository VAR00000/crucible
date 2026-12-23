# Guard

What a worker's tool calls may touch.

## GUARD-001

**The guard fails closed.** Missing or damaged hook input and unknown tools are denied. Only while the read guard observes is an unverified read or command let through, and then it is recorded.
check: test/mvp-hook-cli.test.ts "missing and damaged input is denied rather than silently accepted"
check: test/mvp-hook.test.ts "malformed payloads do not grant authority"

## GUARD-002

**A Verifier never edits source, on any CLI.** A reviewer that can change the candidate approves its own work.
check: test/mvp-hook-cli.test.ts "native raw patch CLI allows developer edits but denies review and locked paths"
check: test/mvp-hook.test.ts "Copilot pre-tool hook rejects source edits under verifier mode and permits a read"
check: test/mvp-hook.test.ts "Codex apply_patch is denied in verifier mode and allowed for developer"
check: test/claude-worker.test.ts "the factory plugin carries pinned skills and the Claude guard hook bound to this invocation policy"

## GUARD-003

**An approval request gets exactly one decision.** The owner and the deadline write the same file, and whoever creates it first decides.
check: test/native-command-approvals.test.ts "the deadline and the owner answer through one file: exactly one decides, and typed request ids never share it"
