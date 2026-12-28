# Waiting for owned commands

While an owned check or other long-running operation is active, retain its exact handle and use an interruptible tool wait of 30–45 seconds, within the tool's supported range and any required checkpoint interval. Keep individual waits at or below 60 seconds. Each wait returns as soon as the command ends: never a plain `sleep` or `tail -f`. Set any outer execution yield long enough for the nested wait to run; a one-second poll repeatedly reloads model context even while the command itself remains in the background. If a tool returns immediately with unchanged active state, use a tool-only interruptible delay before observing again.

Collect meaningful output and actual terminal results; aggregate unchanged status. Use existing monitoring, not repeated model calls. Silence or timeout does not prove termination: inspect the handle. A check waiting its turn is silent, not hung. As soon as one hangs or can only fail, and before you give your result, stop it with your tool's own stop control: your result is held until it ends. Never stop processes by name; other tickets run on this machine. Preserve interruption, ownership and pauses.

When the scheduler queues or pauses a ticket for machine capacity, monitor that ticket's existing run until admission resumes.

Resume the existing workflow from its observed result. Required checks, independent verification and delivery evidence still determine completion. Waiting guidance creates no new execution authority, elapsed assignment deadline, retry, duplicate run or automatic restart.

After a check timeout, follow the existing ticket through its bounded recovery window. Respect its Re-check hold.
