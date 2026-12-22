import './require-harness.ts';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
// The crucible.cmd and PowerShell startup path is a Windows operation; Linux supports development only.
const windowsPowerShellStartup=process.platform!=='win32'&&'PowerShell Orchestrator startup is a Windows operation';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,rmSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../src/platform/process-identity.ts';
import {hc,projectStartupFixture,until} from './native-launch-environment-fixture.ts';

test('PowerShell and hosted startup converge on one Orchestrator in both launch orders',{skip:herdrCoreSkip||windowsPowerShellStartup},async t=>{
 const {repo,store,project,draft,hold,preflightHold,preflightEntered,originalWorker,start,transcript,detach,observeCoreOwners,owners,coreState}=
  await projectStartupFixture(t,'replacement-fixture');
 const priorViewer=await start(repo,'-Yolo');
 try{await transcript(priorViewer);}finally{await observeCoreOwners();}
 const recovered=store.nativeFrontends(project.id)[0]!;
 assert.equal(recovered.id,draft.id);
 const recoveredTerminal=recovered.native!.owner!.terminal!;
 await detach(priorViewer);

 const recoveredCore=owners.get(recoveredTerminal)!;
 assert.equal((await hc('get','--json',recoveredTerminal)).pid,recoveredCore.pid);
 assert.equal(processIdentity(recoveredCore.pid),recoveredCore.identity);
 await hc('kill','--json',recoveredTerminal);
 await until(async()=>(await hc('get','--json',recoveredTerminal)).state==='finished'&&!store.nativeFrontends(project.id).length);
 rmSync(preflightEntered,{force:true});
 writeFileSync(preflightHold,'external');
 const externalRecovery=await start(repo);
 let hostedRecovery:string;
 try{
  await until(()=>existsSync(preflightEntered));
  hostedRecovery=await start(repo,'-InsideHerdr','-Yolo');
  // A second launcher used to reach preflight and claim its own terminal while the first was held.
  const deadline=Date.now()+5000;
  while(Date.now()<deadline&&!store.nativeFrontends(project.id).length)await delay(50);
 }finally{
  rmSync(preflightHold);
  await observeCoreOwners();
 }
 const mixedTranscripts=await Promise.all([externalRecovery,hostedRecovery].map(transcript));
 const shared=store.nativeFrontends(project.id)[0];
 assert.ok(shared);
 const sharedTerminal=shared.native!.owner!.terminal!;
 assert.notEqual(sharedTerminal,hostedRecovery);
 for(const output of mixedTranscripts)assert.ok(output.includes('Fixture Orchestrator '+sharedTerminal),output);
 for(const viewer of [externalRecovery,hostedRecovery])await detach(viewer);
 assert.deepEqual(store.intake(draft.id),shared);
 await hc('kill','--json',sharedTerminal);
 await until(async()=>(await hc('get','--json',sharedTerminal)).state==='finished'&&!store.nativeFrontends(project.id).length);
 rmSync(preflightEntered);
 writeFileSync(preflightHold,'hosted');
 const hostedFirst=await start(repo,'-InsideHerdr','-Yolo');
 let externalFollower:string;
 try{
  await until(()=>existsSync(preflightEntered));
  externalFollower=await start(repo);
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
   const launched=(await hc('ls','--json','--label','factory-state='+coreState)).terminals;
   assert.equal(launched.length,0,'PowerShell must wait for the hosted startup before dispatching a Core terminal');
   assert.equal((await hc('get','--json',externalFollower)).state,'live',(await hc('read','--json',externalFollower)).text);
   await delay(50);
  }
 }finally{
  rmSync(preflightHold);
  await observeCoreOwners();
 }
 const hostedTranscripts=await Promise.all([hostedFirst,externalFollower].map(transcript));
 for(const output of hostedTranscripts)assert.ok(output.includes('Fixture Orchestrator '+hostedFirst),output);
 const resumed=store.nativeFrontends(project.id)[0];
 assert.ok(resumed);assert.equal(resumed.id,draft.id);
 assert.equal(resumed.native?.owner?.terminal,hostedFirst);
 assert.deepEqual(resumed.native?.backendCommand?.args,[]);
 assert.deepEqual(store.temporalAdmissionControl(draft.id),hold);
 await detach(externalFollower);
 assert.deepEqual(store.intake(draft.id),resumed);
 assert.deepEqual(store.runnerOwner(),originalWorker);
});
