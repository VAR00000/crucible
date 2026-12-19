# Durable contributions

Use a durable contribution for independently owned work that needs its own worktree, checks and review. Use native in-session delegates for investigation; keep one writer per worktree and collect each delegate's evidence.

To request contributions, keep a clean committed HEAD and return the request shape given in `contributionInterface` in the assignment as your final JSON. Keys are unique within the request, and `dependencies` name other keys of the same request. The Runner creates the contributors in isolated worktrees at that commit and resumes you when their verified results are ready. A request yields work; it does not finish the ticket.

On resumption, `contributions` and `relatedOutcomes` give each contributor's commits, bases, worktrees and verification evidence. Inspect the actual Git state and the whole `base..candidate` range before applying returned commits. Write only in your own worktree. Do not request a contribution that duplicates an existing child; keep explicit pauses. A child may return its base unchanged. A cancelled contribution is withdrawn: do not recreate its scope.

Assess the assembled candidate against the ticket's acceptance, including interactions and duplication. Run focused checks for the combined behaviour, then return the candidate.
