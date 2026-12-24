# Improvements, refactors and publication

[Back to intake methods](../SKILL-WORKFLOW.md)

## Bounded refactor

> Separate output formatting from file I/O in the export command. Preserve the command line and the bytes of the generated file.

Use `codebase-design` for the interface decision. Give the ticket the behavior it must preserve and the affected scope. The Developer can make the change and retain focused evidence through the regular delivery path.

## Architecture survey versus implementation

A survey can ask for a report on coupling and the smallest next change. State separately when you want implementation. Use `architecture` for a structural plan and record invariants and decisions that affect future tickets.

## Wide rename or migration

Name the interfaces that stay compatible and the migration boundaries. If outcomes can be independently accepted, ask the Orchestrator to plan the dependencies. Use **Projects** to inspect the resulting sequence.

## Documentation and agent instructions

State the audience, affected documents and source of truth. `writing-for-agents` is the bundled method for agent-facing instructions. A documentation ticket still follows the project's configured checks.

## Requested retrospective or process improvement

Ask your superagent to follow the bundled [`retro`](../../skills/third-party/matt-pocock/retro/SKILL.md) skill on a named outcome and its observed evidence. Project lessons can be retained in `.factory/lessons.md`. To make one a rule for every project, add it to the global `%LOCALAPPDATA%\crucible\architecture.md`.

## Requested PR or publication

The normal delivery target is a local branch. To request publication, name the branch and destination and authorize the remote action explicitly. The bundled [`pr`](../../skills/third-party/matt-pocock/pr/SKILL.md) skill describes how to write the pull request. Treat the observed local commit and the resulting remote or PR evidence as separate outcomes.
