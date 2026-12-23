import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {fileURLToPath} from 'node:url';
import {GitDelivery} from '../../src/project/git.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {parseProjectChecks,projectCheckInvocations} from '../../src/project/project.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

// Live run: the host lost power while a goal's required check ran. The wrapper of the check was gone and no result was recorded, so the
// restarted worker observed the check as interrupted without a result. A check whose process vanished runs again as a fresh invocation
// of the same candidate; it does not count as a failed check, and the review that passed stands.
async function run(t,{vanishes,recorded=false}){
  const root=mkdtempSync(join(tmpdir(),'hf-vanished-check-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'base.txt'),'base');await command('add','.');await command('commit','-m','base');
  const head="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const project={id:'vanished',repo,target:'main',checks:[{name:'system',kind:'test',executable:process.execPath,args:['-e','process.exit(0)']}],maxRepairRounds:1};
  const base=await git.target(project),queue=randomUUID();
  const workspace=await git.create(project,randomUUID(),join(root,'workspace'));
  const role=(name,body)=>({id:randomUUID(),directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',head+body],timeoutMs:90000});
  const assignment=[role('developer',"fs.writeFileSync('change.txt','change');git('add','.');git('commit','-m','candidate');"),[],
    {invocation:role('verifier',"console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['reviewed']}));"),base,project,repair:true,...(recorded?{livePatches:livePatchIds}:{})}];
  const checkRuns=[];
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const workflowsPath=fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url));
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue:queue,...await factoryWorkflows(),activities:{...activities,
    // The check is a contained wrapper in production; here its process either vanishes or passes.
    executeInvocation:async spec=>{
      if(!spec.checkName)return executeFixtureCommand(spec);
      checkRuns.push(spec);
      mkdirSync(spec.directory,{recursive:true});
      if(checkRuns.length<=vanishes)return {state:'interrupted',directory:spec.directory};
      writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,exitCode:0}));
      return {state:'completed',directory:spec.directory,exitCode:0};
    },stopInvocation:async()=>'stopped'}});
  const client=new Client({connection:server.connection,namespace:server.namespace});
  return worker.runUntil(async()=>{
    const handle=await client.workflow.start('invocationProof',{workflowId:queue,taskQueue:queue,args:assignment});
    const result=await server.connection.withDeadline(Date.now()+60_000,()=>handle.result());
    await Worker.runReplayHistory({workflowsPath},await handle.fetchHistory(),queue);
    return {result,checkRuns,report:await handle.query('workflowReports'),history:await handle.fetchHistory()};
  });
}

test('a required check whose process vanished runs again as a new invocation and the review stands',{timeout:120_000},async t=>{
  const {result,checkRuns,report}=await run(t,{vanishes:1});
  assert.equal(result.verification?.pass,true,JSON.stringify(result.verification));
  assert.equal(checkRuns.length,2,'the check ran again once');
  assert.notEqual(checkRuns[1].id,checkRuns[0].id,'the vanished invocation is fenced by a new identity');
  assert.equal(checkRuns[1].cwd,checkRuns[0].cwd,'on the same candidate workspace');
  assert.ok(!report.events.some(event=>event.stage==='CheckFailed'),'a vanished process is not a failed check');
});

