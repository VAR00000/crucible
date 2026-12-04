import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {relayWorkerReports,observeFactory} from '../src/native-notifications.ts';
import {processIdentity} from '../src/process-identity.ts';
import {nativeHelperHooks,type NativeDelegationEvent} from '../src/native-helpers.ts';
import {wakeCopilotReports} from '../src/copilot-reports.ts';
import {captureInstructions,engineeringGuidance} from '../src/engineering-skills.ts';
import {fromJsonSchema,type JsonSchemaType} from '@modelcontextprotocol/server';

test('the Copilot extension publishes the Factory answer brief and plan at session registration',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-answer-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 try{
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const intake=store.createNativeIntake('p',{session,owner,backend:{cli:'copilot',model:'gpt-6-luna',reasoning:'low'}});
  const binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
  let parameters:unknown;
  await observeFactory(async config=>{
   parameters=config.tools.find(tool=>tool.name==='factory-answer')?.parameters;
   store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,owner:undefined}});
   return {sessionId:session,log:async()=>{}};
  },binding);
  const schema=parameters as JsonSchemaType & {properties:{result:{properties:Record<string,any>}}};
  const {brief,plan}=schema.properties.result.properties;
  assert.deepEqual(brief.properties.plan,plan);
  assert.deepEqual(new Set(plan.items.required),new Set(['key','outcome','acceptance','dependencies','covers']));
  assert.deepEqual(plan.examples[0][0].covers,[0]);
  const args={turn:'captured-turn',revision:0,result:{message:'Settled.',notes:'Keep the requirements.',ready:true,
   brief:brief.examples[0],plan:plan.examples[0]}};
  const validate=fromJsonSchema(schema)['~standard'].validate;
  assert.equal((await validate(args)).issues,undefined);
  for(const field of ['outcome','acceptance','dependencies']){
   assert.ok((await validate({...args,result:{...args.result,brief:{...args.result.brief,[field]:undefined}}})).issues,field);
  }
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('actionable worker return wakes the original native conversation without a human turn',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-worker-wake-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const sent:any[]=[];let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  execFileSync('git',['init','-q','-b','main',root]);
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const intake=store.createNativeIntake('p',{session,owner,input:{id:'human',prompt:'Implement the guide',kind:'message',completed:true,intentRevisions:{}}});
  const settled=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Implement the guide',acceptance:['Guide is correct'],dependencies:[]}});
  const job=store.delegateIntake(settled.id,settled.revision);
  store.update(job.id,job.revision,'external-waiting',{phase:'Waiting',waitingFor:'external',waiting:{kind:'external',reason:'Edit capability unavailable',resumeCondition:'Tool restored',evidence:['Observed hook denial'],conflicts:[],invocation:'fixture',directory:root,attempts:1}});
  const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
  const human=store.intake(intake.id).native!.input;
  await observeFactory(async()=>{
   timer=setTimeout(()=>{const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});},1300);
   return {sessionId:session,log:async()=>{},send:async(options:any)=>{sent.push(options);return 'report-message';},
    on(handler:(event:any)=>void){handler({type:'session.idle',data:{}});return ()=>{};}};
  },binding);
  assert.equal(sent.length,1,'logging a notification alone cannot wake the Orchestrator');
  assert.equal(sent[0].source,'system');assert.equal(sent[0].mode,'enqueue');
  assert.deepEqual(store.intake(intake.id).native!.input,human,'machine report cannot replace captured human authority');
 }finally{if(timer)clearTimeout(timer);store.close();rmSync(root,{recursive:true,force:true});}
});

