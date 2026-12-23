# Install

Setup, updates, migration and removal.

## INSTALL-001

**What the installer loads at start never comes from `src/temporal/`.** The update package leaves that folder out, so one such import in the chain from `installer.ts` breaks every update.
check: test/module-boundaries.test.ts "every source file belongs to a module and imports only its own level or below"

## INSTALL-002

**A failed migration changes nothing.** Until the move is complete, everything stays in the old directory and that directory stays in use.
check: test/state-migration.test.ts "a failed move or link leaves everything in the old directory, which stays in use"

## INSTALL-003

**Removing a project takes only that project.** Records, branches and folders shared with another project stay. Uncommitted files and unlanded commits stop the removal before it starts, unless the owner passes `--discard-unlanded`.
check: test/project-removal.test.ts "removing a project deletes every record of it and its goals, and leaves a second project on the same repository untouched"
check: test/project-removal.test.ts "untracked and ignored files in a worktree are listed and refused up front, and --discard-unlanded clears them (#69 review)"
check: test/project-removal.test.ts "a branch, worktree or folder that another project of the same repository uses is detected and kept"

## INSTALL-004

**Activation never swaps what a live process holds.** Windows refuses the rename; Linux allows it, so the activator checks for the holders itself.
check: test/activate.test.ts "activation refuses to replace node_modules while another process still uses it"
