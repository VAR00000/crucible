import {GitDelivery} from './git.ts';
import {samePath} from '../platform/path-identity.ts';

export type DeliveryMatch='exact'|'patch'|'squash'|'missing';

/** `until`: Git failed, so the answer only keeps the next minute from asking again. */
const heldChangesCache=new Map<string,{held:boolean;until?:number}>();
const descendsCache=new Map<string,boolean>();
const commitId=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
/**
 * Where a delivery is held here: the dashboard and the consistency audit (`crucible doctor`) both call it, so a delivery is never confirmed in
 * one and missing in the other. It picks the branches, and `heldOn` decides.
 */
export async function deliveryMatch(project:Parameters<GitDelivery['target']>[0],install:string,candidate:string,base:string|undefined,
  retained:readonly string[]|undefined,alreadySatisfied:boolean,git:GitDelivery,
  stacked:()=>readonly string[]=()=>[]):Promise<DeliveryMatch>{
  const {repo}=project;
  if(!commitId.test(candidate))return 'missing';
  // A feature delivery counts on its branch or, once merged and possibly deleted, on its target branch.
  // These are plain ref reads: admission checks guard delivery, not later confirmation.
  // Otherwise on the project's target, the project repository's main, or (for Crucible's own clone) the installation's main.
  const targets=project.delivery?[{repo,target:project.target},{repo,target:project.delivery.integration}]
    :[project,{repo,target:'main'},{repo:install,target:'main'}];
  const branches=await Promise.all(targets.map(branch=>
    git.target(branch,{refOnly:true}).catch(()=>undefined)));
  const heads=[...new Set(branches.filter(head=>head!==undefined))];
  if(!heads.length)return 'missing';
  // Read the installation's objects alongside the project's objects without fetching or writing either repository.
  const objects=!project.delivery&&branches[2]&&!samePath(repo,install)?await git.command(install,'rev-parse','--path-format=absolute','--git-path','objects')
    .catch(()=>undefined):undefined;
  return heldOn(repo,heads,candidate,{base,retained,alreadySatisfied,stacked,objects},objects?new GitDelivery(objects):git);
}

/**
 * The one decision whether branches with these heads hold a delivered candidate: as it is, rebased, or squashed. Whether the others have a
 * ticket's work (`src/work/shared-work.ts`) asks it about the branch in `origin`. `base`, `retained` and `stacked` refine the answer when known;
 * the candidate alone still finds an exact or squash match.
 */
export async function heldOn(repo:string,heads:readonly string[],candidate:string,{base,retained,alreadySatisfied=false,stacked=()=>[],objects}:{
  base?:string;retained?:readonly string[];alreadySatisfied?:boolean;stacked?:()=>readonly string[];objects?:string},reader:GitDelivery):Promise<DeliveryMatch>{
  if(!commitId.test(candidate)||!heads.length)return 'missing';
  const read=(...args:string[])=>reader.command(repo,'--no-lazy-fetch','--no-replace-objects',...args);
  const onBranch=async (sha:string)=>(await Promise.all(heads.map(head=>reader.hasCommitAncestor(repo,sha,head)))).some(Boolean);
  try{
    // An observed empty range still needs its exact target commit.
    if(alreadySatisfied||base===candidate&&!retained)return await onBranch(candidate)?'exact':'missing';
    if(await onBranch(candidate))return 'exact';
    const from=base&&base!==candidate&&await reader.hasCommitAncestor(repo,base,candidate)?base:undefined;
    const commits=from?(await read('rev-list',`${from}..${candidate}`)).split(/\s+/):retained;
    // Without a retained range the commits cannot be matched one by one, but a squash is still found from the candidate alone.
    if(Array.isArray(commits)&&commits.includes(candidate)&&commits.every(sha=>typeof sha==='string'&&commitId.test(sha))){
      const distinct=[...new Set(commits)];
      let picked=true;
      if(!from)for(const sha of distinct)if(!await reader.hasCommitAncestor(repo,sha,candidate)){picked=false;break;}
      // One branch has to hold the whole range: parts on different branches leave every branch without the delivered change (#1359).
      let holding=[...heads];
      if(picked)for(const sha of distinct){
        // A root has no limit commit for git cherry. Read the actual parent header from the object.
        const header=(await read('cat-file','commit',sha)).split('\n\n',1)[0]!;
        const parent=/^parent ([a-f0-9]+)$/m.exec(header)?.[1];
        const has=await Promise.all(holding.map(async head=>sha!==candidate&&await reader.hasCommitAncestor(repo,sha,head)||
          await read('cherry',head,sha,...(parent?[parent]:[])).catch(()=>'')===`- ${sha}`));
        holding=holding.filter((_head,index)=>has[index]);
        if(!holding.length){picked=false;break;}
      }
      if(picked)return 'patch';
    }
    // A squash merge lands the whole range, or several goals' ranges, as one new commit that matches no single
    // delivered commit. A target commit holds the delivery when merging the candidate into it changes nothing.
    const holds=async (sha:string,head:string)=>{
      // The answer depends only on these immutable commits and the objects they reach, so it is kept per head.
      const key=JSON.stringify([repo,objects,sha,head]);
      const known=heldChangesCache.get(key);
      if(known&&!(known.until!<=Date.now()))return known.held;
      const held=await reader.heldChanges(repo,sha,head);
      if(heldChangesCache.size>=4096)heldChangesCache.delete(heldChangesCache.keys().next().value!);
      heldChangesCache.set(key,held===undefined?{held:false,until:Date.now()+60_000}:{held});
      return !!held;
    };
    for(const head of heads)if(await holds(candidate,head))return 'squash';
    // A stacked delivery that later rewrote this candidate's lines makes the trial merge conflict, although the
    // squash holds this candidate's range too. Another delivered candidate that descends from this one and is itself
    // held on the target confirms it, as reaching a target that holds a descendant confirms an exact delivery.
    // The pool lists the newest goals first, so a recent stack stays within the bound on a project with a long history.
    for(const later of [...new Set(stacked())].filter(sha=>sha!==candidate&&commitId.test(sha)).slice(0,64)){
      const key=JSON.stringify([repo,objects,candidate,later]);
      let descends=descendsCache.get(key);
      if(descends===undefined){
        descends=await reader.hasCommitAncestor(repo,candidate,later);
        if(descendsCache.size>=4096)descendsCache.delete(descendsCache.keys().next().value!);
        descendsCache.set(key,descends);
      }
      if(!descends)continue;
      for(const head of heads)if(await holds(later,head))return 'squash';
    }
    return 'missing';
  }catch{/* The retained object or its commit range is unavailable. */}
  return 'missing';
}

