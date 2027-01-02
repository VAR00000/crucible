import type {Intake,TicketSpec} from '../store.ts';
import {maskCredentials,maskedLog} from '../checks/ci-log.ts';
import {redactCredentials} from '../platform/report-output.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {execFileSync,spawn} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {existsSync,mkdtempDisposableSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {commandLaunch} from '../platform/windows-command.ts';
import {killTree} from '../memory/codebase-memory-limits.ts';
import {remoteIdentity} from './publication-readback.ts';
import {parseTrackerScope} from './tracker-scope.ts';
import {acceptanceBodyHash,acceptanceHash,acceptanceSection,planAcceptanceUpdate,repeatedAcceptance,
  type AcceptanceItem,type AcceptanceUpdate} from '../checks/acceptance-checklist.ts';

export {acceptanceSection,type AcceptanceItem} from '../checks/acceptance-checklist.ts';
import type {TrackerConfig} from '../contracts/invocation.ts';
export type {TrackerConfig} from '../contracts/invocation.ts';
import type {TicketRef,RequestedIssue,TicketMark,TicketMarkKind} from '../contracts/ticket-binding.ts';
export type {TicketRef,RequestedIssue} from '../contracts/ticket-binding.ts';
import type {HostedRemark} from '../contracts/remarks.ts';
import {azureAcceptanceField,azureJsonOutput,azureWorkItemBody,parseAzureJson,replaceElements,workItemLines,workItemText} from './work-item-text.ts';
import {workItemHtml,workItemInlineHtml,workItemTitle,type WorkItemLinks} from './work-item-html.ts';
import {itemId,githubIssueUrl,azureAddress,azureWorkItem,githubTicketIdentity} from '../contracts/ticket-binding.ts';
export {boundTicketIdentity} from '../contracts/ticket-binding.ts';

/** Process work item types in the order they identify the process: Scrum, CMMI and Agile also have an Issue (or none of the others), only Basic lacks all three. */
const processWorkItemTypes=['Product Backlog Item','Requirement','User Story','Issue'];
/** The type for a project's work item types: a configured one that exists, else the process's own. */
export function azureWorkItemType(available:string[],configured?:string):{type:string}|{problem:string}{
  const list=available.join(', ')||'none';
  if(configured){
    const found=available.find(name=>name.toLowerCase()===configured.toLowerCase());
    return found?{type:found}:{problem:`The Azure DevOps work item type '${configured}' does not exist in this project (it has: ${list}). Set tracker.workItemType in crucible.json to one of them.`};
  }
  const type=processWorkItemTypes.find(name=>available.includes(name));
  return type?{type}:{problem:`Crucible could not tell which work item type to create: the project has ${list}, none of Issue (Basic), User Story (Agile), Product Backlog Item (Scrum) or Requirement (CMMI). Set tracker.workItemType in crucible.json.`};
}

/** Identity of the validated destination used for delivery. */
export function ticketIdentity(tracker:Tracker,ref:TicketRef):string|undefined{
  const parsed=validatedTicketRef(tracker,ref);
  if(!parsed)return;
  if(tracker.config.type==='github')return githubTicketIdentity(parsed);
  else{
    const organization=azureAddress(tracker.config.organization);
    if(organization)return JSON.stringify([parsed.tracker,organization.scope,organization.path,parsed.id]);
  }
}

export function validatedTicketRef(tracker:Tracker,ref:TicketRef):TicketRef|undefined{
  const parsed=tracker.parseRef(ref.url);
  if(parsed?.tracker!==ref.tracker||parsed.id!==itemId(ref.id))return;
  const {config}=tracker,repo=githubIssueUrl.exec(parsed.url)?.[1]?.toLowerCase();
  if(config.type!=='github'||!config.repo||repo===config.repo.toLowerCase())return parsed;
  // Under the configured name, so every write goes to that repository even if someone else takes the old name later.
  if(repo&&tracker.otherNames?.has(repo))return {...parsed,url:`https://github.com/${config.repo}/issues/${parsed.id}`};
}

/**
 * `validatedTicketRef`, asking GitHub first when the ticket names another repository: a renamed or transferred repository
 * keeps its tickets under every name it had (#1047).
 */
export async function confirmedTicketRef(tracker:Tracker,ref:TicketRef):Promise<TicketRef|undefined>{
  const valid=validatedTicketRef(tracker,ref);
  if(valid||!tracker.confirmName)return valid;
  await tracker.confirmName(ref);
  return validatedTicketRef(tracker,ref);
}

/** A failure with `binding` set is about the tracker binding itself (CLI, sign-in, work item type, permission): every ticket of the goal would fail the same way. */
export type TrackerResult<T>={ok:true;value:T}|{ok:false;reason:string;binding?:true};
export interface OpenIssue {ref:TicketRef;title:string;body?:string;labels?:string[];updatedAt?:string}
interface AcceptanceOptions {writtenHash?:string;writtenOffset?:number}
interface TicketDetails {title:string;body:string;state:string;url:string}
export interface Tracker {
  config:Exclude<TrackerConfig,{type:'none'}>;
  /** Lower-case names GitHub confirmed as the configured repository's own, from before or after a rename; `confirmName` asks about one. */
  otherNames?:ReadonlySet<string>;
  confirmName?(ref:TicketRef):Promise<void>;
  repositoryVisibility?(pushUrl:string):Promise<TrackerResult<'private'|'public'|'internal'>>;
  /**
   * Files a ticket and returns its text as `read` gives it. `dependsOn` and `related` are URLs of tickets its body names: GitHub links those itself, a work item gets a link of that kind.
   * `parent` is the item the ticket is a part of; a tracker that refuses that link still files the ticket.
   */
  create(ticket:{title:string;body:string;acceptance?:string[];acceptanceOffset?:number;dependsOn?:string[];related?:string[];parent?:TicketRef}):Promise<TrackerResult<TicketRef & {acceptanceHash?:string;acceptanceOffset?:number;body?:string}>>;
  /** Puts an existing ticket below the item it is a part of: a sub-issue on GitHub, a child in Azure DevOps. A ticket that has a parent keeps it. */
  adopt(parent:TicketRef,ref:TicketRef):Promise<TrackerResult<void>>;
  /** Checks that tickets can be created (the CLI, the sign-in, the work item type and the permission) without creating one; a success names the type. */
  checkBinding?():Promise<TrackerResult<{type:string;closedState:string}>>;
  /** Finds an exact body line on a ticket filed by the current account. */
  findByBodyMarker(marker:string,recordedAt:string):Promise<TrackerResult<TicketRef|undefined>>;
  /** Finds an exact settlement marker in comments on the bound ticket. */
  findCommentByBodyMarker(ref:TicketRef,marker:string,legacyText?:string):Promise<TrackerResult<boolean>>;
  /** Runs the optional write blocker after validating the destination, immediately before sending. */
  comment(ref:TicketRef,text:string,writeBlocker?:()=>string|undefined):Promise<TrackerResult<void>>;
  /** What other people wrote on the ticket from this time on, oldest first. */
  remarks(ref:TicketRef,since:string):Promise<TrackerResult<HostedRemark[]>>;
  /** Whether the ticket is closed, or removed from the board. */
  isClosed(ref:TicketRef):Promise<TrackerResult<boolean>>;
  /** Closes the ticket, optionally posting a comment. */
  close(ref:TicketRef,comment:string|undefined,writeBlocker?:()=>Promise<string|undefined>):Promise<TrackerResult<void> & {commentWarning?:string}>;
  read(ref:TicketRef):Promise<TrackerResult<TicketDetails>>;
  /** Who the ticket is assigned to: the signed-in account (`mine`) and other people, by name (#1113). */
  holders(ref:TicketRef):Promise<TrackerResult<{mine:boolean;others:string[]}>>;
  /**
   * Assigns the ticket to the signed-in account. `takenBy` names people outside `known` who were assigned in the same moment;
   * the ticket is then left to them. Only GitHub can tell: it keeps several assignees, a work item only the last one.
   */
  claim(ref:TicketRef,known?:readonly string[]):Promise<TrackerResult<{takenBy?:string[]}>>;
  /**
   * Shows on an open ticket that its work has started, is blocked or waits for its pull request: labels on GitHub; in Azure DevOps the first
   * In Progress state of the item's type, a tag, and the first Resolved state where the type has one. The value is what it changed, or null when the ticket is closed, showed it already or was moved further by a person.
   * `planned` hears the change just before it is sent, so one whose answer is lost can still be taken back.
   */
  mark(ref:TicketRef,kind:TicketMarkKind,planned?:(mark:TicketMark)=>void):Promise<TrackerResult<TicketMark|null>>;
  /** Takes back what `mark` changed. A state that somebody changed since stays. */
  unmark(ref:TicketRef,kind:TicketMarkKind,mark:TicketMark):Promise<TrackerResult<void>>;
  /** Open tickets in the tracker's queue. `include` names work items Crucible filed or bound, which an Azure DevOps queue always lists. */
  listOpen(options?:{include?:string[]}):Promise<TrackerResult<OpenIssue[]>>;
  /** Shows matched results where the tracker keeps acceptance, or previews the checkboxes with apply=false. */
  markAcceptance(ref:TicketRef,items:AcceptanceItem[],options?:AcceptanceOptions):Promise<TrackerResult<AcceptanceUpdate>>;
  /** An issue/work item URL, `#12`, `AB#12` or a bare number for this tracker. */
  parseRef(text:string):TicketRef|undefined;
}

const hasBodyMarker=(lines:string[],marker:string)=>lines.includes(marker);
/** What a binding records of a work item's acceptance list: its text at planning, whatever HTML shows it (#933 changed that and kept this). */
const azureAcceptanceHash=(items:string[])=>acceptanceHash('<ul>'+items.map(text=>`<li>&#9744; ${azureHtml(text)}</li>`).join('')+'</ul>');
/** A ticket's text as it is sent. The acceptance list starts at an offset in the text, which a shorter text before it moves. */
function sentText(body:string,acceptance:string[],offset:number){
  const before=redactCredentials(body.slice(0,offset));
  return {body:before+redactCredentials(body.slice(offset)),acceptance:acceptance.map(redactCredentials),acceptanceOffset:before.length};
}
/** What a binding records of a ticket that was filed before and is found again, from the text it was filed with. */
export function ticketAcceptanceRegistration(tracker:Tracker,written:string,criteria:string[],offset:number){
  const {body,acceptance,acceptanceOffset}=sentText(written,criteria,offset);
  return acceptanceRegistration(tracker,body,acceptance,acceptanceOffset);
}
function acceptanceRegistration(tracker:Tracker,body:string,acceptance:string[],acceptanceOffset:number){
  if(!acceptance.length)return {};
  if(tracker.config.type==='azure-devops')return {acceptanceHash:azureAcceptanceHash(acceptance)};
  return body.startsWith(acceptanceSection(acceptance),acceptanceOffset)?{acceptanceHash:acceptanceBodyHash(body,acceptanceOffset),acceptanceOffset}:{};
}
/** The labels GitHub shows: an issue is only open or closed, so every mark is a label. */
const githubMarks:Record<TicketMarkKind,{name:string;color:string;description:string}>={
  started:{name:'in progress',color:'1d76db',description:'Work on this has started'},
  blocked:{name:'blocked',color:'d93f0b',description:'Waits for an answer or a decision; the last comment says why'},
  review:{name:'in review',color:'5319e7',description:'Delivered; closes when its pull request is merged'},
  unpushed:{name:'not shared yet',color:'c5def5',description:'Delivered; closes when the work is in the shared branch'},
};
const azureBlockedTag='Blocked';
const tagsOf=(item:any):string[]=>String(item?.fields?.['System.Tags']??'').split(';').map(tag=>tag.trim()).filter(Boolean);
export const checklist=(items:AcceptanceItem[])=>items.map(item=>`- [${item.met?'x':' '}] ${item.text}`).join('\n');

