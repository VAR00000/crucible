import type {CodexConnection} from './codex-connection.ts';
import {posix,win32} from 'node:path';
import {execFile} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {existsSync,realpathSync} from 'node:fs';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {CliCommand} from '../platform/cli-runtime.ts';

// Only Windows paths ignore case; Codex lower-cases its project trust keys there and nowhere else.
const windows=process.platform==='win32',paths=windows?win32:posix;
const foldCase=(path:string)=>windows?path.toLowerCase():path;

/** Bind permission-relevant effective settings without retaining provider configuration. */
export function codexPermissionFingerprint(config:Record<string,unknown>):string{
 const names=['approval_policy','approvals_reviewer','sandbox_mode','sandbox_workspace_write','default_permissions','permissions','windows'];
 const selected=Object.fromEntries(names.map(name=>[name,config[name]??null]));
 const canonical=JSON.stringify(selected,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
  ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)):value);
 return createHash('sha256').update(canonical).digest('hex');
}

interface WorkspaceWriteConfig {
 writable_roots?:string[];
 network_access?:boolean;
 exclude_tmpdir_env_var?:boolean;
 exclude_slash_tmp?:boolean;
}

interface WorkspaceWriteReadback {
 writableRoots?:string[];
 networkAccess?:boolean;
 excludeTmpdirEnvVar?:boolean;
 excludeSlashTmp?:boolean;
}

function matchesCodexWorkspaceWrite(settings:WorkspaceWriteConfig|null|undefined,observed:WorkspaceWriteReadback):boolean{
 const roots=(list:string[]=[])=>list.map(path=>foldCase(paths.normalize(path))).sort();
 const expectedRoots=roots(settings?.writable_roots),actualRoots=roots(observed.writableRoots);
 return expectedRoots.length===actualRoots.length&&expectedRoots.every((root,index)=>root===actualRoots[index])&&
  (settings?.network_access??false)===(observed.networkAccess??false)&&
  (settings?.exclude_tmpdir_env_var??false)===(observed.excludeTmpdirEnvVar??false)&&
  (settings?.exclude_slash_tmp??false)===(observed.excludeSlashTmp??false);
}

type PermissionSettings = Record<string,unknown>&{sandbox_workspace_write?:WorkspaceWriteConfig|null};
type ConfigReader = Pick<CodexConnection,'request'>;

async function readPermissionSettings(connection:ConfigReader,cwd:string):Promise<PermissionSettings>{
 const {config}=await connection.request<{config?:PermissionSettings}>('config/read',{cwd,includeLayers:false})??{};
 if(!config||typeof config!=='object'||Array.isArray(config))throw Error('Native Codex permission settings are unavailable');
 return config;
}

export async function qualifiedCodexPermissions(connection:ConfigReader,cwd:string,command:CliCommand,yolo:boolean){
 const qualified=command.codexPermissions;
 if(!qualified)return yolo?undefined:readPermissionSettings(connection,cwd);
 const project=await readPermissionSettings(connection,qualified.cwd);
 if(codexPermissionFingerprint(project)!==qualified.fingerprint)
  throw Error('The native Codex permission settings changed since startup qualification; qualify the current settings before dispatch');
 if(qualified.cwd===cwd)return project;
 const workspace=await readPermissionSettings(connection,cwd),comparable={...workspace};
 // Normal mode retains an isolated worktree's explicit read-only restriction.
 if(!yolo){
  if(workspace.sandbox_mode==='read-only')comparable.sandbox_mode=project.sandbox_mode;
  if(workspace.default_permissions===':read-only'&&(project.default_permissions==null||project.default_permissions===':workspace'))
   comparable.default_permissions=project.default_permissions;
 }
 if(codexPermissionFingerprint(comparable)!==qualified.fingerprint)
  throw Error('Native Codex worktree permission settings differ from the qualified project');
 return workspace;
}

