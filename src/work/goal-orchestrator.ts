/**
 * How a superagent asks a goal's Orchestrator (public #63): as a new request. That turn sees only the message, so the evidence goes with it (portal fault 143).
 * `crucible status` and the superagent brief carry it.
 */
export const goalOrchestrator={ask:{via:'intake',note:'Answer a question about this goal yourself from the evidence recorded here and in the brief: failures, findings, reviews and commits. Only when that cannot settle it: the Orchestrator takes a question about this goal as a new request: '+
  'crucible intake <project.json> <message.txt> --as <name> (the dashboard\'s Ask the Orchestrator does the same); name the goal, ticket and question in the message, and copy in the recorded failure output, findings and commits, because that turn cannot see them. The ticket goes on waiting meanwhile.'}};
