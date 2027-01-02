import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {devNull} from 'node:os';
import {dirname,isAbsolute,join,posix} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {ciExportAuthor,type CiExport,type CiRequest,type CiScanRefusal} from './ci-check.ts';
import {distributionRoot} from '../platform/installation-profile.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

const execute=promisify(execFile);
const scanModule=()=>import(pathToFileURL(join(distributionRoot,'scripts','public-scan.mjs')).href) as
  Promise<typeof import('../../scripts/public-scan.mjs')>;
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

export function ciGit(repo:string,signal:AbortSignal){
  const executable=installedGit(repo);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GCM_TRACE/i.test(key)));
  return async (cwd:string,args:string[],options:{input?:string;env?:NodeJS.ProcessEnv;maxBuffer?:number;timeout?:number}={})=>{
    signal.throwIfAborted();
    const operation=execute(executable,['--no-replace-objects','-c','core.longpaths=true','-c','core.hooksPath='+devNull,
      '-c','http.followRedirects=false',...args],{cwd,signal,windowsHide:true,encoding:'buffer',
      maxBuffer:options.maxBuffer??256*1024,timeout:options.timeout??15_000,
      env:projectGitEnvironment(env,{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_OPTIONAL_LOCKS:'0',
        GIT_NO_LAZY_FETCH:'1',LC_ALL:'C',...options.env})});
    operation.child.stdin?.on('error',()=>{});
    operation.child.stdin?.end(options.input);
    const {stdout}=await operation;
    signal.throwIfAborted();
    return stdout;
  };
}
type Git = ReturnType<typeof ciGit>;

async function outsideRepository(git:Git,directory:string){
  try { await git(directory,['rev-parse','--git-dir']); }
  catch(error) {
    if (/^fatal: not a git repository\b/.test(String((error as {stderr?:Buffer}).stderr))) return;
    throw error;
  }
  throw Error('Public CI files must be outside Git repositories');
}

export async function inCiExportScratch<T>(request:Pick<CiRequest,'state'>,git:Git,signal:AbortSignal,
  operation:(scratch:string)=>Promise<T>):Promise<T>{
  if (!request.state || !isAbsolute(request.state)) throw Error('Public CI requires an absolute install state path');
  signal.throwIfAborted();
  const state=await realpath(dirname(request.state));
  await outsideRepository(git,state);
  signal.throwIfAborted();
  const scratch=await mkdtemp(join(state,'ci-export-'));
  try {
    await git(scratch,['init','--bare','--template=','--object-format=sha1']);
    return await operation(scratch);
  } finally { await rm(scratch,{recursive:true,force:true,maxRetries:3}); }
}

interface TreeEntry {path:string;mode:string;id:string;size:number}

function treeEntries(tree:Buffer):TreeEntry[]{
  return utf8.decode(tree).split('\0').filter(Boolean).map(entry=>{
    const tab=entry.indexOf('\t'),path=entry.slice(tab+1);
    const [mode,,id,size]=entry.slice(0,tab).trim().split(/\s+/);
    if (!mode || !id || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id) ||
      /[\r\n\\]/.test(path) || path.split('/').some(part=>!part || /^\.{1,2}$|^\.git$/i.test(part)))
      throw Error('Unsupported public CI tree entry');
    return {path,mode,id,size:Number(size)};
  });
}

async function readBlobs(git:Git,cwd:string,entries:TreeEntry[]){
  const reply=await git(cwd,['cat-file','--batch'],{
    input:entries.map(entry=>entry.id+'\n').join(''),
    maxBuffer:entries.reduce((bytes,entry)=>bytes+entry.size+128,0),
  });
  let start=0;
  return entries.map(({id,size,mode})=>{
    const header=Buffer.from(id+' blob '+size+'\n'),end=start+header.length+size;
    if (!reply.subarray(start,start+header.length).equals(header) || reply[end]!==10)
      throw Error('Could not read the committed public CI blob');
    const bytes=reply.subarray(start+header.length,end);
    start=end+1;
    return {bytes,link:mode==='120000'};
  });
}

/** An export that the project's own pipeline files make impossible; the owner sees the message. */
export class CiExportSetupError extends Error {}

