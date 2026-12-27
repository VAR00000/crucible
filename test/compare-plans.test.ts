import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chance,comparePlans,comparisonProblem,planSize,promptHash,type Comparison,type PlanSize} from '../scripts/compare-plans.ts';
import {fixture} from './fixtures/publish-public.ts';

const size=(acceptance:number,tickets=6):PlanSize=>({tickets,criteria:20,acceptance,ticketText:1000,notes:9000});

test('a plan is measured by its tickets, criteria and texts, also inside other words',()=>{
  const plan={ready:true,notes:'12345',brief:{outcome:'all',acceptance:['whole']},plan:[
    {key:'a',acceptance:['one','two'],ticket:{title:'A',body:'abcd'}},{key:'b',acceptance:['three']}]};
  assert.deepEqual(planSize('Here it is:\n```json\n'+JSON.stringify(plan)+'\n```'),{tickets:2,criteria:3,acceptance:11,ticketText:4,notes:5});
  assert.deepEqual(planSize(JSON.stringify({ready:true,brief:{acceptance:['x']}})),{tickets:1,criteria:1,acceptance:1,ticketText:0,notes:0});
  for(const none of ['no plan','{broken}',JSON.stringify({ready:false,message:'Which?'})])assert.equal(planSize(none),undefined);
});

test('the numbers that showed fault 514 count as a difference, and ordinary variation does not',()=>{
  const old=[2357,2368,2498,2930,3197,3309,3514,3666],slower=[3615,3661,3892,3977,4647,4877,5277,6753];
  const acceptance=(next:number[])=>comparePlans(old.map(n=>size(n)),next.map(n=>size(n))).find(item=>item.name==='acceptance')!;
  assert.equal(acceptance(slower).differs,true);
  assert.ok(acceptance(slower).probability<0.001);
  assert.equal(acceptance([2400,2500,2600,2900,3100,3300,3600,3900]).differs,false,'A small shift is variation');
  assert.equal(comparePlans(old.map(n=>size(n)),old.map(n=>size(n,4))).find(item=>item.name==='tickets')!.differs,true,'Fewer tickets is a difference too');
  assert.equal(comparePlans([size(1)],[{...size(1),notes:1}]).some(item=>item.differs),false,'The notes only explain');
  assert.equal(chance([1,1],[2,2]),2/6);
});

const record=(change:Partial<Comparison>={}):string=>JSON.stringify({planningPrompt:promptHash('plan\n'),differs:[],...change});

test('a release waits for a comparison of the planning instructions it ships',()=>{
  assert.equal(comparisonProblem(undefined,undefined),undefined,'A project without the prompt has nothing to compare');
  assert.match(comparisonProblem('plan\n',undefined)!,/changed since big plans were last compared\. Run npm run plans:compare/);
  assert.match(comparisonProblem('other\n',record())!,/changed since/);
  assert.match(comparisonProblem('plan\n','{')!,/not valid JSON/);
  assert.equal(comparisonProblem('plan\r\n',record()),undefined,'Line endings are no change');
  assert.match(comparisonProblem('plan\n',record({differs:['acceptance']}))!,/difference in acceptance.*--accept/);
  assert.equal(comparisonProblem('plan\n',record({differs:['acceptance'],accepted:'The owner wants more proof'})),undefined);
});

test('the publisher refuses planning instructions that nobody compared, before anything is pushed',t=>{
  const f=fixture(t);
  f.put('prompts/roles/planning.md','plan\n');
  const refused=f.publish(f.commit('Change the planner'),'--stage');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/planning\.md changed since big plans were last compared/);
  f.put('scripts/plan-comparison/record.json',record());
  const staged=f.publish(f.commit('Compare the plans'),'--stage');
  assert.equal(staged.status,0,staged.stderr);
});
