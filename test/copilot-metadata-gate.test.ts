import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeCopilotMetadataGate} from './live/copilot-metadata-gate.ts';
import {inspectWorkerJob} from '../src/windows-job.ts';
import {processIdentity} from '../src/process-identity.ts';

test('metadata gate removes the initial prompt and rejects other prompt/entrypoint forms before native entry',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-metadata-gate-')),native=join(root,'native.mjs'),marker=join(root,'native-args.json');
 const gateRoot=join(root,'gate'),receipt=join(gateRoot,'launch.json');
 writeFileSync(native,`import {writeFileSync,existsSync} from 'node:fs';
  writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv.slice(2)));
  const wait=setInterval(()=>{if(existsSync(${JSON.stringify(receipt)}))clearInterval(wait);},10);`);
 const session=randomUUID(),binding={session,reasoning:'high' as const};
 const gate=writeCopilotMetadataGate(gateRoot,{executable:process.execPath,args:[native]},binding);
 const supervisor=join(root,'supervisor.mjs');
 writeFileSync(supervisor,`
  import {attachWorkerJob} from ${JSON.stringify(new URL('../src/windows-job.ts',import.meta.url).href)};
  import {processIdentity} from ${JSON.stringify(new URL('../src/process-identity.ts',import.meta.url).href)};
  import {execFileSync} from 'node:child_process';
  attachWorkerJob(process.argv[2],process.pid,processIdentity(process.pid));
  try{execFileSync(${JSON.stringify(gate.command.executable)},[...${JSON.stringify(gate.command.args)},...JSON.parse(process.argv[3])],{windowsHide:true,timeout:4000,stdio:'pipe'});process.exit(0);}
  catch{process.exit(1);}
 `);
 const valid=['--model','gpt-6-luna','--reasoning-effort','high','--session-id',session,'--plugin-dir',root,'-i','This prompt must never reach the native CLI'];
 const probe=async(args:string[])=>{
  const id=randomUUID();let code=0;
  try{await promisify(execFile)(process.execPath,[supervisor,id,JSON.stringify(args)],{windowsHide:true,timeout:7000});}
  catch(error){code=Number((error as {code?:unknown}).code)||1;}
  finally{assert.equal(inspectWorkerJob(id),-1,'The contained probe and all native descendants must stop');}
  return code;
 };
 for(const args of [[],[...valid,'-p','extra'],[...valid,'--prompt','extra'],[...valid,'--interactive','extra'],[...valid,'-i','second'],[...valid,'--trust-folder'],
  [...valid,'--model','other'],[...valid,'--'],valid.map(arg=>arg==='high'?'max':arg)]){
  assert.notEqual(await probe(args),0);assert.equal(existsSync(marker),false,'Rejected arguments must not enter the native executable');
 }
 const wrongSession=[...valid];wrongSession[wrongSession.indexOf('--session-id')+1]=randomUUID();
 assert.notEqual(await probe(wrongSession),0,'A resumed metadata entry must bind the exact checkpoint session');
 assert.equal(existsSync(marker),false,'A different session must not enter the native executable');
 const wrongEffort=[...valid];wrongEffort[wrongEffort.indexOf('--reasoning-effort')+1]='low';
 assert.notEqual(await probe(wrongEffort),0,'A resumed metadata entry must bind the expected effort tuple');
 assert.equal(existsSync(marker),false,'A different effort must not enter the native executable');
 assert.equal(await probe(valid),0);
 const forwarded=JSON.parse(readFileSync(marker,'utf8'));
 assert.deepEqual(forwarded,valid.slice(0,-2));assert.ok(!forwarded.includes('-i'));
 const launched=JSON.parse(readFileSync(receipt,'utf8'));
 assert.equal(launched.initialPromptRemoved,true);assert.equal(launched.reasoning,'high');assert.equal(launched.session,session);
 assert.equal(launched.promptSha256,createHash('sha256').update(valid.at(-1)!).digest('hex'));
 assert.notEqual(processIdentity(launched.wrapperPid),launched.wrapperIdentity);
 assert.notEqual(processIdentity(launched.nativePid),launched.nativeIdentity);
});

test('metadata planning admits its exact workspace and strips prompt and trust options',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-metadata-plan-'));
 const workspace=join(root,'workspace'),other=join(root,'other');
 mkdirSync(workspace);mkdirSync(other);
 const session=randomUUID(),directory=join(root,'gate'),native=join(root,'provider.mjs'),marker=join(root,'argv.json');
 writeFileSync(native,`import {writeFileSync,existsSync} from 'node:fs';
  writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv.slice(2)));
  const deadline=setTimeout(()=>process.exit(2),1800);
  const wait=setInterval(()=>{if(existsSync(${JSON.stringify(join(directory,'launch.json'))})){clearInterval(wait);clearTimeout(deadline);}},10);`);
 const gate=writeCopilotMetadataGate(directory,{executable:process.execPath,args:[native]},
  {session,reasoning:'low',planningWorkspace:workspace});
 const args=['--model','gpt-6-luna','--reasoning-effort','low','--session-id',session,'--plugin-dir',root];
 const prompt=['-i','This prompt must never reach the native CLI'];
 const probe=(cwd:string,flags:string[])=>promisify(execFile)(gate.command.executable,[...gate.command.args,...args,...flags,...prompt],
  {cwd,windowsHide:true,timeout:3000});
 await assert.rejects(probe(other,['--trust-folder']));
 await assert.rejects(probe(workspace,[]));
 await assert.rejects(probe(workspace,['--trust-folder','--trust-folder']));
 assert.equal(existsSync(marker),false,'Planning must reject the wrong cwd or an altered trust flag before provider entry');
 await probe(workspace,['--trust-folder']);
 assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),args);
});

test('metadata Verifier preserves exactly the production tool exclusions',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-metadata-review-'));
 const directory=join(root,'gate'),native=join(root,'provider.mjs'),marker=join(root,'argv.json');
 writeFileSync(native,`import {writeFileSync,existsSync} from 'node:fs';
  writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv.slice(2)));
  const deadline=setTimeout(()=>process.exit(2),1800);
  const wait=setInterval(()=>{if(existsSync(${JSON.stringify(join(directory,'launch.json'))})){clearInterval(wait);clearTimeout(deadline);}},10);`);
 const session=randomUUID(),binding={session,reasoning:'low' as const,excludeReviewTools:true as const};
 const gate=writeCopilotMetadataGate(directory,{executable:process.execPath,args:[native]},binding);
 const args=['--model','gpt-6-luna','--reasoning-effort','low','--session-id',session,'--plugin-dir',root];
 const exact=['--excluded-tools','task','write_agent'];
 const probe=(flags:string[])=>promisify(execFile)(gate.command.executable,
  [...gate.command.args,...args,...flags,'-i','This prompt must never reach the native CLI'],{windowsHide:true,timeout:7000});
 for(const flags of [[],exact.slice(0,-1),[...exact,'view'],[...exact,...exact]])await assert.rejects(probe(flags));
 assert.equal(existsSync(marker),false);
 await probe(exact);
 assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),[...args,...exact]);
});