test('the replacement observer reconciles an old report that finishes after it reconnects',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-report-handover-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const localAppData=process.env.LOCALAPPDATA;
 const sent:string[]=[];
 let completion:ReturnType<typeof setTimeout>|undefined,stop:ReturnType<typeof setTimeout>|undefined,historyReads=0;
 try{
  process.env.LOCALAPPDATA=join(root,'local');
  execFileSync('git',['init','-q',root]);
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const intake=store.createNativeIntake('p',{session,owner,input:{id:'human',prompt:'Implement the guide',kind:'message',completed:true,intentRevisions:{}}});
  const settled=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Implement the guide',acceptance:['Guide is correct'],dependencies:[]}});
  let job=store.delegateIntake(settled.id,settled.revision);
  job=store.update(job.id,job.revision,'external-waiting',{phase:'Waiting',waitingFor:'external'});
  await wakeCopilotReports(store,intake.id,{sessionId:session,log:async()=>{},
   send:async({prompt})=>{sent.push(prompt);return 'first-report';}},()=>true);
  const current=store.intake(intake.id),first=current.native!.workflowReports!.pending!;
  const replacement={...owner,token:randomUUID()};
  store.updateIntake(intake.id,current.revision,{native:{...current.native!,owner:replacement}});
  store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['A later finding']});
  const binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...replacement,bootstrap:'Load context.'}));
  const history:NativeDelegationEvent[]=[
   {type:'session.start',data:{sessionId:session}},
   {type:'user.message',data:{source:'system',content:first.prompt,clientTurnId:first.id,messageId:'first-report'}}
  ];
  const release=()=>{
   const latest=store.intake(intake.id);
   store.updateIntake(intake.id,latest.revision,{native:{...latest.native!,owner:undefined}});
  };
  stop=setTimeout(release,4500);
  let observe:((event:NativeDelegationEvent)=>void)|undefined;
  await observeFactory(async()=>({
   sessionId:session,log:async()=>{},
   on(handler){observe=handler;return ()=>{};},
   getEvents:async()=>{
    if(++historyReads===1)completion=setTimeout(()=>{
     for(const event of [
      {type:'assistant.message',data:{originatingMessageId:'first-report',content:'Finished old report',turnId:'old-turn'}},
      {type:'assistant.turn_end',data:{turnId:'old-turn'}},
      {type:'session.idle'}
     ]){history.push(event);observe?.(event);}
    },50);
    return [...history];
   },
   send:async({prompt})=>{sent.push(prompt);clearTimeout(stop);stop=setTimeout(release,50);return 'second-report';}
  }),binding);
  assert.equal(historyReads,2,'the completed idle transition triggers one new history read');
  assert.equal(sent.length,2);
  assert.match(sent[1]!,/"event":"verification-rejected"/);
  assert.doesNotMatch(sent[1]!,/"event":"external-waiting"/);
 }finally{
  if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;
  clearTimeout(completion);clearTimeout(stop);store.close();rmSync(root,{recursive:true,force:true});
 }
});


test('foreground records loaded instruction identity only from its complete native context',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-loaded-instructions-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const suppliedInstructions=captureInstructions(root),owner={pid:process.pid,identity:'fixture',token:'owner'};
    const intake=store.createNativeIntake('p',{session:'foreground',owner,suppliedInstructions});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    const content='Bundled intake workflow:\n'+engineeringGuidance('native',suppliedInstructions).prompt+'\n\n'
      +readFileSync(join(suppliedInstructions.directory,'roles/native-orchestrator.md'),'utf8');
    const policy=JSON.parse(readFileSync(join(suppliedInstructions.directory,'roles/native-delegation-policy.json'),'utf8')).content;
    const event={type:'system.message',id:'loaded-event',timestamp:'2026-11-05T03:00:00Z',sessionId:'foreground',data:{content:'Native context before\n'+content+'\n'+policy+'\nNative context after'}};
    for(const invalid of [{...event,sessionId:'old-session'},{...event,agentId:'child'},{...event,id:'partial',timestamp:'2026-11-05T02:59:59Z',data:{content:content.slice(0,100)}},
      {...event,type:'assistant.message'},{...event,id:undefined}])observer.observeDelegation(invalid);
    assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,undefined);
    observer.observeDelegation({...event,id:'missing-policy',timestamp:'2026-11-05T02:59:59Z',data:{content}});
    assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,undefined,'The authored agent body alone cannot establish the connected delegation policy');
    const restriction=JSON.parse(readFileSync(join(suppliedInstructions.directory,'roles/native-delegation-policy.json'),'utf8')).exclusions[0];
    observer.observeDelegation({...event,id:'unadapted-policy',timestamp:'2026-11-05T02:59:59.500Z',data:{content:event.data.content+'\n'+restriction}});
    assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,undefined,'Retained excluded delegation restrictions cannot establish an applied policy');
    observer.observeDelegation(event);
    assert.deepEqual(store.intake(intake.id).native!.loadedInstructions,{revision:suppliedInstructions.revision,session:'foreground',owner:'owner',event:'loaded-event',observed:{id:event.id,timestamp:event.timestamp,sameTick:[event.id]}});
    const observed=store.intake(intake.id);observer.observeDelegation(event);assert.deepEqual(store.intake(intake.id),observed,'Journal replay must not rewrite observed identity');
    observer.observeDelegation({...event,id:'different-context',timestamp:'2026-11-05T03:00:01Z',data:{content:'A different native agent context'}});
    assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,undefined,'A newer mismatched context invalidates the loaded revision');
    observer.observeDelegation(event);
    assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,undefined,'An older matching event cannot restore stale guidance');
    assert.equal(store.list().length,0);assert.deepEqual(observed.messages,[]);
  }finally{store.close();}
});

