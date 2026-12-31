// @ts-check
import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {FactoryStore} from '../../src/store.ts';
import {addGateSetup,openTickets} from '../../src/work/tickets.ts';
import {reviewedCandidate} from '../../src/checks/invariant-verdict.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {loadProject} from '../../src/project/project.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {captureGoalManifest} from '../../src/temporal/goal-preparation.ts';
import {ensureTemporalRoute} from '../../src/project/temporal-route.ts';
import {caseOutcome} from '../case-fixture.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService(activities);
const shell="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
const commands={
  failure:{executable:process.execPath,args:['-e',"console.error('fixture assertion failed');process.exit(7)"]},
  repair:{executable:process.execPath,args:['-e',"if(require('node:fs').readFileSync('feature.txt','utf8')!=='fixed'){console.error('fixture assertion failed');process.exit(7)}"]},
  missing:{executable:'crucible-nonexistent-gate-fixture',args:[]},
  deadline:{executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:1000},
  mutation:{executable:process.execPath,args:['-e',`
    const files=JSON.parse(process.env.HERDR_MUTATION_FILES);
    if(JSON.stringify(files)!=='["feature.txt"]')process.exit(9);
    const {HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate}=process.env;
    if(require('node:child_process').execFileSync('git',['diff','--name-only',base,candidate],{encoding:'utf8'}).trim()!=='feature.txt')process.exit(8);
    console.log(JSON.stringify(['feature.txt: replace equality','feature.txt: invert condition']));
  `]},
  passing:{executable:process.execPath,args:['-e','process.exit(0)']},
};
const expected={
  failure:/fixture assertion failed/,
  missing:/crucible-nonexistent-gate-fixture/i,
  deadline:/deadline|time limit/i,
  mutation:/replace equality[\s\S]*invert condition/,
  environment:/fixture assertion failed/,
};

for(const mode of /** @type {const} */ (['failure','missing','deadline','mutation','passing','repair','environment'])){
  test(`candidate gates decide whether to start the Verifier (${mode})`,{skip:herdrCoreSkip,timeout:90_000},async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-deterministic-gates-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const repo=join(root,'repo');
    mkdirSync(repo);
    const git=new GitDelivery();
    const config=join(repo,'crucible.json');
    writeFileSync(config,JSON.stringify({id:'fixture',repo:'.',target:'main',cleanChecks:false,maxRepairRounds:mode==='repair'?3:1,
      checks:mode==='environment'?[{name:'unit',...commands.passing},{name:'system',environment:'staging',...commands.failure}]
        :[{name:'project test',tier:'full',...(mode==='mutation'?commands.passing:commands[mode])}],
      ...(mode==='environment'?{environments:[{name:'staging',purpose:'Staging',level:'unattended',probe:commands.passing}]}:{}),
      ...(mode==='mutation'?{mutation:commands.mutation}:{})}));
    const command=(/** @type {string[]} */ ...args)=>git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args);
    await command('init','-b','main');
    await command('add','.');
    await command('commit','-m','Initial checks');
    // The controlled Node Developer commits through Git inside a real ticket worktree.
    await git.command(repo,'config','user.name','Fixture');
    await git.command(repo,'config','user.email','fixture@example.invalid');
    const project=loadProject(config),base=await git.target(project),id=randomUUID();
    const worktree=await git.create(project,id,join(root,'work'));
    const spec=(/** @type {string} */ name,/** @type {string} */ body)=>({id:id+'-'+name,directory:join(root,name),
      cwd:worktree.path,executable:process.execPath,args:['-e',shell+body],timeoutMs:20_000});
    const author=spec('developer',`
      const repair=fs.existsSync('feature.txt');
      if(repair){
        const prompt=fs.readFileSync(0,'utf8');
        require('node:assert/strict').match(prompt,/project test did not pass .exit code 7.[\\s\\S]*fixture assertion failed/);
      }
      fs.writeFileSync('feature.txt',repair?'fixed':'candidate');git('add','feature.txt');git('commit','-m','Candidate');
    `);
    const verifier=spec('verifier',`
      const input=fs.readFileSync(0,'utf8');
      if(!input.includes('Treat behavior established by their results as settled'))process.exit(13);
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['Feature read']}));
    `);
    const service=await startTemporal(),client=new Client({connection:service.connection,namespace:service.namespace});
    await service.run(async()=>{
      const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:service.taskQueue,
        args:[author,[],{invocation:verifier,base,project,repair:true}]});
      try{
        const result=await handle.result();
        if(mode==='passing'||mode==='repair'){
          assert.equal(result.verification.pass,true);
          const {stdin}=JSON.parse(readFileSync(join(result.verification.directory,'invocation.json'),'utf8'));
          const context=reviewedCandidate(stdin);
          assert.equal(context?.deterministicGate,true);
          assert.ok(Array.isArray(context.checks));
          assert.deepEqual(context.checks.map(({name,tier,exitCode})=>({name,tier,exitCode})),
            [{name:'project test',tier:'full',exitCode:0}]);
          if(mode==='repair'){
            const {events}=await handle.query('workflowReports');
            const rejected=events.findIndex((/** @type {{stage:string}} */ event)=>event.stage==='CheckFailed');
            const verified=events.findIndex((/** @type {{stage:string}} */ event)=>event.stage==='Verifying');
            assert.ok(rejected>=0&&verified>rejected);
            assert.equal(events.slice(0,verified).filter((/** @type {{stage:string}} */ event)=>event.stage==='Working').length,2);
            assert.deepEqual(result.repairKinds,{verifier:0,check:1,merge:0});
          }
        }else{
          assert.equal(result.verification.pass,false);
          assert.match(result.verification.findings.join('\n'),expected[mode]);
          assert.match(result.verification.findings.join('\n'),/Required check (project test|mutation|system) did not pass \(exit code/);
          if(mode==='environment'){
            // The gate stage runs environment checks too: its failure records the escaped defect, as a finding of its own, so the output tail never truncates it.
            const note=result.verification.findings.find((/** @type {string} */ finding)=>finding.startsWith('Escaped defect'));
            assert.ok(note,result.verification.findings.join('\n'));
            assert.match(note,/^Escaped defect: environment check system \(staging\) failed although every local check passed on this candidate \(unit\)\./);
            assert.match(note,/\.factory\/lessons\.md/);
            assert.doesNotMatch(note,/FOLLOW-UP/);
          }
          const history=await handle.fetchHistory();
          assert.ok(!history.events?.some(event=>event.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId?.includes('/review/')));
          assert.equal(existsSync(verifier.directory),false);
        }
      }catch(error){
        await handle.terminate('Fixture stopped').catch(()=>undefined);
        throw error;
      }
    });
  });
}


