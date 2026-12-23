# Configure CLI backends at startup

Resolve CLI, model and reasoning per role from installation defaults and project refinements at startup or admission. For the Orchestrator, Developer and Verifier, [configuration resolution](../../src/agents/backend-config.ts) searches project role, project default, global role and global default in that order. Model and reasoning settings must match the selected CLI, and decision roles refine their fallback role. With no backend configuration, the legacy Copilot path remains available.

The [configuration reference](../REFERENCE.md#global-cli-backend-selection) records the default config path and overrides. Each provider keeps its own sign-in and native permission behavior. Captured role bindings make later launches predictable, and changes use the qualified handover and rebinding path in [ADR 0004](0004-recover-assignments-across-cli-backends.md).
