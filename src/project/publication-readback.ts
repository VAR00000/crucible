import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {GitDelivery} from './git.ts';
import type {Project} from './project.ts';

export interface PublicationReadbackInput{id:number;source:string;base:string;sourceRef:string;baseRef:string}
type JSONReader=(url:string)=>Promise<any>;
class Unavailable extends Error{}
const branch=(value:string)=>value.startsWith('refs/heads/')?value.slice(11):value;
const enc=encodeURIComponent;
/** Provider identity of a Git remote; tracker inference reuses it. */
export function remoteIdentity(remote:string){
 const gh=/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remote);
 const az=/^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(remote)??/^[^@\s]+@vs-ssh\.visualstudio\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(remote);
 if(gh)return {provider:'github' as const,owner:gh[1]!,repository:gh[2]!};
 if(az)return {provider:'azure' as const,organization:az[1]!,project:az[2]!,repository:az[3]!};
 let url:URL;try{url=new URL(remote);}catch{throw new Unavailable('Publication remote/provider is unsupported');}
 const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
 if(url.protocol==='https:'&&url.hostname==='github.com'&&parts.length===2)return {provider:'github' as const,owner:parts[0]!,repository:parts[1]!.replace(/\.git$/,'')};
 if(url.protocol==='https:'&&url.hostname==='dev.azure.com'&&parts.length===4&&parts[2]==='_git')return {provider:'azure' as const,organization:parts[0]!,project:parts[1]!,repository:parts[3]!};
 if(url.protocol==='https:'&&/^[^.]+\.visualstudio\.com$/.test(url.hostname)&&parts.length===3&&parts[1]==='_git')return {provider:'azure' as const,organization:url.hostname.split('.')[0]!,project:parts[0]!,repository:parts[2]!};
 throw new Unavailable('Publication remote/provider is unsupported');
}
async function nativeJSON(url:string){
 if(url.startsWith('https://api.github.com/repos/')){
  let stdout:string;try{({stdout}=await promisify(execFile)('gh',['api','--hostname','github.com','--method','GET',url.slice('https://api.github.com/'.length)],{windowsHide:true,timeout:30000,maxBuffer:2*1024*1024,env:{...process.env,GH_PROMPT_DISABLED:'1'}}));}
  catch{throw new Unavailable('GitHub GET readback unavailable through the existing gh authentication');}
  try{return JSON.parse(stdout);}catch{throw new Unavailable('GitHub GET returned invalid JSON');}
 }
 if(!url.startsWith('https://dev.azure.com/'))throw new Unavailable('Unsupported provider readback host');
 const raw=process.env.AZURE_DEVOPS_EXT_PAT??process.env.AZURE_DEVOPS_PAT,encoded=process.env.PERSONAL_ACCESS_TOKEN;
 const credential=raw?Buffer.from(':'+raw).toString('base64'):encoded;
 if(!credential)throw new Unavailable('Azure GET readback needs an existing Azure DevOps PAT environment');
 const response=await fetch(url,{method:'GET',headers:{Authorization:'Basic '+credential,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw new Unavailable(`Azure GET readback failed (HTTP ${response.status})`);
 const body=await response.text();if(body.length>2*1024*1024)throw new Unavailable('Azure GET readback exceeds the metadata limit');
 try{return JSON.parse(body);}catch{throw new Unavailable('Azure GET returned invalid JSON');}
}

/** Read-only provider truth for an exact requested PR/ref pair; never creates, repairs or merges a PR. */
export async function publicationReadback(git:GitDelivery,project:Project,input:unknown,readJSON:JSONReader=nativeJSON){
 const args=input as PublicationReadbackInput;
 if(!args||!Number.isSafeInteger(args.id)||args.id<=0||![args.source,args.base].every(value=>typeof value==='string'&&/^[a-f0-9]{40,64}$/.test(value))
  ||![args.sourceRef,args.baseRef].every(value=>typeof value==='string'&&!!branch(value)&&!branch(value).startsWith('-')))throw Error('PR readback needs ID, exact source/base commit IDs and source/base refs');
 const expected={id:args.id,source:args.source,base:args.base,sourceRef:branch(args.sourceRef),baseRef:branch(args.baseRef)};
 const observedAt=new Date().toISOString();
 try{
  let remote:string;try{remote=await git.command(project.repo,'remote','get-url','--',project.upstream?.remote??'origin');}catch{throw new Unavailable('Configured publication remote is unavailable');}
  const identity=remoteIdentity(remote);
  let raw:any,source:string|undefined,base:string|undefined,currentSource:string|undefined,currentBase:string|undefined,sourceRef:string|undefined,baseRef:string|undefined,prState:string|undefined,mergeState:string|undefined,url:string;
  let repositoryMatches=false;
  if(identity.provider==='github'){
   const repository=identity.owner+'/'+identity.repository,api='https://api.github.com/repos/'+repository;
   raw=await readJSON(`${api}/pulls/${args.id}`);
   // After a rename the PR names the repository's current name; GitHub gives the same one for the remote's old name.
   const holds=(name:unknown)=>typeof name==='string'&&name.toLowerCase()===raw.base?.repo?.full_name?.toLowerCase();
   repositoryMatches=raw.number===args.id&&(holds(repository)||holds((await readJSON(api).catch(()=>undefined))?.full_name));
   source=raw.head?.sha;base=raw.base?.sha;sourceRef=raw.head?.ref;baseRef=raw.base?.ref;prState=raw.state;mergeState=raw.mergeable_state;
   const sourceRepo=raw.head?.repo?.full_name;
   if(typeof sourceRepo!=='string'||!/^[\w.-]+\/[\w.-]+$/.test(sourceRepo))throw new Unavailable('GitHub PR source repository is unavailable');
   const refs=await Promise.all([readJSON(`https://api.github.com/repos/${sourceRepo}/git/ref/heads/${enc(expected.sourceRef)}`),readJSON(`${api}/git/ref/heads/${enc(expected.baseRef)}`)]);
   currentSource=refs[0]?.ref==='refs/heads/'+expected.sourceRef?refs[0]?.object?.sha:undefined;currentBase=refs[1]?.ref==='refs/heads/'+expected.baseRef?refs[1]?.object?.sha:undefined;url=`https://github.com/${repository}/pull/${args.id}`;
  }else{
   const api=`https://dev.azure.com/${enc(identity.organization)}/${enc(identity.project)}/_apis/git/repositories/${enc(identity.repository)}`;
   raw=await readJSON(`${api}/pullrequests/${args.id}?api-version=7.1`);
   if(raw.forkSource)throw new Unavailable('Azure fork PR source requires its actual source-repository readback; mergeability remains unverified');
   const same=(value:unknown,expected:string)=>typeof value==='string'&&value.toLowerCase()===expected.toLowerCase();
   repositoryMatches=raw.pullRequestId===args.id&&(same(raw.repository?.name,identity.repository)||same(raw.repository?.id,identity.repository))
    &&(same(raw.repository?.project?.name,identity.project)||same(raw.repository?.project?.id,identity.project));
   source=raw.lastMergeSourceCommit?.commitId;base=raw.lastMergeTargetCommit?.commitId;sourceRef=typeof raw.sourceRefName==='string'?branch(raw.sourceRefName):undefined;baseRef=typeof raw.targetRefName==='string'?branch(raw.targetRefName):undefined;prState=raw.status;mergeState=raw.mergeStatus;
   const refs=await Promise.all([expected.sourceRef,expected.baseRef].map(ref=>readJSON(`${api}/refs?filter=${enc('heads/'+ref)}&api-version=7.1`)));
   const actual=(response:any,ref:string)=>Array.isArray(response?.value)?response.value.find((item:any)=>item?.name==='refs/heads/'+ref)?.objectId:undefined;
   currentSource=actual(refs[0],expected.sourceRef);currentBase=actual(refs[1],expected.baseRef);url=`https://dev.azure.com/${enc(identity.organization)}/${enc(identity.project)}/_git/${enc(identity.repository)}/pullrequest/${args.id}`;
  }
  const observation={provider:identity.provider,url,observedAt,expected,source,base,currentSource,currentBase,sourceRef,baseRef,prState,mergeState};
  if(!repositoryMatches||sourceRef!==expected.sourceRef||baseRef!==expected.baseRef)return {...observation,status:'stale',reason:'Provider PR identity or source/base refs differ from the requested publication'};
  if(source!==expected.source||base!==expected.base||currentSource!==expected.source||currentBase!==expected.base)return {...observation,status:'stale',reason:'Provider merge calculation or current remote refs differ from the exact requested commits'};
  if(prState!==(identity.provider==='github'?'open':'active'))return {...observation,status:'inactive',reason:'PR is closed, merged, abandoned or not active'};
  if(identity.provider==='github'?raw.mergeable===false||mergeState==='dirty':mergeState==='conflicts')return {...observation,status:'conflicts',reason:'Provider reports merge conflicts; route authorized repair to its coding owner and preserve pauses'};
  if(raw.isDraft===true||raw.draft===true)return {...observation,status:'blocked',reason:'PR remains draft'};
  if(identity.provider==='github'?raw.mergeable===true&&mergeState==='clean':mergeState==='succeeded')return {...observation,status:'clean',reason:'Provider confirms this exact source/base is mergeable; required checks and reviews remain separate'};
  if(['blocked','behind','unstable','rejectedByPolicy','failure'].includes(mergeState??''))return {...observation,status:'blocked',reason:'Provider reports policy, check or merge prerequisites'};
  return {...observation,status:'pending',reason:'Provider mergeability calculation is pending or unknown'};
 }catch(error){return {observedAt,expected,status:'pending',reason:error instanceof Unavailable?error.message:'Provider GET readback failed; mergeability remains unverified'};}
}
