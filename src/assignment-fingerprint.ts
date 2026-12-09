import {createHash} from 'node:crypto';

export function assignmentFingerprint(args:unknown[]):string{
  // The SDK encodes each top-level argument independently, including undefined.
  return createHash('sha256').update(JSON.stringify(args.map(value=>value===undefined?[]:[value]))).digest('hex');
}