/** The files that Azure pipelines take in as templates, which may have any path. A name that is only known during the run is refused. */
async function templateFiles(roots:TreeEntry[],files:TreeEntry[],read:(entries:TreeEntry[])=>Promise<{bytes:Buffer}[]>){
  const found=new Set<string>(),seen=new Set(roots.map(({path})=>path)),queue=roots.filter(({path,mode})=>/\.ya?ml$/i.test(path)&&mode!=='120000');
  for(const entry of queue){
    const text=(await read([entry]))[0]!.bytes.toString('utf8');
    for(const match of text.matchAll(/^[ \t]*(?:-[ \t]+)*(?:\{[ \t]*)?["']?template["']?[ \t]*:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#,}][^\r\n#,}]*))/gmi)){
      const name=(match[1]??match[2]??match[3]!).trim().replaceAll('\\','/');
      if(name.includes('${{')||name.includes('$('))
        throw new CiExportSetupError(`The public CI export cannot tell which template ${entry.path} takes in. Name the file there without a variable or parameter.`);
      const [file,repository]=name.split('@') as [string,string|undefined];
      if(repository&&repository!=='self')continue;
      const path=posix.normalize(file.startsWith('/')?file.slice(1):posix.join(posix.dirname(entry.path),file));
      if(seen.has(path))continue;
      seen.add(path);found.add(path);
      const next=files.find(item=>item.path===path);
      if(next&&next.mode!=='120000')queue.push(next);
    }
  }
  return found;
}

export async function scanCiExport(request:CiRequest,publication:CiExport,ref:string,scratch:string,git:Git,signal:AbortSignal,denylistPath?:string):
  Promise<{entries:TreeEntry[];objects:Map<string,string>;message:string;pipelineChangesDropped?:string}|CiScanRefusal>{
  const {createPublicScan,isPublishedPath,loadPublicDenylist,parsePublishExclusions,publishExcludeFile,publicDenylistPath,
    publicScanAllowlistFile,reportHits}=await scanModule();
  signal.throwIfAborted();
  const path=await realpath(denylistPath??publicDenylistPath());
  await outsideRepository(git,dirname(path));
  const denylist=loadPublicDenylist({required:true,path});
  const trusted=treeEntries(await git(request.cwd,['ls-tree','-l','-z','--full-tree',request.base+'^{commit}',
    '--',publishExcludeFile,publicScanAllowlistFile]));
  const baseManifest=trusted.find(entry=>entry.path===publishExcludeFile);
  if (!baseManifest) throw Error('Missing trusted public CI exclusion manifest');
  const tracked=treeEntries(await git(request.cwd,['ls-tree','-r','-l','-z','--full-tree',request.candidate+'^{commit}'],
    {maxBuffer:16*1024*1024}));
  const {provider,workflow}=request.check,azure=provider==='azure-pipelines';
  // The public service runs these files with its own rights, so they always come from the reviewed base.
  const own=(path:string)=>/^\.github(?:\/|$)/i.test(path)||
    azure&&(/^\.azuredevops(?:\/|$)|^azure-pipelines[^/]*\.ya?ml$/i.test(path)||path.toLowerCase()===workflow.toLowerCase());
  const baseFiles=treeEntries(await git(request.cwd,['ls-tree','-r','-l','-z','--full-tree',request.base+'^{commit}',
    ...(azure?[]:['--','.github'])],{maxBuffer:16*1024*1024}));
  const templates=azure?await templateFiles(baseFiles.filter(({path})=>own(path)),baseFiles,entries=>readBlobs(git,request.cwd,entries)):new Set<string>();
  const pipelinePath=(path:string)=>own(path)||templates.has(path);
  const trustedPipeline=baseFiles.filter(({path})=>pipelinePath(path));
  const pipelineChangesDropped=JSON.stringify(tracked.filter(({path})=>pipelinePath(path)))!==JSON.stringify(trustedPipeline)?
    `Candidate ${azure?'pipeline file':'.github/'} changes were dropped.`:undefined;
  const manifest=tracked.find(entry=>entry.path===publishExcludeFile);
  const readPolicyFile=async (entry:TreeEntry)=>{
    if (!['100644','100755'].includes(entry.mode) || !Number.isSafeInteger(entry.size) || entry.size<0)
      throw Error('Invalid public CI policy file');
    return (await readBlobs(git,request.cwd,[entry]))[0]!;
  };
  const exclusions=parsePublishExclusions(utf8.decode((await readPolicyFile(baseManifest)).bytes));
  if (manifest) exclusions.push(...parsePublishExclusions(utf8.decode((await readPolicyFile(manifest)).bytes)));
  const effectiveExclusions=[...new Set(exclusions)];
  const entries=[...tracked.filter(({path})=>!pipelinePath(path)),...trustedPipeline]
    .filter(({path})=>isPublishedPath(path,effectiveExclusions));
  if (entries.some(({mode,size})=>!['100644','100755','120000'].includes(mode) || !Number.isSafeInteger(size) || size<0))
    throw Error('Unsupported public CI file');
  const allowlist=trusted.find(entry=>entry.path===publicScanAllowlistFile);
  const blobs=new Map<string,{bytes:Buffer;link:boolean}>();
  const scan=createPublicScan(scratch,effectiveExclusions,name=>blobs.get(name),denylist,
    {strictPrivate:true,allowlist:allowlist?await readPolicyFile(allowlist):null});
  const message=request.title??'CI candidate '+request.candidate.slice(0,12);
  const hits=[...scan.scanText('git-author',publication.author),...scan.scanText('git-message',message),
    ...scan.scanText('git-branch',ref),...scan.scanText('git-repository',decodeURIComponent(publication.repository)),
    ...scan.scanText('git-base',publication.base)];
  const objects=new Map<string,string>();
  signal.throwIfAborted();
  await mkdir(join(scratch,'blobs'));
  for(let offset=0;offset<entries.length;){
    signal.throwIfAborted();
    // Limit buffered batches while allowing a large file on its own.
    const group=[entries[offset++]!];
    let bytes=group[0]!.size;
    while (offset<entries.length && group.length<64 && bytes+entries[offset]!.size<=32*1024*1024) {
      const entry=entries[offset++]!;
      group.push(entry);
      bytes+=entry.size;
    }
    const contents=await readBlobs(git,request.cwd,group);
    group.forEach(({path},index)=>blobs.set(path,contents[index]!));
    hits.push(...scan.scanFiles(group.map(entry=>entry.path)));
    if (!hits.length) {
      for (const {id,path} of group) {
        if (objects.has(id)) continue;
        const content=blobs.get(path)!.bytes;
        const publicId=createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex');
        await writeFile(join(scratch,'blobs',id),content,{flag:'wx',signal});
        objects.set(id,publicId);
      }
    }
    blobs.clear();
  }
  signal.throwIfAborted();
  if (!hits.length) return {entries,objects,message,pipelineChangesDropped};
  reportHits(hits);
  return {status:'failed',conclusion:'scan_refused',reason:'public scan refused the candidate ('+hits.length+' hits)'+(pipelineChangesDropped?' '+pipelineChangesDropped:'')};
}

export async function buildCiExport(publication:CiExport,exported:Exclude<Awaited<ReturnType<typeof scanCiExport>>,CiScanRefusal>,
  scratch:string,url:string,git:Git):Promise<string>{
  const {entries,objects,message}=exported;
  const command=async (args:string[],options?:Parameters<Git>[2])=>(await git(scratch,args,options)).toString('utf8').trim();
  const base='refs/heads/'+publication.base;
  await command(['fetch','--no-tags','--no-recurse-submodules','--depth=1','--',url,base],{timeout:30_000});
  const parent=await command(['rev-parse','--verify','FETCH_HEAD^{commit}']);
  if (objects.size) {
    const hashes=await command(['hash-object','-w','--no-filters','--stdin-paths'],{
      input:[...objects.keys()].map(id=>'blobs/'+id+'\n').join(''),maxBuffer:objects.size*42,
    });
    const expected=[...objects.values()].join('\n');
    if (hashes.replaceAll('\r\n','\n')!==expected) throw Error('Public CI blobs changed after scanning');
  }
  await command(['update-index','-z','--index-info'],{
    input:entries.map(({path,mode,id})=>mode+' '+objects.get(id)+'\t'+path+'\0').join(''),
  });
  const tree=await command(['write-tree']);
  const {name,email}=ciExportAuthor(publication.author)!;
  return command(['-c','i18n.commitEncoding=UTF-8','-c','commit.gpgSign=false','commit-tree',tree,'-p',parent,'-m',message],{
    env:{GIT_AUTHOR_NAME:name,GIT_AUTHOR_EMAIL:email,GIT_COMMITTER_NAME:name,GIT_COMMITTER_EMAIL:email},
  });
}
