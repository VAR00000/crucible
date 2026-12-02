import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {commandLaunch} from './windows-command.ts';
import {remoteIdentity} from './publication-readback.ts';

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

/** Identity of the validated destination used for delivery. */
export function ticketIdentity(tracker:Tracker,ref:TicketRef):string|undefined{
  const parsed=validatedTicketRef(tracker,ref);
  if(!parsed)return;
  if(tracker.config.type==='github'){
    const issue=githubIssueUrl.exec(parsed.url);
    if(issue)return JSON.stringify([parsed.tracker,'github.com',issue[1]!.toLowerCase(),parsed.id]);
  }else{
    const organization=azureAddress(tracker.config.organization);
    if(organization)return JSON.stringify([parsed.tracker,organization.scope,organization.path,parsed.id]);
  }
}

export function validatedTicketRef(tracker:Tracker,ref:TicketRef):TicketRef|undefined{
  const parsed=tracker.parseRef(ref.url);
  if(parsed?.tracker===ref.tracker&&parsed.id===itemId(ref.id))return parsed;
}

export type TrackerResult<T>={ok:true;value:T}|{ok:false;reason:string};
export interface Tracker {
  config:Exclude<TrackerConfig,{type:'none'}>;
  create(ticket:{title:string;body:string;acceptance?:string[]}):Promise<TrackerResult<TicketRef & {acceptanceHash?:string}>>;
  comment(ref:TicketRef,text:string):Promise<TrackerResult<void>>;
  /** Leaves `comment` on the ticket and closes (GitHub) or moves it to its closed state (Azure DevOps). */
  close(ref:TicketRef,comment:string):Promise<TrackerResult<void>>;
  read(ref:TicketRef):Promise<TrackerResult<{title:string;body:string;state:string;url:string}>>;
  /** Shows results where the tracker keeps acceptance. False means no exact checklist could be updated. */
  markAcceptance(ref:TicketRef,items:AcceptanceItem[],writtenHash:string):Promise<TrackerResult<boolean>>;
  /** An issue/work item URL, `#12`, `AB#12` or a bare number for this tracker. */
  parseRef(text:string):TicketRef|undefined;
}

