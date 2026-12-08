import type {SuperagentSnapshot} from '../../src/superagent-queue.ts';

export function superagentWarnings<T>(
  h:(tag:string,attrs:Record<string,string>,...contents:(T|string)[])=>T,
  snapshot?:SuperagentSnapshot,
):T[];
