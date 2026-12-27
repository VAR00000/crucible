import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { persistedWindowsPath } from '../platform/cli-runtime.ts';
import { findHelperExecutable, pathExecutables } from '../platform/helper-executable.ts';
import { publishInvocationArtifact, readScopedInvocationArtifact } from '../contracts/invocation-input.ts';
import { insidePath, samePath } from '../platform/path-identity.ts';
import { TEMPORAL_ISSUE_SOURCE_UNAVAILABLE } from '../contracts/temporal-evidence-signatures.ts';
import { azureWorkItem, githubIssueUrl, itemId } from '../contracts/ticket-binding.ts';
import { commandLaunch } from '../platform/windows-command.ts';
import { serviceUnreachable } from '../platform/unreachable-service.ts';
import { azureJsonOutput, azureWorkItemBody, parseAzureJson, workItemText } from './work-item-text.ts';
import type { Intake } from '../store.ts';
import type {IssueRequest,RetainedIssue,IssueSource} from '../contracts/record-types.ts';
export type {IssueRequest,RetainedIssue,IssueSource} from '../contracts/record-types.ts';
import type {IssueReviewSource} from '../contracts/review.ts';
export type {IssueReviewSource} from '../contracts/review.ts';

export function validateSourceArtifact(source: RetainedIssue, directory = source.directory) {
  if (source.status === 'unavailable' && source.file === undefined && source.sha256 === undefined) return;
  if (source.status !== 'read') throw new Error('Temporal source read has an invalid artifact status');
  const bytes = readScopedInvocationArtifact(directory, source.file, 'issue.json', 'Temporal source artifact');
  if (source.sha256 === undefined) {
    const output = readScopedInvocationArtifact(directory, join(directory, 'stdout.log'), 'stdout.log', 'Temporal source command output');
    if (bytes.toString('utf8') === JSON.stringify(JSON.parse(output.toString('utf8')), null, 2)) return bytes;
  } else if (createHash('sha256').update(bytes).digest('hex') === source.sha256) {
    return bytes;
  }
  throw new Error('Retained Temporal source artifact was changed');
}

export function assertTemporalIssueSources(sources: readonly RetainedIssue[] | undefined, operation: string) {
  for (const source of sources ?? []) {
    try { validateSourceArtifact(source); }
    catch (cause) {
      throw Object.assign(new Error(`Retained Temporal issue source failed validation for ${operation}: ${source.url}`, { cause }),
        { code: TEMPORAL_ISSUE_SOURCE_UNAVAILABLE });
    }
  }
}

const fields = 'url,number,title,body,comments,state,updatedAt';
export const issueArgs = (url:string) => ['issue','view',url,'--json',fields];
export function issueRequest(args:readonly string[]) {
  if(args.length===5&&args[0]==='issue'&&args[1]==='view'&&args[3]==='--json'&&args[4]===fields) return args[2];
}

function parseIssue(stdout: string) {
  const value = JSON.parse(stdout);
  if (typeof value?.title !== 'string' || typeof value.body !== 'string' || typeof value.url !== 'string'
    || !Number.isSafeInteger(value.number) || value.number < 1 || !Array.isArray(value.comments)
    || value.comments.some((comment: any) => typeof comment?.body !== 'string')) throw new Error('Incomplete issue response');
  return value;
}

const execute = promisify(execFile);
const issueMessages = (item:string) => ({unavailable:`${item} could not be read.`,capture:`${item} capture limit reached.`,size:`${item} exceeds the capture size limit.`});
const githubMessages = issueMessages('GitHub issue'), azureMessages = issueMessages('Azure DevOps work item');
/** What `az` and `gh` say when their sign-in is missing or has run out: only the owner can fix that, so the reason names the command. */
const signInMissing={az:/az login|az devops login|AADSTS\d+|TF400813/i,gh:/gh auth login|not logged in|HTTP 401|bad credentials/i};
const signInMessage={az:'The Azure CLI on the Crucible machine is not signed in, or its account or token has no access: run az login there, or renew AZURE_DEVOPS_EXT_PAT if you use one, then try again.',
  gh:'The GitHub CLI on the Crucible machine is not signed in, or its token was refused: run gh auth login there, or renew GH_TOKEN if you use one, then try again.'};
