import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import type {Context} from '@temporalio/activity';
import {GitDelivery,type Workspace} from '../project/git.ts';
import type {Invocation} from '../agents/herdr.ts';
import {publishInvocationArtifact,readInvocationInput} from '../contracts/invocation-input.ts';
import type {RecordedArchitecture} from '../checks/architecture.ts';
import {suppliedAssignment} from '../checks/invariant-verdict.ts';
import {discardRemoteWriterRun,intakeRemoteWriter,prepareRemoteWriterRun,pushRemoteWriterRun,remoteWriterFallbackFile,type RemoteWriterRequest,
  remoteWriterChecks,remoteWriterPatchFile,remoteWriterRunnerLabel,type RemoteWriterRun,type RemoteWriterRunner} from '../agents/remote-writer.ts';
import {remoteWriterRepositoryUrl} from '../agents/remote-writer-runner.ts';
import {configuredCheckCommand} from '../checks/serialized-check.ts';
import {FactoryStore} from '../store.ts';
import {assertPrivateRemoteWriterRepository,projectTracker} from '../project/tracker.ts';
import {connectedRemoteWriterChat,readRemoteWriterRequests,WatchQueue} from '../superagent/watch-queue.ts';
import {costBudgetHold} from '../contracts/temporal-evidence-signatures.ts';
import {dispatchKind} from './dispatch-slots.mjs';

type Writer = Invocation & {remoteWriter:NonNullable<Invocation['remoteWriter']>};
type Plan = {workspace:Workspace;remote:string;repositoryUrl:string;createdAt:string};
type Receipt = {exitCode:number;failure?:string;failureCode?:string;candidate?:string;tip?:string};
type RemoteWriterHeartbeat = {requestId:string;sessionId?:string};

const artifact=(spec:Invocation,file:string)=>join(spec.directory,'remote-writer-'+file+'.json');
/** Whether the result in this directory came from a hosted Developer. A turn that fell back to this machine has none. */
export const hostedResult=(directory:string)=>existsSync(join(directory,'remote-writer-result.json'));
const cancelled=(spec:Invocation)=>existsSync(artifact(spec,'cancelled'));
// Requests are keyed by ticket and attempt. Keep the attempt stable across Activity retries.
const attempt=(spec:Invocation)=>parseInt(createHash('sha256').update(spec.id).digest('hex').slice(0,13),16)+1;

