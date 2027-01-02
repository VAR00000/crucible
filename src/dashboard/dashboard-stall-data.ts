import {lstatSync,readFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative} from 'node:path';
import {checkRecordPath} from '../checks/check-records.ts';
import {ciBranch,DEFAULT_CI_TIMEOUT_MS,type CiRequest} from '../checks/ci-check.ts';
import type {GoalView} from './dashboard-model.ts';
import {hostedCi} from '../checks/hosted-ci.ts';
import type {Invocation} from '../agents/herdr.ts';
import {DEFAULT_OWNER_TIMEOUT_HOURS,MILLISECONDS_PER_HOUR} from '../contracts/owner-hold.ts';
import {stallDefaults,type Project} from '../project/project.ts';
import {remoteCi} from '../checks/remote-ci.ts';
import {sharedCheckActive,type CheckContention} from '../runtime/shared-check.ts';
import type {TemporalLifecycleEvent,TemporalReportSnapshot} from '../work/temporal-workflow-reports.ts';
import type {StallGoal,StallSample} from '../superagent/watch-events.ts';
import type {FailingStep} from '../work/failing-steps.ts';
import {readLiveProcessIdentity,readVerificationSlotHolders} from '../platform/windows-job.ts';

const sha=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ciAttempt=/^[a-f0-9-]{36}$/;
const roleStages=new Set(['Working','Verifying','Triage','Reviewing ruling']);
const validTime=(at:unknown):at is string=>typeof at==='string'&&Number.isFinite(Date.parse(at));

async function inspectCi(request:CiRequest,signal:AbortSignal,fetcher:typeof fetch):Promise<StallSample['provider']> {
  const provider=hostedCi(fetcher);
  const destination=await remoteCi(provider).resolve(request);
  if('reason' in destination)return;
  // The attempt branch binds a public export to its private candidate. The published SHA can differ.
  return provider.runActivity({repository:destination.repository,workflow:request.check.workflow,
    branch:ciBranch(request.check,request.identity),candidate:request.check.export?undefined:request.candidate},signal);
}

/** Within a provider poll interval, the watcher retains its last confirmed episode. */
export class StallCiReads {
  private readonly reads=new Map<string,number>();

  async inspect(request:CiRequest,now:number,fetcher:typeof fetch) {
    for(const [key,until] of this.reads)if(until<=now)this.reads.delete(key);
    const key=JSON.stringify([request.repo,request.directory,request.identity,request.candidate,request.base,request.check.name]);
    if(this.reads.has(key))return;
    this.reads.set(key,now+60_000);
    const signal=AbortSignal.timeout(2500);
    const expired=new Promise<undefined>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));
    return Promise.race([inspectCi(request,signal,fetcher),expired]);
  }
}

async function ciSample(events:TemporalLifecycleEvent[],outcome:string,project:Project|undefined,options:CollectOptions):Promise<StallSample|undefined> {
  const last=events.findLast(event=>event.ci);
  if(!last||last.stage!=='Waiting for CI'||!last.ci)return;
  // A subsequent stage, including a Re-check, supersedes this attempt.
  if(events.at(-1)!==last)return;
  const same=(event:TemporalLifecycleEvent)=>event.stage==='Waiting for CI'&&event.ci?.name===last.ci!.name&&
    event.candidate===last.candidate&&event.base===last.base;
  const before=events.findLastIndex(event=>!same(event));
  const span=events.slice(before+1);
  const since=span.find(event=>event.invocation===last.invocation&&validTime(event.at))?.at;
  const initial=span.find(event=>validTime(event.at))?.at;
  const check=project?.ciChecks?.find(check=>check.name===last.ci!.name);
  const step='Waiting for CI';
  const sample:StallSample={case:'ci',attempt:last.invocation,outcome,step,since};
  if(!since||!initial||!check||!project)return sample;
  const candidate=last.candidate&&sha.test(last.candidate)?last.candidate:undefined;
  sample.waitsFor=`Waiting for ${check.name}${candidate?' for candidate '+candidate:''}.`;
  const timeout=Math.min(check.timeoutMs??DEFAULT_CI_TIMEOUT_MS,
    Math.round((project.holds?.ownerTimeoutHours??DEFAULT_OWNER_TIMEOUT_HOURS)*MILLISECONDS_PER_HOUR));
  const timeoutAt=Date.parse(initial)+timeout;
  // A bounded history can omit the start. Time since the earliest visible event is a lower bound.
  sample.timeoutAt=new Date(timeoutAt).toISOString();
  const {now,state,fetcher=fetch,ciReads}=options;
  const pastThreshold=(now-Date.parse(since))/60_000>(project.stall?.ciMinutes??stallDefaults.ciMinutes);
  if(before<0&&span[0]!.sequence>1&&!pastThreshold&&now<=timeoutAt)return {...sample,since:undefined};
  if(candidate&&last.base&&sha.test(last.base)&&ciAttempt.test(last.invocation)&&now<=timeoutAt&&pastThreshold){
    const request={check,repo:project.repo,cwd:project.repo,target:project.target,candidate,
      base:last.base,policyHash:last.policyHash??'',identity:last.invocation,directory:last.directory,state};
    try {sample.provider=await (ciReads?ciReads.inspect(request,now,fetcher):inspectCi(request,AbortSignal.timeout(2500),fetcher));}
    catch {/* A failed provider observation leaves the previous episode open. */}
    if(sample.provider==='absent')sample.waitsFor=`No provider run for ${check.name} for candidate ${candidate}.`;
  }
  return sample;
}

