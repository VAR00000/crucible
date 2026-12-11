import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readInvocationResult, type HerdrAdapter, type Invocation } from './herdr.ts';
import {checkInputFiles,fixtureInspectionFailure} from './check-environment.ts';
import {CHECK_FIXTURE_PREREQUISITE} from './temporal-evidence-signatures.ts';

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

export function retainedCheckFailure(spec: Pick<Invocation,'id'|'directory'>): string|undefined {
  try {
    const observed = readInvocationResult(spec);
    if (observed.state !== 'completed' || !observed.exitCode) return;
    const paths = ['stdout.log','stderr.log'].map(name => join(spec.directory,name));
    const logs = paths.map(path => statSync(path));
    if (logs.some(log => !log.isFile() || log.size > 1024 * 1024) || logs.every(log => !log.size)) return;
    const digest = createHash('sha256').update(String(observed.exitCode));
    const [stdout,stderr] = paths.map(path => readFileSync(path));
    digest.update(createHash('sha256').update(nodeSpecFailures(stdout!)).digest());
    digest.update(createHash('sha256').update(stderr!).digest());
    return digest.digest('hex');
  } catch {
    // Without comparable failure evidence, ask the owner to diagnose the new failure.
  }
}

function nodeSpecFailures(stdout: Buffer): Buffer|string {
  const text = stdout.toString('utf8').replaceAll('\r\n','\n');
  const header = '\n✖ failing tests:\n';
  const start = text.lastIndexOf(header);
  if (start < 0) return stdout;
  const count = Number(text.slice(0,start).match(/^ℹ fail (\d+)$/m)?.[1]);
  const failures = text.slice(start + header.length);
  if (!count || Array.from(failures.matchAll(/^✖ .+ \(\d+(?:\.\d+)?ms\)$/gm)).length !== count) return stdout;
  // The complete spec report lists the failed tests. Timing and disposable
  // Temporal fixture locations vary independently of their assertions.
  return failures
    .replace(/^(✖ .+) \(\d+(?:\.\d+)?ms\)$/gm,'$1')
    .replace(/^(\s*Error: Temporal fixture startup failed at 127\.0\.0\.1:)\d+(?=\. Error:)/gm,'$1<port>')
    .replace(/(herdr-factory-tests[/\\])[0-9a-f-]{36}([/\\]tmp[/\\]hf-temporal-[\w-]+-)[a-z0-9]{6}(?=[/\\])/gi,'$1<suite>$2<fixture>');
}

export function hasPassingCheckReceipt(spec: Invocation, allowUnfingerprinted = false, current=spec): boolean {
  return !checkReceiptRefusal(spec,allowUnfingerprinted,current);
}

/** Why a retained check receipt cannot pass, or undefined when it passes. */
export function checkReceiptRefusal(spec: Invocation, allowUnfingerprinted = false, current=spec): string|undefined {
  if(spec.affectedCheck&&!allowUnfingerprinted)return 'an affected check has no input fingerprint';
  try {
    const retainedText=readFileSync(join(spec.directory, 'invocation.json'), 'utf8');
    if (retainedText !== JSON.stringify(spec)) {
      // DIAGNOSTIC #787
      const retained=JSON.parse(retainedText) as Record<string,unknown>,expected=spec as unknown as Record<string,unknown>;
      const keys=[...new Set([...Object.keys(retained),...Object.keys(expected)])].filter(k=>JSON.stringify(retained[k])!==JSON.stringify(expected[k]));
      return 'the retained invocation differs '+JSON.stringify(keys.map(k=>[k,retained[k],expected[k]]))+' order '+String(Object.keys(retained).join()===Object.keys(expected).join());
    }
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
    return 'the receipt is unreadable: '+(error as Error).message;
  }
}

export function checkElapsedMs(spec: Pick<Invocation,'id'|'directory'>): number|undefined {
  try{
    const started=JSON.parse(readFileSync(join(spec.directory,'started.json'),'utf8'));
    const result=JSON.parse(readFileSync(join(spec.directory,'result.json'),'utf8'));
    const elapsed=result.verificationTiming?.runMs ?? Date.parse(result.completedAt)-Date.parse(started.startedAt);
    if(started.id===spec.id&&result.id===spec.id&&Number.isSafeInteger(elapsed)&&elapsed>=0)return elapsed;
  }catch{/* Historical receipts may lack timings. */}
}