test('native workflow reports observed skills, named delegates and returned outcomes without changing human intent',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-workflow-reports-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const input={id:'human',prompt:'Review this branch',kind:'message' as const,intentRevisions:{}};
    const intake=store.createNativeIntake('p',{session:'session',input,owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    const reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,intake.id,seen,log);
    observer.observeDelegation({type:'skill.invoked',id:'skill',timestamp:'2026-11-04T16:00:00Z',data:{name:'code-review',path:'C:/bundle/code-review/SKILL.md',description:'Review Standards and Spec independently'}});
    await relayWorkerReports(store,intake.id,seen,log);
    assert.match(reports.join('\n'),/code-review.*guidance loaded/i);
    observer.observeDelegation({type:'tool.execution_start',data:{toolName:'task',toolCallId:'review',arguments:{name:'Standards reviewer',prompt:'Check repository coding standards',description:'Standards findings'}}});
    observer.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{toolCallId:'review',agentName:'general-purpose',agentDisplayName:'Standards reviewer'}});
    await relayWorkerReports(store,intake.id,seen,log);
    assert.match(reports.at(-1)!,/Standards reviewer.*running/);
    assert.match(reports.at(-1)!,/Expected outcome: Standards findings/);
    observer.observeDelegation({type:'tool.execution_complete',data:{toolCallId:'review',success:true,result:{content:'Agent started'}}});
    const count=reports.length;await relayWorkerReports(store,intake.id,seen,log);assert.equal(reports.length,count,'A launch receipt is not an outcome');
    observer.observeDelegation({type:'assistant.message',agentId:'reviewer',data:{content:'Required finding: README heading violates sentence case.'}});
    observer.observeDelegation({type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'review'}});
    await relayWorkerReports(store,intake.id,seen,log);
    assert.match(reports.at(-1)!,/completed.*Returned result.*sentence case/s);
    assert.match(reports.at(-1)!,/Next: Orchestrator.*assess/);
    await relayWorkerReports(store,intake.id,seen,log);assert.equal(reports.length,count+1,'Unchanged snapshots do not repeat progress');
    assert.deepEqual(store.intake(intake.id).native!.input,input);assert.deepEqual(store.intake(intake.id).messages,[]);assert.deepEqual(store.list(),[]);
  }finally{store.close();}
});

test('reconnecting reports one retained summary and distinguishes unfinished old-owner activity',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-reconnect-reports-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const intake=store.createNativeIntake('p',{session:'session',owner:{pid:process.pid,identity:'fixture',token:'replacement'},
      skills:[{name:'code-review',path:'C:/bundle/SKILL.md',owner:'original',observed:{id:'loaded'}}],
      delegations:[
        {id:'old',owner:'original',agent:'a',name:'Standards',status:'completed',result:'Reported one heading breach'},
        {id:'unfinished',owner:'original',agent:'b',name:'Spec',status:'running',prompt:'Check export acceptance'},
        {id:'unavailable',owner:'original',agent:'c',name:'Research',status:'failed',error:'Provider unavailable'},
      ]});
    const before=store.intake(intake.id),reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,intake.id,seen,log);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(reports.length,1,'Reconnect summarizes retained outcomes rather than replaying all transitions');
    assert.match(reports[0]!,/retained snapshot/i);assert.match(reports[0]!,/code-review/);
    assert.match(reports[0]!,/reconciliation pending/);assert.match(reports[0]!,/Provider unavailable/);
    assert.match(reports[0]!,/heading breach/);
    assert.deepEqual(store.intake(intake.id),before);
  }finally{store.close();}
});

