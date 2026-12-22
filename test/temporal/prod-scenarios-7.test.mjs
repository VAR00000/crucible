import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as activities from '../../src/temporal/activities.mjs';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {scenario,src,routeQuestion,goAsk,brief,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-6.test.mjs.

// Public #85 (Windows prod): a superagent identity had a start grant and its chat pointed at an earlier Claude Code session that no longer
// existed (`superagent list` showed "listening": false). In a new session the owner asked it to work, and `crucible intake ... --as <name> --json`
// started delivery with no warning. The ticket hold reached only the owner's phone, and the chat-unreachable banner arrived ~25 minutes later,
// after a failed delivery, naming the old session.
test('prod scenario: intake as an identity whose chat session is gone warns, marks the chat unreachable at once, and stays quiet once it is connected',{timeout:300_000},async t=>{
  // Claude Code lists only the current session; the recorded one is gone.
  const s=await scenario(t,{tool:'claude',modules:{
    'superagent-start-reach.ts|./claude-sessions.ts':`export * from ${src('agents/claude-sessions.ts')};
      export const claudeSessionLookup=()=>async()=>[{id:'current-session-id',name:'Current session'}];`}});
  await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
  s.queue.connectSuperagentChat({name:s.name},'Earlier session',undefined,'earlier-session-id');
  const registration=()=>s.queue.superagents.registrations().find(item=>item.name===s.name);
  assert.equal(registration().reach.state,'chat','before the intake nothing shows the chat as gone');
  assert.equal(s.queue.chatUnreachableLines().length,0);

  await withWorker(s,async()=>{
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    const started=await s.superagent(['intake',s.config,s.request,'--json']);
    const document=JSON.parse(started.stdout);
    assert.equal(document.warnings?.length,1,started.stdout);
    assert.match(document.warnings[0],/crucible superagent connect --session "<this chat's current session name>" --as lookout/);
    assert.match(document.warnings[0],/Earlier session/);
    assert.equal(s.store.intakes().length,1,'the intake is not refused');

    // The failure is recorded as a failed delivery would, so the banner and the reach state exist now, not 25 minutes later.
    assert.equal(registration().reach.state,'chat-unreachable');
    assert.match(registration().chat.failure,/Claude Code session Earlier session not found\./);
    const lines=s.queue.chatUnreachableLines();
    assert.equal(lines.length,1);
    assert.match(lines[0],/Superagent lookout chat is unreachable\./);
    const view=await s.data.refresh();
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...s.queue.chatUnreachableLines()]}));
    assert.ok(s.planningEvent(s.store.intakes()[0].id),'the route question still reaches the superagent');
    const banners=s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='banner'&&item.event.warningKey==='chat-unreachable:lookout');
    assert.equal(banners.length,1,'the chat-unreachable banner is raised with the first poll, not after a failed delivery');

    // delegate and run --intake start goals too (the dashboard's Start): they check the chat as well and carry the warning.
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.superagent(['intake',s.config,s.request,'--json']);
    const planned=s.store.intakes().at(-1);
    const delegated=await s.superagent(['delegate',planned.id,String(s.store.intake(planned.id).revision)]);
    const delegation=JSON.parse(delegated.stdout);
    assert.equal(delegation.warnings?.length,1,delegated.stdout);
    assert.match(delegation.warnings[0],/crucible superagent connect --session/);

    // Connected to the current session, the next intake carries no warning.
    s.queue.connectSuperagentChat({name:s.name},'Current session',undefined,'current-session-id');
    assert.equal(registration().reach.state,'chat');
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    const next=await s.superagent(['intake',s.config,s.request,'--json']);
    assert.equal(JSON.parse(next.stdout).warnings,undefined,next.stdout);
    assert.equal(registration().reach.state,'chat');
  });
});

