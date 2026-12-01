import type {Invocation} from '../../src/herdr.ts';

/** A renewed (repair) worker gets a fresh session: Claude and native Copilot sessions are named by a UUID. */
export function renewedInvocationId(spec:Pick<Invocation,'id'|'nativeCopilot'|'backend'>,suffix:string,freshSession:()=>string):string{
  return spec.nativeCopilot||spec.backend?.cli==='claude'?freshSession():spec.id+suffix;
}
