import { createHash } from 'node:crypto';

export function factoryTaskQueue(state) {
  return 'herdr-factory-' + createHash('sha256').update(state).digest('hex').slice(0, 24);
}
