import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {applyCasePlanning,assertCaseDispatch,caseBriefIdentity,caseTickets,missingCaseTicket} from '../src/checks/case-dispatch.ts';
import {briefCaseList,closedCaseBlock,formatCaseBlock,omitCaseBlocks,withoutCaseBlocks} from '../src/checks/closed-cases.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE,suppliedAssignment} from '../src/checks/invariant-verdict.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {startRoutedAssignment} from '../src/temporal/assignment-client.ts';
import {prepareRootAssignment} from '../src/temporal/root-assignment.ts';

const cases=[{id:'empty',text:'An empty report shows zero rows.'}];
const block=formatCaseBlock(cases);

async function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-cases-')),repo=join(root,'repo');
  mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Initial report');
  const project={id:'fixture',repo,target:'main',tracker:{type:'github' as const,repo:'example/reports'},checks:[{name:'report',kind:'test' as const,executable:process.execPath,args:['--version']}]};
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  return {root,project,store,base:await git.target(project),instructions:captureInstructions(root)};
}

test('planning.requireCaseBlock accepts booleans and rejects invalid settings',()=>{
  const project={id:'fixture',repo:'.',target:'main',bootstrap:true,checks:[]};
  const load=(planning:unknown)=>loadProject(join(tmpdir(),'crucible.json'),JSON.stringify({...project,planning}));
  assert.deepEqual(load({requireCaseBlock:false}).planning,{requireCaseBlock:false});
  assert.deepEqual(load({requireCaseBlock:true}).planning,{requireCaseBlock:true});
  for(const planning of [null,[],{requireCaseBlock:'false'},{unknown:true}])assert.throws(()=>load(planning),/planning.requireCaseBlock/);
});

test('planning retains an answered ticket and only asks about a different unresolved ticket',()=>{
  const brief={outcome:'Adjust the report and export',acceptance:['Report total','Export total'],dependencies:[]};
  const report={key:'report',outcome:'Adjust the report',acceptance:['Report total'],covers:[0],dependencies:[]};
  const exported={key:'export',outcome:'Adjust the export',acceptance:['Export total'],covers:[1],dependencies:[]};
  const project={repo:'.',tracker:{type:'none' as const}};
  const draft={id:'goal',brief,plan:[report,exported],messages:[{role:'user' as const,content:'Adjust the report and export.'}]};
  const reply={brief,plan:[report,exported],message:'What should the report show?',notes:'Retained notes',ready:false,start:false,caseQuestion:'report'};
  const asked=applyCasePlanning(project,draft,reply);
  const history={...draft,...asked,messages:[...draft.messages,{role:'assistant' as const,content:asked.message},{role:'user' as const,content:cases[0]!.text}]};
  const [reportTicket,exportTicket]=caseTickets(project,draft);
  const held=applyCasePlanning(project,history,reply);
  assert.equal(held.caseHold?.exhausted,true);
  assert.deepEqual(held.caseAnswers,[{identity:reportTicket!.identity,answer:cases[0]!.text}]);
  const repeated=applyCasePlanning(project,{...history,...held},reply);
  assert.equal(repeated.ownerPending,true);
  const withCases={...report,outcome:report.outcome+'\n\n'+block};
  const next=applyCasePlanning(project,{...history,...held},{...reply,message:'What should the export show?',caseQuestion:'export',plan:[withCases,exported]});
  assert.equal(next.caseHold?.key,exportTicket!.identity);
  assert.equal(next.caseHold?.exhausted,undefined);
  const optional=applyCasePlanning({...project,planning:{requireCaseBlock:false}},history,{...reply,ready:true,start:true,caseQuestion:undefined});
  assert.equal(optional.ready,true);
  assert.equal(optional.caseHold,undefined);
});

