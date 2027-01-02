import {createHash} from 'node:crypto';
import {relative} from 'node:path';
import {recordSetupCheckResults} from '../checks/setup-checks.ts';
import {loadProject,requiredProjectChecks,type Project} from '../project/project.ts';
import {localProjectGit} from '../project/project-setup-findings.ts';
import type {FactoryStore} from '../store.ts';
import {approvalCommand,describeCheckChanges,contentHash,recoverApprovedChecks,registeredFile,startCheckPolicy} from './superagent-start.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {WatchQueue} from './watch-queue.ts';

interface DeliveredGoal {goal:string;project:string;commits:string[]}

/**
 * Checks the Runner ran and passed for a Delivered goal count as verified for setup status (#52): Delivered requires every required
 * check to pass at the delivered target, so each one's current command and budget have a passing run. Only a captured contract
 * whose command and budget still match the project file's reads as verified there.
 */
export function recordDeliveredCheckResults(state:string,registered:Project,captured:Project):void{
  const file=registeredFile(registered);
  if(!file||!captured.checks.length)return;
  const checks=requiredProjectChecks(captured,false);
  recordSetupCheckResults(state,registered.repo,file,checks,invocationTimeouts(captured).check,checks.map(({name})=>({name,exitCode:0})));
}

/**
 * When a delivered commit changed the project file so that a superagent's start grant no longer covers its checks, queues one
 * notice to that identity at that moment, with what changed and how the owner re-approves. A bootstrap grant is left to the
 * carry-over (#42). The delivery is never blocked.
 */
export async function noticeStaleStartGrants(state:string,store:FactoryStore,{goal,project,commits}:DeliveredGoal):Promise<number>{
  const registered=store.project(project),file=registeredFile(registered);
  if(!file||!commits.length)return 0;
  const root=localProjectGit(registered.repo,'rev-parse','--show-toplevel');
  if(!root)return 0;
  const path=relative(root,file).replaceAll('\\','/');
  const queue=new WatchQueue(state,{busyMs:750});
  let sent=0;
  try{
    const grants=queue.superagents.registrations().flatMap(({superagent})=>superagent?.startGrants?.filter(grant=>grant.project===project&&!grant.bootstrap)
      .map(grant=>({name:superagent.name,grant}))??[]);
    if(!grants.length)return 0;
    // Only the delivered end state counts, and only when the delivery itself touched the project file.
    const commit=commits.at(-1)!;
    if(!commits.some(item=>localProjectGit(registered.repo,'diff','--ignore-submodules=none','--name-only',`${item}^`,item,'--',path)))return 0;
    const text=localProjectGit(registered.repo,'show',`${commit}:${path}`);
    if(!text)return 0;
    let policy;
    try{policy=startCheckPolicy(loadProject(file,text,state));}catch{return 0;}
    const hash=contentHash(policy);
    for(const {name,grant} of grants){
      if(grant.checksHash===hash||grant.carried?.includes(hash)){queue.superagents.settleStaleGrantNotices(name,project);continue;}
      const approved=grant.checkPolicy??recoverApprovedChecks(registered,file,state,grant.checksHash);
      const detail=approved?describeCheckChanges(approved,policy).join('; ')
        :'the approved commands were not recorded with this grant';
      const id=createHash('sha256').update(JSON.stringify([name,project,commit,hash])).digest('hex').slice(0,32);
      const reason=`The start grant for ${name} is now stale: goal ${goal} delivered a change to the checks of project ${project} `+
        `(${detail}). The next intake will be refused until the owner re-approves. Tell the owner now. After reviewing the checks, `+
        `the owner can re-approve with ${approvalCommand(state,name,project)}`;
      if(queue.noticeStaleStartGrant({id,superagent:name,project,goal,reason,checksHash:hash}))sent++;
    }
  }finally{queue.close();}
  return sent;
}