// #920: the decision to run a vanished check again comes from the Review input when the preparing Activity recorded it (no marker), else from the marker.
for(const recorded of [true,false])test('the rerun of a vanished check is decided '+(recorded?'by the recorded Review input, without a patch marker':'by the patch marker of a Review without one'),{timeout:120_000},async t=>{
  const {result,checkRuns,history}=await run(t,{vanishes:1,recorded});
  assert.equal(result.verification?.pass,true);
  assert.equal(checkRuns.length,2);
  const markers=history.events.flatMap(event=>event.markerRecordedEventAttributes?.markerName==='core_patch'
    ?[Buffer.from(event.markerRecordedEventAttributes.details?.['patch-data']?.payloads?.[0]?.data??'').toString().match(/"id":"([^"]+)"/)?.[1]]:[]);
  assert.equal(markers.includes('rerun-vanished-check'),!recorded,String(markers));
});

test('a check that vanishes again and again is bounded and ends as an unavailable check, not a hang',{timeout:120_000},async t=>{
  const {result,checkRuns}=await run(t,{vanishes:99});
  assert.equal(result.verification?.pass,false);
  assert.ok(checkRuns.length>=2&&checkRuns.length<=4,'the relaunches are bounded: '+checkRuns.length);
});

// The receipt of a check that ran again names the relaunched invocation as its execution. Publication and reuse validate the receipt
// against the required check, so a relaunch that did not match the check's contract blocked a goal whose checks had all passed.
test('the receipt of a relaunched check matches the required check, with or without a shared-resource admission',async()=>{
  const {suffixedArtifactDirectory}=await import('../../src/work/temporal-planning-artifact.ts');
  for(const checkAdmission of [undefined,{}]){
    const directory=join(tmpdir(),'hf-vanished-receipt','check-0');
    const spec={id:'check-0',directory,cwd:tmpdir(),executable:process.execPath,args:['-v'],timeoutMs:1000,checkName:'check',...(checkAdmission?{checkAdmission}:{})};
    const suffix='-vanished-'+randomUUID();
    const execution={...spec,id:spec.id+suffix,directory:suffixedArtifactDirectory(directory,suffix)};
    assert.equal(activities.matchingCheckExecution(spec,execution),true,JSON.stringify({checkAdmission}));
    const receipt={invocation:spec.id,candidate:'c',base:'b',policyHash:'p',state:'completed',exitCode:0,directory:execution.directory,execution};
    const refusal=await activities.checkReuseRefusal(spec,receipt,'c','b','p');
    assert.notEqual(refusal,'the retained execution does not match the check',JSON.stringify({checkAdmission}));
    // Anything else under the check's name is another execution.
    const other=id=>({...execution,id:spec.id+id,directory:suffixedArtifactDirectory(directory,id)});
    assert.equal(activities.matchingCheckExecution(spec,{...execution,args:['-e','1']}),false,'changed args');
    assert.equal(activities.matchingCheckExecution(spec,{...execution,directory:join(tmpdir(),'elsewhere','check-0')}),false,'another directory');
    assert.equal(activities.matchingCheckExecution(spec,{...execution,directory:directory+'-vanished-'+randomUUID().replace(/.$/,'0')}),false,'a directory not derived from the suffix');
    for(const bad of ['-vanished-','-vanished-/../x','-vanished-abc','-vanished-'+randomUUID()+'-x','-vanished-'+randomUUID().toUpperCase()])
      assert.equal(activities.matchingCheckExecution(spec,other(bad)),false,'malformed suffix '+bad);
  }
});

test('a receipt recorded before #856 still matches an environment check rebuilt by the current code',()=>{
  const {checks}=parseProjectChecks({checks:[{name:'unit',executable:process.execPath,args:['-e','0']},
    {name:'smoke',environment:'staging',executable:process.execPath,args:['-e','0']}],
    environments:[{name:'staging',purpose:'Staging',level:'unattended',probe:{executable:process.execPath,args:['-e','0']}}]});
  const [,spec]=projectCheckInvocations({id:'dev',directory:join(tmpdir(),'hf-env-receipt'),cwd:tmpdir()},checks,1000);
  // Frozen from the invocation origin/main builds for the same project (before #856): exactly these keys and values, so any added field fails.
  const directory=join(tmpdir(),'hf-env-receipt');
  const recorded={id:'dev-check-1',directory:join(directory,'check-1'),cwd:tmpdir(),executable:process.execPath,
    args:[spec.args[0],JSON.stringify({environment:'staging',level:'unattended',probe:{executable:process.execPath,args:['-e','0']},
      command:{executable:process.execPath,args:['-e','0']}})],
    timeoutMs:1000,checkName:'smoke',checkTier:'full'};
  assert.match(spec.args[0],/environment-check-cli\.ts$/);
  assert.deepEqual(JSON.parse(JSON.stringify(spec)),recorded);
  assert.equal(activities.matchingCheckExecution(spec,recorded),true);
});
