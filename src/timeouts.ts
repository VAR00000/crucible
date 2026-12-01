import type { Project } from './project.ts';

export interface InvocationTimeouts { developer: number; verifier: number; check: number }
export const DEFAULT_COMMAND_TIMEOUT_MS = 900000;
export const DEFAULT_CHECK_TIMEOUT_MS = 3600000;
export const MAX_TIMEOUT_MS = 2147483647;
// Role sessions finish by their result/lifecycle, rather than an arbitrary wall clock.
// Zero explicitly records an unlimited duration across runner restart.
const defaults: InvocationTimeouts = { developer: 0, verifier: 0, check: DEFAULT_CHECK_TIMEOUT_MS };

export function invocationTimeouts(project: Pick<Project, 'timeouts'>): InvocationTimeouts {
  const configured = project.timeouts;
  if (configured !== undefined && (!configured || typeof configured !== 'object' || Array.isArray(configured)
    || Object.entries(configured).some(([kind, value]) => !Object.hasOwn(defaults, kind)
      || !Number.isSafeInteger(value) || value < 0 || value > MAX_TIMEOUT_MS))) {
    throw new Error(`Operation timeouts accept developer, verifier and check as integer milliseconds from 0 (no deadline) to ${MAX_TIMEOUT_MS}`);
  }
  return { ...defaults, ...configured };
}
