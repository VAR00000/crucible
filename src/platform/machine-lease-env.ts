export function machineLeasesEnabled(env:Readonly<Record<string,string|null|undefined>>=process.env):boolean {
  return env.CRUCIBLE_MACHINE_LEASES==='1';
}
