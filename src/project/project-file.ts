// The project file each project was last started with. The CLI records it; commands and the dashboard read it.
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {repositoryProjectFile} from '../agents/backend-config.ts';
import {samePath} from '../platform/path-identity.ts';

const projectsFile = (state:string) => join(state,'dashboard','projects.json');
/** The CLI records which project file a project was started with, so the page can continue its conversations. */
export function rememberProjectFile(state:string,project:string,file:string) {
  try {
    const known = readProjects(state);
    if (known[project]===resolve(file)) return;
    mkdirSync(join(state,'dashboard'),{recursive:true});
    writeFileSync(projectsFile(state),JSON.stringify({...known,[project]:resolve(file)},null,2));
  } catch {/* Only the page's reply box depends on it. */}
}
function readProjects(state:string):Record<string,string> {
  try {return JSON.parse(readFileSync(projectsFile(state),'utf8'));} catch {return {};}
}
export function recordedProjectFile(state:string,project:string):string|undefined {
  const file=readProjects(state)?.[project];
  return typeof file==='string' && isAbsolute(file)?file:undefined;
}
/** Older releases let a refused request of a same-named folder replace the recorded file (#1045). */
function describesFolder(file:string,repo:string):boolean {
  try {
    const named=JSON.parse(readFileSync(file,'utf8'))?.repo;
    return typeof named!=='string'||samePath(resolve(dirname(file),named),repo);
  } catch {return true;/* A missing or damaged file is reported where it is read. */}
}
/** For new conversations, use the last file selected for the project or discover it in the repository. */
export function projectFile(state:string,project:{id:string;repo:string;configFile?:string}):string|undefined {
  const recorded = recordedProjectFile(state,project.id);
  if (recorded && existsSync(recorded) && describesFolder(recorded,project.repo)) return recorded;
  if (project.configFile && existsSync(project.configFile)) return project.configFile;
  return repositoryProjectFile(project.repo);
}
