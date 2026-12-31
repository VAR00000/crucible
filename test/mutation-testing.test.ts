import './require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {mutationTestGuidance} from '../src/checks/mutation-guidance.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {FactoryStore} from '../src/store.ts';
import type {Project} from '../src/project/project.ts';

const skill=resolve('skills/worker/mutation-testing');
const gitIn=(cwd:string)=>(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','core.autocrlf=false',...args],{cwd,encoding:'utf8'}).trim();

test('planning, building and review get the mutation-testing instructions only where they can matter',()=>{
  const root=mkdtempSync(join(tmpdir(),'mutation-roles-')),repo=join(root,'repo');
  mkdirSync(repo);
  const git=gitIn(repo),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    git('init','-b','main');writeFileSync(join(repo,'README.md'),'Shop');git('add','.');git('commit','-qm','Shop');
    const instructions=captureInstructions(root),none=/mutation-testing\/SKILL\.md|names mutation testing/;
    const project:Project={id:'shop',repo,target:'main',checks:[]};
    const mutation:Project['checks'][number]={name:'mutation',kind:'test',executable:'node',args:['mutate.mjs'],mutation:{maxSurvivors:0}};
    store.registerProject(project);
    const plan=(request:string,checks:Project['checks']=[])=>copilotIntakeCommand({...store.createIntake(project.id,request),instructions},{...project,checks}).stdin!;
    assert.match(plan('Set up mutation testing for src/billing'),/saved by the owner after delivery, so no criterion may ask the ticket for it/);
    for(const checks of [[],[mutation]])assert.doesNotMatch(plan('Add a contact page',checks),none);
    const job={id:'job',project:'shop',phase:'Working',revision:1,generation:1,outcome:'Fix the refund',acceptance:['It never exceeds the payment'],dependencies:[],
      workspace:{path:repo,branch:'factory/job',base:'base'},instructions} as unknown as Parameters<typeof copilotCommand>[1];
    for(const role of ['developer','verifier'] as const){
      const input=(change={},checks:Project['checks']=[])=>copilotCommand(role,{...job,...change},{...project,checks}).stdin!;
      const path=/[Rr]ead the mutation-testing skill [^:]*: (.*?SKILL\.md)\./;
      assert.doesNotMatch(input(),none,role);
      assert.match(input({acceptance:['Mutation tests run on src/billing']}),/This work is about mutation testing\. Read the mutation-testing skill/,role);
      assert.match(input({},[mutation]),/This project has a mutation check/,role);
      const file=path.exec(input({},[mutation]))![1]!;
      for(const name of ['changed-lines.mjs','mutate-stryker.mjs','mutate-python.mjs','mutate-rust.mjs','languages.md'])assert.ok(existsSync(join(dirname(file),name)),`${name} is captured beside the skill`);
    }
    // Work captured by a version without the skill keeps its original input.
    assert.equal(mutationTestGuidance('developer',[mutation],[],join(root,'older')),'');
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('the mutation script reports only planted bugs that no test noticed on changed lines',()=>{
  const repo=mkdtempSync(join(tmpdir(),'mutation-script-')),git=gitIn(repo);
  const write=(path:string,text:string)=>{mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),text);};
  const commit=()=>{git('add','-A');git('commit','-qm','Change','--allow-empty');return git('rev-parse','HEAD');};
  let script='mutate-stryker.mjs';
  const run=(files:string[],base?:string,env:NodeJS.ProcessEnv={})=>spawnSync(process.execPath,[script],{cwd:repo,encoding:'utf8',
    env:{...process.env,HERDR_MUTATION_FILES:JSON.stringify(files),HERDR_CHECK_BASE:base??'',HERDR_CHECK_CANDIDATE:base?git('rev-parse','HEAD'):'',...env}});
  const survivors=(...input:Parameters<typeof run>)=>{
    const result=run(...input);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout) as string[];
  };
  const fails=(result:ReturnType<typeof run>,reason:RegExp)=>{
    assert.notEqual(result.status,0);
    assert.equal(result.stdout,'','An error never looks like an empty list');
    assert.match(result.stderr,reason);
  };
  try{
    git('init','-q','-b','main');
    write('.gitignore','node_modules/\nreports/\n');
    const copy=(name:string,change=(text:string)=>text)=>write(name,change(readFileSync(join(skill,name),'utf8')));
    copy('changed-lines.mjs');copy(script);
    // Stands in for Stryker: plants one bug in every line of each named file, and TOOL_STATUS says what became of it.
    write('node_modules/@stryker-mutator/core/bin/stryker.js',`
      const {mkdirSync,readFileSync,writeFileSync}=require('node:fs');
      const {TOOL_STATUS:status='Survived',TOOL_REASON:statusReason,TOOL_EXIT:exit,TOOL_FILES}=process.env;
      if(TOOL_FILES){mkdirSync('reports/mutation',{recursive:true});writeFileSync('reports/mutation/mutation.json',JSON.stringify({files:JSON.parse(TOOL_FILES)}));process.exit(0);}
      if(process.argv.at(-1).split(',').some(item=>/[\\[\\]]/.test(item)))process.exit(4);
      if(exit){console.log('noise');if(exit!=='silent')process.exit(Number(exit));process.exit(0);}
      const names=[...new Set(process.argv.at(-1).split(',').map(item=>item.replace(/:[^:]*$/,'')))];
      const files=Object.fromEntries(names.map(name=>{
        const source=readFileSync(name,'utf8');
        return [name,{source,mutants:source.split('\\n').flatMap((line,index)=>line?[{status,statusReason,mutatorName:'Line',replacement:'',
          location:{start:{line:index+1,column:1},end:{line:index+1,column:line.length+1}}}]:[])}];
      }));
      console.log('noise');mkdirSync('reports/mutation',{recursive:true});writeFileSync('reports/mutation/mutation.json',JSON.stringify({files}));`);
    write('src/price.js','one\ntwo\nthree\n');
    const first=commit();
    assert.deepEqual(survivors([]),[],'Setup verification has no changed files and no commits');
    fails(run(['src/price.js']),/HERDR_CHECK_BASE/);

    // The added text looks like a diff header of another file.
    write('src/price.js','one\n++ b/src/other.js\nthree\nfour\n');write('test/price.test.js','changed\n');
    const second=commit(),both=['src/price.js','test/price.test.js'];
    assert.deepEqual(survivors(both,first),['src/price.js:2 Line: "++ b/src/other.js" became "", all tests passed','src/price.js:4 Line: "four" became "", all tests passed'],
      'Lines 1 and 3 were there before');
    assert.deepEqual(survivors(both,first,{TOOL_STATUS:'NoCoverage'}).map(line=>line.split(', ').at(-1)),['no test runs this line','no test runs this line']);
    for(const status of ['Killed','Timeout','Ignored'])assert.deepEqual(survivors(both,first,{TOOL_STATUS:status}),[],status);
    assert.match(run(both,first,{TOOL_STATUS:'Killed'}).stderr,/2 planted bugs on the changed lines of src\/price\.js: 0 missed by the tests/);
    fails(run(both,first,{TOOL_EXIT:'3'}),/exit code 3/);
    fails(run(both,first,{TOOL_EXIT:'silent'}),/ENOENT/);
    fails(run(both,first,{TOOL_STATUS:'Ignored',TOOL_REASON:'Removed by mutate filter'}),/left out src\/price\.js/);
    // Stryker.NET reports a file in a subfolder that its pattern missed without any planted bug.
    fails(run(both,first,{TOOL_FILES:JSON.stringify({'src/price.js':{source:'File ignored by mutate filter',mutants:[]}})}),/left out src\/price\.js/);
    const absent=run(both,first,{TOOL_FILES:'{}'});
    assert.equal(absent.stdout.trim(),'[]','StrykerJS leaves out a file without anything to plant');
    assert.match(absent.stderr,/planted nothing in src\/price\.js/);
    write('mutate-every.mjs',readFileSync(join(skill,script),'utf8').replace('listsEveryFile=false','listsEveryFile=true'));
    const every=spawnSync(process.execPath,['mutate-every.mjs'],{cwd:repo,encoding:'utf8',env:{...process.env,TOOL_FILES:'{}',HERDR_MUTATION_FILES:JSON.stringify(both),HERDR_CHECK_BASE:first,HERDR_CHECK_CANDIDATE:second}});
    fails(every,/left out src\/price\.js/);
    rmSync(join(repo,'mutate-every.mjs'));

    git('mv','src/price.js','src/größe.js');write('src/größe.js','one\n++ b/src/other.js\nthree\n');
    commit();
    assert.deepEqual(survivors(['src/price.js','src/größe.js'],second),[],'A rename and a removed line plant nothing');
    write('src/größe.js','one\n++ b/src/other.js\r\nthree\n');commit();
    assert.equal(survivors(['src/größe.js'],second).length,1);

    // Neither Git's settings nor its attributes hide a changed line.
    write('src/list.js','a\nb\nc\nd\ne\nf\n');
    const list=commit();
    write('src/list.js','a\nB\nc\nD\ne\nF\n');commit();git('config','diff.interHunkContext','5');
    assert.deepEqual(survivors(['src/list.js'],list).map(line=>line.split(' ')[0]),['src/list.js:2','src/list.js:4','src/list.js:6']);
    write('.gitattributes','*.js -diff\n');
    fails(run(['src/list.js'],list),/no changed lines for src\/list\.js/);
    rmSync(join(repo,'.gitattributes'));

    const before=git('rev-parse','HEAD');
    write('src/long.js',Array.from({length:900},(_,index)=>'line '+index+' of a long file without tests').join('\n'));commit();
    const many=run(['src/long.js'],before);
    assert.equal(JSON.parse(many.stdout).length,900,'The number stays right');
    assert.ok(Buffer.byteLength(many.stdout)<64*1024,'Crucible reads at most 64 KiB');

    // Stands in for Python with cosmic-ray: init plants one bug in every line, the chooser keeps those on the given lines.
    script='mutate-python.mjs';
    copy(script,text=>text.replace(/const python=.*/,()=>`const python=[process.execPath,'tools/python.mjs'];`));
    write('tools/python.mjs',`
      import {readFileSync,writeFileSync} from 'node:fs';
      const {TOOL_OUTCOME:outcome='survived',TOOL_BASELINE='0',TOOL_WORKER:worker='normal'}=process.env,[flag,name,command,...args]=process.argv.slice(2);
      const save=(path,value)=>writeFileSync(path,JSON.stringify(value)),load=path=>JSON.parse(readFileSync(path,'utf8'));
      console.log(flag==='-m'&&command==='dump'?'':'noise');
      if(flag==='-c'){const [file,lines]=args;save(command,load(command).map(bug=>({...bug,skipped:!JSON.parse(lines).some(([from,to])=>bug.line>=from&&bug.line<=to)})));}
      else if(command==='baseline')process.exit(Number(TOOL_BASELINE));
      else if(command==='init'){
        const file=JSON.parse(/^module-path = (.*)$/m.exec(readFileSync(args[0],'utf8'))[1].replace(/\\\\U([0-9a-f]{8})/g,(_,code)=>String.fromCodePoint(parseInt(code,16))));
        save(args[1],readFileSync(file,'utf8').split('\\n').flatMap((text,index)=>text?[{line:index+1,text}]:[]));
      }else if(command==='dump')for(const {line,text,skipped} of load(args[0]))console.log(JSON.stringify([{mutations:[{start_pos:[line,0],end_pos:[line+1,0]}]},
        skipped?{worker_outcome:'skipped'}:{worker_outcome:worker,test_outcome:outcome,diff:['--- mutation diff ---','--- a','+++ b','@@','-'+text,'+pass'].join('\\n')}]));`);
    write('src/price.py','one\ntwo\n');write('src/größe.py','one\n');
    const third=commit();
    write('src/price.py','one\n2\n3\n');write('src/größe.py','one\ntwo\n');commit();
    const python=['src/price.py','src/größe.py'];
    assert.deepEqual(survivors(python,third).sort(),['src/größe.py:2 "two" became "pass", all tests passed','src/price.py:2 "2" became "pass", all tests passed','src/price.py:3 "3" became "pass", all tests passed']);
    assert.deepEqual(survivors(python,third,{TOOL_OUTCOME:'killed'}),[]);
    fails(run(python,third,{TOOL_BASELINE:'1'}),/baseline .* failed: exit code 1/);
    fails(run(python,third,{TOOL_OUTCOME:'incompetent'}),/could not try a bug in src/);
    fails(run(python,third,{TOOL_WORKER:'exception'}),/could not try a bug in src/);

    // Stands in for cargo-mutants, in a workspace that is not the repository's root.
    script='mutate-rust.mjs';
    copy(script,text=>text.replace(/const isSource=.*/,()=>`const isSource=path=>path.endsWith('.rs');`).replace(/const workspace=.*/,()=>`const workspace='server/';`)
      .replace(/const tool=.*/,()=>`const tool=[process.execPath,'tools/cargo.mjs'];`));
    write('tools/cargo.mjs',`
      import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      const args=process.argv.slice(2),value=name=>args[args.indexOf(name)+1],{TOOL_SUMMARY:summary='MissedMutant',TOOL_EXIT:exit='2'}=process.env;
      if(value('--dir')!=='server/')process.exit(9);
      if(args.includes('--list-files')){console.log('src'+(process.platform==='win32'?'\\\\':'/')+'lib.rs');process.exit(0);}
      if(!/^\\+\\+\\+ b\\/src\\/lib\\.rs$/m.test(readFileSync(value('--in-diff'),'utf8')))process.exit(5);
      const bug=(from,to)=>({scenario:{Mutant:{name:'src/lib.rs:'+from+':1: replace f with 0',file:'src/lib.rs',span:{start:{line:from},end:{line:to}}}},summary});
      if(exit!=='nothing'){mkdirSync(join(value('--output'),'mutants.out'));
        writeFileSync(join(value('--output'),'mutants.out/outcomes.json'),JSON.stringify({outcomes:[{scenario:'Baseline',summary:'Success'},bug(1,1),bug(2,2),bug(1,3)]}));}
      console.log('noise');process.exit(Number(exit)||0);`);
    write('server/src/lib.rs','one\ntwo\nthree\n');
    const fourth=commit(),rust=['server/src/lib.rs'];
    write('server/src/lib.rs','one\n2\nthree\n');write('server/src/lost.rs','one\n');commit();
    assert.deepEqual(survivors(rust,fourth),['server/src/lib.rs:2 replace f with 0, all tests passed'],'A replaced body that is only partly new does not count');
    for(const [summary,exit] of [['CaughtMutant','0'],['Timeout','3'],['Unviable','0']])assert.deepEqual(survivors(rust,fourth,{TOOL_SUMMARY:summary,TOOL_EXIT:exit}),[],summary);
    assert.deepEqual(survivors(rust,fourth,{TOOL_EXIT:'nothing'}),[],'No report is written when there is nothing to plant');
    fails(run(rust,fourth,{TOOL_EXIT:'4'}),/exit code 4/);
    fails(run(rust,fourth,{TOOL_SUMMARY:'Failure'}),/could not try/);
    fails(run([...rust,'server/src/lost.rs'],fourth),/does not see server\/src\/lost\.rs/);
  }finally{rmSync(repo,{recursive:true,force:true});}
});

test('the C# values of the guide fit the script',()=>{
  const script=readFileSync(join(skill,'mutate-stryker.mjs'),'utf8').replaceAll('\r\n','\n'),guide=readFileSync(join(skill,'languages.md'),'utf8').replaceAll('\r\n','\n');
  const values=/```js\n(const isSource=[\s\S]*?)\n```/.exec(guide)![1]!,own=/const isSource=[\s\S]*?(?=\n\n\/\/ One spelling)/.exec(script)![0];
  const names=(text:string)=>[...text.matchAll(/^const (\w+)=/gm)].map(match=>match[1]);
  assert.deepEqual(names(values),names(own));
  const root=mkdtempSync(join(tmpdir(),'mutation-csharp-'));
  try{
    copyFileSync(join(skill,'changed-lines.mjs'),join(root,'changed-lines.mjs'));
    writeFileSync(join(root,'mutate.mjs'),script.replace(own,()=>values));
    const result=spawnSync(process.execPath,[join(root,'mutate.mjs')],{cwd:root,encoding:'utf8',env:{...process.env,HERDR_MUTATION_FILES:'["README.md"]'}});
    assert.equal(result.stdout.trim(),'[]',result.stderr);
  }finally{rmSync(root,{recursive:true,force:true});}
});