test('a settled plan is its own case list, and only an open question asks the owner, by the ticket\'s name (portal faults 94, 210 and 408)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-settled-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const acceptance=['percentOff(200, 150) returns 25.','percentOff(0, 5) returns 0.'];
  const listed=acceptance.map((text,index)=>({id:`acceptance-${index+1}`,text}));
  for(const [tracker,url] of [[{type:'github',repo:'example/reports'},'https://github.com/example/reports/issues/41'],
    [{type:'azure-devops',organization:'https://dev.azure.com/example',project:'Shop'},'https://dev.azure.com/example/Shop/_workitems/edit/41']] as const){
    const project={repo:'.',tracker},file=join(root,tracker.type+'.json'),title='Export percentOff(before, after)';
    writeFileSync(file,JSON.stringify({title,body:'Export percentOff.'}));
    const brief={outcome:'Export percentOff from src/price.mjs',acceptance,dependencies:[]};
    const settled={brief,plan:undefined,message:'Starting.',notes:'',ready:true,start:true};
    const plan=(content:string,reply:Parameters<typeof applyCasePlanning>[2])=>applyCasePlanning(project,{id:'goal',sources:[{url,message:0,status:'read' as const,file,title}],
      messages:[{role:'user' as const,content}]} as Parameters<typeof applyCasePlanning>[1],reply);
    for(const words of [url,'Build this: '+url,'Add percentOff(before, after) to src/price.mjs: how much cheaper after is, in whole percent, rounded, and 0 when before is 0. Add a test.',
      `Build ${url} but make it better for large orders`]){
      const started=plan(words,settled);
      assert.deepEqual([started.ready,started.start,started.caseHold],[true,true,undefined],words);
      assert.deepEqual(briefCaseList(started.brief!),listed);
    }
    // Every ticket of a plan keeps the list the planner wrote and gets one where it wrote none.
    const [own,none]=[{key:'own',outcome:'One\n\n'+block,acceptance,covers:[0],dependencies:[]},{key:'none',outcome:'Two',acceptance,covers:[1],dependencies:[]}];
    assert.deepEqual(plan(url,{...settled,plan:[own,none]}).plan!.map(item=>briefCaseList(item)),[cases,listed]);
    // A list that nobody can read is no settled one, and a question the planner left open is the owner's.
    const damaged=plan(url,{...settled,brief:{...brief,outcome:'Export\n\n```crucible-cases\n{"cases":[\n```'}}).caseHold!;
    assert.deepEqual([damaged.question,damaged.ticket,damaged.example],[`What must be true when “${title}” is done? The ticket says: “Export percentOff.”`,true,acceptance[0]]);
    const asked=plan(url,{...settled,ready:false,start:false,caseQuestion:'outcome',message:'Round up or down?'}).caseHold!;
    assert.deepEqual([asked.question,asked.ticket],['Round up or down?',true]);
  }
});

test('a renamed plan key retains the answer for the same tracker issue',()=>{
  const project={tracker:{type:'github' as const,repo:'example/reports'},repo:'.'};
  const brief={outcome:'Adjust the report',acceptance:['Report total'],dependencies:[]};
  const report={...brief,key:'report',covers:[0],ticket:{ref:'#41'}};
  const draft={id:'goal',brief,plan:[report],messages:[{role:'user' as const,content:'Adjust the report'}]};
  const reply={brief,plan:[report],message:'Which total should the report show?',notes:'',ready:false,start:false,caseQuestion:'report'};
  const asked=applyCasePlanning(project,draft,reply);
  const renamed={...report,key:'totals',ticket:{ref:'https://github.com/example/reports/issues/41'}};
  const answered=applyCasePlanning(project,{...draft,...asked,messages:[...draft.messages,
    {role:'assistant',content:asked.message},{role:'user',content:'Show the row count.'}]},
  {...reply,plan:[renamed],caseQuestion:renamed.key});
  assert.equal(answered.caseHold?.exhausted,true);
  assert.match(answered.message,/could not turn your answer for/);
  assert.equal(asked.caseHold?.key,answered.caseHold?.key);
  assert.deepEqual(answered.caseAnswers,[{identity:asked.caseHold?.key,answer:"Show the row count."}]);
  const override={key:asked.caseHold!.key,brief:caseBriefIdentity(report),at:new Date().toISOString()};
  assert.equal(missingCaseTicket(project,{...draft,plan:[renamed],caseOverrides:[override]}),undefined);
  assert.ok(missingCaseTicket(project,{...draft,plan:[{...renamed,acceptance:['A different criterion']}],caseOverrides:[override]}));
});

