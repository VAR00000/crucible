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

## How

```bash
cd <crucible checkout>                                     # read-only use is fine
gh issue list --search "<keywords>" --state open | head    # existing issue first
gh issue create --title "<what is wrong>" --body "$(cat <<'EOF'
Seen <date time UTC>, release <commit>, project <name>, goal <intake-id>, ticket #<n>.

**What happened.** <Facts in order. Exact messages in code font. Numbers.>

**Why it matters.** <What it cost: minutes, a stalled run, a human needed.>

**Wanted.** <Expected behaviour as testable statements.>
EOF
)"
```

- One defect class per issue. Evidence you measured yourself.
- No secrets, no personal data, no private project text.
- The title says what is wrong, not what to build.
- Tell the owner the number and one line on what it asks for.

Priority to suggest: (1) stops unattended runs, (2) loses or misreports work, (3) speed, (4) cosmetics.

Fixing Crucible is a separate job: [maintaining-crucible.md](maintaining-crucible.md).
