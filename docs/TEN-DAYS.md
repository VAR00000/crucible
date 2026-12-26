# Ten days of real use

[Back to README](../README.md#test-runs)

[Three hard projects](HARD-PROJECTS.md) showed whether Crucible can build something difficult. This test asks another question: does it hold up in everyday use? We used it like a small team would for ten days, on Azure DevOps and GitHub, with real agents. Outages, power cuts, second thoughts and other people's changes were part of it.

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/ten-days-phone.svg">
  <img src="images/ten-days/ten-days.svg" alt="Ten rings, one per day, with a piece for every request. A piece is lit when the result was delivered and passed a check of its own.">
</picture></p>

**The result:** 87 of 91 requests were delivered and right, and all six situations with three people on one repository ended well. No work was lost in any outage or power cut. The four that were not right all come from day 6, when the owner changes their mind while the work is under way. [What went wrong](#what-went-wrong) has the details. The hard task on day 10 was delivered within all of its limits, with 4,169 of 4,171 hidden checks right.

## How the test works

- **Real hosts.** Real work items, repositories, builds and pull requests on Azure DevOps and GitHub. Both get the same requests, so the two can be compared.
- **Ten working days, played one after the other.** A day has its requests and its trouble, and ends with the computer switched off. All of it took about seven and a half hours, so these are not ten calendar days.
- **Small, fast models.** Haiku 5.5 plans, builds and reviews at low effort, because the test is about Crucible and not about the model. Only the hard task on day 10 uses Sonnet and Opus.
- **"Delivered" is not believed.** After every delivery, the run takes the code from the host and tries it. It also reads the work item: is it closed, does it name the right commit, are its boxes ticked, can a person read it?
- **Tokens are searched for.** After every day, a search through the state, the logs and all commits looks for the hosts' access tokens. Crucible never wrote one down. On day 10 our own test script had left one in its start file, and the superagent chat read that file, so it was in the record of that chat.

| Day | What happens | Requests right |
| --- | --- | --- |
| 1 | A normal start, on version 1.5.2 | 10 of 10 |
| 2 | The update to the next version, with work under way | 9 of 9 |
| 3 | The busy day: six projects, one of them a new Go service | 24 of 24 |
| 4 | Builds on Azure Pipelines and GitHub Actions: failed, cancelled, slow, waiting | 10 of 10 |
| 5 | Everything breaks once | 11 of 11 |
| 6 | The owner changes their mind | 7 of 11 |
| 7 | Three people share one repository | 6 of 6 |
| 8 | [Hosted Developers](HOSTED-DEVELOPERS.md), which build in the cloud | 6 of 6 |
| 9 | The Usage report is checked | 10 of 10 |
| 10 | The hard task: [Acorn](HARD-PROJECTS.md#acorn-a-deep-change-in-existing-code) on Azure DevOps | 4,169 of 4,171 checks |

## One request, step by step

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/one-request-phone.svg">
  <img src="images/ten-days/one-request.svg" alt="One request on Azure DevOps as a time line of five minutes: planning, Developer, tests, Azure build, Verifier and merge above, and below what the work item says at each moment">
</picture></p>

The Developer writes the code, the project's own tests and an Azure build check it, and the Verifier, an agent that did not write it, reviews it. Only then is it merged and the work item closed.

## The same on Azure DevOps and GitHub

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/both-hosts-phone.svg">
  <img src="images/ten-days/both-hosts.svg" alt="Pairs of dots, one pair for each request that was asked on both hosts, with the minutes on Azure DevOps and on GitHub">
</picture></p>

15 small requests were asked on both hosts. Half of them were done within 2.0 minutes on Azure DevOps and within 1.8 minutes on GitHub, from the start of the ticket. The large gaps in single rows are extra rounds of building or review, and both hosts have them.

## The busy day

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/busy-day-phone.svg">
  <img src="images/ten-days/busy-day.svg" alt="The 29 tickets of the busy day on a time line of about an hour, up to six at the same time">
</picture></p>

24 requests on six projects became 29 tickets. The gap in the picture is the new Go service: it stopped because of one unreadable review, and we had to ask for it again.

## Everything breaks once

On day 5, each of these happened while work was under way:

- Claude could not be reached.
- Azure DevOps could not be reached, and later the sign-in ran out.
- An agent was killed in the middle of its work.
- The Temporal server, which keeps track of all running work, crashed.
- A colleague pushed to the same branch.
- A program that the tests need was missing.
- A test failed only sometimes.
- The day's token budget was used up.

All 11 requests were delivered and right. Two of them needed the owner: one waited until the owner had installed the missing program, the other until the owner had raised the budget.

## Does the Usage report tell the truth?

The Usage report shows what every request cost. We counted the same tokens a second time, from the files that Claude Code itself writes.

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/usage-phone.svg">
  <img src="images/ten-days/usage.svg" alt="Every request as a dot, the Usage report against our own count. All dots lie on the diagonal.">
</picture></p>

For 96 of 99 requests, both numbers are equal to the last token. In all, the report says 91.9 million and our count 91.8 million. In two of the other three, an agent was stopped while it was writing. The report counts the reply that was cut off and says that a part is unknown, while Claude Code's files never got it. The third differs by about 0.1 percent.

Then we asked for something wasteful on purpose: a tiny function, for which the agents had to read 24 long files. The report put it at the top of its list, with 16.5 times the usual tokens for its size. The next two on the list were real waste too: functions of one line that were repaired four and five times. [What went wrong](#what-went-wrong) says why.

<p><picture>
  <source media="(max-width: 600px)" srcset="images/ten-days/usage-list-phone.png">
  <img src="images/ten-days/usage-list.png" alt="The Usage report's list of things to look at. The wasteful request is at the top.">
</picture></p>

There is one gap: what hosted Developers use is missing, and the report does not say so.

## The hard task

On day 10, Crucible built the document feature for [Acorn](HARD-PROJECTS.md#acorn-a-deep-change-in-existing-code) that it had already built three times for the hard projects, this time from nothing again and on Azure DevOps. It took four and a half hours and 53 million tokens. The power was cut for ten minutes in the middle, and right after that the owner asked for one more thing.

All six tickets were delivered: four for the feature, one for the extra wish, and one that the superagent asked for by itself after it had found a small mistake in the finished work. Review sent work back once. Speed, memory and file size are within the owner's limits.

Our hidden checks, 4,171 in twelve areas, found two things:

- **A new test that sometimes fails.** Crucible wrote 203 tests for the feature. One of them depends on how deeply the computer lets a program nest its calls, which is not always the same. It failed in three of our ten runs. The feature itself is right there.
- **A case that the request left open.** Crucible chose to refuse it with an error and wrote that into the documentation. Our check expected the other choice.

The three earlier runs passed all 4,171.

## What went wrong

The run found 20 problems in Crucible. By the next day, 17 of them were fixed: 12 in version 1.5.3 and five for version 1.5.4. The last three are being built: cancelling a ticket that others wait for, a way to say "go on" after the cause of a stop is gone, and closing the original of a split work item. The list below describes what happened during the run, before the fixes.

**The owner was not told, or was told the wrong thing**

- **A work item that changed during the work.** The owner changed 10 percent to 15 percent in the description while the work was under way. Crucible delivered 10 percent on both hosts. On GitHub it at least said that the text no longer matched. On Azure DevOps it closed the work item without a word.
- **Cancel one, lose another.** The owner cancelled one of three tickets. Another ticket was waiting for it, and it was dropped without a message.
- **A forgotten pull request.** The owner asked for a pull request after the delivery. The delivery fell into a restart, and nobody came back to the promise. On GitHub the pull request is missing too, but that one is our fault: we had connected no superagent chat to that project, so nobody could open it.
- **A slow build with a wrong reason.** A build took longer than allowed. Crucible said that the rejected change was unchanged, which has nothing to do with it.
- **An original left open.** When a work item was split into several tickets, those were closed and the original stayed New.

**The work stopped or was done twice**

- **An invariant approved twice.** The owner approved a change to an invariant, a rule that the project has written down, during planning. The review did not know about it, sent the work back again and again, and then the owner was asked a second time.
- **One bracket too few.** A review said "passed", but its answer was not readable by a program. That stopped the big Go service at its fifth ticket. Crucible offered to run it again, but no command can do that, so we had to ask for it a second time.
- **A passed build thrown away.** When the host refused to delete a temporary branch, Crucible ran the same build again and again.
- **Nothing to press after the cause is gone.** A program was missing, Crucible said so, the owner installed it, and there was no way to say "go on".
- **A ticket that stayed open.** Azure DevOps was away at the moment of a delivery. The code was delivered, but the work item was never closed. On day 10 the same happened to a ticket that was just being closed when the power went out.
- **Slow to wake up.** After a normal shutdown, open work waited until the next command.
- **A request lost at the start.** One request, sent in the first seconds after a power cut, was refused with a technical error and had to be sent again.

**Numbers and small things**

- **Hosted Developers look free.** The Usage report does not count what they use, and does not say that something is missing.
- **Crucible's own messages are not counted.** Each message to the superagent chat costs about 25,000 tokens, nearly all of them the cheap, cached kind.
- **The cloud takes a place at home.** A ticket that waits for its hosted Developer still counts against the limit of the own machine.
- **Empty boxes.** After a change by the owner, the closed work item shows no box ticked, although the review confirmed them.
- **An odd address.** The Usage page breaks when its address has an unknown setting in it, as an old bookmark can.
- **Work past midnight.** A run that goes on past midnight counts wholly on the day it began, and the report does not say so.
- **Behind a proxy.** Crucible could not reach its own Temporal server until the proxy was told to leave local addresses alone.

Version 1.5.2, used on day 1, also left Azure work items open and without a comment. The next version already had the fix, and from day 2 on they were right.

**Our own mistakes.** The test had its faults too. One request for the cart page could be read in two ways, so it was asked again. One change by the owner came after the delivery, so it was not tried. Parts of day 6 and day 7 were played again after errors in our script, and two of the "faults" it reported were its own. And our script left the access token of day 10 where the superagent chat could read it.

## What this does not show

- The days were played in hours. Problems that need real weeks, such as a disk that fills up slowly, did not get the time to appear.
- Most requests were small, and the model was the same for all. The hard task is a single run.
- "Three people" were three separate installations with one Azure DevOps account. Two people who are assigned the same work item under different names were not tried.
- The hosted Developers were real Claude Code sessions of another user on the same cloud machine, not sessions opened on claude.ai.
- We wrote the test and the software. The checks try what each request asked for. They do not prove that there is no other mistake.
- Everything ran on Linux.
