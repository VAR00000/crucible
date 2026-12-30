import {execFile,execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,statSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {dirname,join,relative,resolve} from 'node:path';
import {recordedArchitecture} from '../checks/architecture.ts';
import {insidePath} from '../platform/path-identity.ts';
import {missingChecks,type Project} from './project.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {parseTrackerConfig,projectTracker,trackerLinkHint} from './tracker.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

export interface DraftableSetupFinding {
  kind:'architecture'|'decisions'|'checks'|'tracker';
  line:string;
  ready?:true;
}
export type ProjectSetupFinding=DraftableSetupFinding|{kind:'files';line:string;ready?:never};

const projectScaffolding=/^(?:readme|license|licence|copying|notice)(?:\.[^/]*)?$|^\.git(?:ignore|attributes)$|^(?:crucible|herdr-factory)\.json$|^\.factory\/|\.(?:md|rst|adoc)$/i;
const testFile=/(?:^|\/)(?:tests?|specs?|__tests__)\/|(?:^|\/)(?:tests?|spec)(?:\.[^/]+)?$|(?:^|\/)test_[^/]+\.[^/]+$|(?:[._-](?:tests?|spec)|Tests?)\.[^/]+$/;

type SetupConfiguration=Pick<Project,'repo'|'tracker'>&{checks:readonly unknown[];missingChecks?:boolean};
type SetupFiles={files:string[];error?:undefined}|{files?:undefined;error:string};

export function projectSetupConfiguration(file:string,value:{repo?:unknown;checks?:unknown;bootstrap?:unknown;tracker?:unknown}):SetupConfiguration{
  if(typeof value.repo!=='string')throw Error('Invalid project configuration');
  const checks=Array.isArray(value.checks)?value.checks:[];
  return {repo:resolve(dirname(file),value.repo),checks,missingChecks:!checks.length&&value.bootstrap!==true,
    tracker:value.tracker===undefined?undefined:parseTrackerConfig(value.tracker)};
}

export function localProjectGit(repo:string,...args:string[]):string|undefined{
  try{return execFileSync(installedGit(repo),['-C',repo,...args],{env:projectGitEnvironment(),encoding:'utf8',
    stdio:['ignore','pipe','ignore'],windowsHide:true,timeout:5000}).trim();}
  catch{return;}
}

export function uncommittedProjectFile(repo:string,file:string,target:string){
  if(!insidePath(repo,file))return;
  const root=localProjectGit(repo,'rev-parse','--show-toplevel');
  if(!root)return;
  const path=relative(root,file).replaceAll('\\','/');
  if(path.toLowerCase().startsWith('.git/'))return;
  const ref='refs/heads/'+target+':'+path;
  const worktree=localProjectGit(root,'hash-object','--path='+path,'--',path);
  if(!worktree||worktree===localProjectGit(root,'rev-parse','--verify',ref))return;
  return {path,committed:localProjectGit(root,'show',ref)};
}

export async function projectSetupFiles(repo:string,env?:NodeJS.ProcessEnv,gitRepository=true):Promise<SetupFiles>{
  try{
    if(!gitRepository){
      // Before Git is initialized, inspect the directory without writing repository metadata.
      const files:string[]=[];
      const directories=[''];
      for(const directory of directories){
        const entries=await readdir(join(repo,directory),{withFileTypes:true});
        for(const entry of entries){
          const path=directory?directory+'/'+entry.name:entry.name;
          if(!entry.isDirectory())files.push(path);
          else if(!['.git','node_modules','.venv','venv'].includes(entry.name))directories.push(path);
        }
      }
      return {files};
    }
    const executable=installedGit(repo),args=['-c','core.fsmonitor=false','ls-files','--cached','--others','--exclude-standard','-z'];
    const stdout=await new Promise<string>((done,fail)=>{
      execFile(executable,args,{
        cwd:repo,env:projectGitEnvironment(env),encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:8*1024*1024,
      },(error,stdout,stderr)=>error?fail(Object.assign(error,{stderr})):done(stdout));
    });
    return {files:stdout.split('\0').filter(Boolean)};
  }catch(error){
    const failure=error as NodeJS.ErrnoException&{killed?:boolean;stderr?:string};
    const reason=failure.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'Git exceeded the 8 MiB output limit':
      failure.killed?'Git timed out after 5 seconds':failure.stderr?.trim()||failure.message;
    return {error:reason};
  }
}

export function hasProjectCode(files:readonly string[]):boolean{
  return files.some(file=>!projectScaffolding.test(file));
}

function hasFile(path:string):boolean{
  try{return statSync(path).isFile();}catch{return false;}
}

function hasTestScript(repo:string,files:readonly string[]):boolean{
  for(const name of files.filter(file=>/(^|\/)(?:package\.json|GNUmakefile|[Mm]akefile)$/.test(file))){
    try{
      const text=readFileSync(join(repo,name),'utf8');
      if(!name.endsWith('package.json')){
        if(/^test\s*:/m.test(text))return true;
        continue;
      }
      const {scripts}=JSON.parse(text);
      if(Object.entries(scripts??{}).some(([key,value])=>/^test(?::|$)/.test(key)&&typeof value==='string'&&value.trim()))return true;
    }catch{/* An unreadable manifest supplies no evidence of a test script. */}
  }
  return false;
}

export function projectSetupFindings(project:SetupConfiguration,listing:SetupFiles,{includeReady=false}={}):ProjectSetupFinding[]{
  const missing:ProjectSetupFinding[]=project.missingChecks?[{kind:'checks',line:missingChecks}]:[];
  if(listing.error!==undefined)return [{kind:'files',line:'Could not list repository files: '+listing.error},...missing];
  const {files}=listing;
  const existing=hasProjectCode(files);
  if(!existing&&!includeReady)return missing;
  const {repo}=project, findings:ProjectSetupFinding[]=[];
  const architecture=recordedArchitecture(repo);
  if(architecture?.moduleError)findings.push({kind:'architecture',
    line:`The named invariants in docs/invariants/ could not be read, so the Verifier checks none of them: ${architecture.moduleError}`});
  if(architecture?.invariants?.length){
    const places=[...(architecture.invariants.some(item=>!item.id)?['ARCHITECTURE.md']:[]),...(architecture.invariants.some(item=>item.id)?['docs/invariants/']:[])];
    if(includeReady)findings.push({kind:'architecture',line:`Readable architecture invariants found in ${places.join(' and ')}.`,ready:true});
  }else if(architecture?.moduleError){/* Reported above. */}
  else if(existing||includeReady){
    const root='ARCHITECTURE.md';
    let hasRoot=false;
    try{lstatSync(join(repo,root));hasRoot=true;}catch(error){hasRoot=(error as NodeJS.ErrnoException).code!=='ENOENT';}
    const found=hasRoot?root:files.find(file=>/\/ARCHITECTURE\.md$/i.test(file)&&hasFile(join(repo,file)));
    const format='Write each rule under a heading such as ## LEDGER-001 in docs/invariants/<area>.md. Use links only in ARCHITECTURE.md.';
    findings.push({kind:'architecture',line:found
      ?`${JSON.stringify(found)} found but not readable as invariants. The Verifier checks none. ${format}`
      :`No architecture invariants recorded: the Verifier checks none. ${format}`});
  }
  if(!architecture?.decisions) findings.push({kind:'decisions',
    line:'No readable decision records in docs/adr. The Verifier has no recorded decisions to check.'});
  else if(includeReady)findings.push({kind:'decisions',line:'Readable decision records found in docs/adr.',ready:true});
  if(!project.checks.length&&(files.some(file=>testFile.test(file)&&!projectScaffolding.test(file)&&hasFile(join(repo,file)))||hasTestScript(repo,files)))
    findings.push({kind:'checks',line:'Tests exist, but no check commands are configured in crucible.json. The Runner has no configured checks to run.'});
  else if(missing.length)findings.push(...missing);
  else if(includeReady)findings.push({kind:'checks',line:project.checks.length?'Check commands are configured.':'No check commands are configured.',
    ...(project.checks.length?{ready:true as const}:{})});
  if(projectTracker(project).type==='none') findings.push({kind:'tracker',
    line:'No issue tracker is configured. Crucible keeps tickets local.'+(()=>{const hint=trackerLinkHint(project);return hint?' '+hint:'';})()});
  else if(includeReady)findings.push({kind:'tracker',line:'An issue tracker is configured.',ready:true});
  return findings;
}