export interface AcceptanceItem {text:string;met:boolean}
/** The factory writes its acceptance checklist between these markers so it can find and tick it again. */
export const ACCEPTANCE_START='<!-- crucible:acceptance -->',ACCEPTANCE_END='<!-- /crucible:acceptance -->';
/** Markers in tickets written before the rename; they stay readable for good. */
export const LEGACY_ACCEPTANCE_START='<!-- herdr-factory:acceptance -->',LEGACY_ACCEPTANCE_END='<!-- /herdr-factory:acceptance -->';
export const acceptanceHash=(text:string)=>createHash('sha256').update(text).digest('hex');
export const acceptanceSection=(items:string[])=>[ACCEPTANCE_START,'## Acceptance',...items.map(item=>'- [ ] '+item),ACCEPTANCE_END].join('\n');
const azureAcceptanceField='Microsoft.VSTS.Common.AcceptanceCriteria';
const azureAcceptance=(items:AcceptanceItem[])=>'<ul>'+items.map(item=>`<li>${item.met?'&#9745;':'&#9744;'} ${azureHtml(item.text)}</li>`).join('')+'</ul>';
/** The marked checklist block in a ticket body, under either name. */
export function acceptanceBlock(body:string):{start:number;end:number}|undefined{
  const markers=[...body.matchAll(/^<!-- (\/?)(crucible|herdr-factory):acceptance -->\r?$/gm)];
  const [open,close]=markers;
  if(markers.length===2&&!open![1]&&close![1]&&open![2]===close![2])
    return {start:open!.index,end:close!.index+close![0].trimEnd().length};
}
/** Only the original, top-level checklist is eligible for a write. */
export function tickAcceptance(body:string,items:AcceptanceItem[],writtenHash?:string):string|undefined{
  const marked=acceptanceBlock(body);
  if(!writtenHash||!marked)return;
  const {start,end}=marked,prefix=body.slice(0,start),section=body.slice(start,end),suffix=body.slice(end);
  // Refuse ambiguous Markdown containers and additions before the next section.
  if(/<|(?:^|\n)[ \t]*(?:`{3,}|~{3,})|^ {0,3}#{1,6}[ \t]+acceptance(?: criteria)?[ \t#]*$/im.test(prefix)
    ||suffix.trim()&&!/^\r?\n(?:[ \t]*\r?\n)*#{1,6}[ \t]+\S/.test(suffix)
    ||acceptanceHash(section)!==writtenHash)return;
  const [open,heading,...lines]=section.split(/\r?\n/),close=lines.pop();
  if(!/^## acceptance(?: criteria)?$/i.test(heading??'')||!items.length||lines.length!==items.length
    ||items.some(({text},index)=>/[\r\n]/.test(text)||lines[index]!=='- [ ] '+text))return;
  const newline=section.includes('\r\n')?'\r\n':'\n';
  return prefix+[open,heading,...items.map(({text,met})=>`- [${met?'x':' '}] ${text}`),close].join(newline)+suffix;
}
export const checklist=(items:AcceptanceItem[])=>items.map(item=>`- [${item.met?'x':' '}] ${item.text}`).join('\n');

const repoPattern=/^[\w.-]+\/[\w.-]+$/;
const text=(value:unknown)=>typeof value==='string'&&value.trim()!=='';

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

export function projectTracker(project:{repo:string;tracker?:TrackerConfig}):TrackerConfig{
  const configured=project.tracker;
  if(configured&&(configured.type!=='github'||configured.repo))return configured;
  const inferred=trackerFromRemote(originRemote(project.repo));
  return !configured||inferred.type==='github'?inferred:configured;
}

function originRemote(repo:string):string|undefined{
  try{return execFileSync('git',['-C',repo,'remote','get-url','origin'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:5000}).trim()||undefined;}
  catch{return;}
}

interface Run {code:number|null;stdout:string;stderr:string;missing?:boolean}
function run(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,stdin=''):Promise<Run>{
  const launch=commandLaunch(executable,args,cwd,env);
  // A configured path to an absent .cmd fails with EINVAL rather than ENOENT.
  const absent=(error:unknown)=>['ENOENT','EINVAL'].includes((error as NodeJS.ErrnoException).code!)&&(!/[\\/]/.test(executable)||!existsSync(executable));
  return new Promise(resolve=>{
    let stdout='',stderr='',settled=false;
    const finish=(result:Run)=>{if(!settled){settled=true;resolve(result);}};
    try{
      const child=spawn(launch.executable,launch.args,{cwd,env:{...env,GH_PROMPT_DISABLED:'1'},windowsHide:true,
        windowsVerbatimArguments:launch.windowsVerbatimArguments,timeout:60_000});
      child.stdout.on('data',data=>{stdout+=data;});child.stderr.on('data',data=>{stderr+=data;});
      child.on('error',error=>finish({code:null,stdout,stderr:stderr||String(error),missing:absent(error)}));
      child.on('close',code=>finish({code,stdout,stderr}));
      child.stdin.on('error',()=>{});child.stdin.end(stdin);
    }catch(error){finish({code:null,stdout,stderr:String(error),missing:absent(error)});}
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
  return {config,parseRef,
    async create({title,body,acceptance}){
      const created=await gh(['issue','create',...(config.repo?['--repo',config.repo]:[]),'--title',title,'--body-file','-'],body);
      if(!created.ok)return created;
      const ref=parseRef(/https:\/\/github\.com\/\S+\/issues\/\d+/.exec(created.value)?.[0]??'');
      const section=acceptance?.length?acceptanceSection(acceptance):undefined;
      return ref?{ok:true,value:{...ref,...(section&&body.includes(section)?{acceptanceHash:acceptanceHash(section)}:{})}}
        :{ok:false,reason:'gh issue create did not return an issue URL.'};
    },
    async comment(ref,message){const result=await gh(['issue','comment',ref.url,'--body-file','-'],message);return result.ok?{ok:true,value:undefined}:result;},
    async close(ref,message){
      const commented=await this.comment(ref,message);if(!commented.ok)return commented;
      const closed=await gh(['issue','close',ref.url]);return closed.ok?{ok:true,value:undefined}:closed;
    },
    async read(ref){
      const result=await gh(['issue','view',ref.url,'--json','url,title,body,state']);if(!result.ok)return result;
      try{const issue=JSON.parse(result.value);return {ok:true,value:{title:issue.title,body:issue.body,state:issue.state,url:issue.url}};}
      catch{return {ok:false,reason:'gh issue view returned invalid JSON.'};}
    },
    async markAcceptance(ref,items,writtenHash){
      const current=await this.read(ref);if(!current.ok)return current;
      const body=tickAcceptance(current.value.body??'',items,writtenHash);
      if(body===undefined)return {ok:true,value:false};
      if(body===current.value.body)return {ok:true,value:true};
      const latest=await this.read(ref);if(!latest.ok)return latest;
      if(latest.value.body!==current.value.body)return {ok:true,value:false};
      const edited=await gh(['issue','edit',ref.url,'--body-file','-'],body);
      return edited.ok?{ok:true,value:true}:edited;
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
    const result=await run(executable,['boards',...args,...scope],cwd,env);
    if(result.missing||missingCmd(result))return {ok:false,reason:'Azure CLI (az) is not installed or not on PATH; install it, then run az extension add --name azure-devops and az login.'};
    if(/misspelled or not recognized|is not in the 'az' command group/i.test(result.stderr))
      return {ok:false,reason:'The Azure DevOps CLI extension is missing; run az extension add --name azure-devops.'};
    if(result.code!==0){
      if(/az login|az devops login|AADSTS|TF400813|not authorized|authentication/i.test(result.stderr))
        return {ok:false,reason:'Azure CLI is not signed in to Azure DevOps; run az login (or az devops login).'};
      return {ok:false,reason:`az boards ${args.slice(0,2).join(' ')} failed: ${lastLine(result.stderr||result.stdout)}`};
    }
    try{return {ok:true,value:JSON.parse(result.stdout)};}catch{return {ok:false,reason:`az boards ${args.slice(0,2).join(' ')} returned invalid JSON.`};}
  };
  const web=(id:string)=>`${config.organization}/${encodeURIComponent(config.project)}/_workitems/edit/${id}`;
  const organization=azureAddress(config.organization);
  const parseRef=(value:string):TicketRef|undefined=>{
    const trimmed=value.trim(),url=azureWorkItem(trimmed);
    if(url&&(!organization||url.scope!==organization.scope||
      url.path!==organization.path&&url.path.slice(0,url.path.lastIndexOf('/'))!==organization.path))return;
    const number=url?.id??/^(?:AB)?#?(\d+)$/i.exec(trimmed)?.[1];
    if(number){const id=itemId(number);return {tracker:'azure-devops',id,url:web(id)};}
  };
  const update=(ref:TicketRef,fields:string[])=>az(['work-item','update','--id',ref.id,...fields]);
  return {config,parseRef,
    async create({title,body,acceptance}){
      const args=['work-item','create','--title',title,'--type',config.workItemType??defaultWorkItemType,
        '--description',azureHtml(body),'--project',config.project,...(config.areaPath?['--area',config.areaPath]:[])];
      const html=acceptance?.length?azureAcceptance(acceptance.map(text=>({text,met:false}))):undefined;
      let created=await az([...args,...(html?['--fields',azureAcceptanceField+'='+html]:[])]);
      if(!created.ok&&html&&/Acceptance ?Criteria/i.test(created.reason)
        &&/TF401326|invalid field|cannot find|not (?:supported|found|defined|in)|does not exist/i.test(created.reason))
        created=await az(args);
      if(!created.ok)return created;
      const id=String(created.value?.id??'');
      const written=html&&created.value?.fields?.[azureAcceptanceField]===html?{acceptanceHash:acceptanceHash(html)}:{};
      return /^\d+$/.test(id)?{ok:true,value:{tracker:'azure-devops',id,url:web(id),...written}}:{ok:false,reason:'az boards work-item create did not return an id.'};
    },
    async comment(ref,message){const result=await update(ref,['--discussion',azureHtml(message)]);return result.ok?{ok:true,value:undefined}:result;},
    async close(ref,message){
      const state=config.closedState??defaultClosedState;
      const closed=await update(ref,['--state',state,'--discussion',azureHtml(message)]);
      if(closed.ok)return {ok:true,value:undefined};
      const commented=await this.comment(ref,message);
      return commented.ok?{ok:false,reason:`Commented, but could not set state '${state}' (set tracker.closedState for this process): ${closed.reason}`}:closed;
    },
    async read(ref){
      const result=await az(['work-item','show','--id',ref.id]);if(!result.ok)return result;
      const fields=result.value?.fields??{};
      return {ok:true,value:{title:String(fields['System.Title']??''),body:String(fields['System.Description']??''),state:String(fields['System.State']??''),url:ref.url}};
    },
    /** Work items keep acceptance in the Acceptance Criteria field (Agile, Scrum, CMMI); a type without it gets the list in the comment. */
    async markAcceptance(ref,items,writtenHash){
      const args=['work-item','show','--id',ref.id];
      const read=await az(args);if(!read.ok)return read;
      const current=read.value?.fields?.[azureAcceptanceField];
      const original=azureAcceptance(items.map(({text})=>({text,met:false})));
      if(current!==original||acceptanceHash(original)!==writtenHash)return {ok:true,value:false};
      const latest=await az(args);if(!latest.ok)return latest;
      if(latest.value?.rev!==read.value?.rev||latest.value?.fields?.[azureAcceptanceField]!==current)return {ok:true,value:false};
      const updated=await update(ref,['--fields',azureAcceptanceField+'='+azureAcceptance(items)]);
      return updated.ok?{ok:true,value:true}:{ok:true,value:false};
    }};
}

export function openTracker(config:TrackerConfig,cwd:string,env:NodeJS.ProcessEnv=process.env):Tracker|undefined{
  if(config.type==='github')return githubTracker(config,cwd,env);
  if(config.type==='azure-devops')return azureTracker(config,cwd,env);
}
