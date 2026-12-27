# Ten days again, on version 1.5.4

[Back to README](../../README.md#test-runs)

Delivering once can be luck. So two days after [the first ten days](TEN-DAYS.md) we played them again on a new version of Crucible, with the same requests and the same trouble, on real Azure DevOps and GitHub projects.

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/ten-days-again/ten-days-phone.svg">
  <img src="../images/ten-days-again/ten-days.svg" alt="Ten rings, one per day, with a piece for every request. A piece is lit when the result was delivered and passed a check of its own.">
</picture></p>

**The result:** all 91 requests were delivered, and 88 of them were right. Outages, a crash and power cuts came while the work was under way, and no work was lost. A hard task of several hours passed 4,170 of 4,171 checks that Crucible never saw.

**Both runs together:** 175 of 182 requests were right.

| Day | What happens | First run | This run |
| --- | --- | --- | --- |
| 1 | A normal start | 10 of 10 | 10 of 10 |
| 2 | Crucible is updated while it works | 9 of 9 | 9 of 9 |
| 3 | The busy day: 24 requests on six projects | 24 of 24 | 24 of 24 |
| 4 | Builds on Azure Pipelines and GitHub Actions: failed, cancelled, slow, waiting | 10 of 10 | 10 of 10 |
| 5 | Everything breaks once | 11 of 11 | 11 of 11 |
| 6 | The owner changes their mind | 7 of 11 | 9 of 11 |
| 7 | Three people share one repository | 6 of 6 | 6 of 6 |
| 8 | [Hosted Developers](../HOSTED-DEVELOPERS.md), which build in the cloud | 6 of 6 | 6 of 6 |
| 9 | The Usage report is checked | 10 of 10 | 9 of 10 |
| 10 | The hard task | 4,169 of 4,171 checks | 4,170 of 4,171 checks |

Day 7 has six situations with three people instead of requests, and all six ended well.

## What "right" means

"Delivered" is not believed. After every delivery the test takes the code from Azure DevOps or GitHub and tries it. It also reads the work item: is it closed, does it name the right commit, are its boxes ticked?

Three of the 91 did not pass. [What you do in such a case](#when-a-delivery-is-not-quite-what-you-wanted) is explained below.

## Mistakes are repaired before you get the work

The first version is not always good enough. In 16 of the 91 requests the work went back to the Developer, 28 times in all, because a check failed, the Verifier objected, or something changed or was unclear. All 16 were delivered, and 15 of them were right.

## When a delivery is not quite what you wanted

You don't start over, and you don't repair code by hand.

1. **The superagent looks first.** It compares every delivery with your request. When something is wrong, it orders the repair itself. That happened on the hard task: it found four small defects after the delivery, and the repair was merged the same day.
2. **You say what is missing.** If you notice something, tell the superagent in the chat, in your own words.
3. **The correction is a new, small request.** It is built, tested and reviewed like any other. Until it is merged, the first delivery stays on your branch as it is, so you can already use what is right.

For the three requests that were not right, that means:

| What was delivered | What you say | What happens next |
| --- | --- | --- |
| The right code, but not the pull request that was asked for (twice) | "Open the pull request." | The superagent opens it. Nothing is built again. From version 1.5.5 on it also does this without being told, when your request asked for it. |
| A function that reports an error for an empty list, where the owner wanted `undefined`. An invariant of the project forbids that, so Crucible had asked, and it read the answer the wrong way. | "An empty list should give undefined, also against the invariant." | Crucible had said openly what it built and offered to change it. Your answer becomes a small request that changes the function. |

We did not play these three corrections in this run. The repair on the hard task went exactly this way.

## The work goes on when things break

On day 5, each of these happened in the middle of the work:

- Claude could not be reached.
- Azure DevOps could not be reached, and later the sign-in ran out.
- An agent was killed.
- The Temporal server, which keeps track of all running work, crashed.
- A colleague pushed to the same branch.
- A program that the tests need was missing.
- A test failed only sometimes.
- The day's token budget was used up.

All 11 requests of that day were delivered and right. One was finished while Azure DevOps was away: its work item closed by itself 14 seconds after Azure DevOps came back.

## The same on Azure DevOps and GitHub

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/ten-days-again/both-hosts-phone.svg">
  <img src="../images/ten-days-again/both-hosts.svg" alt="Pairs of dots, one pair for each request that was asked on both hosts, with the minutes on Azure DevOps and on GitHub">
</picture></p>

15 small requests were asked on both hosts, and all 30 were delivered. Half of them took less than 3.9 minutes on Azure DevOps and less than 4.9 minutes on GitHub, while other tests ran on the same computer. The longest line is a request whose plan had a mistake that had to be cleared up first.

## The busy day

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/ten-days-again/busy-day-phone.svg">
  <img src="../images/ten-days-again/busy-day.svg" alt="The tickets of the busy day on a time line, up to nine at the same time">
</picture></p>

24 requests on six projects became 35 tickets, with up to nine under way at the same time. All of them were delivered and right.

## The hard task, for the fifth time

Acorn is a JavaScript parser that many tools use. [The task](HARD-PROJECTS.md#acorn-a-deep-change-in-existing-code) is a deep change: after an edit it must parse again only what changed, and the result must always be the same as a full parse. Crucible has now built it five times, each time from nothing.

| Run | Hidden checks passed | Hours |
| --- | --- | --- |
| Three hard projects, first | 4,171 of 4,171 | 2.6 |
| Three hard projects, second | 4,171 of 4,171 | 12.5 |
| Three hard projects, third | 4,171 of 4,171 | 8.4 |
| Ten days, first run | 4,169 of 4,171 | 4.5 |
| Ten days, this run | 4,170 of 4,171 | 11.8 |

This time the power was cut for ten minutes in the middle of the work, and it went on by itself. Later the owner asked for one more thing, and that was delivered too. The Verifier, an agent that did not write the code, sent work back twice, and both times the mistakes were repaired. After the delivery the superagent went on testing by itself, found four small defects with plugins and had them repaired too. The one check that failed is about a case that the request leaves open.

The hours differ a lot from run to run. The second and third run also waited some hours for Claude's usage limit. This run used the most tokens, 85 million.

## You can see what it costs

<p><picture>
  <source media="(max-width: 600px)" srcset="../images/ten-days-again/usage-phone.svg">
  <img src="../images/ten-days-again/usage.svg" alt="Every request as a dot, the Usage report against our own count. All dots lie on or beside the diagonal.">
</picture></p>

The Usage report shows the tokens of every request. We counted them a second time from the files that Claude Code itself writes. For 90 of 95 requests both numbers are equal to the last token, and in all they are 0.2 percent apart.

## How to read these numbers

- **Only Claude.** Haiku 5.5, a small and fast model, did the everyday work. The hard task used Sonnet and Opus. Codex and Copilot did not take part.
- **Only Linux.** On Windows the automatic tests ran, but not these ten days.
- **Days of work, not calendar days.** The ten days were played in hours, mostly with small requests.
- **A team on one computer.** The three people were three installations with one Azure DevOps account. The hosted Developers were real Claude Code sessions on the same machine.
- **We wrote the test and the software.**