function artifact(path:string) {
  const info=lstatSync(path,{throwIfNoEntry:false});
  if(info&&(!info.isFile()||info.nlink>1))throw Error('Invocation artifact is unavailable');
  return info;
}

function receipt<T>(directory:string,name:string):T|undefined {
  const path=join(directory,name);
  const info=artifact(path);
  if(!info)return;
  if(info.size>4*1024*1024)throw Error('Invocation receipt is unavailable');
  return JSON.parse(readFileSync(path,'utf8')) as T;
}

function exclusiveHolder(key:string|undefined,requester:string) {
  if(!key||!/^[a-f0-9]{64}$/.test(key))return;
  const path=checkRecordPath(`exclusive-${key}.owner`);
  const info=artifact(path);
  if(!info)return;
  if(info.size>256)throw Error('Exclusive check owner is unavailable');
  const [job,pid,identity]=readFileSync(path,'utf8').trim().split(/\r?\n/);
  if(!job||!/^[a-zA-Z0-9-]+$/.test(job)||!pid||!/^\d+$/.test(pid)||Number(pid)<=0||!identity||!/^\d+$/.test(identity))
    throw Error('Exclusive check owner is unavailable');
  if(job!==requester&&sharedCheckActive({job,pid:Number(pid),identity}))return `Waiting for the check lock held by PID ${pid} (invocation ${job}).`;
}

function invocationSamples(event:Pick<TemporalLifecycleEvent,'invocation'|'check'|'stage'|'at'|'detail'>,outcome:string|undefined,directory:string|undefined,active:boolean):StallSample[] {
  const {invocation:id}=event;
  const step=(event.check?.name??event.stage).replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,160);
  const activity:StallSample={case:'activity',attempt:id,outcome,step,waitsFor:'Waiting for output or a state change.'};
  const resource:StallSample={case:'resource',attempt:id,outcome,step};
  const contention=event.stage==='Waiting'&&event.detail?.startsWith('A concurrent run holds this check resource.');
  const lockWait={...resource,since:event.at,waitsFor:'Waiting for the check resource (holder unknown).'};
  if(!directory)return contention?[lockWait]:[activity,resource];
  let resourceUnknown=true;
  try{
    const result=receipt<{id:string;checkContention?:CheckContention}>(directory,'result.json');
    if(contention){
      if(result?.id!==id||!result.checkContention?.peers?.length)return [lockWait];
      const peers=result.checkContention.peers.filter(sharedCheckActive);
      return peers.length?[{...resource,since:event.at,waitsFor:`Waiting for the check resource held by PID ${peers.map(owner=>owner.pid).join(', ')}.`}]:[];
    }
    if(result?.id===id)return [];
    const queued=receipt<{id:string;queuedAt:string}>(directory,'verification-queued.json');
    const started=receipt<{id:string;startedAt:string}>(directory,'verification-started.json');
    if(queued?.id===id&&started?.id!==id){
      const wrapper=receipt<{id:string;wrapperPid?:number;wrapperIdentity?:string}>(directory,'started.json');
      if(wrapper?.id!==id||!wrapper.wrapperPid||!wrapper.wrapperIdentity)return [resource];
      if(readLiveProcessIdentity(wrapper.wrapperPid)!==wrapper.wrapperIdentity)return [];
      const queuedWait={...resource,since:queued.queuedAt,waitsFor:'Waiting for a check lock or verification slot (holder unknown).'};
      try {
        const spec=receipt<Pick<Invocation,'id'|'exclusiveCheck'|'verificationSlot'|'verificationClass'>>(directory,'invocation.json');
        if(spec?.id!==id)return [queuedWait];
        const exclusive=exclusiveHolder(spec.exclusiveCheck,id);
        if(exclusive)return [{...queuedWait,waitsFor:exclusive}];
        if(spec.verificationSlot){
          const owner=receipt<{owner:string}>(directory,'check-owner.json')?.owner;
          const holders=readVerificationSlotHolders(wrapper.wrapperPid,wrapper.wrapperIdentity,spec.verificationClass,owner);
          if(holders.length)return [{...queuedWait,waitsFor:`Waiting for a verification slot held by PID ${holders.join(', ')}.`}];
        }
      }catch {/* The live wrapper still confirms the queued wait. */}
      return [queuedWait];
    }
    const waitStart=receipt<{attempt:number}>(directory,'provider-wait.json');
    const waitEnd=receipt<{attempt:number;at?:string}>(directory,'provider-wait-ended.json');
    if(waitStart&&waitStart.attempt>(waitEnd?.attempt??0))return [];
    const run=event.check?.startedAt??(started?.id===id?started.startedAt:undefined);
    const child=receipt<{id:string;startedAt?:string;childPid?:number;childIdentity?:string}>(directory,'child.json');
    const native=receipt<{id:string}>(directory,'native-session.json');
    resourceUnknown=!(run||child?.id===id||native?.id===id);
    if(!active){
      if(event.stage!=='Checking')return [];
      if(child?.id!==id||!child.childPid||!child.childIdentity)return [activity,...(resourceUnknown?[resource]:[])];
      if(readLiveProcessIdentity(child.childPid)!==child.childIdentity)return [];
    }
    const start=run??(child?.id===id?child.startedAt:undefined)??(native?.id===id?
      artifact(join(directory,'native-session.json'))?.mtime.toISOString():undefined);
    if(!validTime(start))return [activity,...(resourceUnknown?[resource]:[])];
    const times=[start,event.at,waitEnd?.at];
    for(const name of ['stdout.log','stderr.log','codex-events.jsonl','claude-stream.jsonl']){
      const output=artifact(join(directory,name));
      if(output?.size)times.push(output.mtime.toISOString());
    }
    activity.since=times.filter(validTime).sort().at(-1);
    return [activity];
  }catch{return contention?[lockWait]:[activity,...(resourceUnknown?[resource]:[])];}
}

