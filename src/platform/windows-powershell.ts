const modulePath = 'PSModulePath';

/** Let Windows PowerShell build its own module path when it starts under another shell. */
export function windowsPowerShellEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = {...environment};
  for (const name of Object.keys(env)) {
    if (name.toLowerCase() === modulePath.toLowerCase()) delete env[name];
  }
  return env;
}

/** A provider-owned shell launches this hook. Set the system module path before using any cmdlets. */
export function windowsPowerShellCommand(powershell: string, script: string): string {
  const command = `$env:${modulePath} = "$PSHOME\\Modules"\n${script}`;
  return `${powershell} -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(command, 'utf16le').toString('base64')}`;
}
