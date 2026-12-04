# Commands, paths and where to look

Crucible runs natively on Windows. Examples use Git Bash syntax; use PowerShell for Windows-only things (process lists, services).

## Places

| Thing | Where |
| --- | --- |
| Crucible install | The checkout the `crucible` command was linked from. Read-only for you. |
| Crucible state | `%LOCALAPPDATA%\crucible` |
| Run artifacts per request | `%LOCALAPPDATA%\crucible\native\<intake-id>\` |
| Dashboard | `http://127.0.0.1:8240` on the Crucible machine, or the remote address the owner configured |
| Dashboard data | `<dashboard>/api/dashboard` (readable from the machine itself without sign-in) |
| Dashboard log (start and restart events) | `%LOCALAPPDATA%\crucible\dashboard\dashboard.log` |
| Worker log (starts, exits, restarts) | `%LOCALAPPDATA%\crucible\worker.log` |
| Temporal | `127.0.0.1:7233`, UI on `:8233`; a `temporal` CLI ships under the install's `.factory\tools\temporal-cli\` |
| Project file | `crucible.json` in the project root |
| Your request and answer files | Keep them outside the project repository, numbered: `<somewhere>/<project>-intake/NN.txt` |

Set `CRUCIBLE_DASHBOARD_URL` if the dashboard is not on the default local address.

## Starting and talking

```bash
cd <project root>
# New request. The Orchestrator plans it, and starts delivery if the brief says so.
crucible intake crucible.json /path/NN.txt --json > /path/NN.out.json 2> /path/NN.err.txt
# Continue the conversation, or answer the Orchestrator:
crucible intake crucible.json /path/NN.txt <intake-id> --json > /path/MM.out.json 2> /path/MM.err.txt
# Read the Orchestrator's last reply:
node -e 'const j=require("/path/NN.out.json");console.log(j.id,j.revision,!!j.started);console.log(j.messages.at(-1).content)'
```

`--yolo` lets workers act without asking for tool, path and network approval. Whether runs use it is the owner's decision, per machine; never add it on your own.

Run `crucible intake` in the background (planning takes minutes) and read the JSON when it finishes.

A request that has already started work still takes answers this way: Crucible continues it in a linked intake and names that intake in the reply. Use the new id from then on.

## Answering a running ticket (owner decision or ruling)

```bash
# Outcome key: the ticket's key inside the goal (dashboard data: outcomes[].key).
R=$(crucible status --intake <intake-id> <outcome-key> 2>&1 | grep -m1 controlRevision | grep -o '[0-9]*')
crucible amend --intake <intake-id> ${R:-0} <unique-key-for-this-decision> /path/NN.txt <outcome-key>
```

Success prints `"pendingAmendments": 1`. The key must be new for each decision.

A ticket that is **blocked after repairs** stays answerable inside its goal, and the tickets that depend on it wait for it:

```bash
crucible recheck --intake <intake-id> <outcome-key>    # the review passed and only the checks failed: run the checks again on the same candidate
crucible amend --intake <intake-id> <rev> <key> /path/NN.txt <outcome-key>    # an owner ruling grants one more round
```