test('a routed assignment cannot start without the retained case block or an exact override',async t=>{
  const {root,project,store,instructions}=await fixture(t);
  const brief={outcome:'Adjust the report',acceptance:['Improve the report.'],dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{brief,instructions});
  let attempts=0;
  const startedArgs:unknown[]=[];
  const handles=new Map<string,object>();
  const client={options:{namespace:'default'},connection:{options:{address:'127.0.0.1:1'}},
    getHandle:(id:string)=>handles.get(id),
    start:async(type:string,request:{workflowId:string;taskQueue:string;memo:object;args?:unknown[]})=>{
      const {workflowId,taskQueue,memo}=request;
      startedArgs.push(request.args);
      const handle={describe:async()=>({runId:'fixture-run',workflowId,type,taskQueue,memo})};
      handles.set(workflowId,handle);
      attempts++;
      return handle;
    },
  } as unknown as Parameters<typeof startRoutedAssignment>[0];
  const args:Parameters<typeof startRoutedAssignment>[5]=[{id:'report',directory:root,cwd:project.repo,executable:process.execPath,args:[]}];
  const start=(current:typeof intake,supplied?:typeof brief & {goal?:{intake:string;key:string}})=>startRoutedAssignment(client,store,current.id,current.revision,'fixture',
    supplied?[{...args[0],stdin:ROLE_ASSIGNMENT+JSON.stringify(supplied)+ROLE_EVIDENCE}]:args);
  await assert.rejects(start(intake),/What must be true when/);
  const stale=store.updateIntake(intake.id,intake.revision,{caseOverrides:[{key:'outcome',brief:'stale',at:new Date().toISOString()}]});
  await assert.rejects(start(stale),/What must be true when/);
  assert.equal(attempts,0);
  assert.equal(store.intake(intake.id).temporalAdmission,undefined);
  const approved=store.updateIntake(intake.id,stale.revision,{caseOverrides:[{key:'outcome',brief:caseBriefIdentity(brief),at:new Date().toISOString()}]});
  await assert.rejects(start(approved,{...brief,outcome:'A different report'}),/override for the supplied brief/);
  await start(approved,brief);
  assert.equal(attempts,1);

  const withCases={...brief,outcome:brief.outcome+'\n\n'+block};
  const clear=store.createIntake(project.id,withCases.outcome,{brief:withCases,instructions});
  await assert.rejects(start(clear),/approved case list/);
  await start(clear,withCases);
  assert.equal(attempts,2);

  const otherBlock=formatCaseBlock([{id:'csv',text:'CSV includes the totals.'}]);
  const plan=[
    {...withCases,key:'report',covers:[0],ticket:{ref:'#41'}},
    {...brief,outcome:'Export the report\n\n'+otherBlock,acceptance:['CSV includes the totals.'],key:'export',covers:[0],ticket:{ref:'#42'}},
  ];
  const draft=store.createIntake(project.id,brief.outcome,{brief,instructions});
  const split=store.updateIntake(draft.id,draft.revision,{plan});
  await assert.rejects(start(split,{...brief,outcome:brief.outcome+'\n\n'+otherBlock}),/approved case list/);
  await assert.rejects(start(split,{...withCases,goal:{intake:split.id,key:'export'}}),/approved case list/);
  assert.equal(attempts,2);
  assert.equal(store.intake(split.id).temporalAdmission,undefined);
  await start(split,{...withCases,goal:{intake:split.id,key:'report'}});
  assert.equal(attempts,3);
  // #920: a Review started through the route records the patch decisions a late patched() cannot answer in a replaying activation.
  const reviewed=store.createIntake(project.id,brief.outcome,{brief,instructions});
  const reviewedApproved=store.updateIntake(reviewed.id,reviewed.revision,{caseOverrides:[{key:'outcome',brief:caseBriefIdentity(brief),at:new Date().toISOString()}]});
  await startRoutedAssignment(client,store,reviewedApproved.id,reviewedApproved.revision,'fixture',[{...args[0],stdin:ROLE_ASSIGNMENT+JSON.stringify(brief)+ROLE_EVIDENCE},[],{invocation:args[0],base:'a'.repeat(40),project}] as Parameters<typeof startRoutedAssignment>[5]);
  const routed=startedArgs.at(-1) as [unknown,unknown,{livePatches?:string[]}]|undefined;
  assert.ok(routed?.[2]?.livePatches?.includes('rerun-vanished-check'),'the routed Review is stamped');
});