const repoPattern=/^[\w.-]+\/[\w.-]+$/;
const text=(value:unknown)=>typeof value==='string'&&value.trim()!=='';
const sameName=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
const usableIssueId=(id:string)=>/^[1-9]\d*$/.test(id);
const wiqlLiteral=(value:string)=>`'${value.replaceAll("'","''")}'`;

export function parseTrackerConfig(value:unknown):TrackerConfig{
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||!['github','azure-devops','none'].includes(item.type as string))
    throw Error('tracker.type must be "github", "azure-devops" or "none"');
  if(item.type==='none')return {type:'none'};
  if(item.scope!==undefined&&item.type!=='azure-devops')throw Error('tracker.scope applies only to an Azure DevOps tracker');
  if(item.type==='github'){
    if(item.repo!==undefined&&(typeof item.repo!=='string'||!repoPattern.test(item.repo)))throw Error('tracker.repo must be "owner/name"');
    return {type:'github',...(item.repo?{repo:item.repo as string}:{})};
  }
  if(!text(item.organization)||!/^https:\/\//.test(item.organization as string))throw Error('tracker.organization must be the Azure DevOps organization URL, e.g. https://dev.azure.com/acme');
  if(!text(item.project))throw Error('tracker.project must name the Azure DevOps project');
  for(const key of ['workItemType','areaPath','closedState'])
    if(item[key]!==undefined&&!text(item[key]))throw Error(`tracker.${key} must be a non-empty string`);
  const optional=Object.fromEntries(['workItemType','areaPath','closedState'].filter(key=>item[key]!==undefined).map(key=>[key,item[key]]));
  return {type:'azure-devops',organization:(item.organization as string).replace(/\/+$/,''),project:item.project as string,...optional,
    ...(item.scope===undefined?{}:{scope:parseTrackerScope(item.scope)})};
}

export function trackerFromRemote(remote:string|undefined):TrackerConfig{
  if(!remote)return {type:'none'};
  try{
    const identity=remoteIdentity(remote.trim());
    if(identity.provider==='github')return {type:'github',repo:`${identity.owner}/${identity.repository}`};
    return {type:'azure-devops',organization:`https://dev.azure.com/${identity.organization}`,project:identity.project};
  }catch{return {type:'none'};}
}

/** The tracker a setup answer names: a GitHub owner/name, the address of an Azure DevOps project, or nothing for local tickets. */
export function setupTracker(answer:string|null):TrackerConfig{
  if(!answer)return {type:'none'};
  let url:URL;
  try{url=new URL(answer);}catch{return parseTrackerConfig({type:'github',repo:answer});}
  const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const old=/^([^.]+)\.visualstudio\.com$/.exec(url.hostname)?.[1];
  const organization=old??(url.hostname==='dev.azure.com'?parts.shift():undefined);
  if(old&&parts[0]?.toLowerCase()==='defaultcollection')parts.shift();
  if(url.protocol!=='https:'||!organization||!parts[0]||parts[0].startsWith('_'))
    throw Error('An Azure DevOps project is named by its address, https://dev.azure.com/<organization>/<project>.');
  return parseTrackerConfig({type:'azure-devops',organization:'https://dev.azure.com/'+organization,project:parts[0]});
}
/** The answer that names a saved tracker; none for an Azure DevOps address that setup cannot name. */
export function setupTrackerAnswer(tracker:TrackerConfig|undefined):string|null{
  if(tracker?.type!=='azure-devops')return tracker?.type==='github'?tracker.repo??null:null;
  const {hostname,pathname}=new URL(tracker.organization),old=/^([^.]+)\.visualstudio\.com$/.exec(hostname)?.[1];
  const organization=old??(hostname==='dev.azure.com'?pathname.split('/')[1]:undefined);
  return organization?`https://dev.azure.com/${organization}/${encodeURIComponent(tracker.project)}`:null;
}

/** The existing tracker issue a brief will bind, including an issue read during single-ticket intake. */
export function existingOutcomeTicket(intake:Pick<Intake,'plan'|'sources'|'messages'|'continuationOf'|'continuationMessageIndex'|'requestedIssue'>,
  outcome:{key?:string;ticket?:TicketSpec},tracker:Tracker):string|undefined {
  const explicit=outcome.ticket?.ref;
  if(explicit)return explicit;
  // The item the request named binds the goal's one outcome (a plan counts once its setup ticket is set aside).
  const requested=intake.requestedIssue?.tracker===tracker.config.type?intake.requestedIssue.url:undefined;
  const only=intake.plan?.filter(item=>!item.gateSetup);
  if(requested&&(!intake.plan||only?.length===1&&only[0]!.key===outcome.key))return requested;
  if(intake.plan)return explicit;
  return rerunOutcomeRef(intake)??intake.sources?.find(entry=>
    entry.message>=(intake.continuationMessageIndex??0)&&(!intake.continuationOf||intake.continuationMessageIndex!==undefined)&&
    entry.status==='read'&&tracker.parseRef(entry.url))?.url;
}

export function rerunOutcomeRef(intake:Pick<Intake,'messages'|'continuationOf'>):string|undefined {
  if(!intake.continuationOf)return intake.messages.findLast(item=>item.role==='user')?.content.match(/\(ticket ref (\S+?)\)/)?.[1];
}

export function projectTracker(project:{repo:string;tracker?:TrackerConfig}):TrackerConfig{
  const configured=project.tracker;
  if(configured&&(configured.type!=='github'||configured.repo))return configured;
  const inferred=trackerFromRemote(originRemote(project.repo));
  return !configured||inferred.type==='github'?inferred:configured;
}

/** Resolves `--issue` against the project's tracker. With no tracker only a full https URL is kept, as a link. */
export async function resolveRequestedIssue(project:{repo:string;tracker?:TrackerConfig},value:string,env:NodeJS.ProcessEnv=process.env):Promise<RequestedIssue>{
  const text=value.trim();
  if(!text)throw Error('--issue needs an issue or work item URL, or its id.');
  const tracker=openTracker(projectTracker(project),project.repo,env);
  if(tracker){
    // Only this project's item: another repository's issue would get Crucible's comments and close.
    const parsed=tracker.parseRef(text),ref=parsed&&await confirmedTicketRef(tracker,parsed);
    if(!ref)throw Error(`${JSON.stringify(text)} is not a ${tracker.config.type} issue or work item of this project. Give its URL or id.`);
    return {url:ref.url,id:ref.id,tracker:ref.tracker};
  }
  let url:URL|undefined;
  try{url=new URL(text);}catch{/* A bare id is not a link. */}
  if(!url||url.protocol!=='https:'||url.username||url.password)
    throw Error(`This project has no issue tracker (tracker "none"), so --issue needs the item's full https URL (without credentials) to record a link. ${trackerLinkHint(project)??'Set "tracker" in crucible.json to bind items by id.'}`);
  url.hash='';
  return {url:url.href};
}

/** Adds the item's own title, so the dashboard names the request by it from the start. An item that cannot be read keeps the request going without one. */
export async function withIssueTitle(project:{repo:string;tracker?:TrackerConfig},issue:RequestedIssue,env:NodeJS.ProcessEnv=process.env):Promise<RequestedIssue>{
  const {tracker,id,url}=issue;
  if(!tracker||!id)return issue;
  const read=await openTracker(projectTracker(project),project.repo,env)?.read({tracker,id,url}).catch(()=>undefined);
  const title=read?.ok?read.value.title.trim():'';
  return title?{...issue,title}:issue;
}

/** The line a fresh request adds for the Orchestrator, so it plans the named item's work (and can name it as an outcome's ticket). */
export function requestedIssueLine(issue:RequestedIssue):string{
  return `Existing ${issue.tracker==='github'?'issue':'work item'} named for this request: ${issue.url}`+(issue.tracker
    ?'. A goal with one outcome binds it. In a plan with several, set `ticket:{ref}` to this URL only on an outcome that is all the item asks for; otherwise leave it out, and Crucible keeps the item up to date as the parent of the plan\'s tickets.'
    :' (a link only: this project has no tracker, so never use it as a ticket `ref`).');
}

/** The request in the sender's own words, without that line. */
export function withoutRequestedIssueLine(request:string):string{
  return request.replace(/(?:^|\n\n)Existing (?:issue|work item) named for this request: https:\/\/\S+(?:\. A goal| \(a link only)[^\n]*$/,'');
}

/** What a fresh request tells the owner about its tracker link. */
export function requestedIssueNotice(project:{repo:string;tracker?:TrackerConfig},issue:RequestedIssue|undefined):string|undefined{
  if(issue?.tracker)return `The goal binds the existing ${issue.tracker==='github'?'issue':'work item'} ${issue.url} to its outcome. `+
    'If the plan has several tickets and none is that item, it becomes their parent: it names them, and it is closed when all of them are delivered and the review of the whole goal passed.';
  if(issue)return `${issue.url} is recorded as an external link on the goal. Crucible only stores and shows it: no comments or state changes. ${trackerLinkHint(project)??''}`.trim();
  return trackerLinkHint(project);
}

/** When the project keeps tickets local although its repository remote has a tracker, the request is not linked: say so and how to fix it. */
export function trackerLinkHint(project:{repo:string;tracker?:TrackerConfig}):string|undefined{
  if(projectTracker(project).type!=='none')return;
  const remote=trackerFromRemote(originRemote(project.repo));
  if(remote.type==='none')return;
  const example=remote.type==='github'?`{"type":"github","repo":"${remote.repo}"}`:`{"type":"azure-devops","organization":"${remote.organization}","project":"${remote.project}"}`;
  return `The repository's remote supports ${remote.type}, but this project's tracker is "none", so the request is not linked to a ${remote.type==='github'?'GitHub issue':'work item'} on its own. `+
    `Set "tracker": ${example} in crucible.json to bind items, or name an existing item with --issue <https URL> to store a link only.`;
}

/** Where a remote's host shows a commit, up to its id. */
function commitAddress(remote:string|undefined):string|undefined{
  try{
    const identity=remoteIdentity(remote??'');
    return identity.provider==='github'?`https://github.com/${identity.owner}/${identity.repository}/commit/`
      :`https://dev.azure.com/${[identity.organization,identity.project,'_git',identity.repository].map(encodeURIComponent).join('/')}/commit/`;
  }catch{return;}
}

function originRemote(repo:string):string|undefined{
  try{return execFileSync('git',['-C',repo,'remote','get-url','origin'],{env:projectGitEnvironment(),encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:5000}).trim()||undefined;}
  catch{return;}
}

interface Run {code:number|null;stdout:string;stderr:string;missing?:boolean;timedOut?:true}
/** The default limit on one tracker CLI call; setup status uses a shorter one so it never waits a minute per call. */
export const TRACKER_CALL_TIMEOUT_MS=60_000;
function run(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,stdin='',timeoutMs=TRACKER_CALL_TIMEOUT_MS,signal?:AbortSignal):Promise<Run>{
  const launch=commandLaunch(executable,args,cwd,env);
  // A configured path to an absent .cmd fails with EINVAL rather than ENOENT.
  const absent=(error:unknown)=>['ENOENT','EINVAL'].includes((error as NodeJS.ErrnoException).code!)&&(!/[\\/]/.test(executable)||!existsSync(executable));
  return new Promise(resolve=>{
    const stdout:Buffer[]=[],stderr:Buffer[]=[];
    let settled=false,expired=false,timer:NodeJS.Timeout|undefined;
    const finish=(code:number|null,error?:unknown,timedOut=false)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);
      resolve({code,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')||(error?String(error):timedOut?`timed out after ${timeoutMs/1000} s`:''),
        ...(error?{missing:absent(error)}:{}),...(timedOut?{timedOut:true as const}:{})});
    };
    let stop=()=>{};
    if(signal?.aborted)return finish(null,undefined,true);
    try{
      const child=spawn(launch.executable,launch.args,{cwd,env:{...env,GH_PROMPT_DISABLED:'1'},windowsHide:true,
        windowsVerbatimArguments:launch.windowsVerbatimArguments});
      // The result does not wait for the pipes to close: on Windows a CLI under cmd.exe can keep them open after cmd.exe is stopped.
      // On Windows az.cmd runs under cmd.exe: end the whole tree, so no CLI outlives the timeout holding its folder or temp files.
      stop=()=>{if(expired)return;expired=true;void killTree(child.pid,child).then(()=>finish(null,undefined,true));};
      timer=setTimeout(stop,timeoutMs);signal?.addEventListener('abort',stop,{once:true});
      child.stdout.on('data',(data:Buffer)=>stdout.push(data));child.stderr.on('data',(data:Buffer)=>stderr.push(data));
      // Once the timeout fires, the tree kill's own exit is not the CLI's answer: the result says it timed out.
      child.on('error',error=>{if(!expired)finish(null,error);});
      child.on('close',code=>{if(!expired)finish(code);});
      child.stdin.on('error',()=>{});child.stdin.end(stdin);
    }catch(error){finish(null,error);}
  });
}

