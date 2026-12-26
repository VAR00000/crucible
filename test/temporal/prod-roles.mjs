import '../require-harness.ts';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as activities from '../../src/temporal/activities.mjs';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {goAsk,brief} from './prod-harness.mjs';

// The scripted delivery roles that prod-scenarios-8.test.mjs and prod-scenarios-12.test.mjs share.

export const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Owner','-c','user.email=owner@example.invalid',...args],{cwd,encoding:'utf8'}).trim();

/** Finishes every delivery role: the Developer commits a file, each Verifier passes the candidate. `first` may answer a run itself. */
export function deliverEverything(s,first){
  const respond=invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),JSON.stringify(value));
    if(invocation.checkName&&!role)return activities.executeInvocation(invocation);
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,`feature-${s.roles.length}.txt`),'feature');
      git(invocation.cwd,'add','-A');git(invocation.cwd,'commit','-m','Add a feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD'),task=suppliedAssignment(readInvocationInput(invocation));
      write('stdout.log',{candidate,pass:true,findings:[],evidence:['Observed the change'],...invocation.finalReviewAttempt==='single'
        ?{conformance:[],goalEvidence:['The change is on the candidate']}:{criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))}});
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  const always=async invocation=>{s.deliver.unshift(always);return await first?.(invocation)??respond(invocation);};
  s.deliver.push(always);
}

export async function startGoal(s,config,plan){
  s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true,...plan});
  await s.owner(['intake',config,s.request,'--json']);
  const goal=s.store.intakes().at(-1);
  await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
  return goal;
}
export const delivered=(s,goal)=>s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,120_000);
