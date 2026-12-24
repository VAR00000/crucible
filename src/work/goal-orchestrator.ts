/**
 * How a superagent asks a goal's Orchestrator (public #63): as a new request, as the dashboard's Ask the Orchestrator does.
 * `crucible status` and the superagent brief carry it.
 */
export const goalOrchestrator={ask:{via:'intake',note:'The Orchestrator takes a question about this goal as a new request: '+
  'crucible intake <project.json> <message.txt> --as <name> (the dashboard\'s Ask the Orchestrator does the same); name the goal, ticket and question in the message.'}};
