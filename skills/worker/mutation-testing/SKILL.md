---
name: mutation-testing
description: Use to set up mutation testing in a project, to repair tests that missed a planted bug, or to review either.
---

Mutation testing plants small bugs in the code and runs the tests on each. A bug that no test notices, a survivor, shows a weak test. It is slow, so it fits core logic where a test that cannot fail would be costly, such as money, data and permissions.

Crucible runs the project's own command and reads a JSON array of survivors from its stdout. It gives the command the changed files in `HERDR_MUTATION_FILES` and the two commits to compare in `HERDR_CHECK_BASE` and `HERDR_CHECK_CANDIDATE`.

## Set it up

1. Use the mutation tool the project already has, else the usual one for its language. [languages.md](languages.md) has what was tried, with versions and traps.
2. Copy the language's script and [changed-lines.mjs](changed-lines.mjs) into the project's scripts, and set the values at the top of the language's script: [mutate-stryker.mjs](mutate-stryker.mjs) for JavaScript, TypeScript and C#, [mutate-python.mjs](mutate-python.mjs) or [mutate-rust.mjs](mutate-rust.mjs). They need only Node, Git and the tool. For another tool, write such a script around `printSurvivors` from `changed-lines.mjs`.
3. Count only survivors on lines that the change added or edited, so old code never blocks a ticket.
4. Limit `isSource` to the core logic that the request names.
5. Pin the tool in the project's own manifest and keep its reports and temporary folders out of Git. The check starts from a clean checkout, after the project's ordinary checks, so it may rely only on what those install or on what it installs itself.
6. Leave the project file (`crucible.json`) as it is: the owner saves the setting after delivery. Give the exact block in `summary`:

   ```json
   "mutation": {"executable": "node", "args": ["scripts/mutate-python.mjs"], "maxSurvivors": 0}
   ```

## Show that it works

Run the command yourself with the three variables set, and report each result in `evidence`:

- A temporary commit with new code and a test that cannot fail: the survivors are listed with file, line and change.
- The same code with a real test: `[]`. The last line on stderr says how many bugs were planted. Zero planted for new logic means that the pattern missed the file. An edit inside an expression of several lines can plant nothing, because a planted bug counts only when it lies wholly on changed lines.
- An edited line in a file with older weak tests on other lines: only the edited line counts.
- A failing test, and the tool missing: the command ends with an error and prints no array.
- `HERDR_MUTATION_FILES=[]`: it prints `[]`.

Remove the temporary commits afterwards.

## When a survivor is reported

1. Read the planted bug and ask which input would show it. Add that input to a test that checks the result a caller sees.
2. When no input can show it, the planted bug changes nothing, as with `asked >= paid` for `asked > paid` where both return the same amount. Prefer simpler code that has no such spot, here `Math.min(asked, paid)`. Otherwise use the tool's own ignore comment on that one line, for that one kind of bug, with the reason.
3. When it is code that nothing needs, delete the code.

Never raise `maxSurvivors`, narrow `isSource`, ignore a whole file or copy the implementation into a test to make a survivor go away.

## Review it

- For each new ignore comment, look for an input that would show the planted bug. If an ordinary one exists, the reason is false and the test is missing.
- A changed script, tool setting or ignore comment changes what the ticket is judged by.
- A new test that only repeats the implementation, or asserts nothing a caller sees, does not cover a survivor.
- For a setup ticket, check the evidence for each case above. The setting itself is not in the candidate: the owner saves it afterwards.
