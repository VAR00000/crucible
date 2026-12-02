# Operator skills

Skills in this folder are for an agent that **operates** Crucible on an owner's behalf. They are not given to Crucible's own Orchestrator, Developer or Verifier; those use the skills under `roles/skills/` and the pinned bundle in `vendor/`.

| Skill | Use |
| --- | --- |
| [crucible-superagent](crucible-superagent/SKILL.md) | Stand between a human owner and Crucible's Orchestrators: write requests, answer what the agents cannot settle, end Developer/Verifier loops, watch runs with a wake-up watcher instead of polling, and file Crucible defects. |

## Install

The skill is plain Markdown plus one shell script, so any agent that can read files and run a background command can use it.

- **Claude Code:** copy the folder to `~/.claude/skills/crucible-superagent/` (or to `.claude/skills/` in the repository you work from). It is then offered automatically when a task matches its description.
- **Other agents:** point the agent at `crucible-superagent/SKILL.md` in its instructions and let it read the files under `references/` as it needs them.

`scripts/watch.sh` needs `bash`, `curl` and `node`. It reads the dashboard at `http://127.0.0.1:8240` unless `CRUCIBLE_DASHBOARD_URL` is set.
