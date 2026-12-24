/** What a chat CLI process started by Crucible inherits from the environment. */
const inherited=new Set(['path','pathext','systemroot','windir','comspec','userprofile','home','homedrive','homepath',
  'appdata','localappdata','temp','tmp','tmpdir','codex_home','claude_config_dir','copilot_home']);

// Linux CLIs keep their sign-in in the desktop keyring, which is reached over the session bus. The job directory
// override must reach every process of a wake, or the wake looks for its own job in another folder. The job names let
// the keeper stop a process that detached itself (#1069).
const linuxOnly=new Set(['dbus_session_bus_address','xdg_runtime_dir','crucible_linux_job_directory','crucible_linux_jobs']);

export function superagentEnvironment(source:NodeJS.ProcessEnv){
  return Object.fromEntries(Object.entries(source).filter(([name])=>
    inherited.has(name.toLowerCase())||process.platform==='linux'&&linuxOnly.has(name.toLowerCase())));
}
