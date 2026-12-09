export const readGuardSetting = 'CRUCIBLE_READ_GUARD';

export function readGuardMode(env: Record<string,string|null|undefined> = process.env): 'observe'|'enforce' {
  return env[readGuardSetting] === 'enforce' ? 'enforce' : 'observe';
}
