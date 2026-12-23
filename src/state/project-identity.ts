/**
 * A project is its ID, and one ID is bound to one Git repository (PROJECT-005). Folder names repeat and change, so they only suggest an ID.
 */
import {existsSync,lstatSync} from 'node:fs';
import {basename,join} from 'node:path';
import type {Project} from '../contracts/project-types.ts';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {sameRepository} from './repository-ownership.ts';

type Bound=Pick<Project,'id'|'repo'|'targetSource'>;

/**
 * What the owner reads as a project's name: its ID, which is what every command takes. A project without a project file has a generated
 * ID, so its folder goes in front.
 */
export const projectLabel=(project:Bound):string=>project.targetSource==='checkout'?`${basename(project.repo)} (${project.id})`:project.id;

/** `wanted`, or `wanted-2`, `wanted-3` and so on when another project has it. */
export function freeProjectId(wanted:string,projects:readonly Pick<Project,'id'>[]):string{
  const taken=new Set(projects.map(project=>project.id));
  let id=wanted;
  for(let next=2;taken.has(id);next++)id=`${wanted}-${next}`;
  return id;
}

/** The project whose folder is not the one it is registered for: another project, a second copy, or the same folder after a rename. */
export class ProjectFolderMismatch extends Error {
  /** The registered folder is gone, so `project.repo` may be that folder under a new name or place. */
  readonly moved:boolean;
  constructor(registered:Bound,project:Bound){
    const moved=!existsSync(registered.repo);
    super(moved
      ?`Project ${registered.id} is registered for ${registered.repo}, which no longer exists. If ${project.repo} is that folder, renamed or moved, `+
        `run crucible setup sync in it: the project keeps its goals and settings. If it is a different project, give it an "id" of its own in its project file and run crucible init there.`
      :`The project ID ${registered.id} already belongs to ${registered.repo}. If ${project.repo} is a different project, give it an "id" of its own in its `+
        `project file and run crucible init there. If it is a second copy of the same project, work from ${registered.repo}.`);
    this.name='ProjectFolderMismatch';
    this.moved=moved;
  }
}

/** Refuses a project file or registration that would point a registered ID at another folder. A linked worktree is the same repository. */
export function assertProjectFolder(registered:Bound|undefined,project:Bound):void{
  if(registered&&registered.id===project.id&&!samePath(registered.repo,project.repo)&&!sameRepository(registered.repo,project.repo))
    throw new ProjectFolderMismatch(registered,project);
}

/** Whether a folder is one of Crucible's own worktrees, which end with their tickets. */
export const ticketWorktree=(state:string,folder:string):boolean=>insidePath(state,folder)&&!!lstatSync(join(folder,'.git'),{throwIfNoEntry:false})?.isFile();

/** What the owner reads when a registered project's folder is gone; undefined while it exists. */
export const missingProjectFolder=(project:Bound):string|undefined=>existsSync(project.repo)?undefined:
  `The folder of project ${project.id}, ${project.repo}, no longer exists. `+(project.targetSource==='checkout'
    ?`Rename it back, or remove the project with crucible project remove ${project.id}.`
    :'If it was renamed or moved, run crucible setup sync in it.');

/** The registered projects with their folders, for a refusal of a name that is not one of their IDs. */
export function unknownProject(name:string,projects:readonly Bound[]):string{
  const named=projects.filter(project=>basename(project.repo).toLowerCase()===name.toLowerCase());
  return `No registered project has the ID ${name}. `+(named.length?`The folder ${name} is ${named.length===1?'project':'one of the projects'} ${named.map(project=>project.id).join(', ')}. `:'')+
    (projects.length?'Registered: '+projects.map(project=>`${project.id} (${project.repo})`).join(', ')+'.':'No project is registered; crucible init <repository> registers one.');
}