// Public #86 (Windows prod): a goal delivered docs/invariants/<area>.md files with one sentence of intro under the title. `crucible setup status`
// then said every named invariant was unread because the file "needs ## AREA-001 headings", although the headings were valid.
test('prod scenario: setup status reads named invariant files with intro prose and names the real cause of a bad file',{timeout:300_000},async t=>{
  const {mkdirSync,writeFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  const s=await scenario(t);
  const repo=join(s.config,'..'),rules=join(repo,'docs','invariants');
  mkdirSync(rules,{recursive:true});
  // The worker polls as in production; setup status needs no goal.
  await withWorker(s,async()=>{
    const status=async()=>(await s.owner(['setup','status','sample','--json'])).stdout;
    writeFileSync(join(rules,'ledger.md'),'# Area invariants\n\nDetail for rules 10-14 of ARCHITECTURE.md.\n\n## LEDGER-010\nAppend only.\n\n## LEDGER-011\nNever rewrite a posted entry.\n');
    s.git('add','docs');s.git('commit','-m','Record ledger invariants');
    const good=await status();
    assert.doesNotMatch(good,/could not be read/,good);
    writeFileSync(join(rules,'ledger.md'),'# Area invariants\n\nDetail.\n\n### LEDGER-010\nAppend only.\n');
    s.git('add','docs');s.git('commit','-m','Mistype a heading');
    const bad=await status();
    assert.match(bad,/could not be read.*docs\/invariants\/ledger\.md line 5: \\"### LEDGER-010\\" is not a rule heading/,bad);
    assert.doesNotMatch(bad,/needs ## AREA-001 headings/);
  });
});

// Public-facing feature #939: a project commits a review guide (REVIEW.md) with a rule. The Developer's candidate breaks the rule, and the
// Verifier's input carries the guide, read at the base commit and appended at review time. The stand-in Verifier of each backend reads that input
// and answers with a finding that cites the rule and a file:line; the goal records it as a repair finding and the repaired candidate passes.
const guideRule='Every exported function checks its input with assertNumber before it uses it.';
for(const tool of ['claude','codex','copilot'])
  test(`prod scenario: a ${tool} Verifier receives the project's review guide and files a finding citing its rule with a file:line`,{timeout:600_000},async t=>{
    const s=await scenario(t,{tool});
    const repo=join(s.config,'..'),git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
    writeFileSync(join(repo,'REVIEW.md'),`# Review guide\n\n## ASSERT-001\n${guideRule}\n`);
    git(repo,'add','REVIEW.md');git(repo,'commit','-m','Add the review guide');
    const reviews=[];
    const respond=invocation=>{
      const role=invocation.agent?.role;
      const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
      if(role==='developer'){
        // The first candidate breaks ASSERT-001; a repair (its input names the finding) obeys it.
        const repaired=(invocation.stdin??'').includes('ASSERT-001');
        writeFileSync(join(invocation.cwd,'divide.js'),repaired?'exports.divide=(a,b)=>{assertNumber(a);assertNumber(b);return a/b;};\n':'exports.divide=(a,b)=>a/b;\n');
        git(invocation.cwd,'add','-A');
        git(invocation.cwd,'commit','-m','Add divide');
        write('stdout.log',{message:'Done.'});
      }else if(role==='verifier'){
        const input=readInvocationInput(invocation)??'',candidate=git(invocation.cwd,'rev-parse','HEAD');
        const code=readFileSync(join(invocation.cwd,'divide.js'),'utf8'),broken=!code.includes('assertNumber');
        reviews.push({input,broken});
        const task=suppliedAssignment(input);
        write('stdout.log',broken
          ?{candidate,pass:false,findings:['divide.js:1 breaks review guide rule ASSERT-001: divide uses its arguments without assertNumber.'],
            evidence:['Read divide.js:1'],criteria:(task?.acceptance??[]).map(()=>({met:false,note:'Rule ASSERT-001 is broken'}))}
          :{candidate,pass:true,findings:[],evidence:['divide.js:1 checks both arguments'],criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }else return activities.executeInvocation(invocation);
      write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
      return {state:'completed',directory:invocation.directory,exitCode:0};
    };
    const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
    s.deliver.push(always);
    await withWorker(s,async()=>{
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',s.config,s.request,'--json']);
      const [goal]=s.store.intakes();
      await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
      await s.waitFor('the repaired candidate to pass review',()=>reviews.some(review=>!review.broken)||undefined,240_000);
      const [first,second]=reviews;
      assert.ok(first.broken&&first.input.includes('Project review guide (REVIEW.md'),'the first review carries the guide: '+first.input.slice(0,400));
      assert.ok(first.input.includes(guideRule),'the guide text reaches the Verifier');
      assert.match(first.input,/never lowers the blocking bar/);
      assert.ok(second.input.includes(guideRule),'the next review carries it too');
      const view=await s.waitFor('the finding on the dashboard',async()=>{
        const polled=await s.poll(),outcome=s.goalOf(polled,goal.id)?.outcomes?.[0];
        return outcome?.repairs?.some(repair=>repair.findings.some(finding=>/divide\.js:1.*ASSERT-001/.test(finding)))?polled:undefined;
      },60_000);
      assert.ok(view);
    });
  });
