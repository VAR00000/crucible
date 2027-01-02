import {remoteIdentity} from './publication-readback.ts';
import {azureCli} from './tracker.ts';

export interface AzureRepositoryName {organization:string;project:string;repository?:string}

/** `organization/project[/repository]`, or the address of the repository in the browser. */
export function parseAzureRepository(value:string):AzureRepositoryName {
  try{
    const address=remoteIdentity(value);
    if(address.provider==='azure')return {organization:address.organization,project:address.project,repository:address.repository};
  }catch{/* It is a short name. */}
  const [organization,project,repository,extra]=value.split('/').map(part=>part.trim());
  if(!organization||!/^[A-Za-z\d][A-Za-z\d-]*$/.test(organization)||!project||repository===''||extra!==undefined)
    throw Error('--azure-devops expects organization/project or organization/project/repository. The project must exist.');
  return {organization,project,...(repository?{repository}:{})};
}

/**
 * A private repository in an existing Azure DevOps project, whose people it is then open to. A new project already holds an empty
 * repository of its own name; an empty one is used as it is, one with commits never.
 */
export async function createAzureRepository({organization,project,repository}:Required<AzureRepositoryName>,cwd:string,env:NodeJS.ProcessEnv):
  Promise<{url:string;created:boolean}> {
  const az=azureCli({type:'azure-devops',organization:'https://dev.azure.com/'+organization,project},cwd,env);
  const created=await az(['repos','create','--name',repository,'--project',project]);
  const found=created.ok?created:await az(['repos','show','--repository',repository,'--project',project]);
  if(!found.ok)throw Error(created.ok?found.reason:created.reason);
  if(!created.ok&&found.value?.size!==0)
    // Cause left out: the repository was found, so the name is taken.
    throw Error(`${organization}/${project} already has a repository ${repository} with commits. Name another one, or set origin to it and run init without --azure-devops.`);
  const url=found.value?.webUrl;
  if(typeof url!=='string'||!url.startsWith('https://'))throw Error('Azure DevOps did not return the address of the repository.');
  return {url,created:created.ok};
}
