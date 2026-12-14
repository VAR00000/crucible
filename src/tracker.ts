import type {Intake,TicketSpec} from './store.ts';
import {execFileSync,spawn} from 'node:child_process';
import {projectGitEnvironment} from './project-git-environment.ts';
import {existsSync,mkdtempDisposableSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {commandLaunch} from './windows-command.ts';
import {remoteIdentity} from './publication-readback.ts';
import {acceptanceBodyHash,acceptanceHash,acceptanceSection,planAcceptanceUpdate,repeatedAcceptance,
  type AcceptanceItem,type AcceptanceUpdate} from './acceptance-checklist.ts';

export {acceptanceSection,type AcceptanceItem} from './acceptance-checklist.ts';

/** The project's ticket tracker (crucible.json `tracker`); absent means inferred from the origin remote. */
export type TrackerConfig =
  | {type:'github'; repo?:string}
  | {type:'azure-devops'; organization:string; project:string; workItemType?:string; areaPath?:string; closedState?:string}
  | {type:'none'};
/** "Issue" exists in the Basic (default), Agile and CMMI processes; its Basic closed state is "Done". */
export const defaultWorkItemType='Issue',defaultClosedState='Done';

export interface TicketRef {tracker:'github'|'azure-devops'; id:string; url:string}
const itemId=(id:string)=>id.replace(/^0+(?=\d)/,'');
const githubIssueUrl=/^https:\/\/(?:github\.com\/|api\.github\.com\/repos\/)([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?(?:[?#].*)?$/i;

function azureAddress(text:string):{scope:string;path:string}|undefined{
  try{
    const url=new URL(text);
    if(url.protocol!=='https:'||url.port||url.username||url.password)return;
    const path=decodeURIComponent(url.pathname).replace(/\/+$/,'').toLowerCase();
    const legacy=/^([^.]+)\.visualstudio\.com$/.exec(url.hostname);
    return legacy?{scope:'dev.azure.com',path:'/'+legacy[1]+path.replace(/^\/defaultcollection(?=\/|$)/,'')}
      :{scope:url.hostname,path};
  }catch{return;}
}

function azureWorkItem(text:string){
  const address=azureAddress(text);
  if(!address)return;
  const item=/^(.*?)\/(?:_workitems\/edit|_apis\/wit\/workitems)\/(\d+)$/.exec(address.path);
  if(item)return {scope:address.scope,path:item[1]!,id:itemId(item[2]!)};
}

function githubTicketIdentity(ref:TicketRef):string|undefined{
  const issue=githubIssueUrl.exec(ref.url);
  if(issue&&itemId(issue[2]!)===itemId(ref.id))return JSON.stringify(['github','github.com',issue[1]!.toLowerCase(),itemId(ref.id)]);
}

/** A retained binding uses the provider's canonical web destination independently of the current tracker configuration. */
export function boundTicketIdentity(ref:TicketRef):string|undefined{
  if(ref.tracker==='github')return githubTicketIdentity(ref);
  const item=azureWorkItem(ref.url);
  if(item?.id!==itemId(ref.id))return;
  const organization=item.scope==='dev.azure.com'?item.path.split('/').slice(0,2).join('/')
    :item.path.slice(0,item.path.lastIndexOf('/'));
  return JSON.stringify([ref.tracker,item.scope,organization,item.id]);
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
  const {config}=tracker;
  if(config.type==='github'&&config.repo&&githubIssueUrl.exec(parsed.url)?.[1]?.toLowerCase()!==config.repo.toLowerCase())return;
  return parsed;
}

export type TrackerResult<T>={ok:true;value:T}|{ok:false;reason:string};
export interface OpenIssue {ref:TicketRef;title:string;body?:string;labels?:string[];updatedAt?:string}
interface AcceptanceOptions {writtenHash?:string;writtenOffset?:number;apply?:boolean;closed?:boolean;canWrite?:()=>boolean}
interface TicketDetails {title:string;body:string;state:string;url:string}
export interface Tracker {
  config:Exclude<TrackerConfig,{type:'none'}>;
  repositoryVisibility?(pushUrl:string):Promise<TrackerResult<'private'|'public'|'internal'>>;
  create(ticket:{title:string;body:string;acceptance?:string[];acceptanceOffset?:number}):Promise<TrackerResult<TicketRef & {acceptanceHash?:string;acceptanceOffset?:number}>>;
  /** Finds an exact body line on a ticket filed by the current account. */
  findByBodyMarker(marker:string,recordedAt:string):Promise<TrackerResult<TicketRef|undefined>>;
  /** Finds an exact settlement marker in comments on the bound ticket. */
  findCommentByBodyMarker(ref:TicketRef,marker:string,legacyText?:string):Promise<TrackerResult<boolean>>;
  /** Runs the optional write blocker after validating the destination, immediately before sending. */
  comment(ref:TicketRef,text:string,writeBlocker?:()=>string|undefined):Promise<TrackerResult<void>>;
  /** Closes the ticket, optionally posting a comment. */
  close(ref:TicketRef,comment:string|undefined,writeBlocker?:()=>Promise<string|undefined>):Promise<TrackerResult<void> & {commentWarning?:string}>;
  read(ref:TicketRef):Promise<TrackerResult<TicketDetails>>;
  listOpen():Promise<TrackerResult<OpenIssue[]>>;
  /** Shows matched results where the tracker keeps acceptance, or previews the checkboxes with apply=false. */
  markAcceptance(ref:TicketRef,items:AcceptanceItem[],options?:AcceptanceOptions):Promise<TrackerResult<AcceptanceUpdate>>;
  /** An issue/work item URL, `#12`, `AB#12` or a bare number for this tracker. */
  parseRef(text:string):TicketRef|undefined;
}

const azureAcceptanceField='Microsoft.VSTS.Common.AcceptanceCriteria';
const azureAcceptance=(items:AcceptanceItem[])=>'<ul>'+items.map(item=>`<li>${item.met?'&#9745;':'&#9744;'} ${azureHtml(item.text)}</li>`).join('')+'</ul>';
const hasBodyMarker=(lines:string[],marker:string)=>lines.includes(marker);
export function ticketAcceptanceRegistration(tracker:Tracker,body:string,acceptance:string[],acceptanceOffset:number){
  if(!acceptance.length)return {};
  if(tracker.config.type==='azure-devops'){
    const html=azureAcceptance(acceptance.map(text=>({text,met:false})));
    return {acceptanceHash:acceptanceHash(html)};
  }
  return body.startsWith(acceptanceSection(acceptance),acceptanceOffset)?{acceptanceHash:acceptanceBodyHash(body,acceptanceOffset),acceptanceOffset}:{};
}
export const checklist=(items:AcceptanceItem[])=>items.map(item=>`- [${item.met?'x':' '}] ${item.text}`).join('\n');
export const backfillProjectClosed='The project is no longer open.';

const repoPattern=/^[\w.-]+\/[\w.-]+$/;
const text=(value:unknown)=>typeof value==='string'&&value.trim()!=='';
const usableIssueId=(id:string)=>/^[1-9]\d*$/.test(id);
const wiqlLiteral=(value:string)=>`'${value.replaceAll("'","''")}'`;

export function parseTrackerConfig(value:unknown):TrackerConfig{
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||!['github','azure-devops','none'].includes(item.type as string))
    throw Error('tracker.type must be "github", "azure-devops" or "none"');
  if(item.type==='none')return {type:'none'};
  if(item.type==='github'){
    if(item.repo!==undefined&&(typeof item.repo!=='string'||!repoPattern.test(item.repo)))throw Error('tracker.repo must be "owner/name"');
    return {type:'github',...(item.repo?{repo:item.repo as string}:{})};
  }
  if(!text(item.organization)||!/^https:\/\//.test(item.organization as string))throw Error('tracker.organization must be the Azure DevOps organization URL, e.g. https://dev.azure.com/acme');
  if(!text(item.project))throw Error('tracker.project must name the Azure DevOps project');
  for(const key of ['workItemType','areaPath','closedState'])
    if(item[key]!==undefined&&!text(item[key]))throw Error(`tracker.${key} must be a non-empty string`);
  const optional=Object.fromEntries(['workItemType','areaPath','closedState'].filter(key=>item[key]!==undefined).map(key=>[key,item[key]]));
  return {type:'azure-devops',organization:(item.organization as string).replace(/\/+$/,''),project:item.project as string,...optional};
}

export function trackerFromRemote(remote:string|undefined):TrackerConfig{
  if(!remote)return {type:'none'};
  try{
    const identity=remoteIdentity(remote.trim());
    if(identity.provider==='github')return {type:'github',repo:`${identity.owner}/${identity.repository}`};
    return {type:'azure-devops',organization:`https://dev.azure.com/${identity.organization}`,project:identity.project};
  }catch{return {type:'none'};}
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

/** An existing item a request names (`--issue`): bound to the tracker's own item, or kept as a plain link when the project has no tracker. */
export interface RequestedIssue {url:string; id?:string; tracker?:TicketRef['tracker']}

/** Resolves `--issue` against the project's tracker. With no tracker only a full https URL is kept, as a link. */
export function resolveRequestedIssue(project:{repo:string;tracker?:TrackerConfig},value:string,env:NodeJS.ProcessEnv=process.env):RequestedIssue{
  const text=value.trim();
  if(!text)throw Error('--issue needs an issue or work item URL, or its id.');
  const tracker=openTracker(projectTracker(project),project.repo,env);
  if(tracker){
    // Only this project's item: another repository's issue would get Crucible's comments and close.
    const parsed=tracker.parseRef(text),ref=parsed&&validatedTicketRef(tracker,parsed);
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

/** The line a fresh request adds for the Orchestrator, so it plans the named item's work (and can name it as an outcome's ticket). */
export function requestedIssueLine(issue:RequestedIssue):string{
  return `Existing ${issue.tracker==='github'?'issue':'work item'} named for this request: ${issue.url}`+(issue.tracker
    ?'. A goal with one outcome binds it; in a plan with several, set `ticket:{ref}` to this URL on the outcome it covers.'
    :' (a link only: this project has no tracker, so never use it as a ticket `ref`).');
}

/** What a fresh request tells the owner about its tracker link. */
export function requestedIssueNotice(project:{repo:string;tracker?:TrackerConfig},issue:RequestedIssue|undefined):string|undefined{
  if(issue?.tracker)return `The goal binds the existing ${issue.tracker==='github'?'issue':'work item'} ${issue.url} to its outcome. `+
    'If the plan has several outcomes and none names it, the goal shows it as a link only.';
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

function originRemote(repo:string):string|undefined{
  try{return execFileSync('git',['-C',repo,'remote','get-url','origin'],{env:projectGitEnvironment(),encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:5000}).trim()||undefined;}
  catch{return;}
}

interface Run {code:number|null;stdout:string;stderr:string;missing?:boolean}
function run(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,stdin=''):Promise<Run>{
  const launch=commandLaunch(executable,args,cwd,env);
  // A configured path to an absent .cmd fails with EINVAL rather than ENOENT.
  const absent=(error:unknown)=>['ENOENT','EINVAL'].includes((error as NodeJS.ErrnoException).code!)&&(!/[\\/]/.test(executable)||!existsSync(executable));
  return new Promise(resolve=>{
    const stdout:Buffer[]=[],stderr:Buffer[]=[];
    let settled=false;
    const finish=(code:number|null,error?:unknown)=>{
      if(settled)return;
      settled=true;
      resolve({code,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')||(error?String(error):''),
        ...(error?{missing:absent(error)}:{})});
    };
    try{
      const child=spawn(launch.executable,launch.args,{cwd,env:{...env,GH_PROMPT_DISABLED:'1'},windowsHide:true,
        windowsVerbatimArguments:launch.windowsVerbatimArguments,timeout:60_000});
      child.stdout.on('data',(data:Buffer)=>stdout.push(data));child.stderr.on('data',(data:Buffer)=>stderr.push(data));
      child.on('error',error=>finish(null,error));
      child.on('close',code=>finish(code));
      child.stdin.on('error',()=>{});child.stdin.end(stdin);
    }catch(error){finish(null,error);}
  });
}

const lastLine=(value:string)=>value.trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(0,300)??'no output';
/** Batch shims cannot be found by spawn; report them as missing the same way as an absent executable. */
const missingCmd=(result:Run)=>result.code!==0&&/is not recognized as an internal or external command|The system cannot find the path specified/i.test(result.stderr);

function githubTracker(config:Extract<TrackerConfig,{type:'github'}>,cwd:string,env:NodeJS.ProcessEnv):Tracker{
  const executable=env.GH_EXECUTABLE??'gh';
  const gh=async(args:string[],stdin?:string):Promise<TrackerResult<string>>=>{
    const result=await run(executable,args,cwd,env,stdin);
    if(result.missing||missingCmd(result))return {ok:false,reason:'GitHub CLI (gh) is not installed or not on PATH.'};
    if(result.code===0)return {ok:true,value:result.stdout};
    if(/gh auth login|not logged in|HTTP 401|bad credentials|authentication required/i.test(result.stderr))
      return {ok:false,reason:'GitHub CLI is not signed in; run gh auth login.'};
    return {ok:false,reason:`gh ${args.slice(0,2).join(' ')} failed: ${lastLine(result.stderr||result.stdout)}`};
  };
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
  return {config,parseRef,
    async repositoryVisibility(pushUrl){
      const https=/^https:\/\/(?:[A-Za-z0-9._~!$&'()*+,;=:%-]+@)?github\.com(?::443)?\/([\w.-]+\/[\w.-]+)\/?$/i.exec(pushUrl);
      const ssh=/^(?:git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)([\w.-]+\/[\w.-]+)$/i.exec(pushUrl);
      const repo=(https?.[1]??ssh?.[1])?.replace(/\.git$/i,'');
      if(!repo||!repoPattern.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))
        return {ok:false,reason:'The origin push URL does not identify a GitHub repository.'};
      const result=await gh(['api',`repos/${repo}`,'--hostname','github.com','--method','GET']);
      if(!result.ok)return result;
      try{
        const {visibility,full_name}=JSON.parse(result.value);
        if(typeof full_name==='string'&&full_name.toLowerCase()===repo.toLowerCase()&&
          ['private','public','internal'].includes(visibility))return {ok:true,value:visibility};
      }catch{/* An invalid response does not establish visibility. */}
      return {ok:false,reason:'The GitHub origin repository visibility is unknown.'};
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
          const ref=typeof row?.html_url==='string'&&githubIssueUrl.test(row.html_url)?parseRef(row.html_url):undefined;
          if(!ref||!usableIssueId(ref.id)||!validatedTicketRef(this,ref)||!text(row.title)){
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
    async create({title,body,acceptance,acceptanceOffset}){
      const created=await gh(['issue','create',...(config.repo?['--repo',config.repo]:[]),'--title',title,'--body-file','-'],body);
      if(!created.ok)return created;
      const ref=parseRef(/https:\/\/github\.com\/\S+\/issues\/\d+/.exec(created.value)?.[0]??'');
      const written=acceptance&&acceptanceOffset!==undefined?ticketAcceptanceRegistration(this,body,acceptance,acceptanceOffset):{};
      return ref?{ok:true,value:{...ref,...written}}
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
            const ref=typeof issue.html_url==='string'?parseRef(issue.html_url):undefined;
            if(ref&&validatedTicketRef(this,ref))return {ok:true,value:ref};
          }
          if(issues.length<size)return {ok:true,value:undefined};
        }
      }catch{return {ok:false,reason:'GitHub ticket lookup returned invalid JSON.'};}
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
    async markAcceptance(ref,items,{writtenHash,writtenOffset,apply=true,closed=false,canWrite}={}){
      const current=await readIssue(ref,true);if(!current.ok)return current;
      if(closed&&current.value.state!=='CLOSED')return {ok:false,reason:'The issue is open.'};
      const currentBody=current.value.body??'';
      const {body,...result}=planAcceptanceUpdate(currentBody,items,writtenHash,writtenOffset);
      const conflict=(reason:string):TrackerResult<AcceptanceUpdate>=>({ok:true,value:{...result,ticked:[],complete:false,conflict:reason}});
      if(!apply||!result.ticked.length)return {ok:true,value:result};
      const latest=await readIssue(ref,true);if(!latest.ok)return latest;
      if(closed&&latest.value.state!=='CLOSED')return {ok:false,reason:'The issue reopened during the update.'};
      if(latest.value.body!==current.value.body)return conflict('The issue body changed while Crucible was updating acceptance.');
      if(latest.value.updatedAt!==current.value.updatedAt)return conflict('The issue changed while Crucible was updating acceptance.');
      if(!latest.value.updatedAt)return conflict('GitHub did not return the issue update timestamp.');
      if(canWrite&&!canWrite())return {ok:false,reason:backfillProjectClosed};
      const edited=await gh(['issue','edit',ref.url,'--body-file','-'],body);
      return edited.ok?{ok:true,value:result}:edited;
    }};
}

/** Azure DevOps rich-text fields are HTML; without newlines the text also survives the cmd.exe line az.cmd needs. */
export function azureHtml(value:string):string{
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll('%','&#37;')
    .replace(/\r?\n/g,'<br>');
}

function azureTracker(config:Extract<TrackerConfig,{type:'azure-devops'}>,cwd:string,env:NodeJS.ProcessEnv):Tracker{
  const executable=env.AZ_EXECUTABLE??'az',scope=['--org',config.organization,'--output','json'];
  const az=async(args:string[]):Promise<TrackerResult<any>>=>{
    const result=await run(executable,[...args,...scope],cwd,env);
    const query=args[0]==='boards'&&args[1]==='query';
    const command='az '+args.slice(0,args[0]==='boards'&&!query?3:2).join(' ');
    if(result.missing||missingCmd(result))return {ok:false,reason:'Azure CLI (az) is not installed or not on PATH; install it, then run az extension add --name azure-devops and az login.'};
    if(/misspelled or not recognized|is not in the 'az' command group/i.test(result.stderr))
      return {ok:false,reason:'The Azure DevOps CLI extension is missing; run az extension add --name azure-devops.'};
    if(result.code!==0){
      if(/az login|az devops login|AADSTS|TF400813|not authorized|authentication/i.test(result.stderr))
        return {ok:false,reason:'Azure CLI is not signed in to Azure DevOps; run az login (or az devops login).'};
      return {ok:false,reason:`${command} failed: ${lastLine(result.stderr||result.stdout)}`};
    }
    if(query){
      const output=result.stdout.trim();
      if(output===''||output==='None')return {ok:true,value:[]};
    }
    let value:unknown;
    try{value=JSON.parse(result.stdout);}catch{return {ok:false,reason:`${command} returned invalid JSON.`};}
    if(query&&!Array.isArray(value))return {ok:false,reason:`${command} returned an invalid work item list.`};
    return {ok:true,value};
  };
  const boards=(args:string[])=>az(['boards',...args]);
  const web=(id:string)=>`${config.organization}/${encodeURIComponent(config.project)}/_workitems/edit/${id}`;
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
  const update=(ref:TicketRef,fields:string[])=>boards(['work-item','update','--id',ref.id,...fields]);
  return {config,parseRef,
    async listOpen(){
      const closed=config.closedState??defaultClosedState;
      const wiql='SELECT [System.Id], [System.TeamProject], [System.Title], [System.State], [System.Description], [System.Tags], [System.ChangedDate] FROM WorkItems'+
        ` WHERE [System.TeamProject] = ${wiqlLiteral(config.project)} AND [System.State] <> ${wiqlLiteral(closed)}`+
        (config.workItemType?` AND [System.WorkItemType] = ${wiqlLiteral(config.workItemType)}`:'')+
        (config.areaPath?` AND [System.AreaPath] = ${wiqlLiteral(config.areaPath)}`:'')+' ORDER BY [System.Id]';
      const listed=await boards(['query','--project',config.project,'--wiql',wiql]);
      if(!listed.ok)return listed;
      const issues:OpenIssue[]=[];
      let unusable=false;
      for(const row of listed.value){
        const fields=row?.fields,project=fields?.['System.TeamProject'],state=fields?.['System.State'];
        if(typeof state==='string'&&state.toLowerCase()===closed.toLowerCase())continue;
        const item=typeof row?.url==='string'?azureWorkItem(row.url):undefined;
        const title=fields?.['System.Title'];
        if(!item||!inOrganization(item)||!usableIssueId(item.id)||item.id!==itemId(String(row.id))||
          typeof project!=='string'||project.toLowerCase()!==config.project.toLowerCase()||!text(title)){
          unusable=true;
          continue;
        }
        const body=fields['System.Description'],labels=fields['System.Tags'],updatedAt=fields['System.ChangedDate'];
        issues.push({ref:{tracker:'azure-devops',id:item.id,url:web(item.id)},title,
          body:typeof body==='string'?body.replace(/<\/(?:div|p)>|<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,''):undefined,
          labels:typeof labels==='string'?labels.split(';'):undefined,...(typeof updatedAt==='string'?{updatedAt}:{})});
      }
      return unusable&&!issues.length?{ok:false,reason:'Azure DevOps returned no usable work item records.'}:{ok:true,value:issues};
    },
    async create({title,body,acceptance}){
      const args=['work-item','create','--title',title,'--type',config.workItemType??defaultWorkItemType,
        '--description',azureHtml(body),'--project',config.project,...(config.areaPath?['--area',config.areaPath]:[])];
      const html=acceptance?.length?azureAcceptance(acceptance.map(text=>({text,met:false}))):undefined;
      let created=await boards([...args,...(html?['--fields',azureAcceptanceField+'='+html]:[])]);
      if(!created.ok&&html&&/Acceptance ?Criteria/i.test(created.reason)
        &&/TF401326|invalid field|cannot find|not (?:supported|found|defined|in)|does not exist/i.test(created.reason))
        created=await boards(args);
      if(!created.ok)return created;
      const id=String(created.value?.id??'');
      const written=html&&created.value?.fields?.[azureAcceptanceField]===html?{acceptanceHash:acceptanceHash(html)}:{};
      return /^\d+$/.test(id)?{ok:true,value:{tracker:'azure-devops',id,url:web(id),...written}}:{ok:false,reason:'az boards work-item create did not return an id.'};
    },
    async findByBodyMarker(marker){
      const encodedMarker=azureHtml(marker);
      const wiql='SELECT [System.Id], [System.TeamProject], [System.Description] FROM WorkItems'+
        ` WHERE [System.TeamProject] = ${wiqlLiteral(config.project)} AND [System.CreatedBy] = @Me`+
        ` AND [System.Description] CONTAINS ${wiqlLiteral(encodedMarker)}`;
      const listed=await boards(['query','--project',config.project,'--wiql',wiql]);
      if(!listed.ok)return listed;
      for(const item of listed.value){
        const body=item?.fields?.['System.Description'],project=item?.fields?.['System.TeamProject'];
        if(typeof body!=='string'||typeof project!=='string'||project.toLowerCase()!==config.project.toLowerCase())continue;
        const description=body.replace(/^<(div|p)>([\s\S]*)<\/\1>$/i,'$2');
        if(!hasBodyMarker(description.split(/<br\s*\/?>|\r?\n/i),encodedMarker))continue;
        const ref=typeof item.url==='string'?parseRef(item.url):undefined;
        if(ref&&ref.id===itemId(String(item.id)))return {ok:true,value:ref};
      }
      return {ok:true,value:undefined};
    },
    async findCommentByBodyMarker(ref,marker,legacyText){
      const current=await readInScope(ref);if(!current.ok)return current;
      let continuation:string|undefined;
      do{
        const listed=await az(['devops','invoke','--area','wit','--resource','comments','--route-parameters',
          'project='+config.project,'workItemId='+ref.id,'--http-method','GET','--api-version','7.1-preview.4',
          ...(continuation?['--query-parameters','continuationToken='+continuation]:[])]);
        if(!listed.ok)return listed;
        if(!Array.isArray(listed.value?.comments))return {ok:false,reason:'Azure DevOps returned an invalid work item comment list.'};
        const legacyHtml=legacyText===undefined?undefined:azureHtml(legacyText);
        for(const {text} of listed.value.comments){
          if(typeof text!=='string')continue;
          const body=text.replace(/^<(div|p)>([\s\S]*)<\/\1>$/i,'$2');
          if(body===legacyHtml||hasBodyMarker(body.split(/<br\s*\/?>|<\/?(?:div|p)>|\r?\n/i),marker))return {ok:true,value:true};
        }
        continuation=listed.value.continuationToken;
      }while(continuation);
      return {ok:true,value:false};
    },
    async comment(ref,message,writeBlocker){
      const current=await readInScope(ref);if(!current.ok)return current;
      const reason=writeBlocker?.();if(reason)return {ok:false,reason};
      const result=await update(ref,['--discussion',azureHtml(message)]);return result.ok?{ok:true,value:undefined}:result;
    },
    async close(ref,message,writeBlocker){
      const current=await readInScope(ref);if(!current.ok)return current;
      const reason=await writeBlocker?.();if(reason)return {ok:false,reason};
      const state=config.closedState??defaultClosedState;
      const closed=await update(ref,['--state',state,...(message===undefined?[]:['--discussion',azureHtml(message)])]);
      if(closed.ok)return {ok:true,value:undefined};
      if(message===undefined)return closed;
      const commented=await this.comment(ref,message);
      return commented.ok?{ok:false,reason:`Commented, but could not set state '${state}' (set tracker.closedState for this process): ${closed.reason}`}:closed;
    },
    async read(ref){
      const result=await show(ref);if(!result.ok)return result;
      const fields=result.value?.fields??{};
      return {ok:true,value:{title:String(fields['System.Title']??''),body:String(fields['System.Description']??''),state:String(fields['System.State']??''),url:ref.url}};
    },
    /** Work items keep acceptance in the Acceptance Criteria field (Agile, Scrum, CMMI); a type without it gets the list in the comment. */
    async markAcceptance(ref,items,{writtenHash,apply=true,closed=false,canWrite}={}){
      const read=await readInScope(ref);if(!read.ok)return read;
      const closedState=config.closedState??defaultClosedState;
      if(closed&&read.value?.fields?.['System.State']!==closedState)return {ok:false,reason:'The work item is open.'};
      const current=read.value?.fields?.[azureAcceptanceField];
      const original=azureAcceptance(items.map(({text})=>({text,met:false})));
      const checkbox=/<li>&#974([45]); /g;
      const verified=items.filter(item=>item.met),duplicates=new Set(repeatedAcceptance(items.map(item=>item.text.trim())));
      const repeated=[...new Set(verified.map(item=>item.text.trim()).filter(text=>duplicates.has(text)))];
      const conflict=(reason:string):TrackerResult<AcceptanceUpdate>=>({ok:true,value:{ticked:[],complete:false,conflict:reason,repeated}});
      if(acceptanceHash(original)!==writtenHash||typeof current!=='string'||current.replace(checkbox,'<li>&#9744; ')!==original)
        return conflict('Crucible could not verify the Acceptance Criteria field against the one it wrote at planning.');
      const ticked:string[]=[];
      let index=0;
      const desired=current.replace(checkbox,(box,state)=>{
        const item=items[index++]!;
        if(state==='5'||!item.met||duplicates.has(item.text.trim()))return box;
        ticked.push(item.text);
        return '<li>&#9745; ';
      });
      const result={ticked,complete:!repeated.length,repeated};
      if(!apply||!ticked.length)return {ok:true,value:result};
      const latest=await readInScope(ref);if(!latest.ok)return latest;
      if(closed&&latest.value?.fields?.['System.State']!==closedState)return {ok:false,reason:'The work item reopened during the update.'};
      const revision=latest.value?.rev;
      const changed='The work item changed while Crucible was updating acceptance.';
      if(revision!==read.value?.rev||latest.value?.fields?.[azureAcceptanceField]!==current)return conflict(changed);
      if(!Number.isSafeInteger(revision)||revision<1)return conflict('Azure DevOps did not return the work item revision.');
      using scratch=mkdtempDisposableSync(join(tmpdir(),'crucible-acceptance-'));
      const patch=join(scratch.path,'patch.json');
      writeFileSync(patch,JSON.stringify([{op:'test',path:'/rev',value:revision},
        {op:'replace',path:'/fields/'+azureAcceptanceField,value:desired}]),'utf8');
      if(canWrite&&!canWrite())return {ok:false,reason:backfillProjectClosed};
      const updated=await az(['devops','invoke','--area','wit','--resource','workItems','--route-parameters','id='+ref.id,
        '--http-method','PATCH','--api-version','7.1','--media-type','application/json-patch+json','--in-file',patch]);
      if(updated.ok)return {ok:true,value:result};
      const after=await readInScope(ref);if(!after.ok)return after;
      if(closed&&after.value?.fields?.['System.State']!==closedState)return {ok:false,reason:'The work item reopened during the update.'};
      if(after.value?.rev!==revision||after.value?.fields?.[azureAcceptanceField]!==current)return conflict(changed);
      return updated;
    }};
}

export function openTracker(config:TrackerConfig,cwd:string,env:NodeJS.ProcessEnv=process.env):Tracker|undefined{
  if(config.type==='github')return githubTracker(config,cwd,env);
  if(config.type==='azure-devops')return azureTracker(config,cwd,env);
}

export async function assertPrivateRemoteWriterOrigin(config:TrackerConfig,cwd:string,pushUrl:string){
  const tracker=openTracker(config,cwd);
  if(!tracker?.repositoryVisibility)throw Error('The project tracker cannot confirm the origin repository visibility.');
  const visibility=await tracker.repositoryVisibility(pushUrl);
  if(!visibility.ok)throw Error(visibility.reason);
  if(visibility.value!=='private')throw Error(`The origin repository is ${visibility.value} according to the project tracker.`);
}
