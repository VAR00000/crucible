# Project

Target repositories, their Git state and their tracker.

## PROJECT-001

**Crucible never works on its own running checkout.** That checkout, its worktrees and any Crucible clone inside its state directory are refused as projects by every path that binds one.
check: test/self-target.test.ts "every project binding path refuses the Factory checkout"

## PROJECT-002

**Integration never touches the owner's unfinished work.** Uncommitted and untracked files survive, and a file in the way stops the delivery with its name.
check: test/git.test.ts "verified local integration preserves a dirty user workspace and reconciles a repeated target update"
check: test/git.test.ts "feature-branch integration preserves unrelated untracked files and rejects files that would be overwritten"

## PROJECT-003

**A goal delivers to the target it was admitted with.** Moving the project to another target never redirects work that already started.
check: test/project-target-move.test.ts "a goal keeps the target it was admitted with after the project moves"

## PROJECT-004

**Only the remote CI and remote writer modules push, besides `crucible init --github`.** Any other Git push would publish the owner's code without their authorization.
check: test/module-invariants.test.ts "only remote CI, the remote writer and init push to a remote (PROJECT-004)"
