import {isAbsolute,join} from 'node:path';

export const machineLeaseDatabase='machine-leases.sqlite';

export function machineLeasePath(env:NodeJS.ProcessEnv=process.env):string {
  const directory=env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY??(env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Crucible-Leases'));
  if(!directory||!isAbsolute(directory))throw Error("Machine lease directory must be absolute. Set LOCALAPPDATA to the account's local application data.");
  return join(directory,machineLeaseDatabase);
}

export function machineLeasesEnabled(env:Readonly<Record<string,string|null|undefined>>=process.env):boolean {
  return env.CRUCIBLE_MACHINE_LEASES==='1';
}
