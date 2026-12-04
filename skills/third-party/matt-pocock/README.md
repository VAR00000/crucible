# Engineering skills

Selected skills from [mattpocock/skills](https://github.com/mattpocock/skills/tree/4ae2317ddb22b046e26455e4f9c9b3aaaf62212d), pinned to the source inspected during the accepted architecture and engineering-skills interviews:

- `skills/engineering/grill-with-docs`
- `skills/productivity/grilling`
- `skills/engineering/domain-modeling`, including its glossary and ADR formats
- `skills/engineering/to-spec`, `to-tickets`, `implement`, `tdd`, `diagnosing-bugs`, `codebase-design`, `code-review`, `pr`, `research`, `prototype`, `improve-codebase-architecture`, and `retro`
- `skills/productivity/writing-for-agents`, a dependency of retro and agent-instruction work

The initial three skills were installed with the Codex skill-installer helper; the expansion copies the same pinned upstream files into this directory. Upstream files, supporting references and attribution are retained unchanged. The MIT license is included. `bundle.json` records upstream Git blob identities. The loader verifies selected files, normalizing checkout line endings, before returning a launch handoff. No runtime fetch or personal skill resolution determines required guidance.

The runner embeds the original three intake instructions and supplies explicit paths for planning references. Developer and verifier handoffs embed their essential methods and supply role-specific references through the same loader. Source and built launches resolve the bundle from the factory installation, with permitted directory access from unrelated project worktrees. This avoids the previously observed disabled-personal-copy shadowing problem. References are read on demand; the whole collection is not appended to every prompt.

Factory adaptations live in `prompts/roles/engineering-intake.md`, `prompts/roles/engineering-developer.md`, `prompts/roles/engineering-verifier.md` and `prompts/roles/engineering-operations.md`, outside the upstream bundle. Native intake starts a settled requested goal automatically while preserving planning-only intent; the controlled console retains explicit `/implement`. Both retain decisions in SQLite and pass them to the owner. The controlled intake stays read-only; native counted helpers return findings to their parent. Target-source/docs edits remain with their authorized owner. Upstream workflow text grants no additional authority, approval stage, nested writer or quality exemption. See the accepted integration plan for selection and qualification limits.
