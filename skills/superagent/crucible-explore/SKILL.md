---
name: crucible-explore
description: Explore an app Crucible builds like its users would, through a browser, and turn reproduced bugs into planned requests.
---

# Explore the app

Follow the [Crucible router](../crucible/SKILL.md) rules for owner replies. Exploration is the late safety net: scripted tests in the project's checks catch most problems per ticket, and this finds what they missed. It never runs per ticket.

## What it needs

- **Journeys.** `docs/journeys.md` in the project repository: the app's address and environment profile on top, then three to ten journeys, each with who the user is, what they want, where they start, what done looks like and what must never happen. Plain Markdown, no schema. Without the file, draft it from the README and the app, show it to the owner once, and send the approved text through [intake](../crucible-intake/SKILL.md) as a documentation request; never write it into the repository yourself.
- **An environment profile** the project declares, such as a local preview, that lists a browser MCP server (Playwright MCP or another) and a probe that proves the app answers ([environments](../crucible-superagent/references/environments.md)). The browser server must be in your own CLI's MCP configuration. Without one, propose the profile as a setup change for the owner to approve.

The profile sets the rules:

| Profile | Exploring may |
| --- | --- |
| `unattended`, browser tool `write`, an environment only this project uses (a local preview) | act as the journey's user: sign in with a test account, fill in and submit forms, create the app's own data there |
| `unattended` or `read-only`, browser tool `read`, or any shared environment | open pages, navigate and read; never submit a form or change data |
| `ask-first` | nothing: skip it and name it in the report, since only the owner can check it |

## A session

1. Run `crucible env check <profile> --as <name>`. If it fails, stop and report the profile, its sign-in and the probe's last output.
2. Walk each journey as that user would, from its start page, through the browser tool only. Do not read the project's code, tests or logs while exploring: you know only what the page shows.
3. For each problem, note the journey, the steps from the start page, what the journey expected and what happened, a screenshot (saved outside the repository), and a kind: **bug** (contradicts done or a never), **unclear** (a user would hesitate or get lost) or **not sure**.
4. Retry every suspected bug once from a fresh page. Only a bug that happens again counts; the rest are notes.
5. Reply to the owner with a short report: journeys walked, reproduced bugs, then unclear and not-sure notes in one line each.
6. Record each reproduced bug as a planned request that waits for the owner: open an intake on the diagnosing-bugs route with the steps, expected and observed result and screenshot path, and ask for the plan without starting ([intake](../crucible-intake/SKILL.md), [start commands](../crucible-superagent/references/commands.md#start-a-request)). The owner starts the ones they want: when such a request's settled plan wakes you, leave its hold for the owner and never start it yourself. Unclear notes become requests only when the owner asks.

The Developer fixing a bug works test-first, so the reproduction becomes a scripted regression test and the next exploration need not find it again.

## How often

The owner decides. They ask in the chat ("explore the app"), or you add a reminder for your own identity when they ask, which needs the `schedule` permission:

```powershell
crucible schedule add explore-weekly --name <name> --cron '0 6 * * 1' --note 'Explore <project> with crucible-explore.' --as <name>
```

A `scheduled` event whose note names crucible-explore runs one session. Token use grows with the journeys walked, so keep the list short and the cadence weekly unless the owner asks otherwise.
