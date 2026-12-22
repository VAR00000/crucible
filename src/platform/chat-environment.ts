/** What a chat CLI process started by Crucible inherits from the environment. */
const inherited=new Set(['path','pathext','systemroot','windir','comspec','userprofile','home','homedrive','homepath',
  'appdata','localappdata','temp','tmp','tmpdir','codex_home','claude_config_dir','copilot_home']);

export function superagentEnvironment(source:NodeJS.ProcessEnv){
  return Object.fromEntries(Object.entries(source).filter(([name])=>inherited.has(name.toLowerCase())));
}
