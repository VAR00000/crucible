/** Git must discover the repository from the working directory chosen by Crucible. */
export function projectGitEnvironment(
  environment: NodeJS.ProcessEnv = process.env, settings: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv = {};
  for (const [key,value] of Object.entries(environment)) {
    const name = key.toUpperCase();
    if (!name.startsWith('GIT_')) env[key] = value;
    else if (name === 'GIT_TERMINAL_PROMPT' && value === '0') env.GIT_TERMINAL_PROMPT = value;
  }
  return Object.assign(env,settings);
}
