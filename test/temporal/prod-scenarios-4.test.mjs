import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../../src/project/project.ts';
import {brief,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-3.test.mjs.

// #929 (2026-12-17): a superagent scoped to project "compass" with owner authority for it was asked to deal with project "compass-dmf". It
// recommended removing the project and told the owner to widen its scope "on the Superagent page. That's another change only you can make."
// The owner wants parity: what the owner asks the superagent in the chat, it does. Under owner authority it widens its own scope and owner
// authority, discards the waiting request and removes the other project, and the owner sees a notice for each change it made as owner.
test('prod scenario: a superagent scoped to one project removes another project the owner asks about, widening its own scope and owner authority itself',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const otherRepo=join(s.state,'other-repo'),otherConfig=join(otherRepo,'crucible.json');
  mkdirSync(otherRepo,{recursive:true});
  git(otherRepo,'init','-q','-b','main');
  writeFileSync(otherConfig,JSON.stringify({id:'other',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
  git(otherRepo,'add','crucible.json');
  git(otherRepo,'commit','-q','-m','Configure Crucible');
  s.store.registerProject(loadProject(otherConfig));
  // The production setup: the identity listens to one project and holds owner authority for it.
  await s.owner(['superagent','scope',s.name,'--project','sample']);
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  await withWorker(s,async()=>{
    // The other project has a request still waiting for the owner.
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',otherConfig,s.request,'--json']);
    const draft=s.store.intakes().find(item=>item.project==='other');
    assert.ok(draft);
    await s.poll();

    // The owner asks the superagent to remove it. Outside its owner authority, the refusal names what the superagent runs itself.
    const refused=await s.run.async(['project','remove','other','--dry-run'],s.name);
    assert.equal(refused.status,1);
    // Owner authority no longer needs a wider listening scope (public #84); widening the scope too still works.
    assert.match(refused.stderr,/crucible superagent permissions lookout --grant owner --as lookout.*Its listening scope stays as it is/s);
    assert.doesNotMatch(refused.stderr,/only you|Superagent page/);
    await s.superagent(['superagent','scope',s.name,'--all-projects']);
    await s.superagent(['superagent','permissions',s.name,'--grant','owner','--project','other']);
    assert.deepEqual(s.queue.superagents.get(s.name).ownerProjects,['sample','other']);

    // The preview names the waiting request and the command that ends it; the superagent runs it, then removes the project.
    const preview=JSON.parse((await s.superagent(['project','remove','other','--dry-run','--json'])).stdout);
    assert.deepEqual(preview.blocking.map(item=>item.end),[`crucible discard ${draft.id}`]);
    await s.superagent(['discard',draft.id]);
    await s.superagent(['project','remove','other','--confirm','other']);
    assert.deepEqual(s.store.projects().map(item=>item.id),['sample']);
    const view=await s.poll();
    assert.ok(!(view.projects??[]).some(item=>item.id==='other'));
    assert.ok(![...view.needsYou,...view.running,...view.drafts,...view.history].some(item=>item.id===draft.id));

    // The owner sees each change the superagent made as owner on the dashboard, and the action log names the identity.
    const notices=s.queue.chatUnreachableLines().join('\n');
    assert.match(notices,/lookout used owner authority: crucible superagent scope lookout --all-projects\./);
    assert.match(notices,/lookout used owner authority: crucible superagent permissions lookout --grant owner --project other\./);
    assert.match(notices,/lookout used owner authority: crucible project remove other\./);
    const log=s.queue.superagents.log(s.name);
    assert.ok(log.some(row=>row.action==='discard'&&row.authority==='owner'));
    assert.ok(log.some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'));
  });
});

// #76 (2026-12-17): a connected superagent held owner authority for all projects and every permission, and the owner said "do
// anything I can do, so I do not have to click". Routine notices about its own owner commands and an idle event missed their
// pick-up and were escalated; it could not close the escalations the owner then held ("own escalation, which only the owner
// decides"), had no CLI for "mark this notice handled", and a complete from another shell of the same chat, minutes after its claim,
// was refused with "Claim this event in the current session before acting."
test('prod scenario: a superagent with owner authority for all projects closes escalations and notices itself, and routine notices do not escalate',{timeout:300_000},async t=>{
  const {watchObservation}=await import('../../src/superagent/watch-events.ts');
  const s=await scenario(t);
  // The dashboard's detector observes the view with the owner notices, as it does in production.
  const observe=async()=>{
    const view=await s.data.refresh(),observation=watchObservation({...view,banners:[...view.banners,...s.queue.chatUnreachableLines()]});
    observation.candidates.push({key:'idle',event:{kind:'idle',project:null,goal:null,ticket:null,reason:'No active goals remain.'}});
    s.queue.observe(observation);
    return view;
  };
  await withWorker(s,async()=>{
    await s.owner(['superagent','scope',s.name,'--all-projects']);
    await s.owner(['superagent','permissions',s.name,'--grant','owner,schedule,cancel,discard,dismiss,pause,resume,manage,amend']);
    // Owner commands the superagent ran for the owner leave notices.
    await s.superagent(['superagent','permissions',s.name,'--grant','note']);
    await s.superagent(['superagent','scope',s.name,'--all-projects']);
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const draft=s.store.intakes().find(item=>item.project==='sample');
    await observe();
    const asked=s.planningEvent(draft.id);
    assert.ok(asked);
    // Ten minutes pass without a pick-up.
    s.queue.tickSuperagent(Date.now()+11*60_000);
    const snapshot=s.queue.superagents.snapshot(),byId=new Map(snapshot.events.map(item=>[item.event.id,item.event]));
    const escalated=snapshot.events.filter(item=>item.event.kind==='escalation').map(item=>byId.get(item.event.relatedEvent));
    assert.ok(escalated.some(event=>event.kind==='needs-owner'),'the unanswered question is escalated');
    assert.deepEqual(escalated.filter(event=>event.kind==='idle'||/used owner authority/.test(event.detail??'')),[],'routine idle and owner-authority notices are not escalated');
    const escalation=snapshot.events.find(item=>item.event.kind==='escalation'&&byId.get(item.event.relatedEvent).kind==='needs-owner').event;
    assert.equal(escalation.superagent,s.name);

    // Its own escalation: owner authority for all projects decides it as the owner would.
    await s.superagent(['superagent','claim',escalation.id]);
    await s.superagent(['superagent','complete',escalation.id,'--reason','The owner asked me to handle it in the chat.']);
    // The notices: the dashboard's Mark handled, from the CLI.
    const notices=snapshot.events.filter(item=>item.event.kind==='banner'&&/used owner authority/.test(item.event.detail??'')).map(item=>item.event.id);
    assert.equal(notices.length,2);
    for(const id of notices)await s.superagent(['notify','handled',id]);
    assert.deepEqual(s.queue.chatUnreachableLines(),[]);
    // The Needs you item: the draft's Discard, from the CLI.
    await s.superagent(['discard',draft.id]);
    const view=await observe();
    assert.ok(!view.needsYou.some(goal=>goal.id===draft.id));
    const log=s.queue.superagents.log(s.name);
    assert.equal(log.filter(row=>row.action==='mark warning handled'&&row.authority==='owner').length,3);

    // A claim the chat made minutes ago: its lease lapsed, and complete from another shell of the chat is accepted.
    const idle=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='idle'&&item.status!=='handled').event.id;
    await s.superagent(['superagent','claim',idle]);
    s.queue.tickSuperagent(Date.now()+3*60_000);
    await s.superagent(['superagent','complete',idle,'--reason','Nothing runs; told the owner.']);
    assert.ok(s.queue.superagents.log(s.name).some(row=>row.action==='renew claim'&&row.event===idle));
  });
});

// Public #77 (2026-12-17, release 2026.12.17.2): the owner asked the chat superagent to send a design request through intake on the
// grill-with-docs route. The Orchestrator returned round 1, seven numbered questions each with a recommendation and its reasoning, and the
// superagent condensed them into one multiple-choice prompt ("accept all recommendations" or two variants) the owner could not follow.
// The round is the owner's: the event says so, the brief carries every question, and an answer needs the owner's decision for each,
// with or without owner authority.
test('prod scenario: a grill-with-docs round reaches the superagent marked for the owner, and only the owner\'s decision per question answers it',{timeout:300_000},async t=>{
  const {chatMessage}=await import('../../src/superagent/superagent-chat.ts');
  const s=await scenario(t);
  const round='Route: grill-with-docs.\n\nRound 1.\n\n'+Array.from({length:7},(_,index)=>
    `${index+1}. **Decision ${index+1}**: which way should the export handle case ${index+1}?\n   Recommended: the first option, because the glossary already names it.`).join('\n\n');
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const request=join(s.state,'design.txt');
    writeFileSync(request,'Design the CSV export through the grill-with-docs route.');
    s.replies.push({message:round,notes:'Round 1 asked.',ready:false,ownerPending:true});
    await s.superagent(['intake',s.config,request,'--json']);
    const draft=s.store.intakes().find(item=>item.messages[0]?.content.includes('grill-with-docs'));
    const id=await s.waitFor('the round 1 event',async()=>{await s.poll();return s.planningEvent(draft.id);});
    const event=s.queue.superagents.snapshot().events.find(item=>item.event.id===id).event;
    assert.deepEqual([event.reason,event.route,event.audience],['An Orchestrator planning reply is needed.','grill-with-docs','owner']);
    const message=chatMessage({name:s.name,tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,event});
    assert.match(message,/^Audience: owner\b[^\n]*every question[^\n]*in full/m);
    await s.superagent(['superagent','claim',id]);
    const text=(await s.superagent(['superagent','brief',id])).stdout;
    assert.match(text,/^Owner round: grill-with-docs, questions 1-7\./m);
    const json=JSON.parse((await s.superagent(['superagent','brief',id,'--json'])).stdout);
    assert.deepEqual(json.ownerRound,{route:'grill-with-docs',audience:'owner',questions:[1,2,3,4,5,6,7]});
    assert.equal(json.goal.question.trim(),round,'the brief carries all seven questions with their recommendations');
    const answer=async value=>{
      const file=join(s.state,`answer-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file,JSON.stringify(value));
      await s.run.async(['superagent','claim',id],s.name);
      return s.run.async(['superagent','answer',id,file,'--json'],s.name);
    };
    // The reported condensation is refused, and owner authority does not get past it.
    const condensed={decision:'Accept all recommendations.',reason:'The owner chose option A of three.'};
    for(const grant of [false,true]){
      if(grant)await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
      const refused=await answer(condensed);
      assert.equal(refused.status,1,refused.stdout);
      assert.match(refused.stderr,/owner's own decision for each question/);
    }
    assert.equal(s.prompts.length,1,'no planning turn ran for a refused answer');
    // The superagent put the round to the owner in full in the chat; their decisions go back in one answer.
    s.replies.push({message:'Plan settled; waiting for your go.',notes:'Decisions recorded.',brief,ready:true,start:false,ownerPending:true});
    const decisions=Array.from({length:7},(_,index)=>({question:index+1,decision:index===3?'No: keep the current behaviour.':'Yes, as you recommend.'}));
    const accepted=await answer({ownerDecisions:decisions,reason:'The owner answered each question in the chat.'});
    assert.equal(accepted.status,0,accepted.stderr);
    await s.waitFor('the next planning turn',()=>s.prompts.length===2||undefined);
    for(const line of ['Q1: Yes, as you recommend.','Q4: No: keep the current behaviour.','Q7: Yes, as you recommend.'])
      assert.ok(s.prompts[1].includes(line),line);
    assert.match(s.prompts[1],/The owner's own decisions for this round, relayed by superagent lookout/);
  });
});
