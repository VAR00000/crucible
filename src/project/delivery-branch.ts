import {isAbsolute,relative,resolve,sep} from 'node:path';
import {GitDelivery} from './git.ts';
import {deliveryBranchPrefix,type Project} from './project.ts';
import type {FactoryStore} from '../store.ts';

/** Use the registered project for startup and grants. Only this intake's frozen copy delivers elsewhere. */
export async function deliveryProject(store:FactoryStore,project:Project,branch?:string,previous?:Project,retry=false):Promise<Project>{
  if(previous?.delivery){
    if(branch!==undefined&&branch!==previous.target)throw Error('An existing intake cannot change its delivery branch.');
    if(previous.id!==project.id||previous.repo!==project.repo||previous.delivery.integration!==project.target)
      throw Error('The project moved since this feature request. Start a new request on the approved target.');
    if(!retry){await new GitDelivery().target(previous);return previous;}
    // Run again opens a fresh intake. Reapply today's permissions and checks, keeping the destination. What the branch and its
    // target had when the earlier request started says nothing any more: both can have moved since (#1466).
    branch=previous.target;
  }
  if(branch===undefined)return project;
  const {repo,target}=project;
  const registered=store.project(project.id);
  if(registered.target!==target||registered.repo!==repo)throw Error('The delivery branch needs the registered integration target.');
  const wellFormed=branch.toLowerCase()!==target.toLowerCase()&&branch.split('/').every(part=>
    /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)&&!part.includes('..')&&!/\.lock$|\.$/i.test(part));
  const [prefix,...rest]=branch.split('/');
  // The owner reads this without the reference at hand, so it names the setting and the file it belongs in.
  if(wellFormed&&rest.length&&!project.deliveryBranches?.length&&deliveryBranchPrefix(`${prefix}/*`))
    throw Error(`This project delivers only to ${target}. To allow ${branch}, add "deliveryBranches": ["${prefix}/*"] to ${project.configFile??'the project file'} and commit it. Then try again.`);
  if(!wellFormed||!project.deliveryBranches?.some(pattern=>branch.startsWith(pattern.slice(0,-1))))
    throw Error('Choose a delivery branch under an approved deliveryBranches prefix, such as feature/json.');
  if(project.bootstrap)throw Error('Finish project check setup on the integration target before choosing a delivery branch.');
  const git=new GitDelivery();
  const base=await git.featureHead(repo,target);
  if(!base)throw Error('The approved target branch is missing.');
  const head=await git.featureHead(repo,branch);
  const policyFiles=['ARCHITECTURE.md','docs/invariants',...project.checks.flatMap(check=>check.coverage?.baseline?[check.coverage.baseline]:[])];
  for(const path of [project.configFile,project.architecture?.rules??'.factory/architecture.md']){
    if(!path)continue;
    const file=relative(repo,resolve(repo,path));
    if(!isAbsolute(file)&&file!=='..'&&!file.startsWith('..'+sep))policyFiles.push(file.replaceAll('\\','/'));
  }
  // A branch behind the integration tip keeps its fork point as the captured base, as long as the integration
  // branch changed no policy file since then. The feature is then checked against today's policy without a merge.
  let captured=base;
  if(head&&!await git.hasCommitAncestor(repo,base,head,{strict:true})){
    const fork=await git.forkPoint(repo,base,head);
    if(!fork)throw Error(`The delivery branch ${branch} shares no history with the integration target ${target}.`);
    const changed=await git.changedPolicyFiles(repo,fork,base,policyFiles);
    if(changed.length)throw Error(`${target} changed ${changed.join(', ')} since ${branch} forked from it. Merge ${target} into ${branch}, then try again.`);
    captured=fork;
  }
  const delivery={branch,integration:target,base:captured,head:head??base,policyFiles};
  store.approveDeliveryBranches(project.id,project.deliveryBranches!);
  if(!head){
    if(previous)throw Error('The admitted delivery branch is missing.');
    await git.createFeature(repo,branch,target,base);
    created.add(branch+'\0'+repo);
  }
  const selected={...project,target:branch,delivery};
  try{await git.target(selected);}
  catch(error){await discardCreatedDelivery(store,selected);throw error;}
  return selected;
}

const created=new Set<string>();
/**
 * Removes a delivery branch that deliveryProject just created, when the request that needed it was refused before
 * an intake retained it. The branch is removed only while it still points at its starting commit.
 */
export async function discardCreatedDelivery(store:FactoryStore,selected:Project):Promise<void>{
  const scope=selected.delivery;
  if(!scope||!created.delete(scope.branch+'\0'+selected.repo))return;
  // Another request may have taken the new branch as its existing one, a second project may deliver to it, or this one may be retained after all.
  try{if(store.deliveryTargets(selected.repo).has(scope.branch))return;}catch{return;}
  await new GitDelivery().discardFeature(selected.repo,scope.branch,scope.head).catch(()=>{});
}
/** The intake now records the branch, so a later failure must leave it. */
export function retainCreatedDelivery(selected:Project):void{
  if(selected.delivery)created.delete(selected.delivery.branch+'\0'+selected.repo);
}
