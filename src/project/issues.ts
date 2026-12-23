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
import { githubIssueUrl } from '../contracts/ticket-binding.ts';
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

export function temporalIssueSourceViews(sources: readonly IssueSource[] | undefined) {
  return sources?.map(source => {
    try {
      validateSourceArtifact(source);
      return source;
    } catch {
      const { url, message, invocation, observedAt } = source;
      return { url, message, invocation, observedAt, status: 'unavailable' as const,
        error: 'Retained issue artifact failed validation' };
    }
  });
}
const fields = 'url,number,title,body,comments,state,updatedAt';
export const githubIssueArgs = (url:string) => ['issue','view',url,'--json',fields];
export function githubIssueRequest(args:readonly string[]) {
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
const issueUnavailable = 'GitHub issue could not be read.';
const captureLimit = 'GitHub issue capture limit reached.';
const issueLimit = 'GitHub issue exceeds the capture size limit.';
const maxIssueBytes = 512 * 1024;
const activeReads = new Set<Promise<unknown>>();
let githubCli:string|undefined;

export function githubIssueBudget() {
  return {bytes:1024 * 1024, deadline:Date.now() + 60_000};
}

export function issueReviewSource<T extends RetainedIssue>(source:T):T|IssueReviewSource {
  if(source.status==='read')return source;
  const {url,status,error}=source;
  return {url,status,error:error===captureLimit||error===issueLimit?error:issueUnavailable};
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

function* githubCliCandidates() {
  const configured=process.env.GH_EXECUTABLE;
  if(configured!==undefined&&!/^gh(?:\.exe)?$/i.test(configured)){
    yield configured;
    return;
  }
  if(process.platform!=='win32'){
    yield* pathExecutables('gh',process.env.PATH);
    return;
  }
  yield* pathExecutables('gh.exe',process.env.PATH);
  yield* pathExecutables('gh.exe',persistedWindowsPath());
}

function installedGithubCli(cwd:string,projects:readonly string[],failed?:string) {
  const working=process.cwd(),outside=[cwd,...projects];
  if(dirname(working)!==working)outside.push(working);
  const settings={outside,excludeCheckouts:true,skip:failed};
  const cached=findHelperExecutable([githubCli],settings);
  if(cached)return {path:cached,fromCache:true};
  githubCli=findHelperExecutable(githubCliCandidates(),settings);
  if(githubCli)return {path:githubCli,fromCache:false};
}

function githubReadEnvironment(cwd:string):NodeJS.ProcessEnv {
  const allowed=['SystemRoot','WINDIR','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE','HOME','XDG_CONFIG_HOME',
    'GH_CONFIG_DIR','GH_TOKEN','GITHUB_TOKEN','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN','HTTPS_PROXY','NO_PROXY'];
  return {...Object.fromEntries(allowed.map(name=>[name,process.env[name]])),
    PATH:cwd,NoDefaultCurrentDirectoryInExePath:'1',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1'};
}

function parseBoundIssue(bytes:Buffer,url:string) {
  const issue=parseIssue(bytes.toString('utf8'));
  // GitHub answers for exactly this URL. After a repository rename the issue's own URL has the new name (#1047).
  if(!githubIssueUrl.test(issue.url)||[issue.url.split('/').at(-1),String(issue.number)].some(number=>number!==url.split('/').at(-1)))
    throw Error('Issue response does not match the bound ticket');
  return issue;
}

export function readGithubIssueSnapshot(url:string,invocation:string,directory:string,budget=githubIssueBudget(),charged=0):RetainedIssue {
  const source = {url, invocation, directory};
  const file = join(directory, 'issue.json');
  const unavailable = (error=issueUnavailable):RetainedIssue =>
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

/** Read an already bound GitHub issue. Retries reuse the snapshot retained for this review attempt. */
export async function captureGithubIssue(url:string,invocation:string,directory:string,project:string|readonly string[],
  budget=githubIssueBudget(),signal?:AbortSignal):Promise<RetainedIssue> {
  const source = {url, invocation, directory};
  const file = join(directory, 'issue.json');
  const unavailable = (error=issueUnavailable):RetainedIssue =>
    ({...source,status:'unavailable',observedAt:new Date().toISOString(),error});
  const maxBytes = () => Math.min(maxIssueBytes,budget.bytes);
  let charged=0;
  try {
    signal?.throwIfAborted();
    if (budget.bytes<=0||Date.now()>=budget.deadline) return unavailable(captureLimit);
    if (!existsSync(file)) {
      const address=new URL(url);
      if(address.protocol!=='https:'||address.username||address.password||address.search||address.hash||
        !/^\/[^/]+\/[^/]+\/issues\/[1-9]\d*$/.test(address.pathname))return unavailable();
      const projects=typeof project==='string'?[project]:project;
      // Run gh from a neutral system directory outside every project and tool install: System32 on Windows, /proc on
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
      const deadline=Math.min(Date.now()+10_000,budget.deadline),maxBuffer=maxBytes();
      if(Date.now()>=deadline||maxBuffer<=0)return unavailable(captureLimit);
      const executable=installedGithubCli(cwd,projects);
      if(!executable)return unavailable();
      const read=async (path:string)=>{
        const timeout=deadline-Date.now();
        if(timeout<=0)return {stdout:Buffer.alloc(0),failure:captureLimit};
        let started=false;
        try {
          const running=execute(path,githubIssueArgs(url),{cwd,env:githubReadEnvironment(cwd),windowsHide:true,
            encoding:'buffer',timeout,maxBuffer,signal});
          started=running.child.pid!==undefined;
          return await running;
        } catch (error) {
          const {code,stdout}=error as NodeJS.ErrnoException & {stdout?:Buffer};
          return {
            stdout:Buffer.isBuffer(stdout)?stdout:Buffer.alloc(0),
            failure:code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?(maxBuffer<maxIssueBytes?captureLimit:issueLimit):issueUnavailable,
            // Linux reports an executable that cannot be loaded as a started child exiting with 127.
            startFailed:(!started||process.platform!=='win32'&&(code as unknown)===127)&&!signal?.aborted,
          };
        }
      };
      const request=read(executable.path).then(result=>{
        if(!executable.fromCache||!('startFailed' in result)||!result.startFailed)return result;
        const replacement=installedGithubCli(cwd,projects,executable.path);
        return replacement?read(replacement.path):result;
      });
      activeReads.add(request);
      const result=await request.finally(()=>activeReads.delete(request));
      charged=Math.min(result.stdout.length,maxBuffer);
      budget.bytes-=charged;
      if ('failure' in result) return unavailable(result.failure);
      signal?.throwIfAborted();
      parseBoundIssue(result.stdout,url);
      mkdirSync(directory, {recursive: true});
      publishInvocationArtifact(file,result.stdout);
    }
    return readGithubIssueSnapshot(url,invocation,directory,budget,charged);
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
  return {url,invocation,directory,status:'unavailable',observedAt:new Date().toISOString(),error:issueUnavailable};
}

export function readDispatchedGithubIssue(url:string,invocation:string,directory:string,budget:ReturnType<typeof githubIssueBudget>):RetainedIssue {
  const digest = readDispatchDigest(directory);
  if (digest && /^[a-f0-9]{64}$/.test(digest)) {
    const source = readGithubIssueSnapshot(url,invocation,directory,budget);
    if (source.sha256 === digest) return source;
  }
  return unavailableDispatchIssue(url,invocation,directory);
}

export async function captureDispatchedGithubIssue(url:string,invocation:string,directory:string,projects:readonly string[],
  budget:ReturnType<typeof githubIssueBudget>):Promise<RetainedIssue> {
  if (readDispatchDigest(directory) !== undefined) return readDispatchedGithubIssue(url,invocation,directory,budget);
  const source = await captureGithubIssue(url,invocation,directory,projects,budget);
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
        if (url.username || url.password || !/^\/[^/]+\/[^/]+\/issues\/[1-9]\d*\/?$/.test(url.pathname)) continue;
        url.search = ''; url.hash = ''; url.pathname = url.pathname.replace(/\/$/, '');
        supplied.set(url.href, index);
      } catch { /* Non-URL prose remains available to the intake conversation. */ }
    }
  }
  for (const [url, message] of supplied) {
    if (!intake.sources?.some(source => source.url === url && source.message === message)) return { url, message };
  }
}

export function retainIssue(request: IssueRequest, invocation: string, directory: string, outcome: { state: string; exitCode?: number },
  { retainDigest = false } = {}): IssueSource {
  const source: IssueSource = { ...request, invocation, directory, status: 'unavailable', observedAt: new Date().toISOString() };
  try {
    if (outcome.state !== 'completed' || outcome.exitCode !== 0) throw new Error(`Issue read ${outcome.state}, exit ${outcome.exitCode}`);
    const stdout = join(directory, 'stdout.log');
    const file = join(directory, 'issue.json');
    const captured=existsSync(file);
    const output=captured?file:stdout;
    const stat=lstatSync(output);
    if(!stat.isFile()||stat.size>maxIssueBytes)throw Error(issueLimit);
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
  } catch { return {...source,error:issueUnavailable}; }
}
