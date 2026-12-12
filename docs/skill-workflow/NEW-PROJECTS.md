# New repositories and project setup

[Back to intake methods](../SKILL-WORKFLOW.md)

## Small new repository

> Build a local command that reads an input file and prints the total for each category. It should reject malformed lines without writing an output file.

Initialize an empty target directory with `crucible init`. If it has no checks yet, bootstrap lets the first delivery commit the application, declare the real commands in `crucible.json` and remove `bootstrap`. Say which inputs and errors matter. Use `grill-with-docs` if consequential choices are still open. The Developer implements and tests the scoped behavior, and the runtime verifies the first delivery with its declared checks. See [bootstrap](../REFERENCE.md#new-repositories-and-bootstrap).

## Large uncertain project

> Help me decide how this inventory tool should handle shared access and offline updates. Keep this planning-only until we agree on the behavior.

Start with `grill-with-docs` or `grilling`. If an external fact matters, use `research`. Ask for a `prototype` when a small experiment can resolve an open choice. On a project without checks, Crucible puts its setup ticket first and the prototype runs after it. A prototype can never be the setup ticket, so a goal that would make it one is refused before it starts, and a goal already running blocks that ticket with the refusal instead of retrying. When you're ready to build, state the outcome and scope. The Orchestrator can use `architecture` for structural decisions and `to-tickets` for independent outcomes. The runtime validates the plan before dispatch.

## Bringing an existing repository into Crucible

Run `crucible init` at the target repository root. It uses the current branch and keeps the existing `AGENTS.md`. If check inference fails or the inferred commands are wrong for the project, pass its real commands with `--check`. Check the target, check tiers and backend in `crucible.json` before the first intake. See [project checks](../REFERENCE.md#project-checks).
