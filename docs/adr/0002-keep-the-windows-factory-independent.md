# Keep the Windows Factory independent

Use an independent Windows Factory with its own execution and persistence so a shared legacy engine cannot dictate its lifecycle. Reuse portable methods and guidance, and use [Herdr](../../src/agents/herdr.ts) for native process and pane integration. Keep the human-facing conversation separate from background execution and make the [dashboard](../../src/dashboard.ts) a view and control surface over retained state.
