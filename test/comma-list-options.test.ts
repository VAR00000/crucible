import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cliDouble,fixture,registerProject} from './superagent-fixture.ts';
import {splitList} from '../src/platform/option-list.ts';

// Public #44: PowerShell turns an unquoted `a,b,c` into an array, which npm's crucible.ps1 shim forwards as "a b c" or as separate arguments.
test('a list accepts commas, whitespace or both as separators',()=>{
  assert.deepEqual(splitList('a,b,c'),['a','b','c']);
  assert.deepEqual(splitList('a b c'),['a','b','c']);
  assert.deepEqual(splitList(' a, b ,,c\t'),['a','b','c']);
  assert.deepEqual(splitList(undefined),[]);
});

function events(f:ReturnType<typeof fixture>,args:string[],name?:string){
  const run=cliDouble(f.state,{},undefined);
  const result=run(args,name);
  return {result,registered:()=>f.queue.list()};
}

for(const [label,forms] of [
  ['comma list',['--events','needs-owner,stalled,idle']],
  ['space-joined value',['--events','needs-owner stalled idle']],
  ['separate arguments',['--events','needs-owner','stalled','idle']],
  ['mixed separators',['--events','needs-owner,','stalled','idle']],
] as const)
  test('watch register --events from PowerShell: '+label,t=>{
    const f=fixture(t);
    registerProject(f.state,'p');
    const {result,registered}=events(f,['watch','register','--name','my-sa','--project','p',...forms,'--wake','wait']);
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(registered().find(row=>row.name==='my-sa')?.events.filter(kind=>kind!=='escalation'),['needs-owner','stalled','idle']);
  });

test('a list option does not swallow the following positional, flag or name',t=>{
  const f=fixture(t);
  const run=cliDouble(f.state,{},undefined);
  assert.equal(run(['watch','register','--name','one','--events','idle','stalled','--wake','wait']).status,0);
  // The superagent name follows --grant as a positional; it is not a permission, so it stays an operand.
  const installed=run(['superagent','install','lookout','--tool','codex','--events','idle','stalled','--json']);
  assert.equal(installed.status,0,installed.stderr);
  const granted=run(['superagent','permissions','--grant','pause','resume','lookout','--json']);
  assert.equal(granted.status,0,granted.stderr);
  assert.deepEqual(f.queue.superagents.get('lookout').permissions.filter(p=>['pause','resume'].includes(p)),['pause','resume']);
  const revoked=run(['superagent','permissions','lookout','--revoke','pause resume','--json']);
  assert.equal(revoked.status,0,revoked.stderr);
  assert.deepEqual(f.queue.superagents.get('lookout').permissions.filter(p=>['pause','resume'].includes(p)),[]);
});

test('an invalid list names the values received',t=>{
  const f=fixture(t);
  const run=cliDouble(f.state,{},undefined);
  const events=run(['watch','register','--name','x','--events','idle bogus stalled']);
  assert.notEqual(events.status,0);
  assert.match(events.stderr,/Unknown watcher event "bogus"\. Choose watcher events from needs-owner/);
  const install=run(['superagent','install','lookout','--tool','codex','--events','idle,bogus']);
  assert.match(install.stderr,/Unknown watcher event "bogus"/);
  const grant=run(['superagent','permissions','lookout','--grant','status nonsense']);
  assert.match(grant.stderr,/Unknown permission "nonsense"\. Choose permissions from/);
});

test('a list option that names nothing is refused, not read as an empty change',t=>{
  const f=fixture(t);
  const run=cliDouble(f.state,{},undefined);
  assert.equal(run(['superagent','install','lookout','--tool','codex','--json']).status,0);
  const before=f.queue.superagents.get('lookout').permissions;
  for(const list of [',',' , '])
    for(const flag of ['--grant','--revoke']){
      const result=run(['superagent','permissions','lookout',flag,list]);
      assert.notEqual(result.status,0,flag+' '+JSON.stringify(list));
      assert.match(result.stderr,/Choose permissions from/);
    }
  assert.deepEqual(f.queue.superagents.get('lookout').permissions,before);
  const events=run(['watch','register','--name','x','--events',' , ']);
  assert.notEqual(events.status,0);
  assert.match(events.stderr,/Choose watcher events from/);
});
