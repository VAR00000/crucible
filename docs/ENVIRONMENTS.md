# Connect a real environment and let the superagent try your app

[Back to docs](README.md)

An environment is a running system outside your code: a preview on your computer, a test system, staging. Once you describe one, Crucible can run a check against it, look into a problem that shows only there, and have your superagent use the app in a browser as a user would.

**In chat**, you can ask: "Set up a preview environment for shop so that you can explore the app." The superagent proposes the settings and you approve them.

## 1. Describe the environment

Add it to `crucible.json`. This example is a preview that you run on your own computer.

```json
"environments": [{
  "name": "preview",
  "purpose": "Preview of the shop on this computer, with sample data",
  "level": "read-only",
  "tools": [{ "name": "playwright", "kind": "mcp", "access": "read" }],
  "probe": { "executable": "node", "args": ["scripts/preview-up.mjs"] }
}]
```

**`level`** decides what agents may do there:

| Level | Meaning | Good for |
| --- | --- | --- |
| `read-only` | Agents look and never change anything. | Staging, shared systems. A good start. |
| `unattended` | Agents may run checks without asking, and use the tools you mark `write`. | A preview or test system that only this project uses. |
| `ask-first` | Each run needs your go, in your own terminal. | Anything sensitive. |

Crucible enforces the level for its own checks. For the tools that an agent uses itself, the level is an instruction. So give a sensitive system an account that can't do harm.

**`probe`** is a quick command that proves the environment answers, and changes nothing. Here it is a small script in your project:

```js
// scripts/preview-up.mjs
try {
  const reply = await fetch('http://localhost:3000/');
  if (!reply.ok) throw Error('The preview answered ' + reply.status);
} catch (error) {
  console.error('The preview does not answer: ' + error.message);
  process.exitCode = 1;
}
```

Never put a password, token or key in the profile. Crucible refuses one. Sign in with the tool itself, such as `az login`, and name the tool and account under [`signIn`](REFERENCE.md#environment-profiles).

Commit the file and run `crucible setup sync`. If your superagent may start work here, approve the changed settings:

```sh
crucible superagent permissions superagent --grant start --project shop
```

## 2. Check the connection

Start your preview, then run:

```sh
crucible env list
crucible env check preview
```

You should see `preview: connected.` Stop the preview and run it again: now it must say `not connected` and repeat the last line that the probe printed. A probe that passes both times proves nothing. For an `ask-first` environment, add `--yes`.

## 3. Run a check against it (optional)

A check that names the environment runs after your local checks pass. Add it to `checks` in `crucible.json`:

```json
{ "name": "Smoke on preview", "environment": "preview", "executable": "node", "args": ["scripts/smoke.mjs"] }
```

Run the script yourself first. Then commit, run `crucible setup sync`, and [approve the changed checks](CHECKS.md#4-commit-then-run-them-once) for your superagent. `--verify-checks` does not run this kind of check, so `crucible setup status` lists it as not yet passed until the first delivery. Look at it on the next ticket's page.

When the environment does not answer, the ticket waits for you and no repair is used up. This kind of check is not possible with `ask-first`. With `read-only`, the script may only read.

The script tests what already runs in the environment. Crucible does not deploy the new change there.

## 4. Let the superagent explore the app (optional)

The superagent opens your app in a browser, follows the journeys you wrote down and reports what goes wrong. It needs three things:

1. **An environment with a browser tool**, as in step 1. The name under `tools` must be the name of a browser MCP server, such as [Playwright MCP](https://github.com/microsoft/playwright-mcp), in the settings of the agent your superagent runs in. For Claude Code that is `claude mcp add --scope user playwright npx @playwright/mcp@latest`; for Codex, `codex mcp add playwright npx @playwright/mcp@latest`; for Copilot, `/mcp add` inside the CLI. Open the chat again afterwards.
2. **`docs/journeys.md`** in your project, with three to ten journeys. Ask your superagent to draft it.
3. **The app running** when it explores.

[Checks, invariants and journeys](RULES-AND-CHECKS.md#where-journeys-fit) explains when to use which. A journey looks like this:

```markdown
Address: http://localhost:3000, environment profile: preview

## Find a product
- Who: a visitor who is not signed in
- Wants: to find a red mug and see its price
- Starts at: the home page
- Done: the product page shows the mug and a price
- Must never happen: an empty result while red mugs exist
```

Then ask: "Explore the shop app." You get a short report of the journeys it walked, the bugs that happened twice, and what was unclear. It works at phone size unless your journeys name another screen, reads what the pages say, opens old entries as well as new ones, and comes back later to see whether what should have moved on did. So it also reports text that is too long, doubled or out of date, and pages that contradict each other. Each repeated bug becomes a planned request that you start if you want it. To prove that it works, add a journey that you know fails today and see that it is reported.

With `read-only` it opens and reads pages only. To let it sign in and fill in forms, use a preview that only this project uses, set `level` to `unattended` and give the browser tool `"access": "write"`.

To do this every week, [schedule it](SCHEDULING.md#weekly-browser-exploration).

## 5. Look into a problem that shows only there (optional)

Ask: "Investigation: orders on staging have shown no total since Monday. Find out why." The planner reads the environment through the tools you marked `read`, tells you what it saw and proposes a ticket.

This depends on the agent that plans. When you ask in your superagent chat, the planning runs in the background. A Copilot planner can use the MCP servers of the environment there. A Claude or Codex planner can't, so give the environment a command-line tool (`"kind": "cli"`) marked `read`, such as `az`. [How this works](REFERENCE.md#investigation-route)

## When it does not work

| What you see | What to do |
| --- | --- |
| `not connected` | Is the system running? Has the sign-in expired? The end of the line is the last thing the probe printed. |
| No environment with that name | Run `crucible env list` in the project's folder. Run `crucible setup sync` after an edit by hand. |
| The superagent finds no browser | The MCP server's name must match the name under `tools`. Open the chat again after adding it. |
| It only looks and never fills in a form | That is the `read-only` level, or a browser tool marked `read`. |

More: [environment reference](REFERENCE.md#environment-profiles).
