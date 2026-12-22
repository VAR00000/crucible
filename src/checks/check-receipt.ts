import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readInvocationResult, type HerdrAdapter, type Invocation } from '../agents/herdr.ts';
import {checkInputFiles,fixtureInspectionFailure} from './check-environment.ts';
import {CHECK_FIXTURE_PREREQUISITE} from '../contracts/temporal-evidence-signatures.ts';

export function retainedCheckEnvironment(spec:Pick<Invocation,'id'|'directory'>):string|undefined {
  try{
    const started=JSON.parse(readFileSync(join(spec.directory,'started.json'),'utf8'));
    if(started.id===spec.id&&typeof started.checkEnvironment==='string'&&/^[a-f0-9]{64}$/.test(started.checkEnvironment))
      return started.checkEnvironment;
  }catch{/* An older or unavailable receipt does not establish an environment. */}
}

export function retainedCheckInputs(spec:Pick<Invocation,'id'|'directory'>,
  record:'result.json'|'verification-started.json'='result.json',
  field:'checkInputs'|'retryCheckInputs'='checkInputs'):string|undefined {
  try{
    const result=JSON.parse(readFileSync(join(spec.directory,record),'utf8'));
    const digest=result[field];
    if(result.id===spec.id&&typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest))return digest;
  }catch{/* A missing fingerprint cannot establish an input change. */}
}

export async function fixtureCheckReady(spec:Pick<Invocation,'id'|'directory'|'cwd'|'checkLogicalCwd'|'executable'|'args'|'checkAdmission'|'affectedCheck'>,
  adapter:Pick<HerdrAdapter,'checkRetryInputs'>,observedCwd=spec.cwd):Promise<boolean>{
  const initial=retainedCheckInputs(spec,'result.json','retryCheckInputs');
  if(!initial){
    // A read error prevents recording the original digest. Only a bound failed
    // inspection permits a new probe. A successful probe admits a fresh check.
    try{
      const result=JSON.parse(readFileSync(join(spec.directory,'result.json'),'utf8'));
      const retained=JSON.parse(readFileSync(join(spec.directory,'invocation.json'),'utf8'));
      if(result.id!==spec.id||result.exitCode!==-1||result.failureCode!==CHECK_FIXTURE_PREREQUISITE||
        'retryCheckInputs' in result||!result.failure?.startsWith('Required check fixture prerequisite: '+fixtureInspectionFailure)||
        retained.id!==spec.id||retained.directory!==spec.directory||retained.cwd!==observedCwd||
        retained.executable!==spec.executable||!isDeepStrictEqual(retained.args,spec.args)||
        retained.affectedCheck!==spec.affectedCheck||!spec.checkAdmission||
        retained.checkAdmission?.candidate!==spec.checkAdmission.candidate||retained.checkAdmission?.base!==spec.checkAdmission.base)return false;
    }catch{return false;}
  }
  const ready=await adapter.checkRetryInputs(spec);
  return !!ready&&ready!==initial;
}



export function hasPassingCheckReceipt(spec: Invocation, allowUnfingerprinted = false, current=spec): boolean {
  return !checkReceiptRefusal(spec,allowUnfingerprinted,current);
}

/** Why a retained check receipt cannot pass, or undefined when it passes. */
export function checkReceiptRefusal(spec: Invocation, allowUnfingerprinted = false, current=spec): string|undefined {
  if(spec.affectedCheck&&!allowUnfingerprinted)return 'an affected check has no input fingerprint';
  try {
    if (readFileSync(join(spec.directory, 'invocation.json'), 'utf8') !== JSON.stringify(spec)) return 'the retained invocation differs';
    const observed = readInvocationResult(spec);
    if(spec.checkAdmission){
      const inputs=retainedCheckInputs(spec);
      if(inputs){
        if(inputs!==checkInputFiles(current))return 'the check inputs changed';
      }else if(!allowUnfingerprinted || 'checkInputs' in JSON.parse(readFileSync(join(spec.directory,'result.json'),'utf8')) ||
        checkInputFiles(current)!==undefined)return 'the receipt has no input fingerprint';
    }
    if(observed.state !== 'completed' || observed.exitCode !== 0 || observed.failure || observed.failureCode)return 'the check did not pass';
  } catch (error) {
    return 'the receipt is unreadable: '+(error instanceof Error?error.message:String(error));
  }
}

