import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/** The fields of an invocation that carry its input. */
interface InvocationInput { directory: string; stdin?: string; stdinArtifact?: { sha256: string } }

const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

function artifactPath(directory: string, sha256: string): string {
  if (!isAbsolute(directory) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Invalid invocation input artifact binding');
  // Search beside the invocation directory so renewed attempts retain the same binding.
  return join(dirname(directory), `invocation-input-${sha256}.json`);
}

export function readInvocationInput({ directory, stdin, stdinArtifact }: InvocationInput): string | undefined {
  if (!stdinArtifact) return stdin;
  const path = artifactPath(directory, stdinArtifact.sha256);
  if (!lstatSync(path).isFile()) throw Error('Invocation input artifact is not a regular file');
  const bytes = readFileSync(path);
  if (digest(bytes) !== stdinArtifact.sha256) throw Error('Retained invocation input changed');
  const input: unknown = JSON.parse(bytes.toString('utf8'));
  if (typeof input !== 'string') throw Error('Invalid retained invocation input');
  return input + (stdin ?? '');
}

/**
 * Writes a record once, whole. It is on the disk before it gets its name: a loss of power otherwise leaves an empty file, and an
 * invocation with one could be neither watched, stopped nor given up (#1167).
 */
export function publishInvocationArtifact(path: string, bytes: string | Buffer): boolean {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', flush: true });
    try { linkSync(temporary, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
    return true;
  } finally { rmSync(temporary, { force: true }); }
}

export function readScopedInvocationArtifact(directory: string, file: string | undefined, name: string, label: string): Buffer {
  if (!isAbsolute(directory) || file !== join(directory, name)) {
    throw new Error(`${label} is outside its invocation`);
  }
  if (!lstatSync(directory).isDirectory() || !lstatSync(file).isFile()) {
    throw new Error(`${label} must be a regular file in its invocation directory`);
  }
  return readFileSync(file);
}

export function retainInvocationInput<T extends InvocationInput>(invocation: T): T {
  if (invocation.stdinArtifact || invocation.stdin === undefined) return invocation;
  const { stdin, ...launch } = invocation;
  const bytes = JSON.stringify(stdin);
  const stdinArtifact = { sha256: digest(bytes) };
  const { directory } = invocation;
  const path = artifactPath(directory, stdinArtifact.sha256);
  const retained = { ...launch, stdinArtifact } as T;
  if (!publishInvocationArtifact(path, bytes)) readInvocationInput(retained);
  return retained;
}
