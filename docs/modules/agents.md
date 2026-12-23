# Agents

Launching the Claude, Codex and Copilot command lines and reading what they did.

## AGENTS-001

**A launched invocation keeps its binding.** Changing the configured CLI or model rebinds only work that has not started, and a native session resumes only with the provider that created it.
check: test/backend-rebind.test.ts "a launched invocation keeps the binding it started with and Claude resume survives within Claude"
check: test/backend-rebind.test.ts "captured Codex work is rebound to the selected Claude role without changing its brief or retained manifest"

## AGENTS-002

**A missing configured CLI fails by name.** Work with a backend configuration never falls back to another provider or to whatever the environment finds: the owner chose who does the work and pays for it.
check: test/backend-command.test.ts "a missing qualified executable fails instead of using an environment or provider fallback"

## AGENTS-003

**A turn is finished only by its own final answer.** Answers retained from before a resume, and answers given while background tasks still run, never complete an assignment.
check: test/native-worker-journal.test.ts "a resumed native worker excludes old answers and requires its new assignment prompt before completing"
check: test/claude-worker.test.ts "an answer given while a background task runs is not the final one"
check: test/claude-worker.test.ts "a Claude worker completes only on the final result after background tasks settle and keeps the role contract"