interface CollectOptions {
  state:string;now:number;directory:(path:string)=>string|undefined;fetcher?:typeof fetch;
  ciReads?:StallCiReads;
  /** Since when each run was seen with open tickets and no work. A caller keeps it from one look to the next. */
  idleSince?:Map<string,{since:string;seen:number}>;
  ownerWaiting?:(directory:string)=>boolean;
  /** Since when the worker is up. */
  workerSince?:number;
}

export function collectPlanningStalls(turn:{id:string;directory:string},options:Pick<CollectOptions,'directory'>):StallSample[] {
  return invocationSamples({stage:'Orchestrator planning',invocation:turn.id},undefined,options.directory(turn.directory),true);
}

/**
 * A step that fails again and again is retried without an end, so it is told here, whatever the ticket's own record says (#1171).
 * What a restart or a sleep of the machine does to a step is no failure and no wait: `workerSince` is since when the worker is up.
 * Such a step has no `since`, so it raises no notice, and one that is open stays.
 */
export function failingSamples(failing:readonly FailingStep[]=[],workerSince?:number):StallSample[]{
  return failing.map(({id,outcome,step,since,kind,attempts,detail,workerLost})=>({case:kind==='unclaimed'?'resource':'failing',attempt:id,outcome,step,
      since:workerLost&&!(workerSince!==undefined&&Date.parse(since)>workerSince+60_000)?undefined:kind!=='unclaimed'?since:workerSince===undefined?undefined:new Date(Math.max(Date.parse(since),workerSince)).toISOString(),
      ...(kind==='unclaimed'?{waitingSince:since}:{}),
      waitsFor:kind==='failing'?`${attempts===undefined?'Its last try failed.':`Failures in a row so far: ${attempts}.`} Crucible keeps trying.`:
        kind==='paused'?'It is paused in Temporal and goes on once it is unpaused there.':'No Crucible worker has taken this step.',
      ...(detail?{detail}:{})}));
}

