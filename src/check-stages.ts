import type {CheckTier} from './check-budget.ts';
import type {Invocation} from './herdr.ts';

export interface CheckCheckout {path:string;owner:string}

export function isCheckCheckout(logical:string,path:string):boolean {
  return path.startsWith(logical+'-')&&/^[a-zA-Z0-9]{6}$/.test(path.slice(logical.length+1));
}

export function inCheckCheckout(spec:Invocation,checkout?:string):Invocation {
  if(!checkout||spec.checkWorkspace!=='clean')return spec;
  if(!isCheckCheckout(spec.cwd,checkout))throw Error('Check checkout does not match its logical path');
  return {...spec,cwd:checkout,checkLogicalCwd:spec.cwd};
}

export function checkLocation({cwd,checkLogicalCwd,checkWorkspace}:Pick<Invocation,'cwd'|'checkLogicalCwd'|'checkWorkspace'>) {
  return checkWorkspace?{cwd:checkLogicalCwd??cwd,checkWorkspace}:{};
}

/** Keep invocation identities and configuration order at both gates. */
export function checksForStage<T extends {checkTier?:CheckTier}>(required:T[],stage:'candidate'|'integration'):T[]{
  return stage==='candidate'?required.filter(check=>check.checkTier!=='full'):required;
}