/** Without a connection nothing is known about the sign-in, so the reason never asks for one. */
const awayMessage={az:"Azure DevOps can't be reached right now. This is not a sign-in problem: try again later.",
  gh:"GitHub can't be reached right now. This is not a sign-in problem: try again later."};
/** The service that an issue read could not reach; undefined for every other result. */
export const awayTracker=(source:Pick<RetainedIssue,'url'|'error'>):string|undefined=>
  Object.values(awayMessage).some(message=>source.error?.endsWith(message))?hostedWorkItem(source.url)?'Azure DevOps':'GitHub':undefined;
const messagesFor = (url:string) => hostedWorkItem(url)?azureMessages:githubMessages;
const maxIssueBytes = 512 * 1024;
const activeReads = new Set<Promise<unknown>>();
const trackerCli:{gh?:string;az?:string} = {};

/**
 * A work item of Azure DevOps Services. The address comes from what someone wrote, and `az` sends its sign-in to it, so no other host counts.
 */
function hostedWorkItem(url:string) {
  const item=azureWorkItem(url),[,organization,...rest]=item?.path.split('/')??[];
  if(item?.scope==='dev.azure.com'&&organization&&/^[a-z\d][a-z\d-]*$/.test(organization)&&rest.length<=1&&usableId(item.id))
    return {organization:'https://dev.azure.com/'+organization,id:item.id};
}
const usableId=(id:string)=>/^[1-9]\d{0,14}$/.test(id);

export function issueBudget() {
  return {bytes:1024 * 1024, deadline:Date.now() + 60_000};
}

export function issueReviewSource<T extends RetainedIssue>(source:T):T|IssueReviewSource {
  if(source.status==='read')return source;
  const {url,status,error}=source;
  const messages=messagesFor(url);
  return {url,status,error:error===messages.capture||error===messages.size?error:messages.unavailable};
}

export function roleIssueFiles(input: {
  sources?: readonly IssueReviewSource[];
  ticketSource?: IssueReviewSource;
  goalReview?: { outcomes: readonly {ticketSource?: IssueReviewSource}[]; parentTicketSource?: IssueReviewSource };
}): string[] {
  const sources = [...input.sources ?? [], input.ticketSource,
    ...input.goalReview?.outcomes.map(outcome => outcome.ticketSource) ?? [], input.goalReview?.parentTicketSource];
  return [...new Set(sources.flatMap(source => source?.file ? [source.file] : []))];
}

const outsideProjects = (path:string,projects:readonly string[]) =>
  !projects.some(project=>samePath(project,path)||insidePath(project,path));

function* cliCandidates(tool:'gh'|'az') {
  const configured=process.env[tool==='gh'?'GH_EXECUTABLE':'AZ_EXECUTABLE'];
  if(configured!==undefined&&!new RegExp(`^${tool}(?:\\.(?:exe|cmd))?$`,'i').test(configured)){
    yield configured;
    return;
  }
  if(process.platform!=='win32'){
    yield* pathExecutables(tool,process.env.PATH);
    return;
  }
  // The Azure CLI is a batch file on Windows.
  const file=tool==='gh'?'gh.exe':'az.cmd';
  yield* pathExecutables(file,process.env.PATH);
  yield* pathExecutables(file,persistedWindowsPath());
}

