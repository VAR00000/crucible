import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {findingsOf,joinedFindings,pageHash,testedPaths,testerBrief,trialProblem,useOf,type Finding,type Trial} from '../scripts/portal-walk/fresh-tester.ts';
import {fixture,git} from './fixtures/publish-public.ts';

const tree='100644 blob 1111\ttools/dashboard/view.js\n';
const finding=(answer?:string):Finding=>({title:'A long status',where:'Now',saw:'three tickets in one',why:'Hard to read',weight:'fix',...answer===undefined?{}:{answer}});
const record=(change:Partial<Trial>={}):string=>JSON.stringify({page:pageHash(tree),findings:[],...change});

test('the tester\'s list is read out of its last words',()=>{
  assert.deepEqual(findingsOf('Here:\n```json\n'+JSON.stringify({findings:[{title:'T',where:'W',saw:'S',why:'Y',weight:'small'},{title:'only'}]})+'\n```'),
    [{title:'T',where:'W',saw:'S',why:'Y',weight:'small'},{title:'only',where:'',saw:'',why:'',weight:'fix'}]);
  assert.deepEqual(findingsOf('{"findings":[]}'),[]);
  for(const none of ['Nothing wrong','{broken}','{"faults":[]}'])assert.equal(findingsOf(none),undefined);
});

test('a trial counts the last answer of each session',()=>{
  const answer=(inputTokens:number)=>({total_cost_usd:.5,modelUsage:{one:{inputTokens,cacheCreationInputTokens:10,cacheReadInputTokens:100,outputTokens:1}}});
  assert.deepEqual(useOf([answer(1),answer(2)]),{cost:1,tokens:{input:23,cached:200,output:2}});
});

test('joining two lists loses no finding, whatever the answer says',()=>{
  const all=['A','B','C'].map((title,index):Finding=>({title,where:'on '+title,saw:'saw '+title,why:'',weight:index?'fix':'small'}));
  assert.deepEqual(joinedFindings(all,'{"groups":[[2],[0,1]]}').map(item=>[item.title,item.saw,item.weight]),[['C','saw C','fix'],['A','saw A // saw B','fix']]);
  assert.deepEqual(joinedFindings(all,'{"groups":[[1,7,1]]}').map(item=>item.title),['B','A','C']);
  for(const useless of ['{"groups":[]}','{"groups":3}','{"findings":[]}','no'])assert.deepEqual(joinedFindings(all,useless),all);
});

test('the tested files hold everything that the demo shows, and the tester gets the shared part of its brief',()=>{
  const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const shipped=[.../const shared=\[([^\]]*)\]/.exec(read('scripts/dashboard-demo/build.ts'))![1]!.matchAll(/'([^']+)'/g)].map(item=>item[1]!);
  const data=[...read('test/dashboard-demo-fixture.ts').matchAll(/from '\.\/([\w-]+\.ts)'/g)].map(item=>'test/'+item[1]);
  // Of what these files run, only the reading and storing of data does not decide what the page shows.
  const plumbing=['src/project/git.ts','src/store.ts','src/work/temporal-workflow-reports.ts','src/checks/architecture.ts'];
  const run=['scripts/dashboard-demo/build.ts','test/dashboard-demo-fixture.ts',...data].flatMap(file=>[...read(file).matchAll(/^import \{.*\} from '[./]+\/(src\/[^']+)'/gm)].map(item=>item[1]!)).filter(file=>!plumbing.includes(file));
  assert.ok(shipped.length>3&&data.length>1&&run.length>5);
  for(const file of [...shipped,...data,...run])assert.ok(testedPaths.some(path=>file===path||file.startsWith(path+'/')),file+' changes the demo, so it belongs in testedPaths');
  assert.match(testerBrief(),/In each list, open the first entry/);
  assert.doesNotMatch(testerBrief(),/\{what to notice\}/);
});

test('a release waits until a fresh tester used its dashboard and every finding has an answer',()=>{
  assert.equal(trialProblem('',undefined),undefined,'A project without the dashboard has nothing to try');
  assert.match(trialProblem(tree,undefined)!,/changed since a fresh tester last used it\. Run npm run dashboard:try/);
  assert.match(trialProblem(tree.replace('1111','2222'),record())!,/changed since/);
  assert.match(trialProblem(tree,'{')!,/not valid JSON/);
  assert.equal(trialProblem(tree,record()),undefined);
  assert.match(trialProblem(tree,record({findings:[finding('repaired'),finding(' '),finding()]}))!,/2 finding\(s\).*no answer.*A long status/);
  assert.equal(trialProblem(tree,record({findings:[finding('repaired')]})),undefined);
});

test('the publisher refuses a dashboard that no fresh tester used, before anything is pushed',t=>{
  const f=fixture(t);
  f.put('tools/dashboard/view.js','page\n');
  assert.equal(f.publish(f.commit('An older release without a tester'),'--stage','--dry-run').status,0);
  f.put('scripts/portal-walk/fresh-tester.ts','');
  const changed=f.commit('Change the dashboard'),refused=f.publish(changed,'--stage');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/dashboard or its demo changed since a fresh tester last used it/);
  const blob=/blob (\w+)/.exec(git(f.source,'ls-tree','-r',changed,'--','tools/dashboard'))![1];
  f.put('scripts/portal-walk/fresh-tester.json',record({page:pageHash(`100644 blob ${blob}\ttools/dashboard/view.js`)}));
  const staged=f.publish(f.commit('Let a fresh tester use it'),'--stage');
  assert.equal(staged.status,0,staged.stderr);
});
