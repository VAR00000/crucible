import {remoteIdentity} from './publication-readback.ts';
import {azureAccount,azureCli,azureInvoke,azureRemark,githubAccount,githubCli,githubRemark,type TrackerOptions,type TrackerResult} from './tracker.ts';
import type {PullRequestState} from '../contracts/pull-request.ts';
import type {HostedRemark} from '../contracts/remarks.ts';

export interface HostedPullRequest {url:string;state:PullRequestState;/** When it was merged or closed. */ended?:string;/** Its last commit. */head?:string;/** The branch of this repository that it comes from; absent for one from a fork. */from?:string;/** The branch that it goes to. */into?:string}
/** `missing`: the host answered that there is no such pull request, or that this account may not see it. */
export type PullRequestResult<T>=TrackerResult<T>|{ok:false;reason:string;missing:true};
/** One repository's pull requests, the same for both hosts (GLOBAL-015). Crucible reads them and asks for reviews; it never opens, changes or merges one. */
export interface PullRequestHost {
  address(number:string):string;
  read(number:string):Promise<PullRequestResult<HostedPullRequest>>;
  /** Those that come from this branch of the repository, newest first. */
  from(branch:string):Promise<PullRequestResult<HostedPullRequest[]>>;
  /** What other people wrote or decided on it from this time on, oldest first. */
  remarks(number:string,since:string):Promise<TrackerResult<HostedRemark[]>>;
  /** Asks each of these people for a review. Its author, and anyone who is on it already, needs no request and counts as asked only when on it. */
  askForReview(number:string,names:readonly string[]):Promise<TrackerResult<ReviewRequest>>;
}
export interface ReviewRequest {asked:string[];refused:{name:string;reason:string}[]}
const sameText=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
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
const last=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{7,64}$/.test(value)?{head:value}:{};
const branches=(from:unknown,into:unknown)=>({...(typeof from==='string'&&from?{from}:{}),...(typeof into==='string'&&into?{into}:{})});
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
    return {url:address(String(value.number)),state,...time(value.merged_at??value.closed_at),...last(value.head?.sha),
      // A fork that was deleted since has no repository any more. Names say nothing: a renamed repository answers with its new one.
      ...branches(value.head?.repo?.id!==undefined&&value.head.repo.id===value.base?.repo?.id?value.head.ref:undefined,value.base?.ref)};
  };
  const get=async<T>(args:string[],read:(value:unknown)=>PullRequestResult<T>):Promise<PullRequestResult<T>>=>{
    const result=await gh(['api',...args,'--hostname','github.com','--method','GET']);
    if(!result.ok)return absent(result);
    try{return read(JSON.parse(result.value));}catch{return unread();}
  };
  return {address,
    read:number=>get([`${path}/${number}`],value=>{const found=one(value);return found?{ok:true,value:found}:unread();}),
    from:branch=>get([path,'-f','state=all','-f','per_page=100','-f',`head=${owner}:${branch}`],value=>all(value,one)),
    async askForReview(number,names){
      const read=await get([`${path}/${number}`],value=>({ok:true as const,value:value as any}));if(!read.ok)return read;
      const reviews=await get([`${path}/${number}/reviews`,'-f','per_page=100'],value=>({ok:true as const,value:value as any}));if(!reviews.ok)return reviews;
      const there=[...[read.value?.requested_reviewers].flat().map(item=>item?.login),...[reviews.value].flat().map(item=>item?.user?.login)],
        teams=[read.value?.requested_teams].flat().map(item=>item?.slug);
      const result:ReviewRequest={asked:[],refused:[]};
      // One at a time: GitHub refuses the whole request for one name it does not accept.
      for(const name of names){
        const team=name.includes('/')?name.slice(name.indexOf('/')+1):undefined;
        if(sameText(read.value?.user?.login,name))continue;
        if(team===undefined?there.some(item=>sameText(item,name)):teams.some(item=>sameText(item,team))){result.asked.push(name);continue;}
        const sent=await gh(['api',`${path}/${number}/requested_reviewers`,'--hostname','github.com','--method','POST','-f',team===undefined?'reviewers[]='+name:'team_reviewers[]='+team]);
        if(sent.ok)result.asked.push(name);
        else result.refused.push({name,reason:sent.reason});
      }
      return {ok:true,value:result};
    },
    async remarks(number,since){
      const me=await githubAccount(gh,env);if(!me.ok)return me;
      const list=async(path:string):Promise<TrackerResult<any[]>>=>{
        const found:any[]=[];
        for(let page=1;;page++){
          const read=await get([path,'-f','per_page=100','-f',`page=${page}`,...(path.endsWith('/reviews')?[]:['-f','since='+since])],value=>Array.isArray(value)?{ok:true,value}:{ok:false,reason:'GitHub returned an invalid comment list.'});
          if(!read.ok)return read;
          found.push(...read.value);
          if(read.value.length<100)return {ok:true,value:found};
        }
      };
      const conversation=await list(`repos/${owner}/${repository}/issues/${number}/comments`);if(!conversation.ok)return conversation;
      const reviews=await list(`${path}/${number}/reviews`);if(!reviews.ok)return reviews;
      const fresh=reviews.value.filter(review=>Date.parse(review?.submitted_at)>=Date.parse(since)),lines:HostedRemark[]=[];
      // A comment on a line counts from when its review was sent: until then only its author sees it, however long ago it was written.
      for(const review of fresh){
        const read=await list(`${path}/${number}/reviews/${review.id}/comments`);if(!read.ok)return read;
        lines.push(...read.value.flatMap(item=>githubRemark('line',item,review.submitted_at,me.value)));
      }
      const votes:Record<string,HostedRemark['vote']>={APPROVED:'approved',CHANGES_REQUESTED:'changes-requested'};
      return {ok:true,value:[...conversation.value.flatMap(item=>githubRemark('comment',item,item?.created_at,me.value)),
        ...fresh.flatMap(item=>githubRemark('review',item,item.submitted_at,me.value,votes[item.state])),
        ...lines]
        .filter(({at})=>Date.parse(at)>=Date.parse(since)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
    },
  };
}

function azure({organization,project,repository}:Extract<Repository,{provider:'azure'}>,cwd:string,env:NodeJS.ProcessEnv,options:TrackerOptions):PullRequestHost{
  const az=azureCli({type:'azure-devops',organization:'https://dev.azure.com/'+organization,project},cwd,env,options),invoke=azureInvoke(az);
  const address=(number:string)=>`https://dev.azure.com/${[organization,project,'_git',repository].map(encodeURIComponent).join('/')}/pullrequest/${number}`;
  const states:Record<string,PullRequestState>={active:'open',completed:'merged',abandoned:'closed'};
  const branch=(name:unknown)=>typeof name==='string'?name.replace(/^refs\/heads\//,''):undefined;
  const one=(value:any):HostedPullRequest|undefined=>{
    const state=Object.hasOwn(states,value?.status)?states[value.status]:undefined;
    if(!Number.isSafeInteger(value?.pullRequestId)||!state)return;
    return {url:address(String(value.pullRequestId)),state:state==='open'&&value.isDraft===true?'draft':state,...time(value.closedDate),...last(value.lastMergeSourceCommit?.commitId),
      ...branches(value.forkSource?undefined:branch(value.sourceRefName),branch(value.targetRefName))};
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
    async askForReview(number,names){
      const read=await az(['repos','pr','show','--id',number]);if(!read.ok)return read;
      const called=(who:any,name:string)=>sameText(who?.uniqueName,name)||sameText(who?.displayName,name);
      const result:ReviewRequest={asked:[],refused:[]};
      for(const name of names){
        if(called(read.value?.createdBy,name))continue;
        // Adding somebody again would take back the vote they gave.
        if([read.value?.reviewers].flat().some(who=>called(who,name))){result.asked.push(name);continue;}
        const sent=await az(['repos','pr','reviewer','add','--id',number,'--reviewers',name]);
        if(sent.ok)result.asked.push(name);
        else result.refused.push({name,reason:sent.reason});
      }
      return {ok:true,value:result};
    },
    async remarks(number,since){
      const me=await azureAccount(az,organization,project,env);if(!me.ok)return me;
      const listed=await invoke('pullRequestThreads','GET',['project='+project,'repositoryId='+repository,'pullRequestId='+number],{area:'git'});
      if(!listed.ok)return listed;
      if(!Array.isArray(listed.value?.value))return {ok:false,reason:'Azure DevOps returned an invalid comment list.'};
      const votes:Record<string,HostedRemark['vote']>={10:'approved',5:'approved','-5':'changes-requested','-10':'changes-requested'};
      const found=listed.value.value.filter((thread:any)=>thread?.isDeleted!==true).flatMap((thread:any)=>{
        const property=(name:string)=>thread.properties?.[name]?.$value;
        // A vote is a thread of its own that Azure DevOps writes in the voter's name.
        const vote=property('CodeReviewThreadType')==='VoteUpdate'?votes[String(property('CodeReviewVoteResult'))]:undefined;
        return (Array.isArray(thread.comments)?thread.comments:[]).flatMap((comment:any)=>comment?.isDeleted===true||comment?.commentType==='system'&&!vote?[]:
          azureRemark(`${thread.id}-`,{...comment,content:vote?'':comment.content},comment.author,comment.publishedDate,me.value,vote));
      });
      return {ok:true,value:found.filter(({at}:HostedRemark)=>Date.parse(at)>=Date.parse(since)).sort((a:HostedRemark,b:HostedRemark)=>Date.parse(a.at)-Date.parse(b.at))};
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
