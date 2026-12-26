import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {applyBackendRebind,recordBackendRebind} from '../src/agents/backend-rebind.ts';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {GitDelivery} from '../src/project/git.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {readBackendConfiguration,resolveNarrowingRounds,type BackendSelection} from '../src/agents/backend-config.ts';
import {readMvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {evaluateMvpHook} from './read-guard-fixture.ts';
import {prepareMvpHooks} from '../src/guard/mvp-native-hooks.ts';
import type {TriageContext} from '../src/checks/orchestrator-triage.ts';
import {loadProject} from '../src/project/project.ts';
import {readGoalTicketCheck,recordGoalTicketChecks} from '../src/temporal/goal-preparation.ts';
// @ts-expect-error The activities are plain JavaScript.
import {prepareOrchestratorTriage,prepareRulingReview,readOrchestratorTriage,readRulingReview} from '../src/temporal/triage-activities.mjs';


const ctx:TriageContext={stop:'replan',reason:'Define imported reports',brief:{outcome:'Import reports',acceptance:['Require approval.']},
  ledger:'{"entries":[]}',verdicts:[],autonomy:'conservative',rulings:0,bounded:true};
const codex={cli:'codex',model:'gpt-6.2-astra',reasoning:'low'} as const;
const claude={cli:'claude',model:'claude-opus-5-5',reasoning:'low'} as const;
const review={verdict:'no-conflict',permitsForbidden:'no',bounded:'yes',changesPublicBehavior:'no',settles:'yes',citations:ctx.brief.acceptance};
const ruling={kind:'rule',title:'Imported reports',mechanism:'report reading',rule:'Require approval.',conservative:true,
  readingPoint:'readReport',test:'Read the report.',verifier:'Check approval.',narrows:'Report classification.',
  nowAccepted:[],nowRejected:[],acceptanceLinesTouched:[],invariantsTouched:[],verifierScope:'Checks approval.',
  scope:{forms:['One fixture'],risk:'ordinary',outOfScope:'Other inputs are refused.'}};

function scratch(t:TestContext){
  const directory=mkdtempSync(join(tmpdir(),'hf-triage-evidence-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
}

test('a ticket blob read stays bound to the target commit through the native guard',async t=>{
  const root=scratch(t),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args:string[])=>git.command(repo,...args);
  await command('init','-b','main');
  writeFileSync(join(repo,'existing.txt'),'Committed evidence');
  await command('add','existing.txt');
  await command('-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','-m','base');
  const base=await command('rev-parse','HEAD');
  const index=join(repo,'.git','index'),before={bytes:readFileSync(index),mtime:statSync(index).mtimeMs};
  const checkout=await git.prepareDetachedWorktree(repo,join(root,'probe'),base,root,true);
  assert.equal(await git.command(checkout.path,'rev-parse','HEAD'),base);
  await assert.rejects(git.command(checkout.path,'symbolic-ref','-q','HEAD'));
  assert.equal(existsSync(join(checkout.path,'existing.txt')),false);
  const show=['--no-replace-objects','--no-lazy-fetch','show','--no-ext-diff','--no-textconv','--no-notes','--no-decorate','--no-mailmap'];
  assert.equal(await git.command(checkout.path,...show,`${base}:existing.txt`),'Committed evidence');
  const mvpGit={branch:'main',base,pinnedFiles:true as const};
  const guard=prepareMvpHooks({id:'ticket-check',directory:join(root,'turn'),cwd:checkout.path,executable:process.execPath,args:[],
    mvpMode:'answer',readOnlyTicketCheck:true,instructions:captureInstructions(root),mvpGit})!;
  const policy=readMvpHookPolicy(guard.policy);
  const read=(object:string)=>evaluateMvpHook(policy,'claude',{hook_event_name:'PreToolUse',tool_name:'Bash',
    tool_input:{command:`git ${show.join(' ')} ${object}`}},guard.policy).allowed;
  assert.equal(read(`${base}:existing.txt`),true);
  assert.equal(read('HEAD:existing.txt'),false);
  assert.equal(read(`${base}:../outside.txt`),false);
  assert.equal(evaluateMvpHook(policy,'claude',{hook_event_name:'PreToolUse',tool_name:'Bash',
    tool_input:{command:'git status --short'}},guard.policy).allowed,false,'A probe cannot refresh an index');
  await git.removeDetachedWorktree(repo,checkout.path,checkout.owner,root);
  assert.equal(existsSync(checkout.path),false);
  assert.deepEqual({bytes:readFileSync(index),mtime:statSync(index).mtimeMs},before);
});

test('a ticket observation reports a failed save when its SQLite store is unavailable',async t=>{
  const root=scratch(t),path=join(root,'goal.json'),state=join(root,'unavailable.sqlite');
  mkdirSync(state);
  const bytes=JSON.stringify({intake:{id:'fixture'},route:{state}});
  writeFileSync(path,bytes);
  const saved=await recordGoalTicketChecks({path,sha256:createHash('sha256').update(bytes).digest('hex')},'outcome',[
    {phase:'planning',outcome:'unchecked',at:'2026-01-01T00:00:00Z',covered:[],remaining:['Export CSV']},
  ]);
  assert.equal(saved,false);
});

test('a ticket probe recognizes an explicit replacement in the captured tracker links',async t=>{
  const root=scratch(t),target='a'.repeat(40),url='https://github.com/acme/widgets/issues/42';
  const quote='Superseded by #42. Use the replacement instead.';
  const ticket={url:'https://github.com/acme/widgets/issues/41',body:quote};
  writeFileSync(join(root,'stdout.log'),JSON.stringify({ticketCheck:{target,superseded:{url,quote}}}));
  const inspect=(links:{url:string;body:string}[])=>readGoalTicketCheck(root,root,target,['Export CSV'],'dispatch','2026-01-01T00:00:00Z',{ticket,links});
  assert.equal((await inspect([])).outcome,'unchecked','An unbound tracker reference cannot replace a ticket');
  const result=await inspect([{url,body:'The new CSV request'}]);
  assert.equal(result.outcome,'superseded');
  assert.deepEqual(result.replacement,{url,quote});
});

test('Copilot cannot attribute an interim clearance to the model that issued the final objection',async t=>{
  const root=scratch(t);
  const proposed={id:'p',directory:join(root,'proposal'),backend:claude};
  const reviewed={id:'r',directory:join(root,'review'),backend:{cli:'copilot'}};
  mkdirSync(proposed.directory);
  mkdirSync(reviewed.directory);
  writeFileSync(join(proposed.directory,'native-session.json'),JSON.stringify({id:'p',session:'p',provider:'claude'}));
  writeFileSync(join(proposed.directory,'claude-completion.json'),JSON.stringify({version:1,id:'p',session:'p',provider:'claude',model:'claude-opus-5-5'}));
  writeFileSync(join(reviewed.directory,'native-session.json'),JSON.stringify({id:'r',session:'r',provider:'copilot'}));
  const message=(turnId:string,content:string)=>({type:'assistant.message',data:{turnId,content}});
  const usage=(turnId:string,model:string)=>({type:'session.usage_record',data:{turnId,usage:{model}}});
  const end=(turnId:string)=>({type:'assistant.turn_end',data:{turnId}});
  const clear=JSON.stringify(review),objection='The proposal permits an input the owner explicitly forbids.';
  const interim=[message('interim',clear),usage('interim','claude-opus-5-5'),end('interim')];
  const final=[message('answer',clear),usage('answer',testModel.modelId),end('answer')];
  const judge=async(events:object[])=>{
    writeFileSync(join(reviewed.directory,'stdout.log'),events.map(event=>JSON.stringify(event)).join('\n'));
    return readRulingReview(reviewed.directory,ctx,false,{proposed,reviewed,ruling});
  };
  assert.equal((await judge(final)).cleared,true);
  for(const [label,events] of [
    ['later objection',[...interim,message('answer',objection),...final.slice(1)]],
    ['same-turn prose after JSON',[final[0]!,message('answer',objection),...final.slice(1)]],
    ['two verdicts',[final[0]!,final[0]!,...final.slice(1)]],
    ['same-turn model switch',[final[0]!,usage('answer','claude-opus-5-5'),...final.slice(1)]],
  ] as const)assert.equal((await judge([...events])).cleared,false,label);
});

test('Copilot keeps untagged and mismatched messages before the answering turn ends',async t=>{
  const directory=scratch(t),proposed={id:'p',directory:join(directory,'proposal'),backend:claude};
  const reviewed={id:'r',directory:join(directory,'review'),backend:{cli:'copilot'}};
  mkdirSync(proposed.directory);
  mkdirSync(reviewed.directory);
  writeFileSync(join(proposed.directory,'native-session.json'),JSON.stringify({id:'p',session:'p',provider:'claude'}));
  writeFileSync(join(proposed.directory,'claude-completion.json'),JSON.stringify({version:1,id:'p',session:'p',provider:'claude',model:claude.model}));
  writeFileSync(join(reviewed.directory,'native-session.json'),JSON.stringify({id:'r',session:'r',provider:'copilot'}));
  for (const turnId of [undefined,'other']) {
    const events=[{type:'assistant.turn_start',data:{turnId:'answer'}},
      {type:'assistant.message',data:{turnId:'answer',content:JSON.stringify(review)}},
      {type:'assistant.message',data:{turnId,content:'The ruling permits a forbidden input.'}},
      {type:'session.usage_record',data:{turnId:'answer',usage:{model:codex.model}}},
      {type:'assistant.turn_end',data:{turnId:'answer'}}];
    writeFileSync(join(reviewed.directory,'stdout.log'),events.map(event=>JSON.stringify(event)).join('\n'));
    assert.equal((await readRulingReview(reviewed.directory,ctx,false,{proposed,reviewed,ruling})).cleared,false);
  }
});

test('a duplicate key in the final structured review prevents clearance',async t=>{
  const directory=scratch(t),proposed={id:'p',directory,backend:codex},reviewed={id:'r',directory:join(directory,'review'),backend:claude};
  mkdirSync(reviewed.directory);
  const rollout=join(directory,'rollout.jsonl');
  writeFileSync(join(directory,'native-session.json'),JSON.stringify({id:'p',session:'p',provider:'codex'}));
  writeFileSync(join(directory,'native-checkpoint.json'),JSON.stringify({id:'p',session:'p',provider:'codex',path:rollout}));
  writeFileSync(join(directory,'native-receipts.json'),JSON.stringify({thread:'p',turn:'answer'}));
  writeFileSync(rollout,[{type:'session_meta',payload:{id:'p'}},{type:'turn_context',payload:{turn_id:'answer',model:codex.model}}].map(event=>JSON.stringify(event)).join('\n'));
  writeFileSync(join(reviewed.directory,'native-session.json'),JSON.stringify({id:'r',session:'r',provider:'claude'}));
  writeFileSync(join(reviewed.directory,'claude-completion.json'),JSON.stringify({version:1,id:'r',session:'r',provider:'claude',model:claude.model}));
  const clear=JSON.stringify(review);
  for(const [content,cleared] of [[clear,true],['{"permitsForbidden":"yes",'+clear.slice(1),false],
    [clear.slice(0,-1)+',"cases":[{"finding":"F1","finding":"F2","decided":"Refused"}]}',false]] as const){
    writeFileSync(join(reviewed.directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'claude',final:true,data:{content}}));
    assert.equal((await readRulingReview(reviewed.directory,ctx,false,{proposed,reviewed,ruling})).cleared,cleared);
  }
});

test('a duplicate key invalidates the proposer answer in either output format',async t=>{
  const directory=scratch(t);
  const valid=JSON.stringify({...ruling,decision:'rule',changesPublicBehavior:false,problemSummary:'Reports stopped.',proposalSummary:'Require approval.'});
  const nested=valid.replace('"risk":"ordinary"','"r\\u0069sk":"security","risk":"ordinary"');
  for(const encode of [(content:string)=>content,(content:string)=>JSON.stringify({type:'assistant.message',data:{content:'Here is the proposal.\n```json\n'+content+'\n```'}})]){
    for (const [content,kind] of [[valid,'rule'],['{"conservative":false,'+valid.slice(1),'invalid'],[nested,'invalid']]) {
      writeFileSync(join(directory,'stdout.log'),encode(content!));
      assert.equal((await readOrchestratorTriage(directory,ctx)).kind,kind);
    }
  }
});

test('a proposal refused again after its correction is read as an owner question (#1005)',async t=>{
  const directory=scratch(t);
  const {scope:_,...unscoped}=ruling as Record<string,unknown>;
  const answer=JSON.stringify({...unscoped,decision:'rule',changesPublicBehavior:false,problemSummary:'Reports stopped.',proposalSummary:'Require approval.'});
  writeFileSync(join(directory,'stdout.log'),answer);
  const first=await readOrchestratorTriage(directory,ctx);
  assert.deepEqual([first.kind,first.finding,first.previousAnswer],['invalid','unbounded',answer]);
  const second=await readOrchestratorTriage(directory,{...ctx,previousError:first.finding,previousAnswer:first.previousAnswer});
  assert.equal(second.kind,'ask-owner');
  assert.match(second.question,/my ruling "Imported reports" could not be offered \(it leaves the inputs it covers open-ended\)\?$/);
  assert.equal(second.suggestions.length,1);
});

for(const cli of ['codex','claude'] as const)test(`${cli} cannot clear an interim, ambiguous or mismatched verdict`,async t=>{
  const root=scratch(t),model=cli==='codex'?testModel.modelId:'claude-opus-5-5';
  const proposed={id:'p',directory:join(root,'proposal'),backend:cli==='codex'?claude:codex};
  const reviewed={id:'r',directory:join(root,'review'),backend:{cli}};
  for(const [spec,actual] of [[proposed,proposed.backend.model],[reviewed,model]] as const){
    mkdirSync(spec.directory);
    const put=(name:string,value:unknown)=>writeFileSync(join(spec.directory,name+'.json'),JSON.stringify(value));
    const provider=spec.backend.cli,session=spec.id;
    put('native-session',{id:spec.id,session,provider});
    if(provider==='claude')put('claude-completion',{version:1,id:spec.id,session,provider,model:actual});
    else{
      const path=join(spec.directory,'rollout.jsonl');
      put('native-checkpoint',{id:spec.id,session,provider,path});
      put('native-receipts',{thread:session,turn:'answer'});
      writeFileSync(path,[{type:'session_meta',payload:{id:session}},
        {type:'turn_context',payload:{turn_id:'answer',model:actual}}].map(row=>JSON.stringify(row)).join('\n'));
    }
  }
  const clear=JSON.stringify(review),objection='The proposal permits an input the owner explicitly forbids.';
  const message=(content:string,options:Record<string,unknown>={})=>({type:'assistant.message',provider:cli,data:{content,model},...options});
  const codexTurn=(...messages:string[])=>{
    const output:Record<string,unknown>[]=[];
    const events=new CodexRoleEvents('r',event=>output.push(event),true);
    events.bindTurn('answer');
    events.accept({method:'turn/completed',params:{threadId:'r',turn:{id:'answer',status:'completed',
      items:messages.map(text=>({type:'agentMessage',phase:'final_answer',text}))}}});
    events.publish();
    return output[0]!;
  };
  const final=(content:string)=>cli==='codex'?codexTurn(content):message(content,{final:true});
  const judge=async(events:object[])=>{
    writeFileSync(join(reviewed.directory,'stdout.log'),events.map(event=>JSON.stringify(event)).join('\n'));
    return readRulingReview(reviewed.directory,ctx,false,{proposed,reviewed,ruling});
  };
  assert.equal((await judge([final(clear)])).cleared,true);
  assert.equal((await judge([message(clear),final(objection)])).cleared,false,'final prose objection');
  assert.equal((await judge([final(clear+'\n'+objection)])).cleared,false,'prose after JSON');
  assert.equal((await judge([final(clear+'\n'+clear)])).cleared,false,'multiple verdicts in the final answer');
  assert.equal((await judge(cli==='codex'?[codexTurn(clear,clear)]:[message(clear),message(clear),final(clear)])).cleared,false,
    'multiple assistant verdicts in the same turn');
  assert.equal((await judge(cli==='codex'?[{...final(clear),turnId:'older'}]:[
    {...message(clear),data:{content:clear,model:'claude-haiku-5-5'}},final(clear),
  ])).cleared,false,'answer model evidence must belong to the answering turn');
});

test('an ADR beyond the Git output limit reports an unreadable requirement source',async t=>{
  const root=scratch(t),git=new GitDelivery(),source='docs/adr/oversized.md';
  await git.command(root,'init','-b','main');
  mkdirSync(join(root,'docs','adr'),{recursive:true});
  writeFileSync(join(root,source),Buffer.alloc(8*1024*1024+1,65));
  await git.command(root,'add',source);
  await git.command(root,'-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','-m','base');
  const result=await prepareOrchestratorTriage({id:'p',directory:join(root,'proposal'),owner:{cwd:root},bounded:true,
    team:{project:{id:'fixture',repo:root,checks:[]},outcome:ctx.brief.outcome,acceptance:ctx.brief.acceptance},
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'},stop:'replan',reason:ctx.reason,verdicts:[],
    base:(await git.command(root,'rev-parse','HEAD')).trim()});
  assert.equal(result.invocation,undefined);
  assert.match(result.finding,/docs\/adr\/oversized\.md.*8 MiB/);
});

test('a configured requirement file must exist in the pinned tree',async t=>{
  const root=scratch(t),git=new GitDelivery(),source='rules/required.md';
  await git.command(root,'init','-b','main');
  await git.command(root,'-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','--allow-empty','-m','base');
  mkdirSync(join(root,'rules'));
  writeFileSync(join(root,source),'Uncommitted rules cannot supply the pinned requirements.');
  const result=await prepareOrchestratorTriage({id:'p',directory:join(root,'proposal'),owner:{cwd:root},bounded:true,
    team:{project:{id:'fixture',repo:root,checks:[],architecture:{rules:source}},outcome:ctx.brief.outcome,acceptance:ctx.brief.acceptance},
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'},stop:'replan',reason:ctx.reason,verdicts:[],
    base:(await git.command(root,'rev-parse','HEAD')).trim()});
  assert.equal(result.invocation,undefined);
  assert.match(result.finding,/rules\/required\.md.*pinned/);
});

test('triage contexts say the owner decides, and narrowingRounds still layers project over global (#970)',async t=>{
  const root=scratch(t),app=join(root,'app'),config=join(app,'crucible','config.json'),file=join(root,'crucible.json');
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=app;
  t.after(()=>{if(previous===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previous;});
  mkdirSync(join(app,'crucible'),{recursive:true});
  writeFileSync(file,JSON.stringify({id:'fixture',repo:'.',target:'main',checks:[{name:'unit',executable:'node',args:[]}]}));
  const project=loadProject(file);
  const prepared=await prepareOrchestratorTriage({id:'p',directory:join(root,'proposal'),owner:{cwd:root},bounded:true,
    team:{project,outcome:ctx.brief.outcome,acceptance:ctx.brief.acceptance},
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'},stop:'replan',reason:ctx.reason,verdicts:[]});
  assert.equal(prepared.context.ownerDecides,true);
  assert.equal('autoApply' in prepared.context,false);
  assert.equal(resolveNarrowingRounds(app),2);
  writeFileSync(config,JSON.stringify({version:1,triage:{autoApply:false,narrowingRounds:4}}));
  assert.equal(readBackendConfiguration(app),undefined,'triage alone leaves the built-in backend in force');
  assert.equal(resolveNarrowingRounds(app),4);
  assert.equal(resolveNarrowingRounds(app,{narrowingRounds:3}),3);
  writeFileSync(config,JSON.stringify({version:1,triage:{autoApply:true}}));
  assert.throws(()=>readBackendConfiguration(app),/triage\.autoApply was removed/);
  assert.throws(()=>loadProject(file,JSON.stringify({id:'fixture',repo:'.',target:'main',bootstrap:true,checks:[],triage:{autoApply:'yes'}})),/triage\.autoApply was removed/);
  assert.throws(()=>loadProject(file,JSON.stringify({id:'fixture',repo:'.',target:'main',bootstrap:true,checks:[],triage:{narrowingRounds:0}})),/triage\.narrowingRounds/);
});

test('a later Codex turn cannot establish independence from the launch model or session selection',async t=>{
  const root=scratch(t);
  const proposed={id:'p',directory:join(root,'proposal'),backend:codex};
  const reviewed={id:'r',directory:join(root,'review'),backend:codex};
  const put=(directory:string,name:string,value:unknown)=>writeFileSync(join(directory,name+'.json'),JSON.stringify(value));
  for(const [spec,model] of [[proposed,'gpt-6.2-astra'],[reviewed,testModel.modelId]] as const){
    mkdirSync(spec.directory);
    put(spec.directory,'native-session',{id:spec.id,session:spec.id,provider:'codex',model});
    put(spec.directory,'model-selection',{session:spec.id,modelId:model});
  }
  const content=JSON.stringify(review);
  writeFileSync(join(reviewed.directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',threadId:reviewed.id,
    turnId:'answer',data:{content,reviewMessages:[content]}}));
  const judge=()=>readRulingReview(reviewed.directory,ctx,false,{proposed,reviewed,ruling});
  assert.equal((await judge()).cleared,false,'current selection is not evidence of the final answer model');
  rmSync(join(reviewed.directory,'model-selection.json'));
  assert.equal((await judge()).cleared,false,'launch model alone cannot identify the answering model');
  for(const [spec,model] of [[proposed,'gpt-6.2-astra'],[reviewed,'gpt-6.3-astra']] as const){
    const path=join(spec.directory,'rollout.jsonl');
    put(spec.directory,'native-checkpoint',{id:spec.id,session:spec.id,provider:'codex',path});
    put(spec.directory,'native-receipts',{thread:spec.id,turn:'answer'});
    writeFileSync(path,[{type:'session_meta',payload:{id:spec.id}},
      {type:'turn_context',payload:{turn_id:'older',model:testModel.modelId}},
      {type:'turn_context',payload:{turn_id:'answer',model}}].map(row=>JSON.stringify(row)).join('\n'));
  }
  const result=await judge();
  assert.deepEqual(result.models,{proposer:'codex:astra',reviewer:'codex:astra'});
  assert.equal(result.cleared,false);
});

test('the proposer and reviewer keep their own project roles through launch rebinding',async t=>{
  const root=scratch(t);
  const commands={codex:{executable:'C:/captured/codex.exe',args:[]},claude:{executable:'C:/captured/claude.exe',args:[]}};
  const configuration={version:1 as const,roles:{orchestrator:codex,developer:codex,verifier:codex,triage:codex,rulingReview:claude}};
  const team={project:{id:'fixture',repo:root,checks:[]},outcome:ctx.brief.outcome,acceptance:ctx.brief.acceptance,backend:{configuration,commands}};
  const request={team,owner:{cwd:root},context:ctx};
  const {invocation:proposal}=await prepareOrchestratorTriage({...request,id:'p',directory:join(root,'p'),bounded:true,
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'}});
  const {invocation:corrected}=await prepareOrchestratorTriage({...request,id:'c',directory:join(root,'c'),bounded:true,previousError:'unbounded',
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'}});
  assert.deepEqual([proposal.purpose,corrected.purpose],[undefined,{run:'c',recovery:true}]);
  const {invocation:reviewer}=await prepareRulingReview({...request,id:'r',directory:join(root,'r'),ruling});
  const selection:BackendSelection={configuration,commands:{codex:{...commands.codex,executable:'C:/selected/codex.exe'},
    claude:{...commands.claude,executable:'C:/selected/claude.exe'}}};
  for(const [spec,backend,role] of [[proposal,codex,'triage'],[reviewer,claude,'rulingReview']] as const){
    assert.equal(recordBackendRebind(spec,selection)?.role,role);
    const launch=applyBackendRebind(spec);
    assert.deepEqual(launch.backend,backend);
    assert.equal(launch.executable,selection.commands[backend.cli]!.executable);
  }
});

test('triage and ruling review inherit the ticket checkout and retained evidence as read-only grants',async t=>{
  const root=scratch(t),instructions=captureInstructions(root);
  const repo=join(root,'project'),cwd=join(root,'checkout'),author=join(root,'author'),unrelated=join(root,'sibling');
  for(const path of [repo,cwd,author,unrelated])mkdirSync(path);
  for(const path of [repo,cwd,author,unrelated])writeFileSync(join(path,'evidence.txt'),'fixture');
  const commands={codex:{executable:process.execPath,args:[]},claude:{executable:process.execPath,args:[]}};
  const configuration={version:1 as const,roles:{orchestrator:codex,developer:codex,verifier:codex,triage:codex,rulingReview:claude}};
  const team={project:{id:'fixture',repo,target:'main',checks:[]},outcome:ctx.brief.outcome,acceptance:ctx.brief.acceptance,backend:{configuration,commands}};
  const owner={cwd,directory:author,instructions,mvpGit:{branch:'factory/fixture',base:'a'.repeat(40)}};
  const request={team,owner,context:ctx};
  const {invocation:proposal}=await prepareOrchestratorTriage({...request,id:'p',directory:join(root,'p'),bounded:true,
    location:{state:join(root,'factory.sqlite'),intake:'i',key:'t'}});
  const {invocation:reviewer}=await prepareRulingReview({...request,id:'r',directory:join(root,'r'),ruling});
  for(const spec of [proposal,reviewer]){
    const guard=prepareMvpHooks(spec);
    assert.ok(guard);
    const policy=readMvpHookPolicy(guard.policy);
    const call=(tool_name:string,tool_input:object)=>evaluateMvpHook(policy,spec.backend.cli,{hook_event_name:'PreToolUse',cwd,tool_name,tool_input});
    assert.equal(policy.mode,'answer');
    for(const directory of [repo,cwd,author])assert.equal(call('Read',{file_path:join(directory,'evidence.txt')}).allowed,true,directory);
    assert.equal(call('Read',{file_path:join(instructions.directory,'roles','orchestrator.md')}).allowed,true);
    assert.equal(call('Read',{file_path:join(unrelated,'evidence.txt')}).allowed,false);
    assert.equal(call('Write',{file_path:'evidence.txt',content:'changed'}).allowed,false);
  }
});
