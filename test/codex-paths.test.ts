import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {codexWorkspacePermission,validateCodexPermissions} from '../src/agents/codex-permissions.ts';
import {readCodexHooks} from '../src/agents/codex-hooks.ts';
import {readCodexResumeRollout} from '../src/agents/codex-instructions.ts';

const windows=process.platform==='win32';
const posixOnly={skip:windows&&'Windows paths ignore case'};
function repository(t:TestContext){
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-codex-trust-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const cwd=join(root,'Work','Tree');
 mkdirSync(cwd,{recursive:true});
 execFileSync('git',['init','-q',cwd],{windowsHide:true});
 return {root,cwd};
}
const connection=(projects:Record<string,unknown>)=>({request:async<T>(method:string)=>(method==='config/read'
 ?{config:{projects},origins:{}}:{data:[{id:':workspace',allowed:true}]}) as T});

test('the Codex trust entry names the workspace as the file system spells it',async t=>{
 const {root,cwd}=repository(t),link=join(root,'link');
 symlinkSync(cwd,link,windows?'junction':'dir');
 const permission=await codexWorkspacePermission(connection({}),link);
 // Codex keys trust by canonical path and lower-cases it only on Windows.
 assert.deepEqual(permission,{id:':workspace',projects:{[windows?cwd.toLowerCase():cwd]:{trust_level:'trusted'}}});
});

test('a Codex distrust entry holds for its folder and not for one that differs in case',posixOnly,async t=>{
 const {root,cwd}=repository(t),untrusted={trust_level:'untrusted'};
 assert.equal(await codexWorkspacePermission(connection({[join(root,'Work')]:untrusted}),cwd),undefined);
 assert.ok(await codexWorkspacePermission(connection({[join(root,'work')]:untrusted}),cwd));
});

test('Codex writable roots must match as the file system spells them',posixOnly,()=>{
 const settings={approval_policy:'never',sandbox_mode:'workspace-write',sandbox_workspace_write:{writable_roots:['/srv/Data']}};
 const observed=(root:string)=>({approvalPolicy:'never',sandbox:{type:'workspaceWrite',writableRoots:[root]}});
 assert.doesNotThrow(()=>validateCodexPermissions(settings,observed('/srv/Data')));
 assert.throws(()=>validateCodexPermissions(settings,observed('/srv/data')),/did not apply/);
});

test('Codex hook inventory and resume history of a folder that differs in case are refused',posixOnly,async t=>{
 const {root,cwd}=repository(t),other=join(root,'work','tree'),rollout=join(root,'rollout.jsonl');
 mkdirSync(other,{recursive:true});
 const inventory={request:async<T>()=>({data:[{cwd:other,hooks:[],errors:[],warnings:[]}]}) as T};
 await assert.rejects(readCodexHooks(inventory,cwd),/Invalid Codex hook inventory/);
 writeFileSync(rollout,JSON.stringify({type:'session_meta',payload:{id:'session',cli_version:'0.167.0',cwd:other}})+'\n');
 assert.throws(()=>readCodexResumeRollout(rollout,'session',cwd),/does not match the required thread and workspace/);
});
