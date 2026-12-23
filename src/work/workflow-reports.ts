import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {NativeFrontend,NativeDelegation,NativeSkillUse,NativeOperation,Job} from '../store.ts';

type Log=(message:string,options:{level:'info'|'warning'})=>Promise<unknown>;
const compact=(value:string)=>{const text=value.replace(/\s+/g,' ').trim();return text.length>400?text.slice(0,400)+'…':text;};
const taskKey=(task:NativeDelegation)=>`delegate:${task.owner}:${task.id}`;
const taskSignature=(task:NativeDelegation)=>JSON.stringify({status:task.status,lifecycle:task.lifecycle,
  result:task.status==='completed'?task.result:undefined,error:task.error});
const skillKey=(skill:NativeSkillUse)=>`skill:${skill.owner}:${skill.agent??'root'}:${skill.path}`;
const operationKey=(task:NativeDelegation,operation:NativeOperation)=>`${taskKey(task)}:tool:${operation.id}`;
const operationSignature=(operation:NativeOperation)=>JSON.stringify({status:operation.status,progress:operation.progress,error:operation.error});

// A view of observed state only: reporting cannot amend an assignment or human turn.
export async function relayDelegationReports(native:NativeFrontend|undefined,seen:Map<string,string>,log:Log):Promise<void>{
  if(!native)return;
  const tasks=(native.delegations??[]).filter(task=>task.kind!=='message');
  const name=(agent?:string)=>agent?(tasks.findLast(task=>task.agent===agent)?.name??agent):'Orchestrator';
  const initial=`workflow:${native.session}`;
  if(!seen.has(initial)){
    if(tasks.length||native.skills?.length){
      const completed=tasks.filter(task=>task.status==='completed'),failed=tasks.filter(task=>task.status==='failed');
      const active=tasks.filter(task=>['requested','running'].includes(task.status));
      const detail=[...active,...failed,...completed.slice(-3)].map(task=>{
        const state=task.owner!==native.owner?.token&&['requested','running'].includes(task.status)?'last observed '+task.status+'; reconciliation pending':task.status;
        const progress=task.operations?.filter(operation=>operation.progress||operation.error)
          .map(operation=>`${operation.tool}: last observed ${operation.status}. ${compact(operation.error??operation.progress!)}`).join(' ');
        return `${task.name??task.agent??task.id}: ${state}. ${outcome(task)}${progress?' '+progress:''}`;
      });
      await log(`Workflow · retained snapshot — ${active.length} unfinished, ${completed.length} completed, ${failed.length} failed native assignments. `
        +`Guidance loaded: ${[...new Set((native.skills??[]).map(skill=>skill.name))].join(', ')||'none recorded'}. `
        +detail.join('\n')+' Next: Orchestrator assesses retained results and reconciles unfinished work.',{level:failed.length?'warning':'info'});
      for(const task of tasks){
        seen.set(taskKey(task),taskSignature(task));
        for(const operation of task.operations??[])seen.set(operationKey(task,operation),operationSignature(operation));
      }
      for(const skill of native.skills??[])seen.set(skillKey(skill),JSON.stringify(skill.observed));
    }
    seen.set(initial,'reported');
  }
  for(const skill of native.skills??[]){
    const key=skillKey(skill),signature=JSON.stringify(skill.observed);
    if(seen.get(key)===signature)continue;
    await log(`Method · ${skill.name} — ${name(skill.agent)}: guidance loaded. ${skill.description?'Intended method: '+compact(skill.description)+'. ':''}Execution results remain separate from loading guidance.`,{level:'info'});
    seen.set(key,signature);
  }
  for(const task of tasks){
    const key=taskKey(task),signature=taskSignature(task);
    const parent=name(task.parent),responsible=task.name??task.agent??task.id;
    if(seen.get(key)!==signature){
      await log(`Delegation · ${responsible} — ${task.status}. ${outcome(task)} Next: ${parent} ${task.status==='completed'?'assesses the returned evidence':task.status==='failed'?'retains and resolves the unfinished assignment':'collects the returned evidence'}.`,{level:task.status==='failed'?'warning':'info'});
      seen.set(key,signature);
    }
    if(task.status!=='running'||task.owner!==native.owner?.token)continue;
    for(const operation of task.operations??[]){
      if(!operation.progress&&operation.status!=='failed')continue;
      const reportKey=operationKey(task,operation),signature=operationSignature(operation);
      if(seen.get(reportKey)===signature)continue;
      const status=operation.status==='returned'?'tool returned':operation.status;
      await log(`Activity · ${responsible} — ${operation.tool}: ${status}. ${operation.description?compact(operation.description)+'. ':''}`
        +`${operation.error?'Observed error: '+compact(operation.error):'Last observed progress: '+compact(operation.progress??'No progress detail supplied')}. Next: ${responsible} assesses the actual result and returns evidence.`,{level:operation.status==='failed'?'warning':'info'});
      seen.set(reportKey,signature);
    }
  }
}