test('coding reports distinguish running checks, owned repair and independent verification',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-quality-reports-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    execFileSync('git',['init','-q','-b','main',root]);
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const draft=store.createIntake('p','Implement export'),settled=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Export filtered orders',acceptance:['Preserve permissions'],dependencies:[]}});
    let job=store.delegateIntake(settled.id,settled.revision);
    const workspace={path:tmpdir(),branch:'factory/export',base:'base-commit'},candidate='export-commit';
    const spec={id:'check',directory:'C:/evidence/check',cwd:tmpdir(),executable:'cargo.exe',args:['test']};
    job=store.update(job.id,job.revision,'check',{phase:'Verifying',workspace,candidate,
      invocation:{kind:'check',spec,handle:{id:spec.id,directory:spec.directory,address:'t-test'}}});
    const reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,draft.id,seen,log);
    assert.match(reports.at(-1)!,/Project check.*running/);
    assert.match(reports.at(-1)!,/cargo.exe test/);
    assert.match(reports.at(-1)!,/export-commit/);
    assert.doesNotMatch(reports.at(-1)!,/passed|verified/i);
    job=store.update(job.id,job.revision,'check-failed',{phase:'Working',invocation:undefined,feedback:['Required check failed: permission test'],recovery:{attempts:1,lastEvent:'check-failed'}});
    await relayWorkerReports(store,draft.id,seen,log);
    assert.match(reports.at(-1)!,/repair.*Required check failed: permission test/i);
    const verifier={id:'verify',directory:'C:/evidence/verification',cwd:tmpdir(),executable:'copilot.exe',args:[],stdin:'### code-review\nSource: C:/bundle/code-review/SKILL.md\n'};
    job=store.update(job.id,job.revision,'verifier',{phase:'Verifying',feedback:[],candidate:'repaired-commit',invocation:{kind:'verifier',spec:verifier,handle:{id:'verify',directory:verifier.directory,address:'t-review'}}});
    await relayWorkerReports(store,draft.id,seen,log);
    assert.match(reports.at(-1)!,/Verification.*running/);assert.match(reports.at(-1)!,/Guidance supplied: code-review/);
    assert.match(reports.at(-1)!,/repaired-commit/);assert.match(reports.at(-1)!,/independent.*verdict/i);
    assert.deepEqual(store.get(job.id),job,'Reporting cannot replace the verifier or alter the candidate');
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('advisory worker updates name supplied methods without claiming they were executed',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-result-method-reports-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    execFileSync('git',['init','-q','-b','main',root]);
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const draft=store.createIntake('p','Assess the branch'),settled=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,
      brief:{effect:'result',outcome:'Assess the branch',acceptance:['Return evidenced findings'],dependencies:[]}});
    let job=store.delegateIntake(settled.id,settled.revision);
    const reports:string[]=[],seen=new Map<string,string>(),log=async(message:string)=>{reports.push(message);};
    for(const kind of ['developer','verifier'] as const){
      const spec={id:kind,directory:'C:/evidence/'+kind,cwd:tmpdir(),executable:'copilot.exe',args:[],
        stdin:'### code-review\nSource: C:/bundle/code-review/SKILL.md\n'};
      job=store.update(job.id,job.revision,kind,{phase:kind==='developer'?'Working':'Verifying',
        invocation:{kind,spec,handle:{id:kind,directory:spec.directory,address:'t-'+kind}}});
      await relayWorkerReports(store,draft.id,seen,log);
      assert.match(reports.at(-1)!,/Result (investigation|verification).*running/);
      assert.match(reports.at(-1)!,/Guidance supplied: code-review/);
      assert.doesNotMatch(reports.at(-1)!,/ub-mode/);
      assert.doesNotMatch(reports.at(-1)!,/guidance loaded|skill applied|checks passed/i);
      assert.deepEqual(store.get(job.id),job);
    }
    const count=reports.length;await relayWorkerReports(store,draft.id,seen,log);assert.equal(reports.length,count);
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('observable child tool progress is aggregated without treating tool completion as a passed check',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-tool-progress-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const intake=store.createNativeIntake('p',{session:'session',owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    observer.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{toolCallId:'review',agentDisplayName:'Spec reviewer'}});
    const reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,intake.id,seen,log);
    observer.observeDelegation({id:'command',timestamp:'2026-11-04T16:00:00Z',type:'tool.execution_start',agentId:'reviewer',data:{toolCallId:'check',toolName:'powershell',arguments:{description:'Run the export acceptance tests'}}});
    for(let index=0;index<10;index++)observer.observeDelegation({id:'progress-'+index,timestamp:'2026-11-04T16:00:01Z',type:'tool.execution_progress',agentId:'reviewer',data:{toolCallId:'check',progressMessage:'Permission scenario finished; checking empty results'}});
    const before=reports.length;
    await relayWorkerReports(store,intake.id,seen,log);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(reports.length,before+1);assert.match(reports.at(-1)!,/Spec reviewer.*powershell.*checking empty results/);
    observer.observeDelegation({id:'returned',timestamp:'2026-11-04T16:00:02Z',type:'tool.execution_complete',agentId:'reviewer',data:{toolCallId:'check',success:true,result:{content:'Test command returned'}}});
    await relayWorkerReports(store,intake.id,seen,log);
    assert.match(reports.at(-1)!,/tool returned/);assert.doesNotMatch(reports.at(-1)!,/passed|verified/);
    assert.equal(store.intake(intake.id).native!.delegations![0]!.status,'running','The reviewer still owes its actual verdict');
  }finally{store.close();}
});

