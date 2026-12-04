# Wake-up watchers instead of polling

## The idea

Checking the dashboard yourself every few minutes costs a model turn each time, almost always to learn "no change". Instead, start one background command that returns only when something needs you (your harness's background-command facility; in Claude Code, the Bash tool with `run_in_background: true`). Its exit is what wakes you. Then end your turn.

Never use foreground `sleep` to wait, never chain `sleep N; check` in your own turns, never re-check "just to be sure" while a watcher is running.

## Preferred: let Crucible wake you (`crucible watch wait`)

Crucible detects the events itself and keeps them in a durable queue. Nothing is lost when your background command hits its time limit; you run it again.

```bash
crucible watch wait --name <your-agent-name>          # run as a background command with the longest timeout your harness allows
```

- It prints one JSON line (`id`, `time`, `kind`, `project`, `goal`, `ticket`, `reason`) and exits when an event is queued for you; a queued event returns at once.
- First use registers the name with defaults (all projects; `needs-owner`, `banner`, `goal-ended`, `idle`). Narrow it with `crucible watch register --name <n> --project <id>` or `--goal <id>`.
- A registration made while a hold is already open is told about that hold first.
- After you report a hold to the human and are waiting for their answer: `crucible watch ack --name <n> <event-id>` so it does not wake you again.
- Exit code 3 means the detector is offline. Follow [the recovery steps](#if-the-detector-is-offline).
- A background command that ends without output hit its time limit: start it again and say nothing.

An agent that cannot keep a background command can be woken by a command or a signed webhook instead (`crucible watch register --command …` or `--webhook … --secret-file …`); see the reference, "Watching runs".

On Windows, hooks use a protected watcher folder. If registering a hook prompts to convert an older folder, confirm with the owner before passing `--yes`. Conversion preserves wait registrations, unread events and acknowledgements. Crucible lists the removed command and webhook registrations so you can register them again.

## If the detector is offline

Run `crucible dashboard --ensure --json --state "<directory>"` for the watched state. When it reports `started` or `running`, check the **Watcher detector** row in `crucible doctor` and resume `watch wait` when the detector is running. If ensure reports `waiting` or `error`, use its message and [dashboard autostart diagnostics](commands.md#dashboard-autostart).

## Fallback: the polling script

On installs without `crucible watch`:

```bash
bash scripts/watch.sh                              # everything, all projects
bash scripts/watch.sh --project my-app
bash scripts/watch.sh --goal 5ffe80fc              # one request (intake id prefix)
bash scripts/watch.sh --ignore-need 'my-app/#9'    # a hold you already reported
```

Paths are relative to this skill's folder. Set `CRUCIBLE_DASHBOARD_URL` (or pass `--url`) if the dashboard is not at `http://127.0.0.1:8240`. Run it as a background command with the longest timeout your harness allows; many harnesses stop background commands after about two hours, so the script ends itself after 112 minutes by default (`--minutes N`) and says "window ended". It prints one line per state change and exits with `WAKE needs-owner`, `WAKE banner`, `WAKE dashboard-down`, `WAKE goal-ended`, `WAKE idle` or `window ended`.

## What each event means for you

| Event | Meaning | You do |
| --- | --- | --- |
| `needs-owner` | a goal waits for a decision | triage.md |
| `banner` | Crucible shows a warning | read it; "No Factory worker is running" means runs are frozen: commands.md, then file the cause |
| `goal-ended` | a goal finished: check its `state` (delivered, blocked, cancelled, terminated, unknown) | verify with git and the tickets; report |
| `idle` | nothing is running any more | report the final state |
| dashboard down (script only) | no answer twice in a row | follow [watcher recovery](#if-the-detector-is-offline) |

Do **not** wake for: a ticket moving between developer, verifier and checks; a delivery while other tickets continue (it is queued as `progress`; read it when you next wake with `crucible watch list --name <n> --progress`); queued tickets while the CPU is busy.

## When you wake

1. Read the event (or the script's last lines).
2. Fetch the details once (commands.md one-liners). Act.
3. After answering a hold, **confirm the ticket resumed** before you wait again; otherwise the old hold wakes you at once.
4. Start waiting again before ending the turn. A run nobody waits on is unattended in the bad sense.

## Timed wake-ups

To wake at a clock time (for example to quiet the machine before a demo), a background loop is enough:

```bash
while [ "$(date +%H%M)" -lt 1515 ]; do sleep 30; done; echo "15:15 reached"
```

## Other background work

- Long commands (test suites, a delegated coding agent, `crucible intake`) also run in the background and wake you on exit. Chain what must follow (`review; then tests`) in one command so you are woken once.
- Background commands have a time limit. Anything that must outlive it (a preview server for the owner to browse) needs something persistent instead of a helper process you started.
- When a background job you started is stopped or replaced, check that it left no child processes (test servers, runners) and stop leftovers by exact PID.
- Stopping a background command does not stop what it started. A delegated agent or a test script keeps running, and a script that was waiting for a lock will take it later. After stopping one, look for its processes and stop them by exact id.
- Several agents testing on one machine: heavy tests (browser tests, Temporal scenarios, suites) run one at a time across all agents through a shared lock directory (`mkdir` to take it, `rmdir` to release, never remove one you did not create). Write the lock rule into every brief. Parallel heavy tests produce false timeouts and waste a full suite run.
