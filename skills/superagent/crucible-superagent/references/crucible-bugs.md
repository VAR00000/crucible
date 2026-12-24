# Reporting Crucible defects

Prepare the report while you have the evidence. Crucible defects belong in the [public issue tracker](https://github.com/VAR00000/crucible/issues).

## The test

**Could Crucible reasonably have handled this itself, or did it lose or misreport something?** If yes, capture the defect. If the situation genuinely needed a person, report what that person needs to do.

| Needs the owner | Prepare a defect report |
| --- | --- |
| A product decision no document settles | A loop over an undefined term, left to run three rounds |
| A credential, an account, money, publication | A good ruling it produced but did not apply |
| A permission prompt in ask-first mode | A machine conflict treated as a code defect |
| A hold the brief asked for | A refused command, a stuck ticket, a dead worker |
| A legitimate finding that took two rounds | A wrong dashboard state, lost tickets, a killed run |

Project defects belong in the project's intake. For a known Crucible issue, prepare a dated note with the new evidence. Mark an owner's minor defect report as low priority.

## Nothing private in an issue

An issue tracker may be public, and even a private one is read by people outside the project you were working on. Remove identifying project and owner details from the draft.

- **Names**: project and repository names and ids, company, customer and product names, people. Write `my-project`, `<repo>`, `the project`.
- **Their tracker**: ticket numbers and titles from the project's own tracker, branch names that carry them.
- **Their content**: code, file names that reveal the domain, requirement text, review findings quoted from the work, model output about the project.
- **The machine**: user names, home paths, machine and network names, addresses, tokens, sign-in links. Write `<state>`, `<checkout>`, `%LOCALAPPDATA%` (`~/.local/share` on Linux).
- **Technology only when it matters**: "a .NET repository" is rarely needed; "a check that takes 40 s" usually is.

Describe the command, state, observed output and expected result. If the defect depends on private detail, give the owner the neutral draft and discuss that evidence privately. Inspect screenshots and pasted logs for identifiers before including them.

## How

```text
Seen <date time UTC>, release <version and commit>, on <operating system>.

**What happened.** <Facts in order. Exact messages in code font. Numbers.>

**Why it matters.** <What it cost: minutes, a stalled run, a human needed.>

**Wanted.** <Expected behaviour as testable statements.>
```

- One defect class per issue. Evidence you measured yourself.
- The title says what is wrong, not what to build.
- When the owner explicitly asks you to file a defect, file it with `gh issue create --repo VAR00000/crucible` using the neutral draft, free of private project names, paths, and history. Otherwise give the owner the draft, its priority, and any known issue it matches.

Priority to suggest: (1) stops unattended runs, (2) loses or misreports work, (3) speed, (4) cosmetics.

Report the defect and leave the fix to Crucible's developers. Never edit the installation, because the next update would refuse or undo the change.