What Crucible settles without you:
- **A busy check port** ("endpoint busy", address in use while another ticket's check runs) is retried and does not cost a round. If a round is still charged for it, set `"exclusive": true` on that check in the project file and file the case.
- **Holds expire** after `holds.ownerTimeoutHours` (default 168). An expired ticket ends Blocked with a tracker comment.
- **Rulings come to the owner.** `triage.autoApply` is off by default; each hold records whether Crucible would have applied the ruling itself.

## Final review

A required final review must pass before the goal is Delivered. The Factory supplies the candidate and retained evidence, including bound tracker captures. For a final review waiting on evidence, read the reason and resume condition in Needs you. Once the condition is met, choose Re-check or run `crucible recheck --intake <intake-id>` for a standalone final review. Add the outcome key for a ticket hold. Report an unavailable review or a rejection with its recorded findings.

## Watching

```bash
crucible watch wait --name <agent-name> [--timeout <seconds>]   # blocks; prints the next event as one JSON line
crucible watch ack --name <agent-name> <event-id-or-hold>       # a hold you reported: do not wake me again for it
crucible watch list                                             # registrations
crucible watch register --name <n> [--project <id>] [--goal <id>] [--events needs-owner,banner,goal-ended,idle,progress]
```

Exit code 3 from `wait` means the watcher detector is offline. Follow [watcher recovery](watchers.md#if-the-detector-is-offline).

## Dashboard autostart

Run `crucible doctor --json` for `dashboard.status` and `autostart.status`. If a Windows installation is missing its task, `crucible doctor --fix` can register it. The setup choice is Q15. The task runs at logon, at boot where permitted, and every five minutes.

Use `crucible dashboard --ensure --json --state "<directory>"` for a background check. `running` and `started` report its loopback URL. `waiting` reports the dependency or startup condition to resolve. `error` reports a launch failure.

## If the worker is gone

The dashboard supervises workers after a crash or a reboot. It records restart attempts in `worker.log` and tries up to three times in five minutes. If a goal needs manual recovery, fix what the dashboard names and use the exact intake and state it prints:

```bash
crucible run --intake <intake-id-of-a-running-goal> --state "<directory>"
```

Confirm the command prints `"worker": "ready"` and check that the goal advances or shows its retained pause.

## Other commands

```bash
crucible version --json                 # installed version, channel, commit and activation time
crucible status                         # all requests and goal status (JSON)
crucible status --intake <id>           # one goal: control revision, what it waits for, outcomes
crucible pause --intake <id> <rev> <unique-key> [outcome-key]   # resume takes the same arguments
crucible cancel --intake <id> [outcome-key]
crucible dismiss <intake-id>            # take finished work out of "Needs you"; its history stays
crucible discard <intake-id>            # close an unanswered plan before delivery starts
crucible config crucible.json           # effective roles, models, permissions; also validates the file
crucible doctor --json                  # health, channel, updates and post-update checks
crucible dashboard --no-open            # start the dashboard if it is down; prints a one-use owner link
crucible cleanup crucible.json          # reclaim eligible worktrees
```

`status`, `version`, `whatsnew`, `update --check`, `config`, `conversation`, `doctor` without `--fix` and the `watch` commands leave the worker, dashboard and Temporal lifecycle alone.

## Updating the installation

1. Run `crucible update --check --json` and report the installed version, target and channel. Use `--channel canary|stable` to preview a switch.
2. With the owner's authorization, drain goals and close Orchestrators, then run `crucible update` or pass the approved channel or release tag. The updater reports SQLite backups. If it refuses an incompatible state migration, report the reason and preserve the state.
3. After every update, run `crucible whatsnew --json`. Review all `sections[].actions`, use `crucible doctor --json` for checkable items and carry out the actions within your permissions. Report remaining actions to the owner.

## One-line health checks

```bash
D=${CRUCIBLE_DASHBOARD_URL:-http://127.0.0.1:8240}
# What is running and what needs the owner, per project
curl -s -m 20 $D/api/dashboard | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const x=JSON.parse(s);const v=x.snapshot||x;const st=g=>(g.outcomes||[]).map(o=>((o.ticket&&o.ticket.label)||o.key)+":"+o.state+(o.rounds?"r"+o.rounds:"")).join(" ");for(const k of ["needsYou","running"])for(const g of v[k]||[])console.log(k,g.project,"|",g.step,"|",st(g));console.log("banners",(v.banners||[]).length)})'
```

Why a goal needs the owner: `needsYou[].reason`, `needsYou[].need.{kind,ticket,summary,suggestions[]}`, and every review in `outcomes[].reviews[]`.

```bash
# Temporal history size of a goal. Hundreds is normal; Temporal terminates a workflow near 51,200 events.
temporal workflow describe --address 127.0.0.1:7233 -w factory-intake-<intake-id>-<n> | grep -E "HistoryLength|Status"
```

Machine load (PowerShell): `(Get-CimInstance Win32_Processor).LoadPercentage`. Crucible's automatic parallelism holds new tickets while the CPU is saturated; that is correct behaviour, not a stall.

## Git and pushes

- Commits you make yourself in a project (project file, ignore rules) are small and explained. Never commit a secret; confirm `git check-ignore -v <file>` first.
- Crucible merges delivered tickets onto the local target branch. Push that branch when a stage is done or when the owner wants to read it. Do not push mid-run unless the project's rules say so.