test('reconnect summarizes active tool progress once and resumed delegates reject prior-run tool events',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-progress-replay-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const intake=store.createNativeIntake('p',{session:'session',owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    observer.observeDelegation({id:'start',timestamp:'2026-11-04T16:00:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'review',agentDisplayName:'Spec reviewer'}});
    observer.observeDelegation({id:'tool',timestamp:'2026-11-04T16:00:01Z',type:'tool.execution_start',agentId:'reviewer',data:{toolCallId:'check',toolName:'powershell'}});
    observer.observeDelegation({id:'progress',timestamp:'2026-11-04T16:00:02Z',type:'tool.execution_progress',agentId:'reviewer',data:{toolCallId:'check',progressMessage:'Checking permission scenarios'}});
    const reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,intake.id,seen,log);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(reports.length,1,'Reconnect gives one current summary instead of replaying tool progress');
    assert.match(reports[0]!,/Checking permission scenarios/);
    observer.observeDelegation({id:'restart',timestamp:'2026-11-04T17:00:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'review'}});
    await relayWorkerReports(store,intake.id,seen,log);
    const before=store.intake(intake.id),count=reports.length;
    observer.observeDelegation({id:'old-tool',timestamp:'2026-11-04T16:00:03Z',type:'tool.execution_start',agentId:'reviewer',data:{toolCallId:'old-check',toolName:'powershell'}});
    observer.observeDelegation({id:'old-progress',timestamp:'2026-11-04T16:00:04Z',type:'tool.execution_progress',agentId:'reviewer',data:{toolCallId:'old-check',progressMessage:'Obsolete test progress'}});
    await relayWorkerReports(store,intake.id,seen,log);
    assert.deepEqual(store.intake(intake.id),before,'Delayed prior-run events cannot attach to the resumed assignment');
    assert.equal(reports.length,count);
  }finally{store.close();}
});

test('replaying a finished tool after another starts preserves terminal evidence',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-finished-tool-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const intake=store.createNativeIntake('p',{session:'session',owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    observer.observeDelegation({id:'start',timestamp:'2026-11-04T16:00:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'review',agentDisplayName:'Spec reviewer'}});
    const command={id:'first',timestamp:'2026-11-04T16:00:01Z',type:'tool.execution_start',agentId:'reviewer',data:{toolCallId:'check',toolName:'powershell'}};
    const progress={id:'progress',timestamp:'2026-11-04T16:00:02Z',type:'tool.execution_progress',agentId:'reviewer',data:{toolCallId:'check',progressMessage:'Checking permission scenarios'}};
    observer.observeDelegation(command);observer.observeDelegation(progress);
    observer.observeDelegation({id:'returned',timestamp:'2026-11-04T16:00:03Z',type:'tool.execution_complete',agentId:'reviewer',data:{toolCallId:'check',success:true}});
    observer.observeDelegation({id:'second',timestamp:'2026-11-04T16:00:04Z',type:'tool.execution_start',agentId:'reviewer',data:{toolCallId:'second-check',toolName:'powershell'}});
    const reports:string[]=[],log=async(message:string)=>{reports.push(message);},seen=new Map<string,string>();
    await relayWorkerReports(store,intake.id,seen,log);
    const before=store.intake(intake.id),count=reports.length;
    observer.observeDelegation(command);observer.observeDelegation(progress);
    await relayWorkerReports(store,intake.id,seen,log);
    assert.deepEqual(store.intake(intake.id),before,'Finished tool evidence must survive another tool starting and journal replay');
    assert.equal(reports.length,count);
  }finally{store.close();}
});

test('a delayed answer rejection is reported once without a new model turn or a lost human request',async()=>{
  const store=new FactoryStore(join(mkdtempSync(join(tmpdir(),'hf-answer-notice-')),'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'delivery',checks:[]});
    const intake=store.createNativeIntake('p',{session:randomUUID(),input:{id:'human-turn',kind:'message',prompt:'Change the guide',completed:false,intentRevisions:{}},receipt:{input:'human-turn',error:'The requested dependency creates a cycle'}});
    const before=store.intake(intake.id),seen=new Map<string,string>(),messages:{message:string;level:string}[]=[];
    const log=async(message:string,options:{level:string})=>{messages.push({message,...options});};
    await relayWorkerReports(store,intake.id,seen,log);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(messages.length,1);assert.equal(messages[0]!.level,'warning');assert.match(messages[0]!.message,/dependency creates a cycle/);
    assert.deepEqual(store.intake(intake.id),before,'A receipt notice never consumes or rewrites the human turn');
  }finally{store.close();}
});

test('the foreground extension provides guarded factory commands without an MCP server',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-extension-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    execFileSync('git',['init','-q','-b','delivery',root]);
    store.registerProject({id:'p',repo:root,target:'delivery',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--version']}]});
    const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
    const suppliedInstructions=captureInstructions(root);
    const intake=store.createNativeIntake('p',{session,owner,suppliedInstructions,
      loadedInstructions:{revision:suppliedInstructions.revision,session,owner:'previous-owner',event:'old-context',observed:{id:'old-context',timestamp:'2026-11-05T03:00:00Z'}}}),binding=join(root,'binding.json');
    writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
    await observeFactory(async(config:any)=>{
      assert.ok(config?.tools?.length,'The extension must register the factory commands directly');
      assert.ok(config.hooks?.onPreToolUse,'Native helper admission is connected to the live foreground');
      const guidance=config.systemMessage.sections.tool_instructions.action('Preserve native permissions.');
      assert.match(guidance,/selected method/);assert.match(guidance,/Preserve native permissions/);
      const context=await config.tools.find((tool:any)=>tool.name==='factory-context').handler({});
      assert.equal(context.resultType,'success',context.textResultForLlm);assert.equal(JSON.parse(context.textResultForLlm).intake.id,intake.id);
      assert.equal(JSON.parse(context.textResultForLlm).intake.native.loadedInstructions,undefined,'Previous foreground owner evidence must not be reported as current');
      const delegate=config.tools.find((tool:any)=>tool.name==='factory-delegate');
      assert.equal((await delegate.handler({authorized:true})).resultType,'failure');assert.deepEqual(store.list(),[]);
      const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});
      assert.equal((await delegate.handler({})).resultType,'failure','A disconnected extension cannot retain authority');
      return {sessionId:session,log:async()=>{}};
    },binding);
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('a prior native connection cannot transform policy from a replacement conversation',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-policy-session-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
    const suppliedInstructions=captureInstructions(root),intake=store.createNativeIntake('p',{session,owner,suppliedInstructions});
    const binding=join(root,'binding.json'),initial={state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'};
    writeFileSync(binding,JSON.stringify(initial));
    await observeFactory(async(config:any)=>{
      assert.match(config.systemMessage.sections.tool_instructions.action('Preserve permissions.'),/Factory delegation/);
      const nextSession=randomUUID(),next=store.createNativeIntake('p',{session:nextSession,owner,suppliedInstructions});
      writeFileSync(binding,JSON.stringify({...initial,intake:next.id,session:nextSession}));
      assert.throws(()=>config.systemMessage.sections.tool_instructions.action('Preserve permissions.'),/session|conversation/i,
        'A callback from the previous connection must not read a replacement conversation');
      const current=store.intake(next.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});
      return {sessionId:session,log:async()=>{}};
    },binding);
  }finally{store.close();}
});

test('worker problems reach the orchestrator once and leave the human turn and assignment intact',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-notices-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    execFileSync('git',['init','-q','-b','delivery',root]);
    store.registerProject({id:'p',repo:root,target:'delivery',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--version']}]});
    const draft=store.createIntake('p','Implement the export'),settled=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Export',acceptance:['Export works'],dependencies:[]}});
    const accepted=store.delegateIntake(settled.id,settled.revision),job=store.update(accepted.id,accepted.revision,'external-waiting',{phase:'Waiting',waitingFor:'external',feedback:['No test output contains Sender']});
    const intake=store.intake(draft.id),reports:{message:string;level:string}[]=[],seen=new Map<string,string>();
    const log=async(message:string,options:{level:string})=>{reports.push({message,...options});};
    await relayWorkerReports(store,intake.id,seen,log);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(reports.length,1);assert.match(reports[0]!.message,/Developer/);assert.match(reports[0]!.message,/Orchestrator/);assert.match(reports[0]!.message,/No test output contains Sender/);
    assert.deepEqual(store.get(job.id),job);assert.deepEqual(store.intake(intake.id),intake,'A machine report is never a new human instruction');
    store.update(job.id,job.revision,'owner-diagnosis',{phase:'Working',waitingFor:undefined,feedback:['Diagnose the project/test scope']});
    await relayWorkerReports(store,intake.id,seen,log);assert.equal(reports.length,2);assert.match(reports[1]!.message,/repair|diagnos/i);
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('a terminal native helper failure retains its cause without a successful stop hook',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-helper-failure-')),store=new FactoryStore(join(root,'factory.sqlite'));
  let subscribed=false;
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'delivery',checks:[],concurrency:2});
    const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
    const intake=store.createNativeIntake('p',{session,owner}),binding=join(root,'binding.json');
    writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
    await observeFactory(async config=>{
      config.hooks.onPreToolUse({toolName:'task',toolArgs:{agent_type:'explore'}});
      config.hooks.onSubagentStart({agentId:'failed-reader'});
      const timer=setTimeout(()=>{const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});},250);
      return {sessionId:session,log:async()=>{},on(handler:(event:any)=>void){
        subscribed=true;handler({type:'subagent.failed',agentId:'failed-reader',data:{error:'Provider disconnected'}});
        const task=store.intake(intake.id).native!.delegations!.find(item=>item.agent==='failed-reader')!;
        assert.equal(task.status,'failed');assert.equal(task.error,'Provider disconnected');
        assert.equal(store.nativeModelSlots('p'),1,'Only the foreground remains active');
        return ()=>clearTimeout(timer);
      }};
    },binding);
    assert.ok(subscribed,'The extension must observe terminal failures as well as successful stop hooks');
  }finally{store.close();}
});

test('a temporarily locked SQLite store does not discard an observed delegate failure',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-event-lock-')),database=join(root,'factory.sqlite'),store=new FactoryStore(database);
  let locker:ReturnType<typeof spawn>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try{
    store.registerProject({id:'p',repo:tmpdir(),target:'main',checks:[]});
    const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
    const intake=store.createNativeIntake('p',{session,owner}),binding=join(root,'binding.json'),ready=join(root,'locked');
    writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
    await observeFactory(async()=>{
      locker=spawn(process.execPath,['-e',`const {DatabaseSync}=require('node:sqlite');const fs=require('node:fs');
        const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');fs.writeFileSync(process.argv[2],'locked');
        setTimeout(()=>{db.exec('COMMIT');db.close();},7500);`,database,ready],{windowsHide:true,stdio:'ignore'});
      const deadline=Date.now()+5000;
      while(!existsSync(ready)&&Date.now()<deadline)await delay(20);
      assert.ok(existsSync(ready),'The second process must hold a real SQLite write lock');
      timer=setTimeout(()=>{const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});},10000);
      return {sessionId:session,log:async()=>{},on(handler:(event:any)=>void){
        handler({type:'subagent.failed',agentId:'reviewer',data:{toolCallId:'review',error:'Provider unavailable'}});
        return ()=>{};
      }};
    },binding);
    const task=store.intake(intake.id).native!.delegations?.find(item=>item.toolCallId==='review');
    assert.equal(task?.status,'failed');assert.equal(task?.error,'Provider unavailable');
  }finally{if(timer)clearTimeout(timer);if(locker&&locker.exitCode===null)locker.kill();store.close();}
});
