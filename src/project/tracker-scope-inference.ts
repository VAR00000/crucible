import {execFileSync} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {remoteIdentity} from './publication-readback.ts';
import {azureCli,azureInvoke,type TrackerConfig,type TrackerResult} from './tracker.ts';
import type {TrackerScope} from './tracker-scope.ts';

export {trackerScopeFromSpec} from './tracker-scope.ts';

type AzureConfig=Extract<TrackerConfig,{type:'azure-devops'}>;
const PULL_REQUESTS=10,COMMITS=200,ITEMS=20,DEPTH=8,COMMITS_CALL_MS=15_000;

function git(repo:string,env:NodeJS.ProcessEnv,...args:string[]):string|undefined{
  try{return execFileSync('git',['-C',repo,...args],{env:projectGitEnvironment(env),encoding:'utf8',windowsHide:true,
    stdio:['ignore','pipe','ignore'],timeout:10_000,maxBuffer:8*1024*1024});}
  catch{return;}
}

/** The whole inference stops after this long: init and setup must not hang on a slow organization. */
export const INFERENCE_BUDGET_MS=45_000;
const LOOKUP_FIELDS='System.Parent,System.AreaPath,System.TeamProject';

/**
 * Infers the queue scope of an Azure DevOps tracker from the work items linked to this repository (#79): the items linked to its
 * recent pull requests, the work items linked to its recent commits (their Development links, through one GET commits call from the remote-tracking tip) and the `#123`/`AB#123`
 * mentions in their messages. Their nearest common
 * parent work item wins (a linked item that is the parent of the others counts); otherwise their common area path below the project
 * root. Work items are read in batches, one call per level of parents, within an overall time budget. Best effort: any failure leaves
 * the scope unset.
 */
