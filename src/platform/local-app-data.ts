import {homedir} from 'node:os';
import {join} from 'node:path';

/** Off Windows, per-user Factory data lives in the XDG data home. Shared code paths name that root LOCALAPPDATA. */
export function linuxLocalAppData(environment:NodeJS.ProcessEnv=process.env):string{
 return environment.XDG_DATA_HOME||join(environment.HOME||homedir(),'.local','share');
}

/** Fill LOCALAPPDATA off Windows so entry points and the processes they start agree on the per-user data root. */
export function defaultLocalAppData(environment:NodeJS.ProcessEnv=process.env):void{
 if(process.platform!=='win32'&&!environment.LOCALAPPDATA)environment.LOCALAPPDATA=linuxLocalAppData(environment);
}

defaultLocalAppData();
