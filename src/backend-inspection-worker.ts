import {attachWorkerJob} from './platform/windows-job.ts';
import {processIdentity} from './platform/process-identity.ts';
import {collectCodexCatalog} from './agents/codex-catalog.ts';
import {nativeFactoryToolNames} from './frontend/native-tools.ts';
import {collectCopilotCatalog} from './agents/copilot-catalog.ts';
import {collectClaudeCatalog} from './agents/claude-catalog.ts';
import type {BackendInspectionRequest} from './agents/backend-inspection.ts';

try{
 const identity=processIdentity(process.pid);
 if(!identity)throw Error('Probe identity is unavailable');
 attachWorkerJob(process.argv[2]!,process.pid,identity);
 const request=JSON.parse(process.argv[3]!) as BackendInspectionRequest;
 let catalog;
 if(request.cli==='codex')catalog=await collectCodexCatalog(request.command,nativeFactoryToolNames,request.timeoutMs,request.cwd,request.instructions);
 else if(request.cli==='claude')catalog=await collectClaudeCatalog(request.command,request.timeoutMs);
 else if(request.cli==='copilot'&&request.localAppData)catalog=await collectCopilotCatalog(request.command,request.localAppData,request.timeoutMs);
 else throw Error('Unsupported catalog inspection');
 await new Promise<void>((resolve,reject)=>process.stdout.write(JSON.stringify(catalog),error=>error?reject(error):resolve()));
 // Closing this process closes its non-inheritable kill-on-close job handle,
 // including any provider startup that could otherwise settle after cleanup.
 process.exit(0);
}catch(error){
 const invalid=error instanceof Error&&/^Invalid (Codex|Copilot|Claude) (account metadata|authentication metadata|model catalog(?: page| entry)?|catalog protocol response)$/.test(error.message);
 const skills=error instanceof Error&&error.message==='Captured native skill preflight failed';
 process.stdout.write(JSON.stringify({error:{code:skills?'invalid-skills':invalid?'invalid-catalog':'unavailable'}}),()=>process.exit(1));
}
