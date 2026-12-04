# Superagent skill

Use this skill when the owner asks for Crucible, cru, the factory, Factory, Herdr Factory, or herdr-factory. Both `crucible` and `herdr-factory` open the same install. Setup defaults to installing the skill for the selected agent tool and registering the local `superagent` identity.

Crucible's Orchestrator, Developer and Verifier use [worker skills](../worker/) and [bundled third-party skills](../third-party/).

| Skill | Use |
| --- | --- |
| [crucible-superagent](crucible-superagent/SKILL.md) | Draft requests, follow watcher events, answer routine holds within the owner's grants, and verify delivery. |

## Install

Run `crucible superagent install <name> --tool codex --project '<project id>'` as the owner. Choose `codex`, `claude` or `copilot` and keep the project or goal scope the owner selected. Add `--launcher auto` for automatic waking with Codex or Claude Code. The supervised dashboard then resumes its standing session as events arrive. For manual listening, start the agent and follow the skill's setup steps. [Setup and recovery](crucible-superagent/references/watchers.md#install-and-start)

`scripts/watch.sh` needs `bash`, `curl` and `node`. It reads the dashboard at `http://127.0.0.1:8240` unless `CRUCIBLE_DASHBOARD_URL` is set.
