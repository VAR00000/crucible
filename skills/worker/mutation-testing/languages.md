# Mutation tools per language

The versions are those it was tried with, on Windows and Linux. Use the project's own version and check its documentation when something differs.

| Language | Tool | Script | Tried with |
| --- | --- | --- | --- |
| JavaScript | StrykerJS 10.3 | `mutate-stryker.mjs` | `node --test` |
| TypeScript | StrykerJS 10.3 | `mutate-stryker.mjs` | TypeScript 7.1 and Vitest 5.1 |
| C# | Stryker.NET 5.2 | `mutate-stryker.mjs` with the values below | .NET 10 and xUnit |
| Python | cosmic-ray 8.10 | `mutate-python.mjs` | Python 3.13 and pytest |
| Rust | cargo-mutants 27.1 | `mutate-rust.mjs` | Rust 1.100 and `cargo test` |
| Others | the usual one for the language | your own, with `changed-lines.mjs` | not tried |

## JavaScript and TypeScript

`mutate-stryker.mjs` has these values already. Install `@stryker-mutator/core` as a development dependency. `stryker.config.json` for any test command:

```json
{
  "testRunner": "command",
  "commandRunner": {"command": "npm test"},
  "coverageAnalysis": "off",
  "jsonReporter": {"fileName": "reports/mutation/mutation.json"}
}
```

A runner plugin for Jest, Vitest or Mocha is faster, because it runs only the tests that reach the planted bug. For Vitest, install `@stryker-mutator/vitest-runner` and set `"testRunner": "vitest"` in place of the first three settings.

For TypeScript, also install `@stryker-mutator/typescript-checker` and add `"checkers": ["typescript"], "tsconfigFile": "tsconfig.json"`. Without it, bugs that the compiler finds, such as `''` for `'full'`, are reported as missed.

With TypeScript 7, use StrykerJS 10: version 9 can't read `tsconfig.json` with it and stops.

StrykerJS adds a comment to every source file in its copy. If the first run fails because a test compares files byte for byte that you don't plant bugs in, set `"disableTypeChecks": false`.

Ignore `reports/` and `.stryker-tmp/` in Git.

A planted bug that no input can show, on the line above it:

```js
// Stryker disable next-line EqualityOperator: equal amounts give the same refund
```

## C#

Install the tool into the repository with `dotnet new tool-manifest` and `dotnet tool install dotnet-stryker`, and commit the manifest. `stryker-config.json` in the repository root names the projects:

```json
{"stryker-config": {"project": "Shop.csproj", "test-projects": ["Shop.Tests/Shop.Tests.csproj"]}}
```

The four values in `mutate-stryker.mjs`:

```js
const isSource=path=>/^Shop\/.*\.cs$/.test(path);
const report='StrykerOutput/reports/mutation-report.json';
const listsEveryFile=true;
const command=files=>['dotnet','stryker','--skip-version-check','--break-on-initial-test-failure','--reporter','json','--output','StrykerOutput',
  ...files.flatMap(file=>['--mutate','**/'+file])];
```

- Without `--break-on-initial-test-failure` it goes on when tests already fail, and then finds no survivors.
- `--mutate` patterns start at the project's folder, not at the repository. Without `**/` nothing matches and nothing is tested. The script ends with an error then, and also when `stryker-config.json` does not name the changed file's project.
- On a clean checkout `dotnet tool restore` has to run first, in a check before this one or at the start of the script.
- Ignore `StrykerOutput/`, `bin/` and `obj/` in Git.

A planted bug that no input can show, on the line above it:

```csharp
// Stryker disable once Equality : equal amounts give the same refund
```

## Python

Add `cosmic-ray` to the development dependencies. It works on Windows and Linux; mutmut needs WSL on Windows. The script needs no settings file. It uses `.venv` when there is one.

- The tests must import the files in the repository, through an editable install or pytest's `pythonpath`. When they import an installed copy, every planted bug is reported as missed.
- cosmic-ray writes each bug into the file itself and puts the file back afterwards. After a run that was cut off, check `git status`.
- It runs all of `tests` for each bug, one after the other, so name only the tests of the core logic there when the whole suite is slow.
- The script leaves out type hints, and `is` for `==` and back.

A planted bug that no input can show, on the same line. It covers every bug on that line, so keep the line short:

```python
if asked > paid:  # pragma: no mutate (equal amounts give the same refund)
```

## Rust

Install with `cargo install cargo-mutants --version 27.1.0 --locked`. It is a tool of the machine, not of the project, so name the version where the project says how to set up a machine, and in `summary`.

- It builds the project again for each bug, in a copy outside the repository. The copy has no `.git` and no ignored files; `--copy-vcs=true` and `--gitignore=false` in `tool` bring them along.
- It runs only the tests of the crate that has the bug. When another crate of the workspace holds the tests, add `--test-workspace=true` to `tool`.
- A file that no `mod` line reaches is an error, not an empty list.
- A replaced function body counts only when the whole body was changed.

A planted bug that no input can show, in `.cargo/mutants.toml`:

```toml
# Equal amounts give the same refund.
exclude_re = ["replace > with >= in refund"]
```
