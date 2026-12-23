import type {SuperagentTool} from './record-types.ts';

/**
 * How each chat CLI marks the shell commands it runs (#779). A connected superagent chat is recognized by these markers,
 * by its own recorded process and by any live chat CLI process above a command (chatCliAncestors).
 * - Claude Code sets CLAUDECODE and CLAUDE_CODE_SESSION_ID.
 * - Codex sets CODEX_THREAD_ID, the thread that `codex queue --thread` addresses.
 * - Copilot CLI sets COPILOT_CLI and COPILOT_AGENT_SESSION_ID (`copilot help environment`).
 */
export const chatSessionVariables:Readonly<Record<SuperagentTool,string>>={
  claude:'CLAUDE_CODE_SESSION_ID',codex:'CODEX_THREAD_ID',copilot:'COPILOT_AGENT_SESSION_ID',
};
export const chatMarkerVariables=['CLAUDECODE','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID','COPILOT_CLI','COPILOT_AGENT_SESSION_ID'] as const;

export const chatToolName:Readonly<Record<SuperagentTool,string>>={claude:'Claude Code',codex:'Codex',copilot:'Copilot CLI'};

/**
 * The session ID that the given CLI exposes to the command, if it runs inside that CLI's chat. Copilot CLI session IDs
 * are UUIDs that Crucible stores in lowercase, whatever case the environment carries, so the owner boundary matches them.
 */
export function chatSessionId(tool:SuperagentTool,env:NodeJS.ProcessEnv=process.env):string|undefined {
  const id=env[chatSessionVariables[tool]]||undefined;
  return tool==='copilot'?id?.toLowerCase():id;
}

/** Every chat session ID the command's environment names, in CLI order (a chat CLI can run inside another's shell). */
export function chatSessionIds(env:NodeJS.ProcessEnv=process.env):string[] {
  return [...new Set((['claude','codex','copilot'] as const).flatMap(tool=>chatSessionId(tool,env)??[]))];
}

/** Whether any chat CLI marked the command's environment. An agent can unset or change these, so ancestry counts too. */
export function chatMarked(env:NodeJS.ProcessEnv=process.env):boolean {
  return chatMarkerVariables.some(name=>!!env[name]);
}

/** A terminal address on this computer. Another machine's (`box/t3`) is never the place to list local workers. */
export const validTerminal=(terminal:string):boolean=>/^[A-Za-z0-9]{1,64}$/.test(terminal);

/** The Herdr terminal that a chat's shell command runs in, when Herdr Core named one. */
export function chatTerminal(env:NodeJS.ProcessEnv=process.env):string|undefined {
  const terminal=env.HC_TERMINAL_ID;
  return terminal&&validTerminal(terminal)?terminal:undefined;
}