test('a partly completed ticket supplies the original cases with the remaining Developer acceptance',async t=>{
  const {root,project,store,instructions,base}=await fixture(t);
  const remaining='A populated report shows the right row count.';
  const acceptance=[cases[0]!.text+'\n\n'+block,remaining];
  const brief={outcome:'Adjust the report',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{brief,instructions});
  const [developer,,review]=await prepareRootAssignment(intake,project,{id:'partial',base,directory:join(root,'partial'),remainingAcceptance:[remaining]});
  const assigned=suppliedAssignment(developer.stdin);
  assert.deepEqual(assigned?.acceptance,[remaining]);
  assert.deepEqual(briefCaseList(assigned??{}),cases);
  assert.deepEqual(suppliedAssignment(review?.invocation.stdin)?.acceptance,acceptance);
  assert.deepEqual(review?.team?.caseList,cases);
});

test('tracker omission recognizes the same case fences as brief validation',()=>{
  const commented='<!-- local only -->'+block;
  assert.deepEqual(closedCaseBlock(commented),cases);
  assert.equal(withoutCaseBlocks('Report\n\n'+commented),'Report');
  assert.deepEqual(omitCaseBlocks(['Report\n'+commented.split('\n')[0]!,...block.split('\n').slice(1),'Keep the total']),['Report','','','Keep the total']);
});

const openContract=(ticket:string)=>`api: []
invariants: []
ambiguities:
  - question: Which date formats does the feed accept?
    about: input-format
    stage: build
    ticket: ${ticket}
`;
const settledContract=(ticket:string)=>openContract(ticket).replace('    about: input-format\n',
  '    about: input-format\n    decision: RFC 3339 only\n    confidence: high\n    alternatives: [RFC 822 dates]\n');

test('a ticket the contract leaves an open input-format question about cannot dispatch until planning settles it or the owner answers',()=>{
  const brief={outcome:'Import the feed',acceptance:['Import feed items','Report totals'],dependencies:[]};
  const feed={key:'feed',outcome:'Parse the feed\n\n'+block,acceptance:['Import feed items'],covers:[0],dependencies:[],
    documents:[{path:'.factory/contract.yaml',content:openContract('feed')}]};
  const report={key:'report',outcome:'Report totals\n\n'+block,acceptance:['Report totals'],covers:[1],dependencies:[]};
  const project={repo:'.',tracker:{type:'none' as const}};
  const draft={id:'goal',brief,plan:[feed,report],messages:[{role:'user' as const,content:'Import the feed.'}]};
  const reply={brief,plan:[feed,report],message:'Ready.',notes:'',ready:true,start:true};
  const held=applyCasePlanning(project,draft,reply);
  assert.equal(held.ready,false);
  assert.equal(held.start,false);
  assert.equal(held.ownerPending,true);
  assert.equal(held.caseHold?.key,caseTickets(project,draft)[0]!.identity);
  assert.equal(held.message,'Before “Parse the feed” can start, settle its input format: Which date formats does the feed accept?');
  assert.ok(missingCaseTicket(project,{...draft,...held}));
  assert.throws(()=>assertCaseDispatch(project,{...draft,...held}),/settle its input format/);
  // The Orchestrator writes the owner's answer into the contract: the ticket dispatches.
  const settledFeed={...feed,documents:[{path:'.factory/contract.yaml',content:settledContract('feed')}]};
  const answered={...draft,...held,messages:[...draft.messages,{role:'assistant' as const,content:held.message},{role:'user' as const,content:'RFC 3339 only.'}]};
  const settled=applyCasePlanning(project,answered,{...reply,plan:[settledFeed,report]});
  assert.equal(settled.ready,true);
  assert.equal(settled.caseHold,undefined);
  assert.equal(missingCaseTicket(project,{...answered,...settled}),undefined);
  // Still open after the answer: the owner decides, with no second question.
  const exhausted=applyCasePlanning(project,answered,reply);
  assert.equal(exhausted.caseHold?.exhausted,true);
  assert.match(exhausted.message,/could not settle its input format: Which date formats/);
});

