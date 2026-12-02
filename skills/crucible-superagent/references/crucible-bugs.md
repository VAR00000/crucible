# Filing Crucible bugs

File selectively, while you have the evidence. The issue list is the only memory that survives your session.

## The test

**Could Crucible reasonably have handled this itself, or did it lose or misreport something?** If yes, file. If the situation genuinely needed a person, it is working as designed.

| Needed a person, by design: do not file | Crucible should have managed: file |
| --- | --- |
| A product decision no document settles | A loop over an undefined term, left to run three rounds |
| A credential, an account, money, publication | A good ruling it produced but did not apply |
| A permission prompt in ask-first mode | A machine conflict treated as a code defect |
| A hold the brief asked for | A refused command, a stuck ticket, a dead worker |
| A legitimate finding that took two rounds | A wrong dashboard state, lost tickets, a killed run |

Also do not file: project code defects (those are the project's tickets), your own mistakes (fix the brief or this skill), or a second issue for a known pattern. For a repeat, **add a dated comment to the existing issue**; the tally sets priority. An owner's "minor: …" remark is filed, marked low priority.

## Nothing private in an issue

An issue tracker may be public, and even a private one is read by people outside the project you were working on. Before you file, remove everything that belongs to the project or its owner and is not needed to reproduce the defect:

- **Names**: project and repository names and ids, company, customer and product names, people. Write `my-project`, `<repo>`, `the project`.
- **Their tracker**: ticket numbers and titles from the project's own tracker, branch names that carry them.
- **Their content**: code, file names that reveal the domain, requirement text, review findings quoted from the work, model output about the project.
- **The machine**: user names, home paths, machine and network names, addresses, tokens, sign-in links. Write `<state>`, `<checkout>`, `%LOCALAPPDATA%`.
- **Technology only when it matters**: "a .NET repository" is rarely needed; "a check that takes 40 s" usually is.

Describe the defect in Crucible's terms: which command, which state, what it printed, what you expected. If the defect cannot be shown without private detail, file the neutral version and tell the owner privately what you left out. Read the finished text once more for names before you send it; screenshots and pasted logs are where they hide.

## How

```bash
cd <crucible checkout>                                     # read-only use is fine
gh issue list --search "<keywords>" --state open | head    # existing issue first
gh issue create --title "<what is wrong>" --body "$(cat <<'EOF'
Seen <date time UTC>, release <version and commit>, on <operating system>.

**What happened.** <Facts in order. Exact messages in code font. Numbers.>

**Why it matters.** <What it cost: minutes, a stalled run, a human needed.>

**Wanted.** <Expected behaviour as testable statements.>
EOF
)"
```

- One defect class per issue. Evidence you measured yourself.
- The title says what is wrong, not what to build.
- Tell the owner the number and one line on what it asks for.

Priority to suggest: (1) stops unattended runs, (2) loses or misreports work, (3) speed, (4) cosmetics.

Fixing Crucible is a separate job: [maintaining-crucible.md](maintaining-crucible.md).
