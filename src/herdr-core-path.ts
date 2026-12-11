import {homedir} from 'node:os';
import {join} from 'node:path';

/**
 * Where Herdr Core's installer puts `hc`: %LOCALAPPDATA%\Programs\herdr-core\hc.exe on Windows,
 * ~/.local/bin/herdr-core on Linux. HERDR_CORE_PATH overrides both.
 */
export function defaultHerdrCorePath(env:NodeJS.ProcessEnv=process.env):string {
  if(process.platform!=='win32')return join(env.HOME??homedir(),'.local','bin','herdr-core');
  if(!env.LOCALAPPDATA)throw Error('LOCALAPPDATA is not set; Herdr Core cannot be located');
  return join(env.LOCALAPPDATA,'Programs','herdr-core','hc.exe');
}
