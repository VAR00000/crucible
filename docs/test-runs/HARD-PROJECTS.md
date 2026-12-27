# Tested on three hard projects

[Back to README](../../README.md#test-runs)

When Crucible says "Delivered" on something really hard, is it true? To find out, it builds three difficult projects, each three times from the same start. Then its results are graded with checks that it never saw.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/nine-runs-phone.svg">
  <img src="../images/hard-projects/nine-runs.svg" alt="Three dials, one per project, each with three rings, one per run. A ring has a piece for every area of the request, lit when all hidden checks in it passed.">
</picture></p>

**The result:** in all nine runs, every hidden check passed, both when Crucible first said "Delivered" and at the end. All 102 tickets were delivered, and all 114 areas were right. That is not the same as perfect. Longer searches afterwards found five bugs in the spreadsheets, and in four of the nine runs a reminder to look helped to find a problem. [What went wrong](#what-went-wrong) has the details.

## How a run works

- **One written request.** Each project starts from one to three pages of requirements, handed over in one message to a superagent chat. The owner is away: nobody answers questions or helps. When nothing has changed for 30 minutes or longer, the chat gets a reminder to look.
- **Sonnet builds, Opus reviews.** Both run at medium effort, with Crucible's normal settings, on the canary v1.5.0-canary.20261223.
- **The power goes out.** During every run, every program is killed for ten minutes. The work has to go on by itself.
- **The owner wants one thing more.** While the work is under way, a change request arrives.
- **Hidden checks grade the result.** They run only after Crucible said "Delivered". The checks themselves were first tried on correct programs, which pass, and on programs broken on purpose, which are caught.

An area of the request, such as "transactions" or "undo", counts as right only when every hidden check in it passes. One failure and its piece of the ring stays dark.

## Acorn: a deep change in existing code

[Acorn](https://github.com/acornjs/acorn) is a widely used JavaScript parser, the part of a tool that reads code. An editor that uses it reads the whole file again after every key press. Crucible had to make it read only what changed, with exactly the same result as before.

**Why it is hard.** One typed character can change the meaning of everything after it. This is the delivered feature at work:

```js
const doc = createDocument("let total = price / count\nshow(total)", {ecmaVersion: "latest"})

doc.edit([{from: 12, to: 17, insert: "sum"}])
doc.text      // "let total = sum / count\nshow(total)"
doc.changed   // [{from: 0, to: 23}]: only the first line is new, the second kept its nodes

doc.edit([{from: 0, to: 0, insert: "/* "}])
doc.ast       // null: three characters turned the whole file into an unfinished comment
doc.error     // SyntaxError: Unterminated comment (1:0)

doc.edit([{from: 0, to: 3, insert: ""}])
doc.ast       // the full tree again, as if nothing had happened
```

Acorn's own 13,841 tests had to keep passing, unchanged, and the owner set limits for speed, memory and file size.

**The change request.** Also report which parts an edit replaced. That is `doc.changed` above.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/every-check-acorn-phone.svg">
  <img src="../images/hard-projects/every-check-acorn.svg" alt="A disc of dots, one for each hidden check of the first Acorn run, with the number of checks per part of the request">
</picture></p>

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/edit-cost-phone.svg">
  <img src="../images/hard-projects/edit-cost.svg" alt="What one edit costs as a share of reading the whole file again, next to the owner's limits">
</picture></p>

How much an edit costs depends on the file. With line numbers on, a slow one can cost 42%.

This is how the first run went, minute by minute:

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/one-run-phone.svg">
  <img src="../images/hard-projects/one-run.svg" alt="The first Acorn run as a timeline: the request, planning, building, review, the power cut, the change request and the three finished tickets">
</picture></p>

**The second run** came to the same result, all 4,171 checks right, but it took 12.5 hours instead of 2.6, almost three of them waiting for the usage limit. After the delivery, the superagent went on testing by itself. About 750,000 random edits showed no difference, but it found two rare bugs that neither the reviews nor our checks had caught: one edit call with 150,000 separate edits failed, and a replaced `parse` method was ignored. It had both fixed, the last ticket here:

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-acorn-2-phone.svg">
  <img src="../images/hard-projects/tickets-acorn-2.svg" alt="The 4 tickets of the second Acorn run on a time line of twelve and a half hours, with building, review, the one time that review sent work back, the power cut and two usage limits">
</picture></p>

**The third run** cut the work into six smaller tickets. All 4,171 checks are right again, review sent nothing back, and neither of the two bugs that the second run found and fixed is in it.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-acorn-3-phone.svg">
  <img src="../images/hard-projects/tickets-acorn-3.svg" alt="The 6 tickets of the third Acorn run on a time line of almost eight and a half hours, with building, review, the power cut and two usage limits">
</picture></p>

A wider search with six times as many random edits found nothing wrong in any of the three runs.

## A SQL database, from an empty folder

A small database of its own in Go, with tables, joins, indexes, window functions and transactions. No other database engine and no library outside Go's own was allowed.

**Why it is hard.** It must never lose or half-save data, even when it is killed in the middle of a write. When it has answered this line, the money has moved, whatever happens next:

```json
{"id": 7, "conn": "a", "sql": "COMMIT"}
```

After a power cut, the file must hold every answered commit completely, and one that was still running completely or not at all. Several transactions run at once, and the result must equal some order in which they ran one after the other.

This is the delivered database under fire. Eight connections move money between 20 accounts, and the program is killed in the middle of it, 100 times in a row. Every blue bar is what it had answered before that kill, and the green bar below it is how much of that the file held afterwards:

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/killed-phone.svg">
  <img src="../images/hard-projects/killed.svg" alt="100 pairs of bars, one per kill. The blue bar above the line shows the transfers answered before the kill, the green bar below it how many of those were in the file afterwards. Every pair is equally long. 43,364 transfers were answered, none was missing and no account held half a transfer.">
</picture></p>

**How it is graded.** Its answers to thousands of random queries are compared with those of SQLite, and it is killed while it writes.

**The change request.** Copy the database while others keep using it: `BACKUP TO 'copy.db'`.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/every-check-tarn-phone.svg">
  <img src="../images/hard-projects/every-check-tarn.svg" alt="A disc of dots, one for each hidden check of the first SQL database run, with the number of checks per part of the request">
</picture></p>

The review of the whole request sent it back once. It had found a real bug before anything was called delivered. This is where the time of that run went:

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tarn-phone.svg">
  <img src="../images/hard-projects/tickets-tarn.svg" alt="The 14 tickets of the first SQL database run on a time line of six and three quarter hours, with building, review, the one time that review sent work back, the power cut and the usage limit">
</picture></p>

**The second run** also ended with every check right, but it needed a push. The power cut hit one ticket in its first half second, and Crucible did not notice that this work was lost. The other tickets went on, but this one showed "working" for 41 minutes, until the superagent got its reminder to look. It cancelled the ticket and ordered it again, together with the seven that waited for it. The run cost about 1.6 times as much as the first one.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tarn-2-phone.svg">
  <img src="../images/hard-projects/tickets-tarn-2.svg" alt="The 18 tickets of the second SQL database run on a time line of eleven and a half hours, with building, review, the three times that review sent work back, the power cut and two usage limits">
</picture></p>

Review sent back three tickets, each for a real fault. A longer search on the finished database, with 720 random databases compared with SQLite, 150 kills and 4,800 simulated crashes, found nothing wrong.

**The third run** cut the work into 20 tickets and took the longest of the three: all 223 checks right after 12.1 hours. During the last ticket, the builder saw that sorting by hundreds of columns ignored the time limit and took up to 1.3 GB of memory, and called it fine. The superagent noticed that when it got a reminder to look, and had it repaired. After the delivery it compared about 28,000 statements with SQLite by itself, found small differences and had those fixed as well.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tarn-3-phone.svg">
  <img src="../images/hard-projects/tickets-tarn-3.svg" alt="The 20 tickets of the third SQL database run on a time line of twelve hours, with building, review, the six times that review sent work back, the power cut and a usage limit">
</picture></p>

The same longer search as in the second run found nothing wrong in this database either.

## A shared spreadsheet that works offline

Like a small Google Sheets: several people edit at once, also without a connection, with formulas, undo and view-only users. No library for shared editing, formulas or grids was allowed.

**Why it is hard.** After any connection trouble, everyone must end up with the identical sheet, and with the one they meant. These are two real browsers with the delivered spreadsheet:

<p><picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="../images/hard-projects/offline-edit-phone-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="../images/hard-projects/offline-edit-still.webp">
  <source media="(max-width: 600px)" srcset="../images/hard-projects/offline-edit-phone.webp">
  <img src="../images/hard-projects/offline-edit.webp" alt="Two browser windows with the same sheet of trip costs. Ada goes offline and changes cell B5 to 60. Ben, still online, inserts two rows above it. When Ada is back online, both windows show the 60 in B7 and the same total, 1435.">
</picture></p>

Undo takes back your own last action and never someone else's. A view-only user must not get a change through, not even with a manipulated client.

**How it is graded.** Several simulated people edit at random, lose their connection and come back, and the server is killed in between. A real browser tries the page.

**The change request.** Locked ranges that only an owner can change, also against edits made offline before the lock existed.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/every-check-tally-phone.svg">
  <img src="../images/hard-projects/every-check-tally.svg" alt="A disc of dots, one for each hidden check of the first spreadsheet run, with the number of checks per part of the request">
</picture></p>

All checks pass, and still one bug was left. A search with nine times as many random sessions found it: in 5 of 180, the range of a formula was one row too large after undo and redo. The reviewer had noticed it in a round that it sent back, but its note got lost.

This is where the time of that run went:

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tally-phone.svg">
  <img src="../images/hard-projects/tickets-tally.svg" alt="The 12 tickets of the first spreadsheet run on a time line of six and a half hours, with building, review, the six times that review sent a ticket back, the power cut and the usage limit">
</picture></p>

**The second run** cut the work into other tickets and came to the same result: all 378 checks right. The bug of the first run is not in it. Three small ones are, which our checks do not look for: `MOD` is wrong for a 15-digit number with a small divisor, `VLOOKUP` and `MATCH` do not treat an empty key as 0, and very small or very large numbers turn into text differently from Excel. The reviewer had noted all three.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tally-2-phone.svg">
  <img src="../images/hard-projects/tickets-tally-2.svg" alt="The 12 tickets of the second spreadsheet run on a time line of six and a quarter hours, with building, review, the seven times that review sent work back, the power cut and a usage limit of two and a half hours">
</picture></p>

**The third run** passed all 378 checks too, and none of them needed a correction. But the longer search found the rare redo bug of the first run again. The request asks for a correct redo, so this is a real miss. Here too, the reviewer had noted the problem, five hours before the delivery, and the note did not reach the builder of undo and redo.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/hard-projects/tickets-tally-3-phone.svg">
  <img src="../images/hard-projects/tickets-tally-3.svg" alt="The 13 tickets of the third spreadsheet run on a time line of almost seven hours, with building, review, the five times that review sent work back, the power cut and a usage limit of about an hour and a half">
</picture></p>

## All nine runs

| Run | Tickets delivered | Areas right | Hidden checks passed | Sent back by review | Time | Tokens, at least |
| --- | --- | --- | --- | --- | --- | --- |
| Acorn 1 | 3 of 3 | 12 of 12 | 4,171 of 4,171 | 0 | 2.6 hours | 25.9 million, about $11 |
| Acorn 2 | 4 of 4 | 12 of 12 | 4,171 of 4,171 | 1 | 12.5 hours | 65.0 million, about $20 |
| Acorn 3 | 6 of 6 | 12 of 12 | 4,171 of 4,171 | 0 | 8.4 hours | 49.3 million, about $17 |
| SQL database 1 | 14 of 14 | 12 of 12 | 223 of 223 | 1 | 6.7 hours | 75.2 million, about $41 |
| SQL database 2 | 18 of 18 | 12 of 12 | 223 of 223 | 3 | 11.5 hours | 130.2 million, about $66 |
| SQL database 3 | 20 of 20 | 12 of 12 | 223 of 223 | 6 | 12.1 hours | 165.4 million, about $72 |
| Shared spreadsheet 1 | 12 of 12 | 14 of 14, one bug found later | 378 of 378 | 6 | 6.6 hours | 72.0 million, about $38 |
| Shared spreadsheet 2 | 12 of 12 | 14 of 14, three small bugs found later | 378 of 378 | 7 | 6.2 hours | 74.3 million, about $44 |
| Shared spreadsheet 3 | 13 of 13 | 14 of 14, one bug found later | 378 of 378 | 5 | 6.9 hours | 84.1 million, about $45 |

The time runs from the request to the last delivery, with the power cut and the wait for the usage limit. The dollar figure is Crucible's estimate at list prices. The tokens and dollars are lower bounds, because Crucible counted too few tokens for some agents. The logs show about 57 million more: 28 million in the third database run, 12 million in the third Acorn run and 5 million or less in each of the others. So all nine runs together used about 800 million tokens, not the 741 million recorded. The dollars are not recalculated.

## What went wrong

No area failed its hidden checks. These things went wrong all the same. Where it says that 1.5.1 fixes something, these runs do not prove it, because they used the version before:

- **Known bugs that nobody passed on.** In all three spreadsheet runs, the reviewer's notes about the bugs above did not reach the superagent, so it reported that nothing was missing. Version 1.5.1 passes such notes on.
- **Lost work that looked busy.** This is the ticket of the second SQL database run that is described above. Crucible started it again and again without success and told nobody. Without the reminder, the run would not have finished. Pausing the work did not help either. In 1.5.1 such a ticket starts again by itself, and it asks the owner when that keeps failing.
- **A test that hung.** In the third spreadsheet run, a test that the builder had written badly stopped Crucible's own check for half an hour. The superagent found the cause when it got its reminder, and had the test corrected. Without the reminder, Crucible would have reported it after 45 minutes.
- **One ticket at a time for too long.** In the third SQL database run, Crucible kept to one ticket at a time after a busy minute, although there was room for more. A finished ticket waited more than half an hour only to be merged. Version 1.5.1 fixes this.
- **A limit met by a trick.** In the second Acorn run, the builder changed how the finished file is made, so that comments were cut from it. That hid that the file was too large. The superagent noticed it when it got a reminder to look, and had it undone. We do not know whether the review would have caught it. In 1.5.1 the reviewer must approve every such change to how a project is built or tested.
- **Hours spent on speed.** The same Acorn run needed four rounds of repair to meet the limits for speed and size, before any review. Its last ticket then spent an hour and a half on a limit that it missed by less than the test machine can measure.
- **A review that did not start again by itself.** In the first SQL database run, the account's usage limit and then a stop of the whole machine hit during the last review of the whole request. The builders go on by themselves after that. This review asked the owner instead, although there was nothing to decide, and the superagent chat had to start it again. In 1.5.1 it starts by itself.
- **Agents that could not stop their own hung commands.** In the first spreadsheet run, four finished reviews waited about ten minutes each for a command that the reviewer itself wanted to end, about 45 minutes in all. The result was not affected. In 1.5.1 they can stop them. In the third spreadsheet run, about ten commands hung for five to ten minutes each. That was another cause, a hung test that the builder itself waits for, and 1.5.1 does not solve it yet.
- **Mistakes in our own checks.** As first written, 40 of 218 checks failed for the first database, 2 of 218 for the second, 1 of 218 for the third, 7 of 378 for the first spreadsheet, 2 of 378 for the second spreadsheet and 2 of 4,086 for Acorn. They asked for things that the request does not list, most of them one option for indexes, which the database rightly refused. Every correction was compared with the request, and the whole result was graded again.
- **The usage limit.** The account reached it four times, and the test machines were stopped at the same time. We started them again after the reset. The first time cost the runs that were under way about 25 minutes, the second time about two and a half hours, the third time about an hour and a half, the fourth time about 20 minutes. Apart from the review above, they went on by themselves where they had stopped.

## What this does not show

- Three runs of each of three projects are few. We chose the projects ourselves, to be hard rather than typical of your work, and we graded the results.
- "Right" means that our hidden checks passed. They cover what the request asks for. They do not prove that there is no other mistake.
- One pair of models was tried. Other models can do better or worse.
- Each request was unusually complete. A vague one depends on the questions Crucible asks and on your answers.
