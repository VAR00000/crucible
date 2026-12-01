# Use one installation-wide startup configuration for both CLIs

Status: accepted design decision; implementation now authorized and in progress, qualification pending.

Use a single JSON file at `%LOCALAPPDATA%\crucible\config.json` to define the default CLI, model and effort, with optional Orchestrator, Developer and Verifier role overrides. The file is the user-wide default at human factory startup; a project config may refine it per role and field under `backend` (most specific wins). No hot reload is added. If absent, preserve the qualified Copilot legacy defaults. Keep each CLI's own authentication and permissions, and retain project-local source/test/delivery settings.

A new startup immediately adopts its new provider selection for its own instance and safely interrupts affected old-provider invocations after successful capability preflight. Other running factory instances are not interrupted remotely. Native child agents stay with their parent's CLI; separately scheduled contributors use their factory role selection. This deliberately favors predictable configuration and simple startup operation over live global coordination or model mapping between providers.
