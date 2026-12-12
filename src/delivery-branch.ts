import {isAbsolute,relative,resolve,sep} from 'node:path';
import {GitDelivery} from './git.ts';
import type {Project} from './project.ts';
import type {FactoryStore} from './store.ts';

/** Use the registered project for startup and grants. Only this intake's frozen copy delivers elsewhere. */
export async function deliveryProject(store:FactoryStore,project:Project,branch?:string,previous?:Project,retry=false):Promise<Project>{
  if(previous?.delivery){
    if(branch!==undefined&&branch!==previous.target)throw Error('An existing intake cannot change its delivery branch.');
    if(previous.id!==project.id||previous.repo!==project.repo||previous.delivery.integration!==project.target)
      throw Error('The project moved since this feature request. Start a new request on the approved target.');
    await new GitDelivery().target(previous);
    if(!retry)return previous;
    // Run again opens a fresh intake. Reapply today's permissions and checks, keeping the destination.
    branch=previous.target;
  }
  if(branch===undefined)return project;
  const {repo,target}=project;
  const registered=store.project(project.id);
  if(registered.target!==target||registered.repo!==repo)throw Error('The delivery branch needs the registered integration target.');
  if(!project.deliveryBranches?.some(pattern=>branch.startsWith(pattern.slice(0,-1)))||
    branch.toLowerCase()===target.toLowerCase()||!branch.split('/').every(part=>
      /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)&&!part.includes('..')&&!/\.lock$|\.$/i.test(part)))
    throw Error('Choose a delivery branch under an approved deliveryBranches prefix, such as feature/json.');
  if(project.bootstrap)throw Error('Finish project check setup on the integration target before choosing a delivery branch.');
  const git=new GitDelivery();
  const base=await git.featureHead(repo,target);
  if(!base)throw Error('The approved integration branch is missing.');
  const head=await git.featureHead(repo,branch);
  if(head&&!await git.hasCommitAncestor(repo,base,head,{strict:true}))
    throw Error('The delivery branch must descend from the current integration target '+target+'.');
  const policyFiles=['ARCHITECTURE.md',...project.checks.flatMap(check=>check.coverage?.baseline?[check.coverage.baseline]:[])];
  for(const path of [project.configFile,project.architecture?.rules??'.factory/architecture.md']){
    if(!path)continue;
    const file=relative(repo,resolve(repo,path));
    if(!isAbsolute(file)&&file!=='..'&&!file.startsWith('..'+sep))policyFiles.push(file.replaceAll('\\','/'));
  }
  const delivery={branch,integration:target,base,head:head??base,policyFiles};
  if(!head){
    if(previous)throw Error('The admitted delivery branch is missing.');
    await git.createFeature(repo,branch,target,base);
  }
  const selected={...project,target:branch,delivery};
  await git.target(selected);
  return selected;
}
