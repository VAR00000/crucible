# Superagent skills

Use the Crucible router when the owner asks for Crucible, cru, the factory, Factory, Herdr Factory, or herdr-factory. Both `crucible` and `herdr-factory` open the same install. Setup defaults to installing the skills for the selected agent tool and registering the local `superagent` identity.

Crucible's Orchestrator, Developer and Verifier use [worker skills](../worker/) and [bundled third-party skills](../third-party/).

| Skill | Use |
| --- | --- |
| [crucible](crucible/SKILL.md) | Choose the next skill for a Crucible request. |
| [crucible-setup](crucible-setup/SKILL.md) | Walk through project setup in chat, using setup status to resume. |
| [crucible-intake](crucible-intake/SKILL.md) | Choose an engineering method and hand the request to the Orchestrator. |
| [crucible-holds](crucible-holds/SKILL.md) | Handle watcher events and answer routine holds within the owner's grants. |
| [crucible-operate](crucible-operate/SKILL.md) | Operate the installation and verify delivery. |
| [crucible-explore](crucible-explore/SKILL.md) | Explore an app Crucible builds like its users, through a browser, and record reproduced bugs as planned requests. |
| [crucible-cloud](crucible-cloud/SKILL.md) | Start and report hosted Developers (Claude cloud, Codex cloud, Copilot coding agent); explain hosted checks and hosted Developer availability. |

## Install

Run `crucible superagent install <name> --tool codex --project '<project id>'` as the owner. Choose `codex`, `claude` or `copilot` and keep the project or goal scope the owner selected. Add `--launcher auto` for automatic waking with Codex, Claude Code or Copilot. The supervised dashboard then resumes its standing session as events arrive. For manual listening, start the agent and follow the installation skill. [Setup and recovery](crucible-superagent/references/watchers.md#install-and-start)

`scripts/watch.sh` needs `bash`, `curl` and `node`. It reads the dashboard at `http://127.0.0.1:8240` unless `CRUCIBLE_DASHBOARD_URL` is set.
