import {evaluateMvpHook as evaluate} from '../src/guard/mvp-hook.ts';

/**
 * The guard admits a read outside its scope and records it. This answers `allowed:false` for such a call,
 * so a test of the read scope can ask whether a call stays inside it.
 */
export const evaluateMvpHook=(...input:Parameters<typeof evaluate>):ReturnType<typeof evaluate>=>{
 const decision=evaluate(...input);
 return decision.readDenial?{...decision,allowed:false}:decision;
};
