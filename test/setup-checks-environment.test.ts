import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {setupCheckResults} from '../src/checks/setup-checks.ts';
import type {CheckCommand} from '../src/project/project.ts';

/*
 * `crucible setup status --verify-checks` runs a configured check once with the environment a delivery gives it (#74): a
 * mutation command reads HERDR_MUTATION_FILES and exits non-zero without it, and a mutation report is validated as a delivery does.
 */
function project(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-setup-checks-env-')),repo=join(root,'sample'),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-C',repo,'-c','user.name=t','-c','user.email=t@example.invalid',...args],{stdio:'pipe',encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  const file=join(repo,'crucible.json');
  writeFileSync(file,JSON.stringify({id:'sample',repo:'.',target:'main',checks:[]}));
  git('add','crucible.json');
  git('commit','-q','-m','Configure Crucible');
  return {repo,state,file};
}
const mutationCommand=(script:string,maxSurvivors=0):CheckCommand=>
  ({name:'mutation',kind:'test',executable:process.execPath,args:['-e',script],mutation:{maxSurvivors}});
const verify=(t:TestContext,check:CheckCommand)=>{
  const {repo,state,file}=project(t);
  return setupCheckResults(state,repo,file,[check],60_000,true)!.results[0]!;
};
// The documented contract: read the changed paths from the variable, exit non-zero without it, report survivors on stdout.
const contract=`const raw=process.env.HERDR_MUTATION_FILES;if(raw===undefined){console.error('HERDR_MUTATION_FILES is required');process.exit(1);}
const files=JSON.parse(raw);if(!Array.isArray(files)||files.some(item=>typeof item!=='string'))process.exit(2);`;

test('verification runs a mutation check with HERDR_MUTATION_FILES set to an empty list and says so (#74)',t=>{
  const result=verify(t,mutationCommand(contract+`console.log(JSON.stringify([]));`));
  assert.equal(result.exitCode,0);
  assert.equal(result.failure,undefined);
  assert.match(result.note??'',/Verified with no changed files, not as a full mutation run/);
  // The command sees exactly the value a delivery sends when there is no candidate.
  const echoed=verify(t,mutationCommand(`process.stdout.write(JSON.stringify(process.env.HERDR_MUTATION_FILES===JSON.stringify([])?[]:['unexpected']))`));
  assert.equal(echoed.failure,undefined);
});

test('verification validates the mutation report as a delivery does: one JSON array of strings within maxSurvivors (#74)',t=>{
  assert.match(verify(t,mutationCommand(contract+`console.log('not json')`)).failure??'',/must write a JSON array of surviving mutant descriptions/);
  assert.match(verify(t,mutationCommand(contract+`console.log(JSON.stringify([1]))`)).failure??'',/must write a JSON array/);
  const survivors=verify(t,mutationCommand(contract+`console.log(JSON.stringify(['a.js:1 flipped','b.js:2 removed']))`,1));
  assert.match(survivors.failure??'',/found 2 surviving mutants \(maximum 1\)/);
  assert.equal(verify(t,mutationCommand(contract+`console.log(JSON.stringify(['a.js:1 flipped']))`,1)).failure,undefined);
  const huge=verify(t,mutationCommand(`process.stdout.write('['+'"x",'.repeat(40000)+'"x"]')`));
  assert.match(huge.failure??'',/exceeds 64 KiB/);
  assert.equal(verify(t,mutationCommand(`process.exit(3)`)).exitCode,3);
});

test('verification gives an affected check the base and candidate a delivery gives it (#74)',t=>{
  const check:CheckCommand={name:'affected',kind:'affected',executable:process.execPath,
    args:['-e',`const sha=/^[a-f0-9]{40,64}$/;const {HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate}=process.env;process.exit(sha.test(base??'')&&base===candidate?0:1)`]};
  const result=verify(t,check);
  assert.equal(result.exitCode,0);
  assert.match(result.note??'',/Verified with no changed files/);
});

test('the checks of two projects can be verified at the same time, and a store that stays busy is named (#1077)',t=>{
  const first=project(t),second=project(t),path=join(first.state,'setup-checks.sqlite');
  // The first project's check verifies the second project while it runs itself.
  const inner=`import {setupCheckResults} from ${JSON.stringify(new URL('../src/checks/setup-checks.ts',import.meta.url).href)};
    const check={name:'unit',kind:'test',executable:process.execPath,args:['-e','']};
    process.exit(setupCheckResults(...${JSON.stringify([first.state,second.repo,second.file])},[check],60_000,true).results[0].exitCode);`;
  const check:CheckCommand={name:'unit',kind:'test',executable:process.execPath,args:['--input-type=module','-e',inner]};
  assert.equal(setupCheckResults(first.state,first.repo,first.file,[check],60_000,true)!.results[0]!.exitCode,0);
  assert.deepEqual(setupCheckResults(first.state,first.repo,first.file,[check],60_000,false)!.unverified,[],'the result is recorded');

  const busy=new DatabaseSync(path);
  try{
    busy.exec('BEGIN IMMEDIATE');
    assert.throws(()=>setupCheckResults(first.state,first.repo,first.file,[{...check,args:['-e','']}],60_000,true),
      /Another Crucible command is saving check results\. Run this command again in a moment\./);
  }finally{busy.close();}
});