function read<T>(spec:Invocation,file:string):T|undefined {
  try{return JSON.parse(readFileSync(artifact(spec,file),'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

function retain<T>(spec:Invocation,file:string,value:T):T {
  return publishInvocationArtifact(artifact(spec,file),JSON.stringify(value))?value:read<T>(spec,file)!;
}

/** The Codex patch the superagent reported, checked against the hash recorded with the report. */
function readPatch(state:string,request:RemoteWriterRequest){
  const bytes=readFileSync(remoteWriterPatchFile(state,request.id));
  if(createHash('sha256').update(bytes).digest('hex')!==request.patchSha256)throw Error('The stored Codex cloud patch changed after it was reported');
  return bytes;
}

function requestFor(state:string,spec:Writer){
  const {project,goal,ticket}=spec.remoteWriter;
  const request=readRemoteWriterRequests(state,{project,goal,ticket,attempt:attempt(spec)})[0];
  if(request&&request.invocation!==spec.id)throw Error('Hosted Developer request belongs to a different invocation');
  return request;
}

function withQueue<T>(state:string,apply:(queue:WatchQueue)=>T):T {
  const queue=new WatchQueue(state,{busyMs:2000,autoOwnerWake:false});
  try{return apply(queue);}finally{queue.close();}
}

function cancelRequest(state:string,request?:RemoteWriterRequest){
  if(request?.state==='requested'||request?.state==='started')
    withQueue(state,queue=>queue.reportRemoteWriter(request.id,{state:'cancelled'},undefined,Date.now(),'pending'));
}

export async function usesRemoteWriter(spec:Invocation,state:string|undefined,workflowId:string|undefined,stopping=false):Promise<boolean> {
  if(!state||!spec.remoteWriter||spec.agent?.role!=='developer')return false;
  const fallback=existsSync(join(spec.directory,remoteWriterFallbackFile));
  if(fallback&&stopping)return false;
  if(!fallback&&(cancelled(spec)||existsSync(artifact(spec,'plan'))))return true;
  return !!workflowId&&await dispatchKind(spec.cwd,`${workflowId}/${spec.id}`)==='remote';
}

async function preparePlan(spec:Writer):Promise<Plan> {
  const git=new GitDelivery(),branch=spec.mvpGit?.branch;
  if(!branch||await git.command(spec.cwd,'symbolic-ref','--quiet','HEAD')!=='refs/heads/'+branch)
    throw Error('The ticket branch is no longer checked out');
  const base=await git.candidate(spec.cwd);
  const urls=spec.remoteWriter.repository?[remoteWriterRepositoryUrl(spec.remoteWriter.repository)]:
    (await git.command(spec.cwd,'remote','get-url','--push','--all','origin')).split(/\r?\n/);
  if(urls.length!==1||!urls[0])throw Error('Hosted Developers need exactly one origin push URL');
  const url=urls[0],parsed=URL.parse(url),ssh=/^(?:[\w.-]+@)?([\w.-]+):([^/:].+)$/.exec(url);
  let remote=url,repositoryUrl=url;
  if(isAbsolute(url)||!parsed&&!ssh){
    remote=repositoryUrl=resolve(spec.routineApproval?.repository??spec.cwd,url);
  }else if(parsed&&['http:','https:','ssh:','file:'].includes(parsed.protocol)){
    if(parsed.protocol!=='file:')repositoryUrl=`https://${parsed.host}${parsed.pathname}`;
  }else if(ssh){
    repositoryUrl=`https://${ssh[1]}/${ssh[2]}`;
  }else throw Error('The origin has an unsupported hosted Developer URL');
  return {workspace:{path:spec.cwd,branch,base},remote,repositoryUrl,createdAt:new Date().toISOString()};
}

async function checkRepository(state:string,spec:Writer,plan:Plan){
  let config=spec.remoteWriter.tracker;
  if(!config){
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try{config=projectTracker(store.project(spec.remoteWriter.project));}
    finally{store.close();}
  }
  await assertPrivateRemoteWriterRepository(config,spec.cwd,plan.remote);
  // GitHub makes the first branch of an empty repository its default one, and a default branch cannot be deleted afterwards.
  if(spec.remoteWriter.repository&&!await new GitDelivery().command(spec.cwd,'ls-remote','--heads','--',plan.remote))
    throw Error('The repository in remoteWriters.repository is empty. Create a first commit in it, for example a README.');
}

async function clean(spec:Invocation,plan:Plan,run:RemoteWriterRun,remote?:string,tip?:string){
  try{await discardRemoteWriterRun(plan.workspace,run,remote,tip);}
  catch(error){
    const message=error instanceof Error?error.message:String(error);
    retain(spec,'cleanup-error',{message:message.replaceAll(plan.remote,plan.repositoryUrl)});
  }
}

export async function stopRemoteWriter(state:string,spec:Writer){
  mkdirSync(spec.directory,{recursive:true});
  retain(spec,'cancelled',true);
  const request=requestFor(state,spec);
  cancelRequest(state,request);
  const plan=read<Plan>(spec,'plan'),run=read<RemoteWriterRun>(spec,'guard');
  if(plan&&run)
    await clean(spec,plan,run,request||existsSync(artifact(spec,'push'))?plan.remote:undefined,request?undefined:run.guardCommit);
  return 'stopped' as const;
}

export async function executeRemoteWriter(state:string,spec:Writer,context:Context,beat:(remote:RemoteWriterHeartbeat)=>void,
  costHold:()=>string|undefined){
  const {cancellationSignal:signal,info}=context,scope=spec.remoteWriter;
  const runner:RemoteWriterRunner=scope.runner??'claude',label=remoteWriterRunnerLabel[runner];
  const previous=info.heartbeatDetails?.remoteWriter as RemoteWriterHeartbeat|undefined;
  let plan:Plan|undefined,run:RemoteWriterRun|undefined,request:RemoteWriterRequest|undefined;
  let requestChecked=false,submitting=false;
  const fallback=(reason:string)=>({state:'unavailable' as const,directory:spec.directory,remoteWriterFallback:reason});
  const failure=(reason:string)=>({exitCode:1,failure:reason});
  const complete=(receipt:Receipt)=>{
    if(receipt.candidate)publishInvocationArtifact(join(spec.directory,'stdout.log'),JSON.stringify({candidate:receipt.candidate})+'\n');
    return {state:'completed' as const,directory:spec.directory,exitCode:receipt.exitCode,...(receipt.failure?{failure:receipt.failure}:{}),
      ...(receipt.failureCode?{failureCode:receipt.failureCode}:{})};
  };
  const assertActive=()=>{
    signal.throwIfAborted();
    if(cancelled(spec))throw Error('The hosted Developer invocation was stopped');
  };
  const identify=(current:RemoteWriterRequest)=>{
    if(current.invocation!==spec.id)throw Error('Hosted Developer request belongs to a different invocation');
    const changed=current.id!==request?.id||current.sessionId!==request?.sessionId;
    request=current;
    if(changed)beat({requestId:current.id,...(current.sessionId?{sessionId:current.sessionId}:{})});
  };
  try{
    assertActive();
    mkdirSync(spec.directory,{recursive:true});
    const retainedFallback=read<string>(spec,'fallback');
    if(retainedFallback)return fallback(retainedFallback);
    const retainedRequest=requestFor(state,spec);
    requestChecked=true;
    if(previous&&(retainedRequest?.id!==previous.requestId||previous.sessionId&&retainedRequest.sessionId!==previous.sessionId))
      throw Error('The retained hosted Developer request or session is unavailable');
    if(retainedRequest)identify(retainedRequest);
    plan=read<Plan>(spec,'plan');
    run=read<RemoteWriterRun>(spec,'guard');
    const receipt=read<Receipt>(spec,'result');
    if(receipt){
      const expired=retainedRequest?.state==='cancelled'&&retainedRequest.reason;
      // A Copilot or Codex tip is not the run branch's value, so delete the run branch by its advertised value.
      if(plan&&run)await clean(spec,plan,run,receipt.tip||expired?plan.remote:undefined,runner==='claude'?receipt.tip:undefined);
      return complete(receipt);
    }
    const superagent=request?undefined:connectedRemoteWriterChat(state,scope.project,scope.goal);
    if(!request&&!superagent)throw Error('The connected superagent chat is unavailable');
    plan??=await preparePlan(spec);
    if(!request){
      await checkRepository(state,spec,plan);
      assertActive();
      const hold=costHold();
      if(hold)return {state:'unavailable' as const,directory:spec.directory,failure:hold,failureCode:costBudgetHold};
    }
    plan=retain(spec,'plan',plan);
    const ticket=scope.ticketLabel.replace(/[^A-Za-z0-9-]+/g,'-').replace(/^-+/,'').slice(0,48)||'ticket';
    const {workspace,remote,repositoryUrl}=plan;
    const checks=scope.checks??remoteWriterChecks((spec.mvpChecks??[]).flatMap(command=>configuredCheckCommand(command)??[]),
      workspace.path,workspace.path);
    run??=retain(spec,'guard',await prepareRemoteWriterRun(workspace,ticket,attempt(spec),spec.mvpAllowedPaths??null,
      plan.createdAt,checks,scope.protectedPaths,runner));
    if(superagent){
      assertActive();
      retain(spec,'push',true);
      await pushRemoteWriterRun(workspace,run,remote);
      assertActive();
      const task=suppliedAssignment(readInvocationInput(spec));
      const notes=[task?.context,task?.acceptance,task?.feedback].flat().filter((value):value is string=>typeof value==='string'&&!!value.trim());
      const architecture=task?.architecture as RecordedArchitecture|undefined;
      const invariants=[...(architecture?.invariants??[]).map(({rule,scope})=>'- '+rule+(scope?` (applies to ${scope.join(', ')})`:'')),
        ...Object.entries(architecture?.titles??{}).map(([file,titles])=>`${file} has the full text of these, which bind only part of the code:\n`+titles.map(title=>'- '+title).join('\n'))];
      const start={
        claude:`Work on ${run.branch} with its installed guard. Commit your source changes and return them with git push origin refs/heads/${run.branch}.`,
        copilot:`Your branch starts from ${run.branch}, whose first commit installs Crucible's guard hook. Commit your source changes to your pull request branch. Do not change .github/ or .crucible-run/.`,
        codex:`Start from commit ${workspace.base} (branch ${run.branch} holds the same files). Make your source changes in the working tree. `+
          'When you are done, run `git add -A` and end your final message with the complete output of `git diff --cached --binary '+workspace.base+'` in exactly one ```diff block and no other diff block; Crucible applies that diff. '+
          (spec.mvpAllowedPaths&&!spec.mvpAllowedPaths.includes('**')?'Change only these paths: '+spec.mvpAllowedPaths.join(', ')+'. ':'')+
          'Do not change CI files, .github/, .azuredevops/, .claude/ or .crucible-run/.',
      }[runner];
      const brief=[
        start,
        'Follow the repository instructions. Report the checks you ran and their results. The local Runner will perform delivery checks and independent review.',
        typeof task?.outcome==='string'?task.outcome:spec.agent?.task||scope.ticket,
        ...(notes.length?[notes.map(note=>'- '+note).join('\n')]:[]),
        ...(invariants.length?['These recorded invariants bind the change. Of one that comes as a title only, read the full text when it concerns what you change.\n'+invariants.join('\n')]:[]),
        ...(checks.length?['Run these required checks in the checkout, each as a command of its own: the guard refuses a check with a pipe or a redirection.\n'+checks.join('\n')]:[]),
      ].join('\n\n');
      submitting=true;
      identify(withQueue(state,queue=>queue.requestRemoteWriter({project:scope.project,goal:scope.goal,ticket:scope.ticket,
        attempt:attempt(spec),invocation:spec.id,superagent,runBranch:run!.branch,repositoryUrl,brief,
        // The Developer's model only means something to a runner on the same CLI.
        ...(runner==='claude'?{}:{runner}),...(spec.backend?.model&&spec.backend.cli===runner?{model:spec.backend.model}:{}),
        ...(runner==='codex'&&scope.codexEnvironment?{codexEnvironment:scope.codexEnvironment}:{})})));
    }
    while(request){
      const pending=request.state==='requested'||request.state==='started';
      const deadline=Date.parse(request.createdAt)+(spec.timeoutMs||3*60*60_000);
      const now=Date.now();
      if(now>=deadline&&(pending||request.state==='finished')){
        const reason=`The ${label} writer exceeded its invocation deadline`;
        const id=request.id;
        withQueue(state,queue=>queue.reportRemoteWriter(id,{state:'cancelled',reason},undefined,now,'expired'));
        const result=retain(spec,'result',failure(reason));
        await clean(spec,plan,run,remote);
        return complete(result);
      }
      if(!pending)break;
      await setTimeout(500,undefined,{signal});
      assertActive();
      const next=requestFor(state,spec);
      if(next?.id!==request.id)throw Error('The hosted Developer request disappeared');
      identify(next);
    }
    assertActive();
    if(request?.state==='finished'){
      const finished=request;
      const patch=finished.patchSha256?readPatch(state,finished):undefined;
      const intake=await intakeRemoteWriter({workspace,run,remote,invocationDirectory:spec.directory,
        project:{remoteWriterProtectedPaths:scope.protectedPaths},beforeApply:assertActive,requireResult:true,expectedCommit:request.commit,
        ...(finished.branch?{resultBranch:finished.branch}:{}),
        // Codex cloud runs no guard hook and Copilot's hook is not proven live, so their results are checked against the write scope again.
        ...(runner==='claude'?{}:{scope:spec.mvpAllowedPaths??null}),
        ...(patch===undefined?{}:{patch,patchDate:finished.finishedAt}),
        retainResult:(result,tip)=>retain(spec,'result',result.status==='accepted'?{exitCode:0,candidate:result.candidate,tip}:
          {...failure(`${label} result intake failed. `+result.reason.replaceAll(remote,repositoryUrl)),tip})});
      if(patch!==undefined)rmSync(remoteWriterPatchFile(state,finished.id),{force:true});
      if(intake.cleanupError)retain(spec,'cleanup-error',{message:intake.cleanupError.replaceAll(remote,repositoryUrl)});
      await clean(spec,plan,run);
      assertActive();
      return complete(read<Receipt>(spec,'result')!);
    }
    const result=retain<Receipt>(spec,'result',{
      ...failure(request?.reason??`The ${label} writer request was cancelled`),
      // Session creation errors go through normal attempt failure handling, even when they resemble a native model retry.
      ...(request?.state==='failed'&&!request.sessionId?{failureCode:'REMOTE_WRITER_SESSION_CREATION_FAILED'}:{}),
    });
    await clean(spec,plan,run,remote,request?.sessionId?undefined:run.guardCommit);
    return complete(result);
  }catch(error){
    if(context.cancellationDetails?.cancelRequested||cancelled(spec))await stopRemoteWriter(state,spec);
    signal.throwIfAborted();
    if(cancelled(spec))throw error;
    // A previous Activity could have submitted the request before sending its heartbeat.
    if(!requestChecked&&existsSync(artifact(spec,'guard')))throw error;
    // Queue logging and handle closure can fail after the request transaction commits.
    if(submitting&&!request){
      const retainedRequest=requestFor(state,spec);
      if(retainedRequest)identify(retainedRequest);
    }
    cancelRequest(state,request);
    const message=error instanceof Error?error.message:String(error);
    const reason=(plan?message.replaceAll(plan.remote,plan.repositoryUrl):message)||'The hosted Developer could not create or complete its request.';
    if(!request&&!previous){
      if(plan&&run)await clean(spec,plan,run,existsSync(artifact(spec,'push'))?plan.remote:undefined,run.guardCommit);
      assertActive();
      return fallback(retain(spec,'fallback',reason));
    }
    const receipt=retain(spec,'result',failure(reason));
    if(plan&&run&&request?.state!=='finished')await clean(spec,plan,run,request?plan.remote:undefined);
    return complete(receipt);
  }
}
