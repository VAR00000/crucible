# Schedule recurring work and one-time reminders

[First reminder](#schedule-a-morning-check) · [Five-minute test](#test-delivery-in-five-minutes) · [Cron examples](#choose-a-time) · [Manage schedules](#change-or-stop-a-schedule) · [Troubleshooting](#when-a-reminder-seems-to-have-done-nothing)

A schedule sends a note to a named superagent at a chosen time. The superagent reads it and uses the permissions it already has. The note is plain text. Crucible never runs it as a shell command.

## Schedule a morning check

**In chat**, ask a connected superagent with [permission to add reminders](#permissions).

> Every weekday at 07:00 UTC, check the shop project for goals waiting for me. Record the goal IDs and the decisions I need to make, or record that none are waiting. Do not change anything. Call the schedule morning-check and tell me when it will run next.

**In your own terminal**, use these commands in PowerShell or a Linux shell if you didn't already set the reminder in chat. Replace `shop` with your project ID and `superagent` with a registered identity whose scope covers it.

```sh
crucible superagent list
crucible schedule list
crucible schedule add morning-check --name superagent --cron '0 7 * * 1-5' --note 'Check shop for goals waiting for me. Record their IDs and decisions needed, or record none. Make no changes.'
crucible schedule list --json
```

Find `morning-check` in the list. Check its `registration`, `note`, `nextRun` and `paused` fields. The name after `add` identifies this reminder. The name after `--name` identifies who receives it. Naming a project in the note leaves the identity's scope unchanged.

## Make sure someone will receive it

Open **Superagent** on the dashboard. Check the detector heartbeat and the identity under **Who answers for you**. The dashboard service must be running when you want reminders to fire. You can close the browser tab.

| How you work | What needs to be running |
| --- | --- |
| You keep an agent chat open | The identity should show **Connected**. The event goes to that chat. |
| Nobody keeps a chat open overnight | Use an identity with [automatic waking](REFERENCE.md#automatic-superagent-waking). Look for **Wakes automatically** or **Awake**. |
| Your own harness handles reminders | Keep a local listener waiting with [`watch wait`](SUPERAGENT.md#how-events-reach-it). Command registrations cannot receive schedules directly. |

To set up a separate overnight identity for the registered project `shop`, one option is to open a terminal in a trusted working directory with Claude Code installed and signed in, then run these commands.

```sh
crucible superagent install lookout --tool claude --project shop --events scheduled --launcher auto
crucible superagent list
```

With `--events scheduled` this identity wakes for its reminders only. Without it, it also wakes for the project's questions, warnings and finished work, and may answer them. A new launcher uses the current working directory. If you supply `--launcher-cwd`, give an absolute local path. Use `--name lookout` when adding its reminders. Installing a listener does not move another listener's schedules. [Launcher setup](REFERENCE.md#automatic-superagent-waking) covers Codex, Copilot and changing an existing launcher.

### Permissions

As the owner, you can create reminders from your terminal. To let a connected agent manage its own reminders, inspect its grants and give it `schedule` if needed.

```sh
crucible superagent permissions superagent
crucible superagent permissions superagent --grant schedule
```

| Action | Permission for the superagent |
| --- | --- |
| List its own reminders and handle events | `watch` |
| Add or remove its own reminders | `schedule`, off by default |
| Pause or resume a reminder | Owner authority for all projects. You can also do this yourself from your terminal. |
| Read status, read reports and record a result | `status`, `reports` and `note`, respectively |
| Submit a new request | Separate `start` grant for the project or applicable owner authority |

The agent uses `--as` for its own commands. The owner examples here assume your own terminal. A one-time reminder and a recurring one have the same permissions. [More on grants](SUPERAGENT.md#what-it-is-allowed-to-do)

## Test delivery in five minutes

Ask in chat, “In five minutes, check shop's status once. Record the result under delivery-test.” Or run **one** of the following in your terminal.

**PowerShell**

```powershell
$when = (Get-Date).ToUniversalTime().AddMinutes(5).ToString('s') + 'Z'
crucible schedule add delivery-test --name superagent --at $when --note 'Read shop status once and record the result under delivery-test.'
```

**Linux with GNU date**

```sh
when=$(date -u -d '+5 minutes' +%Y-%m-%dT%H:%M:%SZ)
crucible schedule add delivery-test --name superagent --at "$when" --note 'Read shop status once and record the result under delivery-test.'
```

After the scheduled time, check three things separately.

| Question | Where to look | What it establishes |
| --- | --- | --- |
| Did the reminder fire? | `crucible schedule list --json` | `lastRun` records when the dashboard emitted the event. After a one-time reminder fires, `nextRun` is `null`. |
| Did the agent pick it up? | **Superagent → Events** | Find the `scheduled` event and its claim or handling result. Expand **Handled** for older events. |
| Did the work finish? | The agent's recorded result, **Action log** and any linked goal | For this test, ask for the recorded shop status. For a build or check, inspect its own outcome and evidence. A handled reminder can still describe a blocked action. |

For a terminal view of recent actions use `crucible superagent log --json`. A completed one-time reminder stays in the list until you remove it with `crucible schedule remove delivery-test`.

## Choose a time

Use exactly one of `--at` and `--cron`. A one-time `--at` takes a future ISO 8601 timestamp with `Z` or an explicit offset such as `+01:00`. A recurring `--cron` always uses **UTC**. Quote the expression so the shell leaves the stars alone.

| Minute | Hour | Day of month | Month | Day of week |
| --- | --- | --- | --- | --- |
| 0 to 59 | 0 to 23 | 1 to 31 | 1 to 12 | Sunday is 0 or 7, Monday is 1 |

| Desired time in UTC | Cron |
| --- | --- |
| Every hour on the hour | `0 * * * *` |
| Every night at 02:00 | `0 2 * * *` |
| Weekdays at 07:00 | `0 7 * * 1-5` |
| Monday and Friday at 06:30 | `30 6 * * 1,5` |
| Every six hours starting at midnight | `0 */6 * * *` |
| First day of each month at 04:00 | `0 4 1 * *` |

Use numbers for days and months. A star means every value. Use commas for lists, a hyphen for a range and a slash for a step. With specific values in both day fields, either day can match. For example, `0 9 1 * 1` means every Monday **and** every first of the month.

A fixed 07:00 UTC reminder arrives at 08:00 in mainland Spain in winter and 09:00 in summer. To keep the same local hour across daylight saving changes, replace the schedule when the offset changes.

## More examples

### Daily health check

Ask “Every day at 09:00 UTC, review Crucible health and record only issues that need attention.” With the default status and note permissions, the agent can record its findings. Check the list first. Installing with `--daily-check` may already have added a 09:00 UTC health reminder.

```sh
crucible schedule add daily-health --name superagent --cron '0 9 * * *' --note 'Review Crucible health. Record any issues that need attention.'
```

### Friday results review

Ask “Every Friday at 15:00 UTC, review the latest shop goal and record which checks failed. Leave the goal alone.” The agent needs access to the project and its reports.

```sh
crucible schedule add friday-results --name superagent --cron '0 15 * * 5' --note 'Review the latest shop goal. Record its ID and any failed checks. Do not rerun anything.'
```

Expect a goal ID and a summary of existing results, or a note that no report was available. To investigate a particular run once, use the [one-time example](#test-delivery-in-five-minutes) with that goal ID in the note.

### Weekly browser exploration

Ask “Every Monday at 06:00 UTC, walk the shop user journeys with crucible-explore and report reproducible bugs.” First configure [the journeys, browser and environment profile](REFERENCE.md#exploring-the-app). Give the identity the access needed for that environment and for planning requests.

```sh
crucible schedule add explore-weekly --name superagent --cron '0 6 * * 1' --note 'Explore shop with crucible-explore.'
```

Expect a report of the journeys tried and bugs reproduced. Each reproduced bug becomes a proposed plan for you to start. A reminder alone does not authorize a repair.

## Change or stop a schedule

| Goal | Owner command |
| --- | --- |
| See all reminders and their times | `crucible schedule list` |
| Temporarily stop a reminder | `crucible schedule pause morning-check` |
| Resume that reminder | `crucible schedule resume morning-check` |
| Delete it | `crucible schedule remove morning-check` |

To change the time, recipient or note, save the old details with `crucible schedule list --json`, remove that entry, then add it again with the revised values. Names must be unique. Pausing or removing a reminder does not cancel work already started.

**Missed runs.** After downtime the dashboard emits one catch-up event per overdue schedule, even if several occurrences were missed. It advances a recurring schedule to the next future time. Pausing keeps the due time, so resuming an overdue reminder can trigger it immediately.

**Overlapping work and cost.** Automatic waking allows one run per identity at a time. One run can handle several events. New reminders can arrive while a previous goal is still running. For repeated work, ask the agent to check for an active equivalent goal before starting another. Each wake can consume tokens. The defaults are a 60-second minimum gap, six runs per rolling hour, 24 per rolling day and 15 minutes per run. These limits apply to the identity across all its events. An hourly reminder can use all 24 wakes by itself. See [wake limits and recovery](REFERENCE.md#automatic-superagent-waking).

See the [schedule command reference](REFERENCE.md#schedules) for the complete syntax.

## When a reminder seems to have done nothing

| Symptom | What to check |
| --- | --- |
| No schedule listed | Check the installation and state directory. Use the owner's terminal to list all identities' entries. Check for a duplicate name or a rejected time. |
| `nextRun` is overdue | Check `paused` and the dashboard heartbeat. Run `crucible doctor` and check whether the installation was paused. |
| `lastRun` changed but nobody answered | Open [Superagent](DASHBOARD.md#superagent), find the event, check reachability and inspect the last wake result. Reconnect the chat or restore its listener. |
| Waking stopped | Check the limits, tool sign-in and launcher errors. Once the cause is resolved, the owner can run `crucible superagent resume superagent` for that identity. This resumes the listener. Use `schedule resume` for a paused reminder. |
| The event was handled but a check did not run | Read the action result and the project's own check records. Check project scope, permissions and prerequisites before repeating work. |
