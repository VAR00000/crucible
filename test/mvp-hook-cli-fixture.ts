import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {launchFixtureSync} from './fixture-process.ts';
import {fileURLToPath} from 'node:url';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import type {MvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {prepareMvpHooks} from '../src/guard/mvp-native-hooks.ts';
import {serializedCheckShell} from '../src/checks/serialized-check.ts';
import {evidenceReadCommand,recoveryReaderBinding} from '../src/checks/recovery-evidence.ts';
import {roleInvocationPolicy} from '../src/guard/role-invocation-policy.ts';

// What mvp-hook-cli.test.ts and mvp-hook-cli-2.test.ts share.

export const directory=mkdtempSync(join(tmpdir(),'hf-hook-cli-')),snapshot=captureInstructions(directory),policy=join(directory,'policy.json');
export const invocation:MvpHookPolicy={version:1,invocation:'cli-test',mode:'review',cwd:directory,snapshot,allowedPaths:null};
writeFileSync(policy,JSON.stringify(invocation));
writeFileSync(join(directory,'README.md'),'fixture');
export const cli=fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url));
export const compiledGuard=fileURLToPath(new URL('../dist/src/mvp-hook-cli.js',import.meta.url));
export const call=(provider:string,input:unknown)=>launchFixtureSync(process.execPath,[cli,provider,policy],{
 input:JSON.stringify(input)});

export const nativeShells=[
 ['claude','PowerShell', (cwd:string,command:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'PowerShell',tool_input:{command}})],
 ['claude','Bash', (cwd:string,command:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command}})],
 ['copilot','powershell', (cwd:string,command:string)=>({cwd,toolName:'powershell',toolArgs:JSON.stringify({command})})],
 ['codex','exec_command', (cwd:string,cmd:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd}})],
] as const;

export const diffReads=['git diff','git diff --cached','git diff --stat','git diff --cached --stat','git show HEAD','git log -p','git log --patch'];

export function developerWorktree(role:'developer'|'verifier'='developer'){
 const root=mkdtempSync(join(tmpdir(),'hf-change-hook-')),repo=join(root,'repo'),cwd=join(root,'worktree');
 const branch='factory/developer';
 mkdirSync(repo);
 const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
 git(repo,'init','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'README.md'),'base\n');git(repo,'add','README.md');git(repo,'commit','-m','base');
 writeFileSync(join(repo,'private.txt'),'ungranted fixture\n');
 const base=git(repo,'rev-parse','HEAD');
 git(repo,'worktree','add','-b',branch,cwd,base);
 writeFileSync(join(cwd,'README.md'),'candidate\n');writeFileSync(join(cwd,'new file.txt'),'fixture\n');
 git(cwd,'add','README.md','new file.txt');
 const check=serializedCheckShell(cwd,{executable:process.execPath,args:['--test']});
 const reader=recoveryReaderBinding(join(root,'manifest.json'),'fixture');
 const directory=join(root,role),id=role+'-fixture',agent={role,name:role};
 const prepared=prepareMvpHooks({id,cwd,directory,executable:process.execPath,args:[],
  agent,nativeCopilot:role==='verifier',instructions:snapshot,mvpMode:'change',
  mvpGit:roleInvocationPolicy(role,{id,outcome:'Fixture',effect:'change',workspace:{path:cwd,branch,base}},
    {id:'fixture',repo,target:'main',checks:[]}).mvpGit,
  mvpChecks:[check],mvpEvidenceReader:reader,mvpReadSources:{files:[join(repo,'README.md')]}})!;
 return {root,repo,cwd,branch,base,policy:prepared.policy,git,check,evidence:evidenceReadCommand(reader,{id:'assignment'}),
  id,directory,agent,executable:process.execPath,args:[]};
}

export function observeCall(fixture:ReturnType<typeof developerWorktree>,tool_name:string,tool_input:object,provider='codex'){
 const run=launchFixtureSync(process.execPath,[cli,provider,fixture.policy],{cwd:fixture.cwd,
  input:JSON.stringify({cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name,tool_input})});
 assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
 return run.stdout.trim();
}

/** The refusal of a call, or 'would deny' with the reason when the guard admits it and records a read outside the scope. */
export function strictCall(fixture:ReturnType<typeof developerWorktree>,tool_name:string,tool_input:object,provider='codex'){
 const log=join(fixture.directory,'mvp-guard','events.jsonl');
 const events=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];
 const before=events().length,output=observeCall(fixture,tool_name,tool_input,provider),recorded=events().slice(before);
 return output||(recorded.length?'would deny: '+recorded.map(event=>event.reason).join('; '):'');
}