test('an open contract ambiguity holds its ticket without required case lists, by tracker reference, until the owner dispatches as is',t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-dispatch-ambiguity-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  mkdirSync(join(repo,'.factory'));
  writeFileSync(join(repo,'.factory','contract.yaml'),openContract('"#41"').replace('about: input-format','about: state-model'));
  const project={repo,tracker:{type:'github' as const,repo:'example/reports'},planning:{requireCaseBlock:false}};
  const brief={outcome:'Resume the sync',acceptance:['Resume after a restart'],dependencies:[]};
  const sync={...brief,key:'sync',covers:[0],ticket:{ref:'https://github.com/example/reports/issues/41'}};
  const other={...brief,outcome:'Show the sync',key:'view',covers:[0],ticket:{ref:'#42'}};
  const draft={id:'goal',brief,plan:[sync,other],messages:[{role:'user' as const,content:'Resume the sync.'}]};
  const reply={brief,plan:[sync,other],message:'Ready.',notes:'',ready:true,start:true};
  const held=applyCasePlanning(project,draft,reply);
  assert.equal(held.ready,false);
  assert.match(held.message,/settle its state model: Which date formats/);
  const missing=missingCaseTicket(project,draft)!;
  assert.equal(missing.key,'sync');
  const override={key:missing.identity,brief:caseBriefIdentity(missing),at:new Date().toISOString()};
  assert.equal(missingCaseTicket(project,{...draft,caseOverrides:[override]}),undefined);
  writeFileSync(join(repo,'.factory','contract.yaml'),settledContract('"#41"'));
  assert.equal(missingCaseTicket(project,draft),undefined);
  assert.deepEqual(applyCasePlanning(project,draft,reply),reply);
  // Earlier answers stay recorded when nothing is held.
  const recorded=[{identity:missing.identity,answer:'Earlier.'}];
  assert.deepEqual(applyCasePlanning(project,{...draft,caseAnswers:recorded},reply).caseAnswers,recorded);
  // An answer about the case list does not use up the ambiguity question: it is asked once, and only its answer exhausts it.
  writeFileSync(join(repo,'.factory','contract.yaml'),openContract('"#41"').replace('about: input-format','about: state-model'));
  const asked=applyCasePlanning(project,{...draft,caseAnswers:recorded},reply);
  assert.equal(asked.caseHold?.exhausted,undefined);
  assert.equal(asked.caseHold?.ambiguity,true);
  const answered={...draft,caseHold:asked.caseHold,caseAnswers:asked.caseAnswers,
    messages:[...draft.messages,{role:'user' as const,content:'Keep a cursor per feed.'}]};
  const after=applyCasePlanning(project,answered,reply);
  assert.equal(after.caseHold?.exhausted,true);
  assert.deepEqual(after.caseAnswers?.at(-1),{identity:missing.identity,answer:'Keep a cursor per feed.',ambiguity:true});
  assert.match(after.message,/could not settle its state model/);
});

test('optional case lists still hold a ticket whose list is damaged, and start one without a list (#1214)',()=>{
  const damaged='Adjust the report\n\n```crucible-cases\n{"cases":[{"id":"empty"\n```';
  const draft=(outcome:string)=>({id:'goal',brief:{outcome,acceptance:['Report total'],dependencies:[]},messages:[{role:'user' as const,content:'Adjust the report'}]});
  for(const requireCaseBlock of [true,false]){
    const project={repo:'.',tracker:{type:'none' as const},planning:{requireCaseBlock}};
    assert.equal(briefCaseList(draft(damaged).brief),null);
    assert.throws(()=>assertCaseDispatch(project,draft(damaged)),/Adjust the report/,String(requireCaseBlock));
    const [ticket]=caseTickets(project,draft(damaged));
    assert.doesNotThrow(()=>assertCaseDispatch(project,{...draft(damaged),caseOverrides:[{key:ticket!.identity,brief:caseBriefIdentity(ticket!)}]} as never),'the owner can still dispatch it as is');
    if(!requireCaseBlock)assert.doesNotThrow(()=>assertCaseDispatch(project,draft('Adjust the report')));
  }
});