/** The last line a tracker CLI printed, without its credentials: it goes into tickets, notices and prompts. */
const lastLine=(value:string,env:NodeJS.ProcessEnv)=>maskedLog(value,env).trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(0,300)??'no output';
/** Batch shims cannot be found by spawn; report them as missing the same way as an absent executable. */
const missingCmd=(result:Run)=>result.code!==0&&/is not recognized as an internal or external command|The system cannot find the path specified/i.test(result.stderr);

/** Runs `gh` and reads what it printed. */
export function githubCli(cwd:string,env:NodeJS.ProcessEnv,{timeoutMs,signal}:TrackerOptions={}){
  const executable=env.GH_EXECUTABLE??'gh';
  return async(args:string[],stdin?:string):Promise<TrackerResult<string>>=>{
    const result=await run(executable,args,cwd,env,stdin,timeoutMs,signal);
    if(result.missing||missingCmd(result))return {ok:false,reason:'GitHub CLI (gh) is not installed or not on PATH.'};
    if(result.code===0)return {ok:true,value:result.stdout};
    if(serviceUnreachable(result.stderr))
      return {ok:false,reason:`GitHub can't be reached right now. gh ${args.slice(0,2).join(' ')}: ${lastLine(result.stderr,env)}`};
    if(/gh auth login|not logged in|HTTP 401|bad credentials|authentication required/i.test(result.stderr))
      return {ok:false,reason:'GitHub CLI is not signed in; run gh auth login.'};
    return {ok:false,reason:`gh ${args.slice(0,2).join(' ')} failed: ${lastLine(result.stderr||result.stdout,env)}`};
  };
}

/** The signed-in account per host, kept for an hour: a look at comments needs it each time and it hardly ever changes. */
const accounts=new WeakMap<NodeJS.ProcessEnv,Map<string,{until:number;value:string}>>();
async function account(env:NodeJS.ProcessEnv,host:string,read:()=>Promise<TrackerResult<string|undefined>>):Promise<TrackerResult<string|undefined>>{
  const known=accounts.get(env)??new Map<string,{until:number;value:string}>(),kept=known.get(host);
  if(kept&&kept.until>Date.now())return {ok:true,value:kept.value};
  const result=await read();
  if(result.ok&&result.value!==undefined)accounts.set(env,known.set(host,{until:Date.now()+3_600_000,value:result.value}));
  return result;
}
const githubLogin=async(gh:ReturnType<typeof githubCli>):Promise<TrackerResult<string>>=>{
  const result=await gh(['api','user','--hostname','github.com']);
  if(!result.ok)return result;
  try{const name=JSON.parse(result.value)?.login;if(text(name))return {ok:true,value:name};}catch{/* It names no account. */}
  return {ok:false,reason:'GitHub did not return the signed-in account.'};
};
export const githubAccount=(gh:ReturnType<typeof githubCli>,env:NodeJS.ProcessEnv)=>account(env,'github',()=>githubLogin(gh));
/** The identity behind `az`, which has no command that names it: read from a pull request it opened, or else from a work item it changed. Undefined when there is neither. */
export const azureAccount=(az:ReturnType<typeof azureCli>,organization:string,project:string,env:NodeJS.ProcessEnv)=>account(env,'azure '+organization.toLowerCase(),async()=>{
  const opened=await az(['repos','pr','list','--project',project,'--creator','me','--status','all','--top','1']);
  const author=opened.ok?opened.value?.[0]?.createdBy?.id:undefined;
  if(text(author))return {ok:true,value:author};
  // Crucible assigns the work items it works on to this account, and files new ones with it.
  for(const field of ['System.AssignedTo','System.CreatedBy','System.ChangedBy']){
    const mine=await azureInvoke(az)('wiql','POST',['project='+project],{query:['$top=1'],
      body:{query:`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = ${wiqlLiteral(project)} AND [${field}] = @Me`}});
    if(!mine.ok)return mine;
    const id=mine.value?.workItems?.[0]?.id;
    if(id===undefined)continue;
    const item=await az(['boards','work-item','show','--id',String(id)]);
    if(!item.ok)return item;
    const who=item.value?.fields?.[field]?.id;
    if(text(who))return {ok:true,value:who};
  }
  return {ok:true,value:undefined};
});
const dated=(at:unknown):at is string=>typeof at==='string'&&Number.isFinite(Date.parse(at));
/** One entry of a GitHub list as a remark, or nothing when it says nothing, is this account's own, or a bot wrote it. */
export function githubRemark(kind:string,item:any,at:unknown,me:string|undefined,vote?:HostedRemark['vote']):HostedRemark[]{
  const by=item?.user?.login,said=typeof item?.body==='string'?item.body.trim():'';
  if(!text(by)||by===me||item.user.type==='Bot'||!dated(at)||!said&&!vote)return [];
  return [{id:`${kind}-${item.id}`,at,by,text:said,...(vote?{vote}:{})}];
}
/** The same for Azure DevOps, whose services have a descriptor of their own kind. */
export function azureRemark(prefix:string,item:any,author:any,at:unknown,me:string|undefined,vote?:HostedRemark['vote']):HostedRemark[]{
  const said=typeof item?.content==='string'?item.content.trim():'',by=author?.displayName??author?.uniqueName;
  if(!text(by)||author.id===me&&me!==undefined||/^(?:svc|s2s)\./.test(author.descriptor??'')||!dated(at)||!said&&!vote)return [];
  return [{id:prefix+item.id,at,by,text:said,...(vote?{vote}:{})}];
}

