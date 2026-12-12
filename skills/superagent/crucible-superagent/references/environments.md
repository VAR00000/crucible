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
- `probe` is a cheap read that proves the connection works, run from the repository root without a shell.

## Never store a credential

Crucible stores only how to connect. A profile never holds a password, token, key, connection string or a URL with a password, and Crucible refuses one that does. Ask the owner to sign in with the tool instead.

## Levels

| Level | Agents may |
| --- | --- |
| `unattended` | read and run checks without asking |
| `ask-first` | nothing until the owner says go, for every run |
| `read-only` | read, never change |

## Check and list

- `crucible env list --json` lists the profiles, with `agentsMayProbe`.
- `crucible env check <name>` runs the probe once and names what failed, such as an expired sign-in.
- For an `ask-first` profile, ask the owner first; after their go, the owner context runs `crucible env check <name> --yes`. A superagent identity (`--as`) cannot check it.
- `crucible doctor` has a row per profile. It probes `unattended` and `read-only` profiles and only describes `ask-first` ones.

When a probe fails, report the profile, its sign-in tool and account, and the probe's last output. Never work around a failed sign-in.

## Never in a shared environment

Changing data in a shared environment and deploying to it stay with the owner or a supervised agent. Never run a `write` tool against an environment, at any level, unless the owner asked for that exact action.
