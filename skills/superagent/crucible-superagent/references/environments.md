# Environments

An environment profile tells every agent how to reach one of the project's real environments, such as a test tenant, staging or a read replica. Declare it once in the project's `crucible.json` under `environments`; every session reuses it. Crucible knows nothing about what the environment is.

```json
"environments": [{
  "name": "test",
  "purpose": "Shared test tenant the integration runs against",
  "level": "unattended",
  "signIn": {"tool": "az", "account": "test-subscription"},
  "tools": [{"name": "azure-mcp", "kind": "mcp", "access": "read"}, {"name": "deploy.ps1", "kind": "cli", "access": "write"}],
  "probe": {"executable": "az", "args": ["account", "show"], "timeoutMs": 30000}
}]
```

- `signIn` names the tool that holds the signed-in session and the account label. The owner signs in with that tool; Crucible relies on its session.
- `tools` lists what reaches the environment: MCP servers, connectors and command-line tools, each `read` or `write`.
- `probe` is a cheap read that proves the connection works, run from the repository root without a shell. On Windows, run a PowerShell script as `pwsh` with `-File`.

## Never store a credential

Crucible stores only how to connect. A profile never holds a password, token, key, connection string or a URL with a password, and Crucible refuses one that does. Ask the owner to sign in with the tool instead.

## Levels

| Level | Agents may |
| --- | --- |
| `unattended` | read and run checks without asking |
| `ask-first` | nothing until the owner says go, for every run |
| `read-only` | read, never change; lists no `write` tool |

The level tells agents what they may do. Crucible enforces it for probes and checks, not for tools an agent calls directly, so follow it.

## Check and list

- `crucible env list --json --as <identity>` lists the registered project's profiles, with `agentsMayProbe`.
- `crucible env check <name> --as <identity>` runs the probe once and names what failed, such as an expired sign-in.
- An `ask-first` profile is refused with `needsOwnerGo`. Checking it is an owner action in their own terminal outside the connected chat (`crucible env check <name> --yes`); report that action. A connected chat cannot give that go, even after the owner says yes in the chat.
- `crucible doctor` has a row per profile. It probes `unattended` and `read-only` profiles and only describes `ask-first` ones.

When a probe fails, report the profile, its sign-in tool and account, and the probe's last output. Never work around a failed sign-in.

## Investigate a live defect

The investigation route reads a declared environment instead of guessing: the Orchestrator gets each profile's level and `read` tools in its planning turn, runs the probe, reads through those tools only, and replies with what it observed (with evidence), what it ruled out and a proposed brief, usually a diagnosing-bugs ticket with an environment check. Name the route in the request ("investigation: …"). It never uses a `write` tool, and it never reads an `ask-first` environment itself: it asks the owner to check one and share what they see. A `read` tool of kind `mcp` in an unattended or read-only profile names a server from the owner's own CLI configuration (Claude `~/.claude.json`, or an approved `.mcp.json` server; Codex `config.toml` `[mcp_servers.<name>]`; Copilot `~/.copilot/mcp-config.json`). Claude gets exactly those servers through a private temporary file removed when the session ends; Codex and Copilot already load the owner's servers, so Crucible disables every profile server it does not attach (an `ask-first` profile's, a `write` tool's, one the owner's configuration lacks). Crucible never stores a definition or credential. A server the owner's configuration lacks is listed as unavailable in the planning turn and the launch continues; headless planning turns attach none. Connectors are only reachable when the Orchestrator's own session already has them.

## Turn a live failure into an environment check

When a defect only shows in a real environment, propose an environment check in the brief or setup: a check in `checks` with `"environment": "<profile>"` and a command that reproduces the failure, such as a smoke script. The Runner runs it after the local checks pass; its failure goes to the Developer as a finding, and an unreachable environment or a tool missing on the Runner is retried without using a repair round. Checks against one profile run one at a time. Only `unattended` and `read-only` profiles can have one, and a check against a `read-only` profile only reads. Saving it is a setup change the owner approves.

## Explore the app

A profile that lists a browser MCP server as a `read` tool, such as a local preview, lets the superagent walk the app's `docs/journeys.md` like its users ([explore](../../crucible-explore/SKILL.md)). Exploring only reads (no form submitted, no data changed) unless the profile is `unattended`, lists the browser tool as `write` and reaches an environment only this project uses; then the owner's request or the reminder they asked for covers acting as a user there. It never explores an `ask-first` profile.

## Never in a shared environment

Changing data in a shared environment and deploying to it stay with the owner or a supervised agent. Never run a `write` tool against an environment, at any level, unless the owner asked for that exact action.

## Escaped defects

When an environment check fails after every local check passed, its finding names those local checks and asks the Developer for a `.factory/lessons.md` line saying which local check would have caught it. The ticket also carries a suggested check naming the failing environment check and the passed local checks, which the owner sees with the ticket. An unreachable environment is not an escaped defect and records none of this. You never add it to `checks` yourself; the owner opts in.