export function validateCodexPermissions(settings:PermissionSettings|undefined,observed:{
 sandbox?:WorkspaceWriteReadback&{type?:string};activePermissionProfile?:{id?:string};approvalPolicy?:unknown;approvalsReviewer?:unknown;
}):void{
 if(!settings)return;
 if(observed.approvalPolicy==null||typeof observed.sandbox?.type!=='string'||!observed.sandbox.type)
  throw Error('Native Codex effective permission policy is unavailable');
 const modes:Record<string,string>={'read-only':'readOnly','workspace-write':'workspaceWrite','danger-full-access':'dangerFullAccess'};
 const profile=settings.default_permissions;
 const namedWorkspace=profile===':workspace';
 const sandbox=profile===':read-only'?'readOnly':namedWorkspace?'workspaceWrite':modes[String(settings.sandbox_mode)];
 const implicitSandbox=settings.sandbox_mode==null&&profile==null;
 const checkWorkspaceLimits=observed.sandbox.type==='workspaceWrite'&&(sandbox==='workspaceWrite'||implicitSandbox);
 // The built-in profile has fixed limits, independent of legacy sandbox settings.
 const workspaceLimits=namedWorkspace?undefined:settings.sandbox_workspace_write;
 if((sandbox&&observed.sandbox.type!==sandbox)||
    (!sandbox&&!['readOnly','workspaceWrite'].includes(observed.sandbox.type))||
    (typeof profile==='string'&&observed.activePermissionProfile?.id!==profile)||
    (checkWorkspaceLimits&&!matchesCodexWorkspaceWrite(workspaceLimits,observed.sandbox))||
    !isDeepStrictEqual(observed.approvalPolicy,settings.approval_policy??'on-request')||
    (settings.approvals_reviewer!=null&&!isDeepStrictEqual(observed.approvalsReviewer,settings.approvals_reviewer)))
  throw Error('Native Codex did not apply its qualified permission settings');
}

const plainPath=(value:string)=>value.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,'');
const nativePath=(value:string)=>{
 const path=paths.resolve(plainPath(value));
 return foldCase(paths.resolve(plainPath(existsSync(path)?realpathSync.native(path):path)));
};

/** Delegated workers may write their workspace, while native policy remains authoritative. */
export async function codexWorkspacePermission(connection:Pick<CodexConnection,'request'>,cwd:string){
 const settings=await connection.request<any>('config/read',{cwd,includeLayers:false});
 if(!settings?.config||typeof settings.config!=='object'||!settings.origins||typeof settings.origins!=='object')
  throw Error('Native Codex permission configuration is unavailable');
 if(['sandbox_mode','default_permissions'].some(key=>settings.config[key]!=null||settings.origins[key]!==undefined))return;
 if(['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE'].some(key=>process.env[key]!==undefined))return;
 const workspace=nativePath(cwd),projects=settings.config.projects??{};
 if(typeof projects!=='object'||Array.isArray(projects))throw Error('Native Codex project trust configuration is unavailable');
 const untrusted=(directory:string)=>Object.entries(projects).some(([path,project])=>{
   const relative=paths.relative(nativePath(path),directory);
   if(relative==='..'||relative.startsWith('..'+paths.sep)||paths.isAbsolute(relative))return false;
   if(!project||typeof project!=='object'||!['trusted','untrusted'].includes((project as any).trust_level))
    throw Error('Native Codex project trust configuration is unavailable');
   return (project as any).trust_level==='untrusted';
 });
 if(untrusted(workspace))return;
 const profiles=new Map<string,boolean>(),cursors=new Set<string>();let cursor:string|undefined;
 do{
  const page=await connection.request<any>('permissionProfile/list',{cwd,...(cursor?{cursor}:{})});
  if(!page||!Array.isArray(page.data)||(page.nextCursor!=null&&(typeof page.nextCursor!=='string'||!page.nextCursor||cursors.has(page.nextCursor))))
   throw Error('Native Codex permission profile inventory is unavailable');
  for(const profile of page.data){
   if(typeof profile?.id!=='string'||!profile.id||typeof profile.allowed!=='boolean'||profiles.has(profile.id))
    throw Error('Invalid native Codex permission profile');
   profiles.set(profile.id,profile.allowed);
  }
  cursor=page.nextCursor??undefined;if(cursor)cursors.add(cursor);
 }while(cursor);
 if(profiles.get(':workspace')!==true)return;
 const common=(await promisify(execFile)('git',['rev-parse','--path-format=absolute','--git-common-dir'],
  {cwd,env:projectGitEnvironment(),windowsHide:true,timeout:10000,maxBuffer:1024*1024})).stdout.trim();
 if(!common||!paths.isAbsolute(common))throw Error('Native Codex workspace trust lineage is unavailable');
 if(untrusted(nativePath(paths.dirname(common))))return;
 return {id:':workspace' as const,projects:{[workspace]:{trust_level:'trusted'}}};
}
