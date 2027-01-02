import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {ticketRelatedSteps,timedEvents} from '../../src/dashboard/dashboard-data.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {terminalEvents} from '../../src/work/temporal-workflow-reports.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

const mechanism='boundary: projection formatting';
const finding='projection.txt:1: The projection omits the required format';
const setup=`const fs=require('node:fs'),assert=require('node:assert/strict');
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();
  const input=fs.readFileSync(0,'utf8'),head=()=>git('rev-parse','HEAD');`;

export function contributionLeadCase(mode){
test(`contribution lead head: ${mode}`,{skip:herdrCoreSkip,timeout:180_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-contribution-lead-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');
  await git.command(repo,'config','core.autocrlf','false');
  writeFileSync(join(repo,'lead.txt'),'old\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const project={id:'p',repo,target:'main',maxRepairRounds:4,
    checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
  const id=randomUUID(),base=await git.target(project),owner=await git.create(project,id,join(root,'owner'));
  const instructions=captureInstructions(root),reviewed=[],triages=[];
  const keys=mode==='outside'?['projection','second','third']:mode==='noop'?['projection','second']:['projection'];
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:owner.path,instructions,
    executable:process.execPath,args:['-e',setup+script],timeoutMs:15000});
  const author={...role('lead',String.raw`
    if(input.includes('Repair evidence:\n')){
      fs.writeFileSync('name.txt','projection\n');git('add','name.txt');git('commit','-m','Name the projection');
      console.log(JSON.stringify({candidate:head()}));
    }else if(!input.includes('Returned contributions:\n')){
      console.log(JSON.stringify({candidate:head(),assignments:${JSON.stringify(keys)}.map(key=>({key,effect:'change',
        outcome:'Implement '+key,acceptance:['Write '+key+'.txt'],
        ...(${mode==='noop'}&&key==='second'?{dependencies:['projection']}:{})}))}));
    }else{
      const children=JSON.parse(input.split('Returned contributions:\n').at(-1));
      if(${mode==='outside'}){
        assert.match(input,/Findings marked outsideContribution belong to the lead Developer/);
        for(const child of children){assert.equal(child.verification.outsideContribution,true);git('cherry-pick',child.verification.candidate);}
        fs.writeFileSync('lead.txt','published\n');git('add','lead.txt');git('commit','-m','Address publishing finding');
      }else if(${mode!=='hold'&&mode!=='noop'}){
        const [child]=children;
        if(${mode==='empty'})assert.equal(child.assignment.integrated,true);
        else git('merge','--ff-only',child.assignment.candidate);
      }
      console.log(JSON.stringify({candidate:head()}));
    }`),stdin:'Assemble the projections.'};
  const verifier=role('verifier',String.raw`
    if(${mode!=='hold'})assert.equal(fs.readFileSync('lead.txt','utf8'),'published\n');
    if(${mode==='conflict'})assert.equal(fs.readFileSync('projection.txt','utf8'),'lead and helper\n');
    const once=${JSON.stringify(join(root,'lead-rejected'))},rejects=${mode==='collect'}&&!fs.existsSync(once);
    if(rejects)fs.writeFileSync(once,'');
    console.log(JSON.stringify({candidate:head(),pass:!rejects,findings:rejects?['lead.txt:1: Name the projection']:[],evidence:['Read the assembled source']}));`);
  let leadHead;
  const advanceLead=async()=>{
    assert.equal(leadHead,undefined);
    writeFileSync(join(owner.path,'lead.txt'),'published\n');
    if(mode==='empty'||mode==='conflict')writeFileSync(join(owner.path,'projection.txt'),mode==='empty'?'helper\n':'lead\n');
    await git.command(owner.path,'add','.');await git.command(owner.path,'commit','-m','Advance the lead draft');
    leadHead=await git.candidate(owner.path);
  };
  const childAuthors=new Set();
  const customized={...activities,
    prepareAssignments:async(...args)=>(await activities.prepareAssignments(...args)).map(child=>{
      childAuthors.add(child.invocation.id);
      const file=JSON.stringify(child.key+'.txt');
      return {...child,invocation:{...child.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',setup+String.raw`
        if(input.includes('Resolve the contribution merge with lead head')){
          const {verification}=JSON.parse(input.split('Repair evidence:\n').at(-1));
          assert.equal(git('rev-parse','MERGE_HEAD'),verification.base);
          fs.writeFileSync(${file},'lead and helper\n');git('add',${file});git('commit','--no-edit');
        }else if(${mode!=='noop'||child.key!=='projection'}){
          fs.appendFileSync(${file},'helper\n');git('add',${file});git('commit','-m','Write projection');
        }
        console.log(JSON.stringify({candidate:head()}));`]},review:{...child.review,...(mode==='noop'?{repair:false}:{}),invocation:{...child.review.invocation,
        nativeCopilot:false,executable:process.execPath,args:['-e',setup+String.raw`
          const scope=JSON.parse(input.split('Verification candidate:\n').at(-1));
          assert.equal(scope.candidate,head());git('merge-base','--is-ancestor',scope.base,scope.candidate);
          const published=fs.readFileSync('lead.txt','utf8')==='published\n';
          const findings=${mode==='noop'}&&!fs.existsSync(${file})?[${JSON.stringify(finding)}]:
            ${mode==='outside'}?['lead.txt:1: Publish the field for the projection']:
            ${mode==='hold'}||${mode==='repair'}&&!published?[${JSON.stringify(finding)}]:
            ${mode==='review'||mode==='conflict'}&&!published?['The lead field is missing']:[];
          console.log(JSON.stringify({candidate:head(),base:scope.base,pass:!findings.length,findings,
            ledger:findings.length?[{finding:1,class:${JSON.stringify(mechanism)},readingPoint:'projection reader'}]:[],evidence:['Read the projection and publisher'],
            ...(${mode==='collect'}&&!published?{followUps:[{kind:'wrong-result',note:'An empty projection prints null'}]}:{})}));`]}}};
    }),
    executeInvocation:async spec=>{
      const result=await activities.executeInvocation(spec);
      if(['review','empty','conflict'].includes(mode)&&childAuthors.has(spec.id)&&result.exitCode===0&&!leadHead)await advanceLead();
      if(mode==='repair'&&spec.directory.includes('developer-repair-1')&&spec.cwd!==owner.path&&result.exitCode===0&&!leadHead)await advanceLead();
      return result;
    },
    readContributionLead:async cwd=>{
      if(mode==='collect'&&!leadHead&&Context.current().info.workflowExecution.workflowId===id)await advanceLead();
      return activities.readContributionLead(cwd);
    },
    prepareSourceVerification:async(...args)=>{
      const bound=await activities.prepareSourceVerification(...args);
      if(args[3]&&!bound.finding){
        const assignment=suppliedAssignment(readInvocationInput(bound));
        assert.equal(assignment.base,args[1].base);
        assert.equal(assignment.assignment.base,args[1].base);
      }
      return bound;
    },
    readVerification:async(...args)=>{
      const review=await activities.readVerification(...args);
      if(args[0].cwd!==owner.path)reviewed.push(review);
      return review;
    },
    prepareOrchestratorTriage:async request=>{
      triages.push(request);
      const {context}=await activities.prepareOrchestratorTriage(request);
      const ruling={decision:'rule',title:'Use one projection format',mechanism,conservative:true,
        rule:'Render the value in its stored format.',readingPoint:'Use the projection formatter.',test:'Compare the rendered value with the stored format.',
        verifier:'Check the formatter output.',narrows:'Select the format implementation.',nowRejected:['Formatting twice'],nowAccepted:[],
        acceptanceLinesTouched:[],invariantsTouched:[],verifierScope:'Review the formatting once.',
        scope:{forms:['The stored format'],outOfScope:'Other formats are outside the projection.',risk:'ordinary'},
        changesPublicBehavior:false,problemSummary:'The projection formats the value twice.',proposalSummary:'Use the stored format.'};
      return {context,invocation:{...role('triage',`console.log(${JSON.stringify(JSON.stringify(ruling))});`),
        id:request.id,directory:request.directory}};
    },
    prepareRulingReview:async request=>({invocation:{...role('ruling-review',''),id:request.id,directory:request.directory}}),
    readRulingReview:async(directory,_context,_independent,{proposed,reviewed})=>{
      assert.ok(reviewed);
      assert.equal(directory,reviewed.directory);
      assert.notEqual(proposed.id,reviewed.id);
      return {verdict:'no-conflict',cleared:true,conflicts:[],citations:[],overrules:[]};
    },
  };
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});
  try{
      const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:customized});
      const client=new Client({connection:server.connection, namespace: server.namespace});
      await worker.runUntil(async()=>{
        const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],{
          invocation:verifier,base,project,repair:true,livePatches:livePatchIds,team:{id:'lead',outcome:'Assemble the projections',acceptance:['Preserve published values'],
            directory:join(root,'team'),project},...(mode==='hold'?{ticket:{intake:'fixture',key:'lead'},
              temporalRoute:{state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'}}:{}),
        }]});
        if(mode==='hold'){
          let terminal;
          const finished=handle.result().then(result=>{terminal={result};},error=>{terminal={error};});
          try{
            const deadline=Date.now()+55_000;
            let reports;
            while(!reports?.needs&&!terminal&&Date.now()<deadline){
              reports=await handle.query('workflowReports').catch(()=>undefined);
              if(!reports?.needs&&!terminal)await delay(100);
            }
            if(terminal?.error)throw terminal.error;
            const needs=reports?.needs;
            assert.equal(needs?.kind,'replan',`Expected a contribution hold in ${root}. ${JSON.stringify(terminal?.result??reports?.events)}`);
            assert.match(needs.reason,/^Contribution projection:/);
            assert.deepEqual(needs.findings,[finding]);
            assert.equal(needs.class,mechanism);
            assert.match(needs.ask.suggestions[0].amendment,/Render the value in its stored format/);
            assert.deepEqual(triages.map(item=>[item.verdicts,item.recurringClass]),[[[finding],mechanism]]);
            assert.deepEqual(reviewed.map(review=>review.status),['rejected','rejected']);
          }finally{
            if(!terminal)await handle.cancel();
          }
          await finished;
          return;
        }
        const result=await handle.result();
        if(mode==='noop'){
          assert.ok(reviewed.some(review=>review.candidate===base&&review.status==='rejected'));
          assert.equal(result.contributions[0].assignment,undefined);
          assert.equal(result.contributions[1].failure,'A required contribution has not passed independent verification');
          return;
        }
        assert.equal(result.verification?.pass,true,`Expected a passed lead review in ${root}. ${JSON.stringify(result)}`);
        assert.equal(triages.length,0);
        assert.deepEqual(result.contributions.map(child=>child.contribution.key),keys);
        if(mode==='outside'){
          assert.equal(reviewed.length,3);
          for(const child of result.contributions){
            assert.equal(child.verification.status,'rejected');
            assert.equal(child.verification.outsideContribution,true);
            assert.deepEqual(child.verification.findings,['lead.txt:1: Publish the field for the projection']);
            assert.equal(child.verification.ownerHold,undefined);
            assert.equal(child.assignment,undefined);
            assert.equal(child.repairs,0);
            assert.equal(child.repairHistory,undefined);
          }
        }else if(mode==='empty'){
          assert.deepEqual(result.contributions[0].assignment,{effect:'change',phase:'Contributed',candidate:leadHead,base:leadHead,integrated:true});
          const steps=ticketRelatedSteps(root,timedEvents(root,terminalEvents(result)));
          assert.deepEqual(steps.map(step=>step.verdict?.pass?'verified':step.note),
            ['reconciled onto lead head '+leadHead,'verified','closed as integrated']);
          assert.deepEqual(reviewed.map(review=>[review.base,review.status]),[[leadHead,'passed']]);
        }else{
          const first=mode==='collect'?[[base,'passed']]:mode==='repair'?[[base,'rejected']]:[];
          assert.deepEqual(reviewed.map(review=>[review.base,review.status]),[...first,[leadHead,'passed']]);
          assert.equal(result.contributions[0].assignment.base,leadHead);
          assert.equal(result.contributions[0].repairKinds?.verifier??0,mode==='repair'?1:0);
          assert.equal(result.contributions[0].repairKinds?.merge??0,mode==='conflict'?1:0);
          // #1146: the review on the newer lead said nothing about it, and the lead's own first review was rejected after that.
          if(mode==='collect'){
            assert.equal(result.repairs,1);
            assert.deepEqual(result.followUps,['An empty projection prints null']);
          }
          if(mode==='conflict'){
            const [attempt]=result.contributions[0].repairHistory.attempts;
            assert.deepEqual([attempt.kind,attempt.base,attempt.verification.status],['merge',leadHead,'rejected']);
          }
        }
        if(mode==='review')await Worker.runReplayHistory(await factoryWorkflows(),await handle.fetchHistory(),id);
      });
  }finally{await connection.close();}
});
}