export async function inferAzureScope(config:AzureConfig,repo:string,env:NodeJS.ProcessEnv=process.env,
  {budgetMs=INFERENCE_BUDGET_MS,commitsMs=COMMITS_CALL_MS,progress}:{budgetMs?:number;commitsMs?:number;progress?:(line:string)=>void}={}):Promise<TrackerResult<TrackerScope>>{
  const deadline=Date.now()+budgetMs;
  const outOfTime={ok:false as const,reason:`Inferring the scope ran out of time after ${Math.round(budgetMs/1000)} s.`};
  // Each call gets the time left, so the budget holds however many calls there are.
  const call=async(args:string[]):Promise<TrackerResult<any>|undefined>=>{
    const left=deadline-Date.now();
    if(left<=0)return;
    const result=await azureCli(config,repo,env,{timeoutMs:left})(args);
    return !result.ok&&/timed out/.test(result.reason)&&Date.now()>=deadline?undefined:result;
  };
  let repository:string|undefined,repositoryProject:string|undefined;
  try{
    const identity=remoteIdentity(git(repo,env,'remote','get-url','origin')?.trim()??'');
    if(identity.provider==='azure'){repository=identity.repository;repositoryProject=identity.project;}
  }catch{/* A repository outside Azure Repos has no pull request links. */}
  const linked=new Set<string>();
  if(repository){
    progress?.(`Reading the work items linked to the last ${PULL_REQUESTS} pull requests of ${repository}…`);
    const pulls=await call(['repos','pr','list','--repository',repository,'--project',config.project,'--status','all','--top',String(PULL_REQUESTS)]);
    if(!pulls)return outOfTime;
    if(!pulls.ok)return pulls;
    for(const pull of Array.isArray(pulls.value)?pulls.value.slice(0,PULL_REQUESTS):[]){
      if(!Number.isSafeInteger(pull?.pullRequestId))continue;
      const items=await call(['repos','pr','work-item','list','--id',String(pull.pullRequestId)]);
      if(!items)return outOfTime;
      if(items.ok&&Array.isArray(items.value))for(const item of items.value)if(/^\d+$/.test(String(item?.id)))linked.add(String(item.id));
    }
  }
  const log=git(repo,env,'log','-n',String(COMMITS),'--format=%B')??'';
  // Development links: the work items whose ArtifactLink points at one of these commits (vstfs:///Git/Commit/<project>%2F<repo>%2F<sha>).
  // GET commits with includeWorkItems walks the history back from the remote-tracking tip of the target branch (never unpushed local
  // commits, which Azure Repos does not know) and returns the links for the whole range, which WIQL cannot query. commitsBatch cannot
  // be used: its `ids` may not be combined with other parameters. Best effort and capped at COMMITS_CALL_MS: a refusal or timeout leaves
  // the pull request and message evidence.
  // The tip is origin/HEAD, else origin/main, else origin/master; a configured upstream is accepted last and only under refs/remotes/origin/.
  const resolve=(ref:string)=>git(repo,env,'rev-parse','--verify','-q',ref+'^{commit}')?.trim();
  const upstream=git(repo,env,'rev-parse','--symbolic-full-name','@{upstream}')?.trim();
  const tip=repository?['refs/remotes/origin/HEAD','refs/remotes/origin/main','refs/remotes/origin/master',
    ...(upstream?.startsWith('refs/remotes/origin/')?[upstream]:[])]
    .map(resolve).find(sha=>sha&&/^[0-9a-f]{40,64}$/.test(sha)):undefined;
  const left=deadline-Date.now();
  if(repository&&tip&&left>0){
    progress?.(`Reading the work items linked to the up to ${COMMITS} commits…`);
    const commits=await azureInvoke(azureCli(config,repo,env,{timeoutMs:Math.min(left,commitsMs)}))('commits','GET',
      ['project='+(repositoryProject??config.project),'repositoryId='+repository],{area:'git',query:['searchCriteria.itemVersion.versionType=commit',
        'searchCriteria.itemVersion.version='+tip,'searchCriteria.$top='+COMMITS,'searchCriteria.includeWorkItems=true']});
    if(commits.ok&&Array.isArray(commits.value?.value))for(const commit of commits.value.value)
      for(const item of Array.isArray(commit?.workItems)?commit.workItems:[])if(/^\d+$/.test(String(item?.id)))linked.add(String(item.id));
  }
  for(const match of log.matchAll(/(?<![\w/])(?:AB)?#0*([1-9]\d*)\b/gi))linked.add(match[1]!);

  const shown=new Map<string,{parent?:string;area?:string}|undefined>();
  // One call per batch of unread ids: GET workitems?ids=…&fields=… (at most 200 a call), errorPolicy=omit for ids that are no work item.
  const read=async(ids:string[]):Promise<TrackerResult<void>|undefined>=>{
    const unread=[...new Set(ids)].filter(id=>!shown.has(id)).sort((a,b)=>Number(a)-Number(b));
    for(let start=0;start<unread.length;start+=200){
      const batch=unread.slice(start,start+200);
      const items=await call(['devops','invoke','--area','wit','--resource','workItems','--route-parameters','project='+config.project,
        '--http-method','GET','--api-version','7.1','--query-parameters','ids='+batch.join(','),'fields='+LOOKUP_FIELDS,'errorPolicy=omit']);
      if(!items)return;
      if(!items.ok)return items;
      const rows=Array.isArray(items.value?.value)?items.value.value:[];
      for(const id of batch){
        const fields=rows.find((row:any)=>String(row?.id)===id)?.fields,project=fields?.['System.TeamProject'];
        shown.set(id,typeof project==='string'&&project.toLowerCase()===config.project.toLowerCase()?{
          ...(Number.isSafeInteger(fields['System.Parent'])?{parent:String(fields['System.Parent'])}:{}),
          ...(typeof fields['System.AreaPath']==='string'?{area:fields['System.AreaPath']}:{})}:undefined);
      }
    }
    return {ok:true,value:undefined};
  };
  const candidates=[...linked].slice(0,ITEMS);
  if(candidates.length)progress?.(`Reading ${candidates.length} linked work item${candidates.length===1?'':'s'} and their parents…`);
  // Parents are read level by level: one batch for the linked items, then one for each level of their parents.
  let level=candidates;
  for(let depth=0;depth<=DEPTH&&level.length;depth++){
    const done=await read(level);
    if(!done)return outOfTime;
    if(!done.ok)return done;
    level=level.map(id=>shown.get(id)?.parent).filter((id):id is string=>!!id&&!shown.has(id));
  }
  const items:{id:string;area?:string;ancestors:string[]}[]=[];
  for(const id of candidates){
    const item=shown.get(id);
    if(!item)continue; // A mention that is not a work item of this project is no evidence.
    const ancestors:string[]=[];
    for(let parent=item.parent;parent&&ancestors.length<DEPTH&&!ancestors.includes(parent);parent=shown.get(parent)?.parent)ancestors.push(parent);
    items.push({id,...(item.area?{area:item.area}:{}),ancestors});
  }
  if(!items.length)return {ok:false,reason:'No work items are linked to this repository\'s pull requests or commits.'};
  // With several items, one that the others sit under is their parent too (a linked Feature and its stories).
  const lineage=(item:typeof items[number])=>items.length>1?[item.id,...item.ancestors]:item.ancestors;
  const common=lineage(items[0]!).find(parent=>items.every(item=>lineage(item).includes(parent)));
  if(common)return {ok:true,value:{kind:'parent',value:common,inferred:true}};
  const paths=items.map(item=>item.area?.split('\\')??[]);
  const shared:string[]=[];
  for(const [index,part] of paths[0]!.entries()){
    if(!paths.every(path=>path[index]?.toLowerCase()===part.toLowerCase()))break;
    shared.push(part);
  }
  // The project root area is the whole project, which is never a scope.
  if(shared.length>1)return {ok:true,value:{kind:'area',value:shared.join('\\'),inferred:true}};
  return {ok:false,reason:'The work items linked to this repository have no common parent work item or area path below the project.'};
}
