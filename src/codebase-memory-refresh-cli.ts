import {dirname} from 'node:path';
import {readMvpHookPolicy} from './guard/mvp-hook.ts';
import {logRefresh,runCommitRefresh} from './memory/codebase-memory-refresh.ts';

// Detached by the PostToolUse hook after a Developer's commit: node codebase-memory-refresh-cli <policy.json>
const path=process.argv[2];
try{
 if(!path)throw Error('Missing task-bound factory policy');
 const policy=readMvpHookPolicy(path);
 if(!policy.codebaseMemory||!policy.refreshCodebaseMemory)throw Error('This invocation does not refresh a graph');
 await runCommitRefresh(dirname(dirname(path)),policy.invocation,policy.codebaseMemory);
}catch(error){
 process.stderr.write('Codebase Memory refresh failed: '+String(error)+'\n');process.exitCode=1;
 if(path)logRefresh(dirname(dirname(path)),'runner failed: '+String((error as Error)?.stack??error).slice(0,2000));
}