export async function collectStalls(goal:GoalView,report:TemporalReportSnapshot,project:Project|undefined,options:CollectOptions):Promise<StallGoal|undefined> {
  if(report.status!=='RUNNING')return;
  const samples=failingSamples(report.failing,options.workerSince);
  if(!report.progress||!report.invocations||report.progressUnavailable&&!report.unavailableOutcomes)
    // Nothing else is known, so what was told before stays open.
    return samples.length?{samples,thresholds:project?.stall,partial:true}:undefined;
  const thresholds=project?.stall;
  if(report.paused){
    options.idleSince?.delete(report.runId);
    return {samples,thresholds};
  }
  const settled=new Set(report.receipts.map(item=>item.key));
  const active=new Map(report.invocations.map(item=>[item.directory,item.id]));
  const integrations=report.integrationProgress??[];
  // Binding the shared workflow confirms the lead moved beyond its own check steps.
  const unavailableOutcomes=report.unavailableOutcomes?.filter(key=>!settled.has(key)&&!integrations.some(child=>child.key===key));
  const work=[...report.progress,...integrations]
    .filter(child=>!settled.has(child.key)&&(!child.executionStatus||child.executionStatus==='RUNNING'));
  const represented=new Set<string>();
  await Promise.all(work.map(async child=>{
    const outcome=goal.outcomes.find(item=>item.key===child.key);
    for(const event of child.events)represented.add(event.invocation);
    // The ticket's own record says whether it waits on its owner or a pause (#972); a report from a worker build before
    // that record (PR 988) still carries the same facts as fields.
    const waiting=child.status?child.status.state==='waiting':child.paused||child.pausing||!!child.needs;
    if(waiting||report.ticketHolds?.[child.key]||outcome?.approval&&!outcome.approval.answered||
      outcome?.terminalPrompt)return;
    const events=child.events.filter(event=>event.revision===child.revision);
    const ci=await ciSample(events,child.key,project,options);
    if(ci)samples.push(ci);
    const jobs=new Map(events.map(event=>[event.invocation,event]));
    const root=events.find(event=>event.stage==='Working')?.directory;
    if(root)for(const [directory,invocation] of active){
      const path=relative(dirname(root),directory);
      if(path&&!isAbsolute(path)&&!path.startsWith('..')&&!jobs.has(invocation))
        jobs.set(invocation,{sequence:0,revision:child.revision,invocation,directory,stage:'Working'});
    }
    if(child.legacyCheck&&!jobs.has(child.legacyCheck.id))jobs.set(child.legacyCheck.id,{sequence:0,revision:child.revision,
      invocation:child.legacyCheck.id,directory:child.legacyCheck.directory,at:child.legacyCheck.at,stage:'Checking'});
    for(const event of jobs.values()){
      represented.add(event.invocation);
      if(!event.invocation||!(roleStages.has(event.stage)||event.stage==='Checking'||event.stage==='Waiting'&&event.check))continue;
      const running=active.get(event.directory)===event.invocation;
      if(!running&&event!==events.at(-1)&&event.stage!=='Checking')continue;
      samples.push(...invocationSamples(event,child.key,options.directory(event.directory),running));
    }
  }));
  if(!unavailableOutcomes?.length)for(const [path,id] of active){
    if(represented.has(id))continue;
    const directory=options.directory(path);
    if(directory&&options.ownerWaiting?.(directory))continue;
    const sample={invocation:id,stage:'Agent turn'};
    samples.push(...invocationSamples(sample,undefined,directory,true));
  }
  const open=goal.outcomes.filter(outcome=>outcome.ticket&&outcome.ticket.closed!==true&&!outcome.ticket.inReview);
  const running=report.workPending||active.size||work.some(child=>!child.stop);
  const owner=goal.planningQuestion||goal.workerRecoveryNeedsOwner||report.aggregateHold||Object.keys(report.ticketHolds??{}).length||goal.outcomes.some(outcome=>outcome.asks||
    outcome.approval&&!outcome.approval.answered||outcome.terminalPrompt);
  const strandedUnknown=!!unavailableOutcomes?.length&&!running&&!report.queued?.length&&!owner;
  if(open.length&&!running&&!report.queued?.length&&!owner&&!strandedUnknown){
    // Between two steps, such as a delivery and the closing of its ticket, nothing runs for some seconds either.
    // Neither does it while the machine sleeps, so a long gap between two looks starts the count again.
    const before=options.idleSince?.get(report.runId);
    const since=before&&options.now-before.seen<5*60_000?before.since:new Date(options.now).toISOString();
    options.idleSince?.set(report.runId,{since,seen:options.now});
    samples.push({case:'stranded',attempt:report.runId,outcome:open[0]!.key,step:'No step is running',
      since,waitsFor:`The goal still has open work, and nothing works on it: ${open.map(outcome=>outcome.ticket!.label).join(', ')}.`});
  }else options.idleSince?.delete(report.runId);
  return {samples,thresholds,unavailableOutcomes,strandedUnknown};
}
