import {remoteIdentity} from './publication-readback.ts';
import {azureCli,githubCli,type TrackerOptions,type TrackerResult} from './tracker.ts';
import type {PullRequestState} from '../contracts/pull-request.ts';

export interface HostedPullRequest {url:string;state:PullRequestState;/** When it was merged or closed. */ended?:string}
/** `missing`: the host answered that there is no such pull request, or that this account may not see it. */
export type PullRequestResult<T>=TrackerResult<T>|{ok:false;reason:string;missing:true};
/** One repository's pull requests, the same for both hosts (GLOBAL-015). Crucible only reads them. */
export interface PullRequestHost {
  address(number:string):string;
  read(number:string):Promise<PullRequestResult<HostedPullRequest>>;
  /** Those that come from this branch of the repository, newest first. */
  from(branch:string):Promise<PullRequestResult<HostedPullRequest[]>>;
}
type Repository=ReturnType<typeof remoteIdentity>;

/** A name that can stand in an address and in a command; anything else is no repository of this host. */
const plainName=(name:string)=>!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\]/u.test(name)&&name!=='.'&&name!=='..';
function identity(remote:string):Repository|undefined{
  try{
    const found=remoteIdentity(remote),names=found.provider==='github'?[found.owner,found.repository]:[found.organization,found.project,found.repository];
    return names.every(name=>plainName(name)&&(found.provider!=='github'||/^[\w.-]+$/.test(name)))?found:undefined;
  }catch{return;}
}
const time=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?{ended:value}:{};
const unread=<T>():PullRequestResult<T>=>({ok:false,reason:'The host\'s answer did not describe a pull request.'});
const absent=(result:{ok:false;reason:string}):{ok:false;reason:string;missing?:true}=>/HTTP 404|TF401180/.test(result.reason)?{...result,missing:true}:result;
/** A list with one unreadable entry is no answer: the missing one could be the one that is asked for. */
function all(values:unknown,each:(value:any)=>HostedPullRequest|undefined):PullRequestResult<HostedPullRequest[]>{
  const found=Array.isArray(values)?values.map(each):[undefined];
  return found.every(item=>item!==undefined)?{ok:true,value:found}:unread();
}

function github({owner,repository}:Extract<Repository,{provider:'github'}>,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions):PullRequestHost{
  const gh=githubCli(cwd,env,options),path=`repos/${owner}/${repository}/pulls`;
  const address=(number:string)=>`https://github.com/${owner}/${repository}/pull/${number}`;
  const one=(value:any):HostedPullRequest|undefined=>{
    if(!Number.isSafeInteger(value?.number)||value.state!=='open'&&value.state!=='closed')return;
    const state=value.state==='open'?value.draft===true?'draft':'open':value.merged_at?'merged':'closed';
    return {url:address(String(value.number)),state,...time(value.merged_at??value.closed_at)};
  };
  const get=async<T>(args:string[],read:(value:unknown)=>PullRequestResult<T>):Promise<PullRequestResult<T>>=>{
    const result=await gh(['api',...args,'--hostname','github.com','--method','GET']);
    if(!result.ok)return absent(result);
    try{return read(JSON.parse(result.value));}catch{return unread();}
  };
  return {address,
    read:number=>get([`${path}/${number}`],value=>{const found=one(value);return found?{ok:true,value:found}:unread();}),
    from:branch=>get([path,'-f','state=all','-f','per_page=100','-f',`head=${owner}:${branch}`],value=>all(value,one)),
  };
}

function azure({organization,project,repository}:Extract<Repository,{provider:'azure'}>,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions):PullRequestHost{
  const az=azureCli({type:'azure-devops',organization:'https://dev.azure.com/'+organization,project},cwd,env,options);
  const address=(number:string)=>`https://dev.azure.com/${[organization,project,'_git',repository].map(encodeURIComponent).join('/')}/pullrequest/${number}`;
  const states:Record<string,PullRequestState>={active:'open',completed:'merged',abandoned:'closed'};
  const one=(value:any):HostedPullRequest|undefined=>{
    const state=Object.hasOwn(states,value?.status)?states[value.status]:undefined;
    if(!Number.isSafeInteger(value?.pullRequestId)||!state)return;
    return {url:address(String(value.pullRequestId)),state:state==='open'&&value.isDraft===true?'draft':state,...time(value.closedDate)};
  };
  return {address,
    async read(number){
      const result=await az(['repos','pr','show','--id',number]);
      if(!result.ok)return absent(result);
      // Its numbers count through the whole organization, so the number alone also finds one of another repository.
      const its=result.value?.repository,same=(one:unknown,other:string)=>typeof one==='string'&&one.toLowerCase()===other.toLowerCase();
      if(its&&!(same(its.name,repository)&&same(its.project?.name,project)))return {ok:false,missing:true,reason:`Pull request ${number} belongs to another repository.`};
      const found=one(result.value);
      return found?{ok:true,value:found}:unread();
    },
    async from(branch){
      const result=await az(['repos','pr','list','--project',project,'--repository',repository,'--source-branch',branch,'--status','all','--top','100']);
      if(!result.ok)return absent(result);
      // Azure DevOps also lists those of a fork whose branch has the same name; GitHub's owner:branch leaves them out.
      return all(Array.isArray(result.value)?result.value.filter(value=>!value?.forkSource):result.value,one);
    },
  };
}

const hostOf=(repository:Repository,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions)=>
  repository.provider==='github'?github(repository,cwd,env,options):azure(repository,cwd,env,options);

/** The host of a Git remote, or undefined when that is neither GitHub nor Azure DevOps. */
export function pullRequestHost(remote:string,cwd:string,env:NodeJS.ProcessEnv=process.env,options:TrackerOptions={}):PullRequestHost|undefined{
  const repository=identity(remote);
  return repository&&hostOf(repository,cwd,env,options);
}

/** A pull request's address in the browser, with whatever follows its number, as its repository and number. */
export function pullRequestAt(address:string,cwd:string,env:NodeJS.ProcessEnv=process.env,options:TrackerOptions={}):{host:PullRequestHost;number:string;url:string}|undefined{
  const match=/^(https:\/\/[^?#]+?)\/(pull|pullrequest)\/0*([1-9]\d*)(?:[/?#].*)?$/i.exec(address.trim());
  if(!match)return;
  const repository=identity(match[1]!);
  if(!repository||(match[2]!.toLowerCase()==='pull')!==(repository.provider==='github'))return;
  const host=hostOf(repository,cwd,env,options);
  return {host,number:match[3]!,url:host.address(match[3]!)};
}