// Keep the goal workflow and persisted intake plan real. The activities supply deterministic
// receipts so the test observes dependency admission without starting a role CLI.
const setupBase='1'.repeat(40);
const setupPrepared=Promise.withResolvers(),releaseSetup=Promise.withResolvers();
/** @type {string[]} */
const dispatchOrder=[];
const setupService=sharedTemporalService({
  readGoalPlan:activities.readGoalPlan,
  readGoalConcurrency:()=>2,
  acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
  acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
  /** @param {Parameters<typeof activities.prepareGoalOutcome>} args */
  prepareGoalOutcome:async(...args)=>{
    const [,item,,,,setupCommit]=args;
    dispatchOrder.push(item.key);
    if(item.gateSetup){
      setupPrepared.resolve(undefined);
      await releaseSetup.promise;
    }else assert.equal(setupCommit,setupBase);
    const spec={id:item.key,directory:item.key,cwd:item.key,executable:'node',args:[]};
    return [spec,[],{invocation:{...spec,id:item.key+'-review',directory:item.key+'-review'},
      base:setupBase,project:{id:'fixture',repo:'repo',target:'main',checks:[]},deliver:true}];
  },
  executeInvocation:(/** @type {{directory:string}} */ spec)=>({state:'completed',exitCode:0,directory:spec.directory}),
  reviewCandidate:(/** @type {unknown} */ _spec,/** @type {string} */ base)=>({candidate:base}),
  readDeliveryBase:()=>setupBase,
  preparePolicy:()=>({checks:[],policyHash:'fixture'}),
  readVerification:(/** @type {{directory:string}} */ spec,/** @type {string} */ candidate,/** @type {string} */ base)=>({candidate,base,status:'passed',pass:true,findings:[],evidence:[],directory:spec.directory}),
  /** @param {Parameters<typeof activities.prepareAggregateGoalReview>} args */
  prepareAggregateGoalReview:(...args)=>({
    invocation:{id:args[5],directory:'aggregate',cwd:'aggregate',executable:'node',args:[]},
    candidate:setupBase,target:setupBase,fingerprint:args[2],
  }),
  /** @param {Parameters<typeof activities.readAggregateGoalReview>} args */
  readAggregateGoalReview:(...args)=>({status:'passed',pass:true,repairable:false,
    candidate:args[1].candidate,fingerprint:args[1].fingerprint,findings:[],evidence:[],directory:args[2]}),
});

test('the goal waits for delivered setup before preparing its feature ticket',{timeout:90_000},async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-setup-order-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'fixture',repo:join(state,'repo'),target:'main',bootstrap:/** @type {const} */ (true),checks:[]};
  mkdirSync(project.repo);
  await new GitDelivery().command(project.repo,'init','-b','main');
  const draft=store.createIntake(project.id,'Export a file',{project,instructions:{directory:state,revision:'fixture'},
    brief:{outcome:caseOutcome('Export a file','The file has a header'),acceptance:['The file has a header'],dependencies:[]}});
  ensureTemporalRoute(store,project);
  const intake=addGateSetup(store,draft,project);
  await openTickets(store,intake.id);
  const manifest=await captureGoalManifest(store,intake.id,intake.revision,state);
  const service=await setupService(),client=new Client({connection:service.connection,namespace:service.namespace});
  await service.run(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:randomUUID(),taskQueue:service.taskQueue,
      args:[manifest]});
    const finished=handle.result();
    try{
      await Promise.race([setupPrepared.promise,finished.then(()=>assert.fail('The goal finished before setup preparation'))]);
      assert.deepEqual(dispatchOrder,['gate-setup']);
      const control=await handle.query('controlState');
      assert.deepEqual(control.waitingFor.map((/** @type {{outcome:string}} */ item)=>item.outcome),['outcome']);
      releaseSetup.resolve(undefined);
      const result=await finished;
      assert.deepEqual(dispatchOrder,['gate-setup','outcome']);
      assert.deepEqual(result.outcomes.map((/** @type {{status:string}} */ item)=>item.status),['Delivered','Delivered']);
    }catch(error){
      releaseSetup.resolve(undefined);
      await handle.terminate('Fixture stopped').catch(()=>undefined);
      throw error;
    }
  });
});
