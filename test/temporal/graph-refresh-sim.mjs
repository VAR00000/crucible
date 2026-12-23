import {spawn} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {codebaseMemoryProjectId} from '../../src/memory/codebase-memory.ts';
import {DEFAULT_CODEBASE_MEMORY_LIMITS} from '../../src/memory/codebase-memory-limits.ts';
import {previouslyIndexedHead} from '../../src/memory/codebase-memory-hooks.ts';
import {readRefreshState,reconcileRefreshState,runCommitRefresh,settleBackgroundRefresh,writeInvocationRecord} from '../../src/memory/codebase-memory-refresh.ts';

/*
 * The graph side of a Developer run, for scenarios whose roles are scripted (#71): what the worker's startup, its commit hook and its exit leave
 * in the invocation directory. Production code runs unchanged (the refresh state machine, the exit settle, the receipts); only the Codebase
 * Memory CLI is a double, because the real binary is not installed here.
 *
 * modes:
 *   refresh  the commit is followed by a refresh that succeeds
 *   timeout  the refresh runs out of its budget: the graph stays at the older commit and says so
 *   restart  the runner is killed mid-refresh (a restart): the next worker exit settles it and refreshes
 */
export const graphModes=['refresh','timeout','restart'];

const fakeIndex=(outcome,seen)=>async(directory,_invocation,memory,_budget,record)=>{
  seen.push(outcome);
  if(outcome==='timeout'){
    record('codebase-memory-refresh-result',{status:'failed',project:memory.project,reason:'Error: Codebase Memory budget exhausted'});
    return {indexed:false,reason:'Error: Codebase Memory budget exhausted'};
  }
  const {execFileSync}=await import('node:child_process');
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:memory.workspace,encoding:'utf8'}).trim();
  writeFileSync(join(directory,'codebase-memory-head'),head);
  record('codebase-memory-refresh-result',{status:'indexed',project:memory.project});
  return {indexed:true,commit:head};
};

/** The worker started with a ready, indexed graph at the worktree's commit at that time. */
export function startGraph(directory,cwd,headBefore){
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'codebase-memory.json'),JSON.stringify({status:'ready',workspace:cwd}));
  writeFileSync(join(directory,'codebase-memory-index.json'),JSON.stringify({status:'indexed',project:codebaseMemoryProjectId(cwd),commit:headBefore}));
  writeFileSync(join(directory,'codebase-memory-head'),headBefore);
}

/** The commit hook ran after the Developer's commit, then the worker ended. Returns the refresh outcome in the order it was recorded. */
export async function afterDeveloperCommit(directory,invocation,cwd,mode,limits=DEFAULT_CODEBASE_MEMORY_LIMITS){
  const project=codebaseMemoryProjectId(cwd),memory={executable:process.execPath,workspace:cwd,project,cache:join(directory,'cache'),runtime:join(directory,'runtime')};
  const seen=[];
  if(mode==='restart'){
    // A runner that was working when the machine restarted: its state says running, and its process is gone.
    const runner=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
    await new Promise(accept=>runner.once('spawn',accept));
    writeInvocationRecord(directory,'codebase-memory-refresh',{status:'running',head:'',graphCommit:previouslyIndexedHead(directory),startedAt:Date.now(),pid:runner.pid});
    const gone=new Promise(accept=>runner.once('exit',accept));runner.kill('SIGKILL');await gone;
    // The restarted worker settles what it finds, then refreshes at its exit.
    const settled=await settleBackgroundRefresh(directory,0,limits,undefined,async()=>{},10);
    seen.push('settled:'+settled?.status);
    await runCommitRefresh(directory,invocation,memory,limits,fakeIndex('refresh',seen),process.pid);
    return seen;
  }
  await runCommitRefresh(directory,invocation,memory,limits,fakeIndex(mode,seen),process.pid);
  return seen;
}

export const refreshState=readRefreshState;
export const readStartup=directory=>JSON.parse(readFileSync(join(directory,'codebase-memory-index.json'),'utf8'));
export {reconcileRefreshState};