function outcome(task:NativeDelegation):string{
  if(task.status==='failed')return `Observed failure: ${compact(task.error??'No cause was supplied by the runtime')}.`;
  if(task.status==='completed')return task.result?`Returned result (delegate report): ${compact(task.result)}`:'Execution ended; no returned findings have been retained.';
  return `Expected outcome: ${compact(task.description??task.prompt??'Return evidence for the assigned scope')}.`;
}

function invocationState(invocation: NonNullable<Job['invocation']>): string {
  if (!invocation.handle) return 'starting';
  if (invocation.spec.verificationSlot && !existsSync(join(invocation.spec.directory, 'verification-started.json')))
    return 'waiting for Windows verification capacity';
  return 'running';
}

export function jobActivitySignature(job:Job,reason:string,coordination?:string):string{
  return JSON.stringify({phase:job.phase,reason,coordination,candidate:job.candidate,base:job.workspace?.base,
    invocation:job.invocation?{id:job.invocation.spec.id,kind:job.invocation.kind,state:invocationState(job.invocation)}:undefined,
    checks:job.evidence?.map(item=>item.invocation),verification:job.verification?.invocation});
}

export function jobActivity(job:Job):string|undefined{
  const invocation=job.invocation;
  const supplied=[...new Set([...invocation?.spec.stdin?.matchAll(/^### ([\w-]+)\r?\nSource: /gm)??[]].map(match=>match[1]))];
  const guidance=supplied.length?`Guidance supplied: ${supplied.join(', ')}. `:'';
  if(job.effect==='result'){
    if(job.phase==='Ready')return `Result completion · Contributor ${job.id.slice(0,8)} — independent verdict retained. Report: ${job.result?.fingerprint}. Next: reconcile pending human steering before recording completion.`;
    const responsibility=job.invocation?.kind==='verifier'?'Verifier':'Contributor';
    const state=job.invocation?(job.invocation.handle?'running':'starting'):job.phase.toLowerCase();
    return `Result ${job.phase==='Verifying'?'verification':job.feedback?.length?'repair':'investigation'} · ${responsibility} ${job.id.slice(0,8)} — ${state}. ${guidance}Expected outcome: ${compact(job.outcome)}. `
      +(job.feedback?.length?`Required finding: ${compact(job.feedback[0]!)}. `:'')
      +(job.result?`Report: ${job.result.fingerprint}. `:'')
      +`Next: ${job.phase==='Verifying'?'independently assess the exact report and method evidence':'return findings with observed evidence'}.`;
  }
  const owner=`Developer ${job.id.slice(0,8)}`,identity=job.candidate?`Candidate ${job.candidate}, base ${job.workspace?.base??'not recorded'}. `:'';
  if(invocation){
    const state=invocationState(invocation),spec=invocation.spec;
    if(invocation.kind==='check')return `Project check · ${owner} — ${state}. ${identity}Command: ${compact([spec.executable,...spec.args].join(' '))}. Expected outcome: observed check result. Next: resolve any failure and complete remaining checks.`;
    if(invocation.kind==='verifier')return `Verification · Verifier ${job.id.slice(0,8)} — ${state}. ${identity}${guidance}Expected outcome: an independent acceptance verdict. Next: the owner resolves required findings before delivery.`;
    return `${job.feedback?.length?'Repair':'Implementation'} · ${owner} — ${state}. ${guidance}Expected outcome: ${compact(job.outcome)}. ${job.feedback?.length?'Required finding: '+compact(job.feedback[0]!) +'. ':''}Next: return a committed candidate with observed checks.`;
  }
  if(job.phase==='Working')return `${job.feedback?.length?'Repair':'Implementation'} · ${owner} — assigned. Expected outcome: ${compact(job.outcome)}. ${job.feedback?.length?'Required finding: '+compact(job.feedback[0]!) +'. ':''}Next: execute the owned work and retain its evidence.`;
  if(job.phase==='Verifying'){
    const check=job.evidence?.findLast(item=>item.candidate===job.candidate&&item.base===job.workspace?.base);
    if(check){
      const timing=check.timing?.runMs===undefined?'':`Queue ${check.timing.queueMs} ms, run ${check.timing.runMs} ms. `;
      return `Project check · ${owner} — passed ${compact(check.check)}. ${identity}${timing}Evidence: ${check.directory}. Next: remaining checks and independent verification.`;
    }
    return `Verification · ${owner} — pending required checks and independent review. ${identity}`;
  }
  if(job.phase==='Ready')return `Integration · ${owner} — awaiting its turn. ${identity}Next: verify the actual assembled target before recording delivery.`;
  if(job.phase==='Integrating')return `Integration · ${owner} — assembling and checking the local target. ${identity}Next: reconcile target effects and required evidence.`;
  if(job.phase==='Queued')return `Assignment · ${owner} — queued. Expected outcome: ${compact(job.outcome)}. Next: resolve prerequisites and dispatch the owner.`;
}