function installedCli(tool:'gh'|'az',cwd:string,projects:readonly string[],failed?:string) {
  const working=process.cwd(),outside=[cwd,...projects];
  if(dirname(working)!==working)outside.push(working);
  const settings={outside,excludeCheckouts:true,skip:failed,batch:tool==='az'};
  const cached=findHelperExecutable([trackerCli[tool]],settings);
  if(cached)return {path:cached,fromCache:true};
  const path=trackerCli[tool]=findHelperExecutable(cliCandidates(tool),settings);
  if(path)return {path,fromCache:false};
}

const sharedReadVariables=['SystemRoot','WINDIR','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE','HOME','XDG_CONFIG_HOME','HTTPS_PROXY','NO_PROXY',
  // Behind a company proxy the certificates to trust are named by one of these. The Azure CLI also takes the one of curl.
  'SSL_CERT_FILE','SSL_CERT_DIR','REQUESTS_CA_BUNDLE','CURL_CA_BUNDLE'];
function readEnvironment(tool:'gh'|'az',cwd:string):NodeJS.ProcessEnv {
  const pick=(names:string[])=>Object.fromEntries([...sharedReadVariables,...names].map(name=>[name,process.env[name]]));
  if(tool==='gh')return {...pick(['GH_CONFIG_DIR','GH_TOKEN','GITHUB_TOKEN','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN']),
    PATH:cwd,NoDefaultCurrentDirectoryInExePath:'1',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1'};
  // The Azure CLI is a script: its launcher needs the system's own tools, and its sign-in lives in its config folder or the user's keyring.
  return {...pick(['AZURE_CONFIG_DIR','AZURE_EXTENSION_DIR','AZURE_DEVOPS_EXT_PAT','AZURE_DEVOPS_CACHE_DIR',
    'ProgramData','ProgramFiles','USERNAME','COMSPEC','PATHEXT','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR']),
    PATH:process.platform==='win32'?cwd:'/usr/local/bin:/usr/bin:/bin',NoDefaultCurrentDirectoryInExePath:'1'};
}

type CliRead={stdout:Buffer;failure?:string;startFailed?:boolean};
/** Reads a work item and its comments, and gives them the shape of a GitHub issue capture, so every reader takes both. */
async function readWorkItem(url:string,{organization,id}:NonNullable<ReturnType<typeof hostedWorkItem>>,call:(args:string[])=>Promise<CliRead>):Promise<CliRead> {
  const scope=['--org',organization,...azureJsonOutput];
  const shown=await call(['boards','work-item','show','--id',id,...scope]);
  if(shown.failure)return shown;
  const failed={stdout:shown.stdout,failure:azureMessages.unavailable};
  const item=parseAzureJson(shown.stdout.toString('utf8')),fields=item?.fields,project=fields?.['System.TeamProject'];
  if(String(item?.id)!==id||typeof fields?.['System.Title']!=='string'||typeof project!=='string'||/["%\r\n]/.test(project))return failed;
  const comments:{at:string;author:{login:string};body:string}[]=[];
  for(let token:string|undefined;;){
    const page=await call(['devops','invoke','--area','wit','--resource','comments','--route-parameters','project='+project,'workItemId='+id,
      '--http-method','GET','--api-version','7.1-preview',...(token?['--query-parameters','continuationToken='+token]:[]),...scope]);
    if(page.failure)return page;
    const value=parseAzureJson(page.stdout.toString('utf8'));
    if(!Array.isArray(value?.comments))return failed;
    for(const comment of value.comments)comments.push({at:String(comment?.createdDate??''),
      author:{login:String(comment?.createdBy?.displayName??'unknown')},body:workItemText(String(comment?.text??''),comment?.format)});
    if(typeof value.continuationToken!=='string'||!value.continuationToken||value.continuationToken===token)break;
    token=value.continuationToken;
  }
  comments.sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0);
  return {stdout:Buffer.from(JSON.stringify({url,number:Number(id),title:fields['System.Title'],body:azureWorkItemBody(item),
    comments:comments.map(({at,author,body})=>({author,body,createdAt:at})),state:String(fields['System.State']??''),
    updatedAt:String(fields['System.ChangedDate']??'')}))};
}

function parseBoundIssue(bytes:Buffer,url:string) {
  const issue=parseIssue(bytes.toString('utf8'));
  const item=hostedWorkItem(url);
  if(item){
    const named=hostedWorkItem(issue.url);
    if(named?.id!==item.id||named.organization!==item.organization||itemId(String(issue.number))!==item.id)throw Error('Work item response does not match the bound ticket');
    return issue;
  }
  // GitHub answers for exactly this URL. After a repository rename the issue's own URL has the new name (#1047).
  if(!githubIssueUrl.test(issue.url)||[issue.url.split('/').at(-1),String(issue.number)].some(number=>number!==url.split('/').at(-1)))
    throw Error('Issue response does not match the bound ticket');
  return issue;
}

export function readIssueSnapshot(url:string,invocation:string,directory:string,budget=issueBudget(),charged=0):RetainedIssue {
  const source = {url, invocation, directory};
  const file = join(directory, 'issue.json'),{unavailable:unread,capture:captureLimit,size:issueLimit}=messagesFor(url);
  const unavailable = (error=unread):RetainedIssue =>
    ({...source,status:'unavailable',observedAt:new Date().toISOString(),error});
  try {
    const stat=lstatSync(file),remaining=Math.min(maxIssueBytes,budget.bytes+charged);
    if(stat.size>remaining)return unavailable(stat.size>maxIssueBytes?issueLimit:captureLimit);
    const bytes=readScopedInvocationArtifact(directory,file,'issue.json','Bound ticket capture');
    if(bytes.length>remaining)return unavailable(bytes.length>maxIssueBytes?issueLimit:captureLimit);
    budget.bytes-=Math.max(0,bytes.length-charged);
    const issue=parseBoundIssue(bytes,url);
    return {...source,status:'read',file,title:issue.title,observedAt:stat.mtime.toISOString(),
      sha256:createHash('sha256').update(bytes).digest('hex')};
  } catch { return unavailable(); }
}

/** Read an already bound GitHub issue or Azure DevOps work item. Retries reuse the snapshot retained for this review attempt. */
export async function captureIssue(url:string,invocation:string,directory:string,project:string|readonly string[],
  budget=issueBudget(),signal?:AbortSignal):Promise<RetainedIssue> {
  const source = {url, invocation, directory};
  const file = join(directory, 'issue.json'),{unavailable:unread,capture:captureLimit,size:issueLimit}=messagesFor(url);
  const unavailable = (error=unread):RetainedIssue =>
    ({...source,status:'unavailable',observedAt:new Date().toISOString(),error});
  const maxBytes = () => Math.min(maxIssueBytes,budget.bytes);
  let charged=0;
  try {
    signal?.throwIfAborted();
    if (budget.bytes<=0||Date.now()>=budget.deadline) return unavailable(captureLimit);
    if (!existsSync(file)) {
      const address=new URL(url),workItem=hostedWorkItem(url),tool=workItem?'az' as const:'gh' as const;
      if(!workItem&&(address.protocol!=='https:'||address.username||address.password||address.search||address.hash||
        !/^\/[^/]+\/[^/]+\/issues\/[1-9]\d*$/.test(address.pathname)))return unavailable();
      const projects=typeof project==='string'?[project]:project;
      // Run the CLI from a neutral system directory outside every project and tool install: System32 on Windows, /proc on
      // Linux (never a repository, and no executable lives below it).
      const windows=process.platform==='win32'?process.env.SystemRoot??process.env.WINDIR:'/proc';
      if(!windows||!isAbsolute(windows))return unavailable();
      const cwd=process.platform==='win32'?join(windows,'System32'):windows;
      if(!outsideProjects(cwd,projects))return unavailable();
      while(activeReads.size>=2&&Date.now()<budget.deadline){
        const timer=new AbortController();
        try {
          await Promise.race([...activeReads,delay(Math.max(1,budget.deadline-Date.now()),undefined,
            {signal:signal?AbortSignal.any([signal,timer.signal]):timer.signal,ref:false})]);
        } finally {timer.abort();}
      }
      const deadline=Math.min(Date.now()+(workItem?40_000:10_000),budget.deadline),maxBuffer=maxBytes();
      if(Date.now()>=deadline||maxBuffer<=0)return unavailable(captureLimit);
      const executable=installedCli(tool,cwd,projects);
      if(!executable)return unavailable();
      const call=async (path:string,args:string[]):Promise<CliRead>=>{
        const timeout=deadline-Date.now();
        if(timeout<=0)return {stdout:Buffer.alloc(0),failure:captureLimit};
        let started=false;
        try {
          const env=readEnvironment(tool,cwd),launch=commandLaunch(path,args,cwd,env);
          const running=execute(launch.executable,launch.args,{cwd,env,windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments,
            encoding:'buffer',timeout,maxBuffer,signal});
          started=running.child.pid!==undefined;
          return await running;
        } catch (error) {
          const {code,stdout,stderr,killed}=error as NodeJS.ErrnoException & {stdout?:Buffer;stderr?:Buffer;killed?:boolean};
          return {
            stdout:Buffer.isBuffer(stdout)?stdout:Buffer.alloc(0),
            failure:code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?(maxBuffer<maxIssueBytes?captureLimit:issueLimit)
              :serviceUnreachable(String(stderr??''))||killed&&!signal?.aborted?unread+' '+awayMessage[tool]
              :signInMissing[tool].test(String(stderr??''))?unread+' '+signInMessage[tool]:unread,
            // Linux reports an executable that cannot be loaded as a started child exiting with 127.
            startFailed:(!started||process.platform!=='win32'&&(code as unknown)===127)&&!signal?.aborted,
          };
        }
      };
      const read=async (path:string):Promise<CliRead>=>{
        if(!workItem)return call(path,issueArgs(url));
        const result=await readWorkItem(url,workItem,args=>call(path,args));
        return !result.failure&&result.stdout.length>maxBuffer?{...result,failure:maxBuffer<maxIssueBytes?captureLimit:issueLimit}:result;
      };
      const request=read(executable.path).then(result=>{
        if(!executable.fromCache||!result.startFailed)return result;
        const replacement=installedCli(tool,cwd,projects,executable.path);
        return replacement?read(replacement.path):result;
      });
      activeReads.add(request);
      const result=await request.finally(()=>activeReads.delete(request));
      charged=Math.min(result.stdout.length,maxBuffer);
      budget.bytes-=charged;
      if (result.failure) return unavailable(result.failure);
      signal?.throwIfAborted();
      parseBoundIssue(result.stdout,url);
      mkdirSync(directory, {recursive: true});
      publishInvocationArtifact(file,result.stdout);
    }
    return readIssueSnapshot(url,invocation,directory,budget,charged);
  } catch { return unavailable(); }
}

const dispatchDigestFile = 'dispatch.sha256';

export function dispatchedIssueLocation(goalDirectory:string,url:string) {
  const invocation='ticket-'+createHash('sha256').update(url.toLowerCase()).digest('hex').slice(0,24);
  return {invocation,directory:join(goalDirectory,'ticket-inputs',invocation)};
}

function readDispatchDigest(directory:string):string|undefined {
  try {
    return readScopedInvocationArtifact(directory,join(directory,dispatchDigestFile),dispatchDigestFile,
      'Ticket dispatch digest').toString('utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : '';
  }
}

function unavailableDispatchIssue(url:string,invocation:string,directory:string):RetainedIssue {
  return {url,invocation,directory,status:'unavailable',observedAt:new Date().toISOString(),error:messagesFor(url).unavailable};
}

export function readDispatchedIssue(url:string,invocation:string,directory:string,budget:ReturnType<typeof issueBudget>):RetainedIssue {
  const digest = readDispatchDigest(directory);
  if (digest && /^[a-f0-9]{64}$/.test(digest)) {
    const source = readIssueSnapshot(url,invocation,directory,budget);
    if (source.sha256 === digest) return source;
  }
  return unavailableDispatchIssue(url,invocation,directory);
}

export async function captureDispatchedIssue(url:string,invocation:string,directory:string,projects:readonly string[],
  budget:ReturnType<typeof issueBudget>):Promise<RetainedIssue> {
  if (readDispatchDigest(directory) !== undefined) return readDispatchedIssue(url,invocation,directory,budget);
  const source = await captureIssue(url,invocation,directory,projects,budget);
  mkdirSync(directory,{recursive:true});
  // Freeze a missing body too, so another preparation cannot substitute a later capture.
  const digest = source.sha256 ?? 'unavailable';
  const path = join(directory,dispatchDigestFile);
  if (publishInvocationArtifact(path,digest) || readDispatchDigest(directory) === digest) return source;
  return unavailableDispatchIssue(url,invocation,directory);
}

export function nextIssue(intake: Intake): IssueRequest | undefined {
  const supplied = new Map<string, number>();
  for (const [index, message] of intake.messages.entries()) {
    if (message.role !== 'user' || index < (intake.continuationMessageIndex ?? 0)) continue;
    for (const match of message.content.matchAll(/https:\/\/[^\s<>"']+/g)) {
      try {
        const url = new URL(match[0].replace(/[\]),.;!?]+$/, ''));
        if (url.username || url.password || !/^\/[^/]+\/[^/]+\/issues\/[1-9]\d*\/?$/.test(url.pathname) && !hostedWorkItem(url.origin+url.pathname)) continue;
        url.search = ''; url.hash = ''; url.pathname = url.pathname.replace(/\/$/, '');
        supplied.set(url.href, index);
      } catch { /* Non-URL prose remains available to the intake conversation. */ }
    }
  }
  for (const [url, message] of supplied) {
    if (!intake.sources?.some(source => source.url === url && source.message === message)) return { url, message };
  }
}

export function retainIssue(request: IssueRequest, invocation: string, directory: string, outcome: { state: string; exitCode?: number; issueError?: string },
  { retainDigest = false } = {}): IssueSource {
  const source: IssueSource = { ...request, invocation, directory, status: 'unavailable', observedAt: new Date().toISOString() };
  try {
    if (outcome.state !== 'completed' || outcome.exitCode !== 0) throw new Error(`Issue read ${outcome.state}, exit ${outcome.exitCode}`);
    const stdout = join(directory, 'stdout.log');
    const file = join(directory, 'issue.json');
    const captured=existsSync(file);
    const output=captured?file:stdout;
    const stat=lstatSync(output);
    if(!stat.isFile()||stat.size>maxIssueBytes)throw Error(messagesFor(request.url).size);
    const retained=readScopedInvocationArtifact(directory,output,captured?'issue.json':'stdout.log','Bound issue capture');
    const bytes=captured?retained:Buffer.from(JSON.stringify(parseIssue(retained.toString('utf8')),null,2));
    const value=parseBoundIssue(bytes,request.url);
    if (!retainDigest) {
      writeFileSync(file, bytes);
      return { ...source, status: 'read', file, title: value.title };
    }
    if(!captured)publishInvocationArtifact(file, bytes);
    const snapshot = lstatSync(file);
    if (!snapshot.isFile() || !readFileSync(file).equals(bytes)) throw new Error('Retained issue artifact changed');
    return { ...source, status: 'read', file, title: value.title, observedAt: snapshot.mtime.toISOString(),
      sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    const unread=messagesFor(request.url).unavailable;
    return {...source,error:[...Object.values(signInMessage),...Object.values(awayMessage)].some(message=>outcome.issueError===unread+' '+message)?outcome.issueError!:unread};
  }
}