function githubTracker(config:Extract<TrackerConfig,{type:'github'}>,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions={}):Tracker{
  const gh=githubCli(cwd,env,options);
  const issueUrl=(id:string)=>config.repo?`https://github.com/${config.repo}/issues/${id}`:undefined;
  const parseRef=(value:string):TicketRef|undefined=>{
    const trimmed=value.trim(),url=githubIssueUrl.exec(trimmed);
    const number=url?.[2]??/^#?(\d+)$/.exec(trimmed)?.[1];
    if(!number)return;
    const id=itemId(number),address=url?`https://github.com/${url[1]}/issues/${id}`:issueUrl(id);
    if(address)return {tracker:'github',id,url:address};
  };
  const readIssue=async(ref:TicketRef,revision=false):Promise<TrackerResult<TicketDetails & {updatedAt?:string}>>=>{
    const result=await gh(['issue','view',ref.url,'--json','url,title,body,state'+(revision?',updatedAt':'')]);
    if(!result.ok)return result;
    try{
      const {title,body,state,url,updatedAt}=JSON.parse(result.value);
      return {ok:true,value:{title,body,state,url,...(revision&&typeof updatedAt==='string'?{updatedAt}:{})}};
    }catch{return {ok:false,reason:'gh issue view returned invalid JSON.'};}
  };
  const readRepository=async(name:string):Promise<TrackerResult<{full_name?:unknown;visibility?:unknown}>>=>{
    const result=await gh(['api',`repos/${name}`,'--hostname','github.com','--method','GET']);
    if(!result.ok)return result;
    try{return {ok:true,value:JSON.parse(result.value)??{}};}catch{return {ok:true,value:{}};/* It names no repository. */}
  };
  const otherNames=new Set<string>(),asked=new Map<string,Promise<void>>();
  // GitHub answers an old name with the repository it became, so two names of one repository report the same full name.
  const askName=async(name:string)=>{
    const [configured,other]=await Promise.all([readRepository(config.repo!),readRepository(name)]);
    if(configured.ok&&other.ok&&typeof other.value.full_name==='string'&&other.value.full_name===configured.value.full_name)otherNames.add(name);
  };
  let login:Promise<TrackerResult<string>>|undefined;
  const signedIn=()=>login??=githubLogin(gh).then(result=>{if(!result.ok)login=undefined;return result;});
  /** The issue's assignees, after adding or removing `name` when `method` says so. */
  const assignees=async(ref:TicketRef,method:'GET'|'POST'|'DELETE'='GET',name?:string):Promise<TrackerResult<string[]>>=>{
    const result=await gh(['api',`repos/${githubIssueUrl.exec(ref.url)?.[1]}/issues/${ref.id}${name?'/assignees':''}`,
      '--hostname','github.com','--method',method,...(name?['-f','assignees[]='+name]:[])]);
    if(!result.ok)return result;
    try{
      const listed=JSON.parse(result.value)?.assignees;
      if(Array.isArray(listed))return {ok:true,value:listed.map(item=>item?.login).filter(text)};
    }catch{/* It names no assignees. */}
    return {ok:false,reason:'GitHub did not return the issue assignees.'};
  };
  return {config,parseRef,otherNames,
    async confirmName(ref){
      const name=githubIssueUrl.exec(ref.url)?.[1]?.toLowerCase();
      if(!name||!config.repo||name===config.repo.toLowerCase())return;
      if(!asked.has(name))asked.set(name,askName(name));
      await asked.get(name);
    },
    async repositoryVisibility(pushUrl){
      const https=/^https:\/\/(?:[A-Za-z0-9._~!$&'()*+,;=:%-]+@)?github\.com(?::443)?\/([\w.-]+\/[\w.-]+)\/?$/i.exec(pushUrl);
      const ssh=/^(?:git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)([\w.-]+\/[\w.-]+)$/i.exec(pushUrl);
      const repo=(https?.[1]??ssh?.[1])?.replace(/\.git$/i,'');
      if(!repo||!repoPattern.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))
        return {ok:false,reason:'Crucible cannot confirm the visibility of the origin repository, because it is not on GitHub. '+
          'Claude, Codex and Copilot cloud open only GitHub repositories: set remoteWriters.repository to a private GitHub repository for exchanging the work.'};
      const result=await readRepository(repo);
      if(!result.ok)return result;
      // Another full name is the repository's current one after a rename; a push to the old name goes there too.
      const {visibility,full_name}=result.value;
      if(typeof full_name==='string'&&repoPattern.test(full_name)&&(visibility==='private'||visibility==='public'||visibility==='internal'))
        return {ok:true,value:visibility};
      return {ok:false,reason:'The GitHub repository visibility is unknown.'};
    },
    async listOpen(){
      if(!config.repo||!repoPattern.test(config.repo))return {ok:false,reason:'No GitHub repository is configured.'};
      const issues:OpenIssue[]=[];
      let unusable=false;
      const size=100;
      for(let page=1;;page++){
        const result=await gh(['api',`repos/${config.repo}/issues`,'--hostname','github.com','--method','GET',
          '-f','state=open','-f','sort=created','-f','direction=asc','-f',`per_page=${size}`,'-f',`page=${page}`]);
        if(!result.ok)return result;
        let rows:unknown;
        try{rows=JSON.parse(result.value);}catch{return {ok:false,reason:'GitHub returned invalid issue JSON.'};}
        if(!Array.isArray(rows))return {ok:false,reason:'GitHub returned an invalid repository issue list.'};
        for(const row of rows){
          if(row?.pull_request||typeof row?.state==='string'&&row.state.toLowerCase()==='closed')continue;
          const listed=typeof row?.html_url==='string'&&githubIssueUrl.test(row.html_url)?parseRef(row.html_url):undefined;
          const ref=listed&&await confirmedTicketRef(this,listed);
          if(!ref||!usableIssueId(ref.id)||!text(row.title)){
            unusable=true;
            continue;
          }
          const labels=Array.isArray(row.labels)?(row.labels as (string|{name?:unknown}|null)[])
            .map(label=>typeof label==='string'?label:label?.name).filter(name=>typeof name==='string'):undefined;
          issues.push({ref,title:row.title,body:typeof row.body==='string'?row.body:undefined,labels,
            ...(typeof row.updated_at==='string'?{updatedAt:row.updated_at}:{})});
        }
        if(rows.length<size)break;
      }
      return unusable&&!issues.length?{ok:false,reason:'GitHub returned no usable issue records.'}:{ok:true,value:issues};
    },
    async adopt(parent,ref){
      // GitHub names the sub-issue by its database id, and refuses one that already has a parent.
      const child=await gh(['api',`repos/${githubIssueUrl.exec(ref.url)?.[1]}/issues/${ref.id}`,'--hostname','github.com','--method','GET']);
      if(!child.ok)return child;
      let id:unknown;
      try{id=JSON.parse(child.value)?.id;}catch{/* It names no id. */}
      if(!Number.isSafeInteger(id))return {ok:false,reason:'GitHub did not return the issue id.'};
      const added=await gh(['api',`repos/${githubIssueUrl.exec(parent.url)?.[1]}/issues/${parent.id}/sub_issues`,
        '--hostname','github.com','--method','POST','-F','sub_issue_id='+id]);
      return added.ok?{ok:true,value:undefined}:added;
    },
    async create({title,body,acceptance,acceptanceOffset,parent}){
      const created=await gh(['issue','create',...(config.repo?['--repo',config.repo]:[]),'--title',title,'--body-file','-'],body);
      if(!created.ok)return created;
      const ref=parseRef(/https:\/\/github\.com\/\S+\/issues\/\d+/.exec(created.value)?.[0]??'');
      const written=acceptance&&acceptanceOffset!==undefined?acceptanceRegistration(this,body,acceptance,acceptanceOffset):{};
      if(ref&&parent)await this.adopt(parent,ref);
      return ref?{ok:true,value:{...ref,...written,body}}
        :{ok:false,reason:'gh issue create did not return an issue URL.'};
    },
    async findByBodyMarker(marker,recordedAt){
      // GitHub timestamps have second precision. Its `since` filter is exclusive and uses update time.
      const cutoff=Math.floor(Date.parse(recordedAt)/1000)*1000;
      if(!Number.isFinite(cutoff))return {ok:false,reason:'The ticket claim has no valid recorded timestamp.'};
      const since=new Date(cutoff-1000).toISOString();
      const account=await gh(['api','user','--hostname','github.com']);
      if(!account.ok)return account;
      try{
        const author=JSON.parse(account.value)?.id;
        if(!Number.isSafeInteger(author)||author<=0)return {ok:false,reason:'GitHub did not return the filing account ID.'};
        const endpoint=`repos/${config.repo??'{owner}/{repo}'}/issues`,size=100;
        for(let page=1;;page++){
          const listed=await gh(['api',endpoint,'--hostname','github.com','--method','GET',
            '-f','state=all','-f','sort=created','-f','direction=desc','-f',`since=${since}`,'-f',`per_page=${size}`,'-f',`page=${page}`]);
          if(!listed.ok)return listed;
          const issues:unknown=JSON.parse(listed.value);
          if(!Array.isArray(issues))return {ok:false,reason:'GitHub returned an invalid repository issue list.'};
          for(const issue of issues){
            const createdAt=Date.parse(issue?.created_at);
            if(!Number.isFinite(createdAt))return {ok:false,reason:'GitHub did not return an issue creation timestamp.'};
            if(createdAt<cutoff)return {ok:true,value:undefined};
            if(issue.pull_request||issue.user?.id!==author||typeof issue.body!=='string'||
              !hasBodyMarker(issue.body.split(/\r?\n/),marker))continue;
            const listed=typeof issue.html_url==='string'?parseRef(issue.html_url):undefined;
            const ref=listed&&await confirmedTicketRef(this,listed);
            if(ref)return {ok:true,value:ref};
          }
          if(issues.length<size)return {ok:true,value:undefined};
        }
      }catch(error){return {ok:false,reason:error instanceof SyntaxError?'GitHub ticket lookup returned invalid JSON.':'GitHub ticket lookup failed: '+maskCredentials((error as Error).message,process.env)};}
    },
    async findCommentByBodyMarker(ref,marker,legacyText){
      const repo=githubIssueUrl.exec(ref.url)?.[1];
      if(!repo||!validatedTicketRef(this,ref))return {ok:false,reason:'The ticket binding no longer matches its tracker identity.'};
      const size=100;
      for(let page=1;;page++){
        const listed=await gh(['api',`repos/${repo}/issues/${ref.id}/comments`,'--hostname','github.com','--method','GET',
          '-f',`per_page=${size}`,'-f',`page=${page}`]);
        if(!listed.ok)return listed;
        try{
          const comments:unknown=JSON.parse(listed.value);
          if(!Array.isArray(comments))break;
          if(comments.some(({body})=>typeof body==='string'&&(body===legacyText||hasBodyMarker(body.split(/\r?\n/),marker))))return {ok:true,value:true};
          if(comments.length<size)return {ok:true,value:false};
        }catch{break;}
      }
      return {ok:false,reason:'GitHub returned an invalid issue comment list.'};
    },
    async comment(ref,message,writeBlocker){
      const reason=writeBlocker?.();if(reason)return {ok:false,reason};
      const result=await gh(['issue','comment',ref.url,'--body-file','-'],message);return result.ok?{ok:true,value:undefined}:result;
    },
    async close(ref,message,writeBlocker){
      if(writeBlocker||message===undefined){
        const reason=await writeBlocker?.();if(reason)return {ok:false,reason};
        const closed=await gh(['issue','close',ref.url]);if(!closed.ok||message===undefined)return closed.ok?{ok:true,value:undefined}:closed;
        const commented=await this.comment(ref,message);
        return {ok:true,value:undefined,...(commented.ok?{}:{commentWarning:commented.reason})};
      }
      const commented=await this.comment(ref,message);if(!commented.ok)return commented;
      const closed=await gh(['issue','close',ref.url]);return closed.ok?{ok:true,value:undefined}:closed;
    },
    read:readIssue,
    async holders(ref){
      const [me,assigned]=await Promise.all([signedIn(),assignees(ref)]);
      if(!me.ok)return me;
      if(!assigned.ok)return assigned;
      const others=assigned.value.filter(name=>!sameName(name,me.value));
      return {ok:true,value:{mine:others.length<assigned.value.length,others}};
    },
    async claim(ref,known=[]){
      const me=await signedIn();if(!me.ok)return me;
      const assigned=await assignees(ref,'POST',me.value);if(!assigned.ok)return assigned;
      if(!assigned.value.some(name=>sameName(name,me.value)))
        return {ok:false,reason:`GitHub did not assign it to ${me.value}, who needs triage or write access to the repository.`};
      // Two starts in the same moment: the later one always sees the other here and gives way.
      const takenBy=assigned.value.filter(name=>![me.value,...known].some(other=>sameName(other,name)));
      if(!takenBy.length)return {ok:true,value:{}};
      await assignees(ref,'DELETE',me.value);
      return {ok:true,value:{takenBy}};
    },
    async remarks(ref,since){
      const repo=githubIssueUrl.exec(ref.url)?.[1];
      if(!repo||!validatedTicketRef(this,ref))return {ok:false,reason:'The ticket binding no longer matches its tracker identity.'};
      const me=await githubAccount(gh,env);if(!me.ok)return me;
      const found:HostedRemark[]=[];
      for(let page=1;;page++){
        const listed=await gh(['api',`repos/${repo}/issues/${ref.id}/comments`,'--hostname','github.com','--method','GET',
          '-f','per_page=100','-f',`page=${page}`,'-f','since='+since]);
        if(!listed.ok)return listed;
        let comments:unknown;
        try{comments=JSON.parse(listed.value);}catch{/* Reported below. */}
        if(!Array.isArray(comments))return {ok:false,reason:'GitHub returned an invalid issue comment list.'};
        // `since` also finds an old comment that was edited.
        found.push(...comments.flatMap(item=>githubRemark('comment',item,item?.created_at,me.value)).filter(({at})=>Date.parse(at)>=Date.parse(since)));
        if(comments.length<100)return {ok:true,value:found};
      }
    },
    async isClosed(ref){
      const read=await readIssue(ref);
      return read.ok?{ok:true,value:String(read.value.state).toLowerCase()==='closed'}:read;
    },
    async mark(ref,kind,planned){
      const repo=githubIssueUrl.exec(ref.url)?.[1],{name,color,description}=githubMarks[kind];
      const read=await gh(['api',`repos/${repo}/issues/${ref.id}`,'--hostname','github.com','--method','GET']);if(!read.ok)return read;
      const has=(labels:unknown)=>Array.isArray(labels)&&labels.some(label=>sameName(String(label?.name??label),name));
      let issue;
      try{issue=JSON.parse(read.value);}catch{return {ok:false,reason:'GitHub returned invalid issue JSON.'};}
      if(String(issue?.state).toLowerCase()==='closed'||has(issue?.labels))return {ok:true,value:null};
      // A repository that has the label keeps its color; one that refuses a new label says so at the next call.
      await gh(['api',`repos/${repo}/labels`,'--hostname','github.com','--method','POST','-f','name='+name,'-f','color='+color,'-f','description='+description]);
      planned?.({to:name});
      const added=await gh(['api',`repos/${repo}/issues/${ref.id}/labels`,'--hostname','github.com','--method','POST','-f','labels[]='+name]);
      if(!added.ok)return added;
      try{if(has(JSON.parse(added.value)))return {ok:true,value:{to:name}};}catch{/* It names no labels. */}
      return {ok:false,reason:`GitHub did not add the label '${name}'.`};
    },
    async unmark(ref,_kind,{to}){
      const removed=await gh(['api',`repos/${githubIssueUrl.exec(ref.url)?.[1]}/issues/${ref.id}/labels/${encodeURIComponent(to)}`,'--hostname','github.com','--method','DELETE']);
      return removed.ok||/HTTP 404/.test(removed.reason)?{ok:true,value:undefined}:removed;
    },
    async markAcceptance(ref,items,{writtenHash,writtenOffset}={}){
      const current=await readIssue(ref,true);if(!current.ok)return current;
      const currentBody=current.value.body??'';
      const {body,...result}=planAcceptanceUpdate(currentBody,items,writtenHash,writtenOffset);
      const conflict=(reason:string):TrackerResult<AcceptanceUpdate>=>({ok:true,value:{...result,ticked:[],complete:false,conflict:reason}});
      if(!result.ticked.length)return {ok:true,value:result};
      const latest=await readIssue(ref,true);if(!latest.ok)return latest;
      if(latest.value.body!==current.value.body)return conflict('The issue body changed while Crucible was updating acceptance.');
      if(latest.value.updatedAt!==current.value.updatedAt)return conflict('The issue changed while Crucible was updating acceptance.');
      if(!latest.value.updatedAt)return conflict('GitHub did not return the issue update timestamp.');
      const edited=await gh(['issue','edit',ref.url,'--body-file','-'],body);
      return edited.ok?{ok:true,value:result}:edited;
    }};
}

/** Unformatted text as HTML, as Crucible wrote it to work items before #933. */
function azureHtml(value:string):string{
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll('%','&#37;')
    .replace(/\r?\n/g,'<br>');
}

/** Options of a tracker opened for a bounded check (setup status) rather than a goal. */
/** `signal`: ends a call that is under way, as at its time limit. */
export interface TrackerOptions {timeoutMs?:number;signal?:AbortSignal}
/** Words of a sign-in problem; only a definite one (az's own login prompt, TF400813, an AADSTS code) is about the binding, and only on a retry. */
const signInWords=/az login|az devops login|AADSTS\d+|TF400813|not authorized|authentication/i,signedOut=/az login|az devops login|AADSTS\d+|TF400813/i;

/** Runs `az` against the tracker's organization and reads its JSON output. */
export function azureCli(config:Extract<TrackerConfig,{type:'azure-devops'}>,cwd:string,env:NodeJS.ProcessEnv,{timeoutMs,signal}:TrackerOptions={}){
  const executable=env.AZ_EXECUTABLE??'az',scope=['--org',config.organization,...azureJsonOutput];
  return async(args:string[],label?:string):Promise<TrackerResult<any>>=>{
    let result=await run(executable,[...args,...scope],cwd,env,'',timeoutMs,signal);
    // A token refresh can fail once; a second failure is a sign-in the owner has to fix.
    if(result.code!==0&&!result.timedOut&&!serviceUnreachable(result.stderr)&&signInWords.test(result.stderr))result=await run(executable,[...args,...scope],cwd,env,'',timeoutMs,signal);
    const query=args[0]==='boards'&&args[1]==='query';
    const command=label??'az '+args.slice(0,args[0]==='boards'&&!query?3:2).join(' ');
    if(result.timedOut)return {ok:false,reason:`${command} timed out after ${Math.round((timeoutMs??TRACKER_CALL_TIMEOUT_MS)/1000)} s.`};
    if(result.missing||missingCmd(result))return {ok:false,binding:true,reason:'Azure CLI (az) is not installed or not on PATH; install it, then run az extension add --name azure-devops and az login.'};
    if(/misspelled or not recognized|is not in the 'az' command group/i.test(result.stderr))
      return {ok:false,binding:true,reason:'The Azure DevOps CLI extension is missing; run az extension add --name azure-devops.'};
    if(result.code!==0){
      if(serviceUnreachable(result.stderr))return {ok:false,reason:`Azure DevOps can't be reached right now. ${command}: ${lastLine(result.stderr,env)}`};
      if(signInWords.test(result.stderr))
        return {ok:false,...(signedOut.test(result.stderr)?{binding:true as const}:{}),reason:'Azure CLI is not signed in to Azure DevOps; run az login (or az devops login).'};
      return {ok:false,reason:`${command} failed: ${lastLine(result.stderr||result.stdout,env)}`};
    }
    if(query){
      const output=result.stdout.trim();
      if(output===''||output==='None')return {ok:true,value:[]};
    }
    let value:unknown;
    try{value=parseAzureJson(result.stdout);}catch{return {ok:false,reason:`${command} returned invalid JSON.`};}
    if(query&&!Array.isArray(value))return {ok:false,reason:`${command} returned an invalid work item list.`};
    return {ok:true,value};
  };
}

/** A REST call through `az devops invoke` (the wit area unless `area` says git), with its JSON body in a file: no body text is ever a command-line argument. */
export function azureInvoke<Result=TrackerResult<any>>(az:(args:string[],label?:string)=>Promise<Result>){
  return async(resource:string,method:'GET'|'POST'|'PATCH',routes:string[],{body,query=[],mediaType,area='wit',version='7.1',label='az devops invoke --resource '+resource}:
    {body?:unknown;query?:string[];mediaType?:string;area?:'wit'|'git';version?:string;label?:string}={})=>{
    const args=['devops','invoke','--area',area,'--resource',resource,...(routes.length?['--route-parameters',...routes]:[]),'--http-method',method,'--api-version',version,
      ...(mediaType?['--media-type',mediaType]:[]),...(query.length?['--query-parameters',...query]:[])];
    if(body===undefined)return await az(args,label);
    using scratch=mkdtempDisposableSync(join(tmpdir(),'crucible-az-'));
    const file=join(scratch.path,'body.json');
    writeFileSync(file,JSON.stringify(body),'utf8');
    return await az([...args,'--in-file',file],label);
  };
}

/**
 * Changes one work item. `az devops invoke` finds a route by its area and resource name only: of the routes named workItems it always takes
 * the one that creates by type, so neither PATCH nor GET of an existing item is reachable (#933). The batch route has a name of its own;
 * its answer succeeds as a whole and carries the item's own HTTP code.
 */
async function patchWorkItem(invoke:ReturnType<typeof azureInvoke<TrackerResult<any>>>,env:NodeJS.ProcessEnv,id:string,operations:unknown[]):Promise<TrackerResult<any>>{
  const label='az boards work-item update';
  const sent=await invoke('batch','PATCH',[],{label,body:[{method:'PATCH',uri:`/_apis/wit/workitems/${id}?api-version=7.1`,
    headers:{'Content-Type':'application/json-patch+json'},body:operations}]});
  if(!sent.ok)return sent;
  const answer=sent.value?.value?.[0];
  let item:any;
  try{item=JSON.parse(answer?.body);}catch{/* Reported below as an answer without a work item. */}
  if(answer?.code===200&&item?.id!==undefined)return {ok:true,value:item};
  const reason=item?.value?.Message??item?.message??item?.errorMessage;
  return {ok:false,reason:`${label} failed: ${typeof reason==='string'?lastLine(reason,env):`Azure DevOps answered HTTP ${answer?.code??'unknown'}`}`};
}

/** Azure DevOps adds spaces to the HTML it is given and rewrites its entities (#933), so texts are compared without either. */
const squeezed=(html:string)=>workItemLines(html).join('').replace(/\s+/g,'');
const listItem=/<li\b[^>]*>((?:(?!<li\b)[\s\S])*?)<\/li>/gi,emptyBox=/\u2610|&#9744;/;
const acceptanceTitle='<h2>Acceptance</h2>';
/**
 * The acceptance list Crucible wrote into a work item text, and which of its boxes are ticked; undefined when its criteria have changed.
 * The field holds nothing else; in a description the list follows its title, once.
 */
function acceptanceList(field:string,html:unknown,items:string[],links:WorkItemLinks):{at:number;list:string;boxes:boolean[]}|undefined{
  if(typeof html!=='string')return;
  const pattern=field===azureAcceptanceField?/^(\s*)(<ul>(?:(?!<ul\b)[\s\S])*<\/ul>)\s*$/g:/(<h2>\s*Acceptance\s*<\/h2>\s*)(<ul>(?:(?!<\/?ul\b)[\s\S])*<\/ul>)/g;
  const found=[...html.matchAll(pattern)].flatMap(match=>{
    const list=match[2]!;
    const shown=[...list.matchAll(listItem)].map(match=>squeezed(match[1]!));
    // Before #933 a criterion was shown as unformatted text.
    if(shown.length===items.length&&items.every((text,item)=>/^[\u2610\u2611]/.test(shown[item]!)&&
      [workItemInlineHtml(text,links),azureHtml(text)].some(html=>squeezed(html)===shown[item]!.slice(1))))
      return [{at:match.index+match[1]!.length,list,boxes:shown.map(text=>text.startsWith('\u2611'))}];
    return [];
  });
  return found.length===1?found[0]:undefined;
}

/** Work items per REST read (workitemsbatch and workitems?ids= take at most 200). */
const WORK_ITEM_BATCH=200;
const finishedCategories=new Set(['completed','removed']);

function azureTracker(config:Extract<TrackerConfig,{type:'azure-devops'}>,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions={}):Tracker{
  const az=azureCli(config,cwd,env,options),invoke=azureInvoke(az);
  const boards=(args:string[])=>az(['boards',...args]);
  const web=(id:string)=>`${config.organization}/${encodeURIComponent(config.project)}/_workitems/edit/${id}`;
  let origin:{commits?:string}|undefined;
  const links:WorkItemLinks={workItem:web,commit(sha){
    origin??={commits:commitAddress(originRemote(cwd))};
    return origin.commits&&origin.commits+sha;
  }};
  /** Text in Crucible's Markdown as a work item shows it. */
  const html=(markdown:string)=>workItemHtml(markdown,links);
  const plain=(markdown:string)=>workItemLines(html(markdown)).join(' ').trim();
  /** Whether a work item text has the marker on a line of its own and not in a quote, formatted or, as before #933, as plain text. */
  const hasMarker=(text:string,marker:string)=>{
    const lines=workItemLines(replaceElements(text,'blockquote',()=>'\n')).map(line=>line.replace(/\s+/g,''));
    return [marker,plain(marker)].some(form=>hasBodyMarker(lines,form.replace(/\s+/g,'')));
  };
  const organization=azureAddress(config.organization);
  const inOrganization=({scope,path}:{scope:string;path:string})=>!!organization&&scope===organization.scope&&
    (path===organization.path||path.slice(0,path.lastIndexOf('/'))===organization.path);
  const parseRef=(value:string):TicketRef|undefined=>{
    const trimmed=value.trim(),url=azureWorkItem(trimmed);
    if(url&&!inOrganization(url))return;
    const number=url?.id??/^(?:AB)?#?(\d+)$/i.exec(trimmed)?.[1];
    if(number){const id=itemId(number);return {tracker:'azure-devops',id,url:web(id)};}
  };
  const show=(ref:TicketRef)=>boards(['work-item','show','--id',ref.id]);
  const readInScope=async(ref:TicketRef):Promise<TrackerResult<any>>=>{
    const current=await show(ref);if(!current.ok)return current;
    const item=azureWorkItem(current.value?.url),project=current.value?.fields?.['System.TeamProject'];
    if(!item||!inOrganization(item)||item.id!==itemId(ref.id))
      return {ok:false,reason:'Crucible could not verify the work item ID in the configured Azure DevOps organization.'};
    if(typeof project!=='string'||project.toLowerCase()!==config.project.toLowerCase())
      return {ok:false,reason:`Crucible could not verify the work item is still in the configured Azure DevOps project '${config.project}'.`};
    return current;
  };
  /**
   * Work item writes go through the REST API with the JSON patch in a file: az.cmd runs through cmd.exe, whose 8191 character line
   * limit a long description or comment would exceed (#81). No field text is ever a command-line argument.
   */
  type PatchOperation={op:'add'|'replace'|'test';path:string;value:unknown};
  const createWorkItem=(route:string[],operations:PatchOperation[],query:string[]=[])=>
    invoke('workItems','POST',route,{body:operations,query,mediaType:'application/json-patch+json',label:'az boards work-item create'});
  const update=(ref:TicketRef,fields:{name:string;value:string}[])=>
    patchWorkItem(invoke,env,ref.id,fields.map(({name,value}):PatchOperation=>({op:'add',path:'/fields/'+name,value})));
  const assignedTo=(item:any):string|undefined=>{
    const value=item?.fields?.['System.AssignedTo'],name=value?.displayName??value?.uniqueName??value;
    return text(name)?name:undefined;
  };
  type State={name:string;category:string};
  type Types={names:string[];states:Map<string,State[]|undefined>;withoutAcceptance:Set<string>};
  /** The project's work item types with their states; only a successful read is kept, so a passing failure is read again (review of #80). */
  let types:Promise<TrackerResult<Types>>|undefined;
  const readTypes=()=>types??=(async():Promise<TrackerResult<Types>>=>{
    const listed=await invoke('workItemTypes','GET',['project='+config.project]);
    if(!listed.ok)return listed;
    if(!Array.isArray(listed.value?.value))return {ok:false,reason:'Azure DevOps returned an invalid work item type list.'};
    const enabled=listed.value.value.filter((item:any)=>typeof item?.name==='string'&&item.isDisabled!==true);
    const stateList=(value:unknown)=>Array.isArray(value)?value.filter((state:any)=>typeof state?.name==='string'&&typeof state?.category==='string')
      .map((state:any)=>({name:state.name as string,category:state.category as string})):undefined;
    return {ok:true,value:{names:enabled.map((item:any)=>item.name as string),states:new Map(enabled.map((item:any)=>[item.name.toLowerCase(),stateList(item.states)])),
      // The API keeps the field on a type whose form does not show it (Basic's Issue, Agile's Bug), where nobody would see it.
      withoutAcceptance:new Set(enabled.filter((item:any)=>typeof item.xmlForm==='string'&&!item.xmlForm.includes(azureAcceptanceField)).map((item:any)=>item.name))}};
  })().then(result=>{if(!result.ok)types=undefined;return result;});
  const resolveType=async():Promise<TrackerResult<string>>=>{
    const listed=await readTypes();if(!listed.ok)return listed;
    const chosen=azureWorkItemType(listed.value.names,config.workItemType);
    return 'type' in chosen?{ok:true,value:chosen.type}:{ok:false,binding:true,reason:chosen.problem};
  };
  /** A type's states: from the type list, else from its own states route. */
  const statesOf=async(type:string):Promise<TrackerResult<State[]>>=>{
    const listed=await readTypes();if(!listed.ok)return listed;
    const known=listed.value.states.get(type.toLowerCase());
    if(known)return {ok:true,value:known};
    const read=await invoke('workItemTypeStates','GET',['project='+config.project,'type='+type]);
    if(!read.ok)return read;
    if(!Array.isArray(read.value?.value))return {ok:false,reason:`Azure DevOps returned an invalid state list for ${type}.`};
    const states=read.value.value.filter((state:any)=>typeof state?.name==='string'&&typeof state?.category==='string')
      .map((state:any)=>({name:state.name as string,category:state.category as string}));
    listed.value.states.set(type.toLowerCase(),states);
    return {ok:true,value:states};
  };
  /** The state a work item of this type closes in: tracker.closedState, else the type's Completed state (Done on Basic and Scrum, Closed on Agile and CMMI). */
  const closedStateOf=async(type?:string):Promise<TrackerResult<string>>=>{
    if(config.closedState)return {ok:true,value:config.closedState};
    const chosen=type?{ok:true as const,value:type}:await resolveType();if(!chosen.ok)return chosen;
    const states=await statesOf(chosen.value);if(!states.ok)return states;
    const completed=states.value.find(state=>state.category.toLowerCase()==='completed');
    return completed?{ok:true,value:completed.name}:{ok:false,binding:true,reason:`The Azure DevOps work item type ${chosen.value} has no state in the Completed category `+
      `(it has: ${states.value.map(state=>state.name).join(', ')||'none'}). Set tracker.closedState in crucible.json.`};
  };
  /** Which states are finished (Completed or Removed) and which are closed (Completed), per type and across the project. */
  const stateCategories=async():Promise<TrackerResult<{finished:(state:string,type?:string)=>boolean;closed:(state:string,type?:string)=>boolean;names:string[]}>>=>{
    const listed=await readTypes();if(!listed.ok)return listed;
    const chosen=await resolveType();
    if(chosen.ok){const states=await statesOf(chosen.value);if(!states.ok)return states;}
    const all=[...listed.value.states.values()].flatMap(states=>states??[]);
    const configured=config.closedState?.toLowerCase();
    const inCategory=(state:string,type:string|undefined,categories:Set<string>)=>{
      const lower=state.toLowerCase(),own=type?listed.value.states.get(type.toLowerCase()):undefined;
      return lower===configured||(own??all).some(item=>item.name.toLowerCase()===lower&&categories.has(item.category.toLowerCase()));
    };
    const names=[...new Set([...(config.closedState?[config.closedState]:[]),...all.filter(state=>finishedCategories.has(state.category.toLowerCase())).map(state=>state.name)])];
    return {ok:true,value:{names,finished:(state,type)=>inCategory(state,type,finishedCategories),closed:(state,type)=>inCategory(state,type,new Set(['completed']))}};
  };
  // A new item joins the scope the owner chose, so it shows on the team's board and queue. An inferred scope is only a guess.
  const joins=config.scope?.inferred?undefined:config.scope;
  const areaPath=config.areaPath??(joins?.kind==='area'?joins.value:undefined);
  const createOperations=(title:string,description:string,acceptance?:string):PatchOperation[]=>[
    {op:'add',path:'/fields/System.Title',value:workItemTitle(title)},{op:'add',path:'/fields/System.Description',value:description},
    ...(areaPath?[{op:'add' as const,path:'/fields/System.AreaPath',value:areaPath}]:[]),
    ...(joins?.kind==='tag'?[{op:'add' as const,path:'/fields/System.Tags',value:joins.value}]:[]),
    ...(acceptance?[{op:'add' as const,path:'/fields/'+azureAcceptanceField,value:acceptance}]:[])];
  const hierarchy='Hierarchy-Reverse';
  const relations=(rel:string,urls:string[]=[]):PatchOperation[]=>[...new Set(urls.flatMap(url=>parseRef(url)?.id??[]))].map(id=>
    ({op:'add',path:'/relations/-',value:{rel:'System.LinkTypes.'+rel,url:`${config.organization}/_apis/wit/workItems/${id}`}}));
  /**
   * Only a refusal with a definite code is about the binding (every ticket would fail the same way): VS402323 (no such type) and a
   * permission denial (TF237111 for the area path, TF401027) and TF401347 (no such area path). Other failures, also ones that mention permissions, are this ticket's.
   */
  const createFailure=(failure:{ok:false;reason:string;binding?:true},type:string):{ok:false;reason:string;binding?:true}=>{
    if(failure.binding)return failure;
    if(/VS402323/.test(failure.reason))return {ok:false,binding:true,reason:`The identity cannot create ${type} work items in project '${config.project}': ${failure.reason} `+
      'Set tracker.workItemType in crucible.json to a type the project has and the account can create, or grant the account access to the project.'};
    if(/TF237111|TF401027/.test(failure.reason))return {ok:false,binding:true,reason:`The identity cannot create ${type} work items in project '${config.project}': ${failure.reason} `+
      'Grant the signed-in account the "Create work item" permission on the project (and the area path) or sign in with az login as an account that has it.'};
    if(/TF401347/.test(failure.reason)&&areaPath)return {ok:false,binding:true,reason:`The project '${config.project}' has no area path '${areaPath}': ${failure.reason} `+
      `Set tracker.${config.areaPath?'areaPath':'scope'} in crucible.json to an existing area path, or remove it.`};
    return failure;
  };
  /** Work item ids of a parent's subtree or a saved query, or a WIQL condition for an area or tag scope; undefined without a scope. */
  const scopeItems=async():Promise<TrackerResult<{ids:string[]}|{condition:string}|undefined>>=>{
    const scope=config.scope;
    if(!scope)return {ok:true,value:undefined};
    if(scope.kind==='area')return {ok:true,value:{condition:`[System.AreaPath] UNDER ${wiqlLiteral(scope.value)}`}};
    if(scope.kind==='tag')return {ok:true,value:{condition:`[System.Tags] CONTAINS ${wiqlLiteral(scope.value)}`}};
    let ids:unknown[];
    if(scope.kind==='query'){
      const saved=await boards(['query','--id',scope.value,'--project',config.project]);
      if(!saved.ok)return saved;
      ids=saved.value.map((row:any)=>row?.id);
    }else{
      // A tree query over parent links lists the whole subtree; a flat [System.Parent] query would stop at direct children.
      const tree=await invoke('wiql','POST',['project='+config.project],{body:{query:'SELECT [System.Id] FROM WorkItemLinks WHERE [Source].[System.Id] = '+scope.value+
        " AND [System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward' MODE (Recursive)"}});
      if(!tree.ok)return tree;
      if(!Array.isArray(tree.value?.workItemRelations))return {ok:false,reason:'Azure DevOps returned an invalid work item tree.'};
      ids=tree.value.workItemRelations.filter((link:any)=>link?.rel).map((link:any)=>link?.target?.id);
    }
    return {ok:true,value:{ids:[...new Set(ids.map(String).filter(usableIssueId))]}};
  };
  const listFields=['System.Id','System.TeamProject','System.Title','System.State','System.Description','System.Tags','System.ChangedDate',
    'System.WorkItemType','System.AreaPath'];
  return {config,parseRef,
    /**
     * The queue (#79): the scope's open work items plus the ones Crucible filed or bound. No id list is ever a command-line argument
     * or a WIQL clause (cmd.exe's 8191 characters, WIQL's 32 K): a query returns ids, and the fields are read in batches of 200.
     */
    async listOpen({include=[]}={}){
      const own=new Set(include.map(itemId).filter(usableIssueId));
      const scoped=!!(config.scope||config.areaPath);
      if(!scoped&&!own.size)return {ok:true,value:[]};
      const categories=await stateCategories();if(!categories.ok)return categories;
      const scope=await scopeItems();if(!scope.ok)return scope;
      const sameText=(value:unknown,expected:string)=>typeof value==='string'&&value.toLowerCase()===expected.toLowerCase();
      // A parent subtree or saved query names its ids, so the type and area filters apply to the rows read.
      let fromScope:string[]=[],filterRows=false;
      if(scope.value&&'ids' in scope.value){fromScope=scope.value.ids;filterRows=true;}
      else if(scoped){
        const conditions=[`[System.TeamProject] = ${wiqlLiteral(config.project)}`,
          ...(categories.value.names.length?[`[System.State] NOT IN (${categories.value.names.map(wiqlLiteral).join(', ')})`]:[]),
          ...(config.workItemType?[`[System.WorkItemType] = ${wiqlLiteral(config.workItemType)}`]:[]),
          ...(config.areaPath?[`[System.AreaPath] = ${wiqlLiteral(config.areaPath)}`]:[]),...(scope.value?[scope.value.condition]:[])];
        const queried=await invoke('wiql','POST',['project='+config.project],{body:{query:'SELECT [System.Id] FROM WorkItems WHERE '+conditions.join(' AND ')+' ORDER BY [System.Id]'}});
        if(!queried.ok)return queried;
        if(!Array.isArray(queried.value?.workItems))return {ok:false,reason:'Azure DevOps returned an invalid work item query result.'};
        fromScope=queried.value.workItems.map((item:any)=>String(item?.id)).filter(usableIssueId);
      }
      const ids=[...new Set([...fromScope,...own])].sort((a,b)=>Number(a)-Number(b));
      const issues:OpenIssue[]=[];
      let unusable=false;
      for(let start=0;start<ids.length;start+=WORK_ITEM_BATCH){
        const batch=await invoke('workItemsBatch','POST',['project='+config.project],
          {body:{ids:ids.slice(start,start+WORK_ITEM_BATCH).map(Number),fields:listFields,errorPolicy:'omit'}});
        if(!batch.ok)return batch;
        if(!Array.isArray(batch.value?.value))return {ok:false,reason:'Azure DevOps returned an invalid work item batch.'};
        for(const row of batch.value.value){
          if(row===null)continue; // A deleted or inaccessible work item is not in the queue.
          const fields=row?.fields,project=fields?.['System.TeamProject'],state=fields?.['System.State'],type=fields?.['System.WorkItemType'];
          if(typeof state==='string'&&categories.value.finished(state,typeof type==='string'?type:undefined))continue;
          const id=itemId(String(row?.id));
          if(filterRows&&!own.has(id)&&(config.workItemType&&!sameText(type,config.workItemType)||config.areaPath&&!sameText(fields?.['System.AreaPath'],config.areaPath)))continue;
          const item=typeof row?.url==='string'?azureWorkItem(row.url):undefined;
          const title=fields?.['System.Title'];
          if(!item||!inOrganization(item)||!usableIssueId(item.id)||item.id!==id||
            typeof project!=='string'||project.toLowerCase()!==config.project.toLowerCase()||!text(title)){
            unusable=true;
            continue;
          }
          const body=fields['System.Description'],labels=fields['System.Tags'],updatedAt=fields['System.ChangedDate'];
          issues.push({ref:{tracker:'azure-devops',id:item.id,url:web(item.id)},title,
            body:typeof body==='string'?workItemText(body):undefined,
            labels:typeof labels==='string'?labels.split(';').map(tag=>tag.trim()).filter(Boolean):undefined,...(typeof updatedAt==='string'?{updatedAt}:{})});
        }
      }
      return unusable&&!issues.length?{ok:false,reason:'Azure DevOps returned no usable work item records.'}:{ok:true,value:issues};
    },
    async adopt(parent,ref){
      const current=await readInScope(ref);if(!current.ok)return current;
      if(current.value.fields['System.Parent'])return {ok:false,reason:`AB#${ref.id} already has a parent.`};
      const linked=await patchWorkItem(invoke,env,ref.id,relations(hierarchy,[parent.url]));
      return linked.ok?{ok:true,value:undefined}:linked;
    },
    async create({title,body,acceptance,acceptanceOffset,dependsOn,related,parent}){
      const type=await resolveType();if(!type.ok)return type;
      const types=await readTypes();if(!types.ok)return types;
      const route=['project='+config.project,'type='+type.value];
      const list=acceptance?.length?`<ul>${acceptance.map(text=>`<li>\u2610 ${workItemInlineHtml(text,links)}</li>`).join('')}</ul>`:'';
      // The list is shown once, where Crucible ticks it: in the field for it, else in the description.
      const section=list?acceptanceSection(acceptance!):'',found=section?body.indexOf(section,acceptanceOffset):-1,at=found<0?body.length:found;
      const before=html(body.slice(0,at)),after=html(body.slice(at+section.length));
      const linked=[...relations('Dependency-Reverse',dependsOn),...relations('Related',related),
        // A work item has one parent: the item this ticket is a part of comes before the scope's.
        ...relations(hierarchy,parent?[parent.url]:joins?.kind==='parent'?[joins.value]:[])];
      let inField=!!list&&!types.value.withoutAcceptance.has(type.value);
      const send=(extra:PatchOperation[])=>createWorkItem(route,[...createOperations(title,
        inField||!list?before+after:`${before}${acceptanceTitle}${list}${after}`,inField?list:undefined),...extra]);
      let created=await send(linked);
      if(!created.ok&&inField&&/Acceptance ?Criteria/i.test(created.reason)
        &&/TF401326|invalid field|cannot find|not (?:supported|found|defined|in)|does not exist/i.test(created.reason)){
        inField=false;created=await send(linked);
      }
      // A linked item that was deleted, or that the account cannot link to, must not stop the ticket: its description names the item.
      for(let left=linked;!created.ok&&left.length&&/TF401232|TF201\d{3}/.test(created.reason);created=await send(left)){
        const missing=/TF401232: Work item (\d+)/.exec(created.reason)?.[1];
        const others=left.filter(({value})=>!(value as {url:string}).url.endsWith('/'+missing));
        // Azure DevOps does not always say which link it refuses. A parent is the likeliest: it has rules of its own.
        const flat=left.filter(({value})=>!(value as {rel:string}).rel.endsWith(hierarchy));
        left=others.length<left.length?others:flat.length<left.length?flat:[];
      }
      if(!created.ok)return createFailure(created,type.value);
      const id=String(created.value?.id??''),fields=created.value?.fields;
      const field=inField?azureAcceptanceField:'System.Description';
      const written=list&&acceptanceList(field,fields?.[field],acceptance!,links)?{acceptanceHash:azureAcceptanceHash(acceptance!)}:{};
      return /^\d+$/.test(id)?{ok:true,value:{tracker:'azure-devops',id,url:web(id),...written,body:azureWorkItemBody(created.value)}}:{ok:false,reason:'az boards work-item create did not return an id.'};
    },
    async checkBinding(){
      const type=await resolveType();if(!type.ok)return type;
      const states=await statesOf(type.value);if(!states.ok)return states;
      // A configured closed state must be one of the type's states, or every close would fail at delivery.
      if(config.closedState&&!states.value.some(state=>state.name.toLowerCase()===config.closedState!.toLowerCase()))
        return {ok:false,binding:true,reason:`tracker.closedState '${config.closedState}' is not a state of ${type.value} `+
          `(it has: ${states.value.map(state=>state.name).join(', ')}). Set tracker.closedState in crucible.json to its closed state, or remove it to use the process's own.`};
      const closedState=await closedStateOf(type.value);if(!closedState.ok)return closedState;
      const checked=await createWorkItem(['project='+config.project,'type='+type.value],
        createOperations('Crucible tracker check','Created by crucible setup status; never saved.'),['validateOnly=true']);
      if(checked.ok)return {ok:true,value:{type:type.value,closedState:closedState.value}};
      const failure=createFailure(checked,type.value);
      return {ok:false,reason:failure.reason,...(failure.binding?{binding:true as const}:{})};
    },
    async findByBodyMarker(marker){
      const wiql='SELECT [System.Id], [System.TeamProject], [System.Description] FROM WorkItems'+
        ` WHERE [System.TeamProject] = ${wiqlLiteral(config.project)} AND [System.CreatedBy] = @Me`+
        // CONTAINS reads a text index that a new work item joins only after some seconds, so the last day's items are read as well.
        ` AND (${[...new Set([plain(marker),marker])].map(form=>`[System.Description] CONTAINS ${wiqlLiteral(form)}`).join(' OR ')} OR [System.CreatedDate] >= @Today - 1)`;
      const listed=await boards(['query','--project',config.project,'--wiql',wiql]);
      if(!listed.ok)return listed;
      for(const item of listed.value){
        const body=item?.fields?.['System.Description'],project=item?.fields?.['System.TeamProject'];
        if(typeof body!=='string'||typeof project!=='string'||project.toLowerCase()!==config.project.toLowerCase())continue;
        if(!hasMarker(body,marker))continue;
        const ref=typeof item.url==='string'?parseRef(item.url):undefined;
        if(ref&&ref.id===itemId(String(item.id)))return {ok:true,value:ref};
      }
      return {ok:true,value:undefined};
    },
    async findCommentByBodyMarker(ref,marker,legacyText){
      const current=await readInScope(ref);if(!current.ok)return current;
      let continuation:string|undefined;
      do{
        // The CLI reads the version as a number, so it takes no preview number (7.1-preview.4).
        const listed=await invoke('comments','GET',['project='+config.project,'workItemId='+ref.id],{version:'7.1-preview',label:'az devops invoke',
          ...(continuation?{query:['continuationToken='+continuation]}:{})});
        if(!listed.ok)return listed;
        if(!Array.isArray(listed.value?.comments))return {ok:false,reason:'Azure DevOps returned an invalid work item comment list.'};
        const legacy=legacyText===undefined?[]:[azureHtml(legacyText),html(legacyText)].map(squeezed);
        for(const {text} of listed.value.comments){
          if(typeof text!=='string')continue;
          if(legacy.includes(squeezed(text))||hasMarker(text,marker))return {ok:true,value:true};
        }
        continuation=listed.value.continuationToken;
      }while(continuation);
      return {ok:true,value:false};
    },
    async comment(ref,message,writeBlocker){
      const current=await readInScope(ref);if(!current.ok)return current;
      const reason=writeBlocker?.();if(reason)return {ok:false,reason};
      const result=await update(ref,[{name:'System.History',value:html(message)}]);return result.ok?{ok:true,value:undefined}:result;
    },
    async close(ref,message,writeBlocker){
      const current=await readInScope(ref);if(!current.ok)return current;
      const reason=await writeBlocker?.();if(reason)return {ok:false,reason};
      // The item's own type closes in its Completed state: Closed on Agile and CMMI, Done on Basic and Scrum (review of #80).
      const type=current.value?.fields?.['System.WorkItemType'];
      const closedState=await closedStateOf(typeof type==='string'?type:undefined);if(!closedState.ok)return closedState;
      const state=closedState.value;
      const closed=await update(ref,[{name:'System.State',value:state},...(message===undefined?[]:[{name:'System.History',value:html(message)}])]);
      if(closed.ok)return {ok:true,value:undefined};
      if(message===undefined)return closed;
      const commented=await this.comment(ref,message);
      return commented.ok?{ok:false,reason:`Commented, but could not set state '${state}' (set tracker.closedState for this process): ${closed.reason}`}:closed;
    },
    async read(ref){
      const result=await show(ref);if(!result.ok)return result;
      const fields=result.value?.fields??{};
      return {ok:true,value:{title:String(fields['System.Title']??''),body:azureWorkItemBody(result.value),state:String(fields['System.State']??''),url:ref.url}};
    },
    async holders(ref){
      const current=await readInScope(ref);if(!current.ok)return current;
      const holder=assignedTo(current.value);
      if(!holder)return {ok:true,value:{mine:false,others:[]}};
      const listed=await boards(['query','--project',config.project,'--wiql',
        `SELECT [System.Id] FROM WorkItems WHERE [System.Id] = ${ref.id} AND [System.AssignedTo] = @Me`]);
      if(!listed.ok)return listed;
      const mine=listed.value.some((item:any)=>itemId(String(item?.id))===ref.id);
      return {ok:true,value:{mine,others:mine?[]:[holder]}};
    },
    async claim(ref){
      // The CLI resolves `me` to the signed-in account itself.
      const assigned=await boards(['work-item','update','--id',ref.id,'--assigned-to','me']);if(!assigned.ok)return assigned;
      return assignedTo(assigned.value)?{ok:true,value:{}}:{ok:false,reason:'Azure DevOps did not assign it to the signed-in account.'};
    },
    async remarks(ref,since){
      const current=await readInScope(ref);if(!current.ok)return current;
      const me=await azureAccount(az,config.organization,config.project,env);if(!me.ok)return me;
      const found:HostedRemark[]=[];
      let continuation:string|undefined;
      do{
        const listed=await invoke('comments','GET',['project='+config.project,'workItemId='+ref.id],{version:'7.1-preview',label:'az devops invoke',
          ...(continuation?{query:['continuationToken='+continuation]}:{})});
        if(!listed.ok)return listed;
        if(!Array.isArray(listed.value?.comments))return {ok:false,reason:'Azure DevOps returned an invalid work item comment list.'};
        found.push(...listed.value.comments.flatMap((item:any)=>azureRemark('comment-',{id:item?.id,
          content:typeof item?.text==='string'?item.format==='markdown'?item.text:workItemLines(item.text).map(line=>line.trim()).filter(Boolean).join('\n'):''},item?.createdBy,item?.createdDate,me.value)));
        continuation=listed.value.continuationToken;
      }while(continuation);
      return {ok:true,value:found.filter(({at})=>Date.parse(at)>=Date.parse(since)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
    },
    async isClosed(ref){
      const current=await readInScope(ref);if(!current.ok)return current;
      const states=await statesOf(String(current.value.fields['System.WorkItemType']??''));if(!states.ok)return states;
      const state=String(current.value.fields['System.State']??'');
      return {ok:true,value:sameName(state,config.closedState??'')||states.value.some(({name,category})=>sameName(name,state)&&finishedCategories.has(category.toLowerCase()))};
    },
    async mark(ref,kind,planned){
      const current=await readInScope(ref);if(!current.ok)return current;
      const {rev,fields}=current.value,from=String(fields['System.State']??'');
      const states=await statesOf(String(fields['System.WorkItemType']??''));if(!states.ok)return states;
      const inCategory=(name:string)=>states.value.find(state=>state.category.toLowerCase()===name)?.name;
      const category=states.value.find(state=>sameName(state.name,from))?.category.toLowerCase();
      if(category&&finishedCategories.has(category))return {ok:true,value:null};
      if(kind==='blocked'){
        if(tagsOf(current.value).some(tag=>sameName(tag,azureBlockedTag)))return {ok:true,value:null};
        // Adding to the tags keeps the ones it has.
        planned?.({to:azureBlockedTag});
        const tagged=await update(ref,[{name:'System.Tags',value:azureBlockedTag}]);
        return tagged.ok?{ok:true,value:{to:azureBlockedTag}}:tagged;
      }
      const to=inCategory(kind==='review'||kind==='unpushed'?'resolved':'inprogress');
      if(!to||category!=='proposed'&&(kind==='started'||category!=='inprogress'))return {ok:true,value:null};
      planned?.({from,to});
      const moved=await patchWorkItem(invoke,env,ref.id,[{op:'test',path:'/rev',value:rev},{op:'replace',path:'/fields/System.State',value:to}] satisfies PatchOperation[]);
      return moved.ok?{ok:true,value:{from,to}}:moved;
    },
    async unmark(ref,kind,{from,to}){
      const current=await readInScope(ref);if(!current.ok)return current;
      const {rev,fields}=current.value,tags=tagsOf(current.value),left=tags.filter(tag=>!sameName(tag,to));
      const field=kind==='blocked'?left.length<tags.length&&{path:'/fields/System.Tags',value:left.join('; ')}
        :!!from&&fields['System.State']===to&&{path:'/fields/System.State',value:from};
      if(!field)return {ok:true,value:undefined};
      const undone=await patchWorkItem(invoke,env,ref.id,[{op:'test',path:'/rev',value:rev},{op:'replace',...field}] satisfies PatchOperation[]);
      return undone.ok?{ok:true,value:undefined}:undone;
    },
    /** Work items keep acceptance in the Acceptance Criteria field, or in the description when their type does not show that field. */
    async markAcceptance(ref,items,{writtenHash}={}){
      const read=await readInScope(ref);if(!read.ok)return read;
      const texts=items.map(item=>item.text),duplicates=new Set(repeatedAcceptance(texts.map(text=>text.trim())));
      const repeated=[...new Set(items.filter(item=>item.met).map(item=>item.text.trim()).filter(text=>duplicates.has(text)))];
      const conflict=(reason:string):TrackerResult<AcceptanceUpdate>=>({ok:true,value:{ticked:[],complete:false,conflict:reason,repeated}});
      const kept=read.value?.fields?.[azureAcceptanceField],field=typeof kept==='string'&&kept.trim()?azureAcceptanceField:'System.Description';
      const current=read.value?.fields?.[field],written=azureAcceptanceHash(texts)===writtenHash?acceptanceList(field,current,texts,links):undefined;
      if(!written)return conflict('Crucible could not verify the acceptance list in the work item against the one it wrote at planning.');
      const {at,list,boxes}=written,ticked:string[]=[];
      let index=0;
      const marked=list.replace(listItem,item=>{
        const {text,met}=items[index]!;
        if(boxes[index++]||!met||duplicates.has(text.trim()))return item;
        ticked.push(text);
        return item.replace(emptyBox,'\u2611');
      });
      const desired=current.slice(0,at)+marked+current.slice(at+list.length);
      const result={ticked,complete:!repeated.length,repeated};
      if(!ticked.length)return {ok:true,value:result};
      const latest=await readInScope(ref);if(!latest.ok)return latest;
      const revision=latest.value?.rev;
      const changed='The work item changed while Crucible was updating acceptance.';
      if(revision!==read.value?.rev||latest.value?.fields?.[field]!==current)return conflict(changed);
      if(!Number.isSafeInteger(revision)||revision<1)return conflict('Azure DevOps did not return the work item revision.');
      const updated=await patchWorkItem(invoke,env,ref.id,[{op:'test',path:'/rev',value:revision},
        {op:'replace',path:'/fields/'+field,value:desired}] satisfies PatchOperation[]);
      if(updated.ok)return {ok:true,value:result};
      const after=await readInScope(ref);if(!after.ok)return after;
      if(after.value?.rev!==revision||after.value?.fields?.[field]!==current)return conflict(changed);
      return updated;
    }};
}

export function openTracker(config:TrackerConfig,cwd:string,env:NodeJS.ProcessEnv=process.env,options:TrackerOptions={}):Tracker|undefined{
  if(config.type==='github')return withoutCredentials(githubTracker(config,cwd,env,options));
  if(config.type==='azure-devops')return withoutCredentials(azureTracker(config,cwd,env,options));
}

/** Everything Crucible writes on a ticket can quote what an agent saw, and a ticket can be public: no credential leaves in it. */
function withoutCredentials(tracker:Tracker):Tracker{
  const {create,comment,close,findByBodyMarker,findCommentByBodyMarker,markAcceptance}=tracker;
  tracker.create=ticket=>{
    const {acceptance,acceptanceOffset}=ticket,sent=sentText(ticket.body,acceptance??[],acceptanceOffset??0);
    return create.call(tracker,{...ticket,title:redactCredentials(ticket.title),body:sent.body,
      ...(acceptance?{acceptance:sent.acceptance}:{}),...(acceptanceOffset===undefined?{}:{acceptanceOffset:sent.acceptanceOffset})});
  };
  tracker.findByBodyMarker=(marker,recordedAt)=>findByBodyMarker.call(tracker,redactCredentials(marker),recordedAt);
  tracker.markAcceptance=async(ref,items,options)=>{
    const sent=items.map(item=>({...item,text:redactCredentials(item.text)})),changed=sent.some(({text},index)=>text!==items[index]!.text);
    let done=await markAcceptance.call(tracker,ref,sent,options);
    // A ticket from before 1.8.1 holds the criteria as they were planned.
    if(changed&&done.ok&&done.value.conflict)done=await markAcceptance.call(tracker,ref,items,options);
    if(!done.ok)return done;
    // The caller knows each criterion by its own text.
    const own=(labels:string[])=>[...new Set(labels.flatMap(label=>items.filter(({text})=>text.trim()===label.trim()||redactCredentials(text).trim()===label.trim())
      .map(({text})=>label===label.trim()?text.trim():text)))];
    return {ok:true,value:{...done.value,ticked:own(done.value.ticked),...(done.value.repeated?{repeated:own(done.value.repeated)}:{})}};
  };
  tracker.comment=(ref,text,writeBlocker)=>comment.call(tracker,ref,redactCredentials(text),writeBlocker);
  tracker.close=(ref,text,writeBlocker)=>close.call(tracker,ref,text===undefined?undefined:redactCredentials(text),writeBlocker);
  // A comment without a marker is found by its text, which is the text that was sent.
  tracker.findCommentByBodyMarker=(ref,marker,legacyText)=>
    findCommentByBodyMarker.call(tracker,ref,marker,legacyText===undefined?undefined:redactCredentials(legacyText));
  return tracker;
}

/** GitHub says whether the repository is private, wherever the project keeps its tickets. */
export async function assertPrivateRemoteWriterRepository(config:TrackerConfig,cwd:string,pushUrl:string){
  const visibility=await githubTracker(config.type==='github'?config:{type:'github'},cwd,process.env,{}).repositoryVisibility!(pushUrl);
  if(!visibility.ok)throw Error(visibility.reason);
  if(visibility.value!=='private')throw Error(`GitHub reports that the repository for hosted Developers is ${visibility.value}. It must be private.`);
}
