import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { Invocation } from '../agents/herdr.ts';

type InvocationLocation = Pick<Invocation, 'id' | 'directory'>;

function resolveOverlongLocation<T extends InvocationLocation>(invocation: T): T {
  const { id, directory } = invocation;
  if (!isAbsolute(directory) || basename(directory).length <= 255) return invocation;
  const digest = createHash('sha256').update(JSON.stringify([id, basename(directory)])).digest('hex');
  return { ...invocation, directory: join(dirname(directory), `invocation-${digest}`) };
}

/** Resolve an immutable Verifier Activity input whose final component Windows could never create. */
export function temporalVerifierArtifactLocation<T extends InvocationLocation & Pick<Invocation, 'agent'>>(invocation: T): T {
  return invocation.agent?.role === 'verifier' ? resolveOverlongLocation(invocation) : invocation;
}

/** Status readback has only a location. Resolve it once a Verifier manifest binds the alias. */
export function retainedTemporalVerifierLocation<T extends InvocationLocation>(invocation: T): T {
  const location = resolveOverlongLocation(invocation);
  if (location === invocation) return invocation;
  try {
    const manifest = JSON.parse(readFileSync(join(location.directory, 'invocation.json'), 'utf8')) as Invocation;
    if (manifest.id === location.id && manifest.directory === location.directory && manifest.agent?.role === 'verifier') return location;
  } catch { /* The scheduled location still identifies an unlaunched invocation. */ }
  return invocation;
}
