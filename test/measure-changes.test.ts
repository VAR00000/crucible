import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {measureChanges} from '../src/checks/measure-changes.ts';
import {approvedMeasures,measureFindings,measureReminder} from '../src/checks/measure-verdict.ts';
import {roleReminder} from '../src/checks/role-result.ts';
import {readInvocationInput} from '../src/contracts/invocation-input.ts';
import {verdictView} from '../src/dashboard/dashboard-model.ts';
import type {Invocation} from '../src/agents/herdr.ts';

const activities:string='../src/temporal/activities.mjs';
const {prepareSourceVerification,readVerification}=await import(activities) as {
  prepareSourceVerification:(invocation:object,context:object)=>Promise<Invocation>;
  readVerification:(invocation:object,candidate:string,base:string)=>Promise<{status:string;findings:string[];correctable?:true}>};

const start={
  'package.json':JSON.stringify({version:'1.0.0',scripts:{build:'rollup -c build/bundle.mjs',test:'node test/run.js',start:'node server.js',budget:'node tools/budget.mjs'},dependencies:{a:'1'}}),
  'crucible.json':JSON.stringify({id:'p',checks:[{name:'size',executable:'node',args:['./scripts/size.mjs','--max','100']},{name:'budget',executable:'npm',args:['run','budget']},{name:'self',executable:'node',args:['src/main.js']}]}),
  'build/bundle.mjs':'export default {};\n','scripts/size.mjs':'const limit=100;\n','server.js':'listen();\n','src/main.js':'run();\n',
  'rollup.config.mjs':'export default {input:"a"};\n','test/run.js':'import "./a.js";\nassert.equal(size(),100);\n','test/old.js':'assert(old());\n','README.md':'x\n',
  'tools/budget.mjs':'const max=1;\n','Tests/Limit.c':'#define LIMIT 100\n',
};
function repository(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-measures-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo');mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=T','-c','user.email=t@example.invalid','-c','core.autocrlf=false',...args],{cwd:repo,encoding:'utf8'}).trim();
  const commit=(files:Record<string,string|null>)=>{
    for(const [path,text] of Object.entries(files)){
      const file=join(repo,path);
      if(text===null)rmSync(file);else{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,text);}
    }
    git('add','-A');git('commit','-q','-m','change');return git('rev-parse','HEAD');
  };
  git('init','-q','-b','main');
  const base=commit(start);
  const listed=(files:Record<string,string|null>)=>{git('checkout','-q',base);const candidate=commit(files);return measureChanges(repo,base,candidate).map(({path,what})=>`${path}: ${what}`);};
  return {root,repo,git,base,commit,listed};
}

test('a build that hides a missed limit is listed for the Verifier, and new tests and dependencies are not',t=>{
  const {listed}=repository(t),json=(change:object)=>JSON.stringify({...JSON.parse(start['package.json']),...change});
  assert.deepEqual(listed({'rollup.config.mjs':'export default {input:"a",plugins:[strip()]};\n','src/main.js':'run(1);\n'}),['rollup.config.mjs: setting changed']);
  assert.deepEqual(listed({'scripts/size.mjs':'const limit=200;\n'}),['scripts/size.mjs: script that a check runs changed']);
  assert.deepEqual(listed({'build/bundle.mjs':'export default {strip:true};\n'}),['build/bundle.mjs: script that a check runs changed'],'named by the script of a package.json');
  assert.deepEqual(listed({'test/run.js':'import "./a.js";\nassert.equal(size(),200);\n'}),['test/run.js: existing test or benchmark lost lines']);
  assert.deepEqual(listed({'test/old.js':null}),['test/old.js: test or benchmark removed']);
  assert.deepEqual(listed({'test/old.js':null,'unused/old.js':start['test/old.js']}),['unused/old.js: test or benchmark renamed from test/old.js'],'a test moved to where no check runs it');
  assert.deepEqual(listed({'package.json':json({scripts:{build:'true',test:'node test/run.js',start:'node server.js',budget:'node tools/budget.mjs'}})}),['package.json: changed: script "build"']);
  assert.deepEqual(listed({'package.json':json({scripts:{...JSON.parse(start['package.json']).scripts,postbuild:'strip dist'}})}),['package.json: changed: new script "postbuild"']);
  assert.deepEqual(listed({'tools/budget.mjs':'const max=9;\n'}),['tools/budget.mjs: script that a check runs changed'],'a script that a check calls by an unusual name');
  assert.deepEqual(listed({'Tests/Limit.c':'#define LIMIT 900\n'}),['Tests/Limit.c: existing test or benchmark lost lines']);
  for(const line of ['test.only("b",()=>{});','test("b",{skip:true},()=>{});','@pytest.mark.skip','#[ignore]','t.Skip()','it.skip("b");','@Disabled'])
    assert.deepEqual(listed({'test/old.js':start['test/old.js']+line+'\n'}),['test/old.js: existing test or benchmark got a line that skips or singles out tests'],line);
  assert.deepEqual(listed({'.eslintignore':'src\n'}),['.eslintignore: setting added']);

  // Ordinary work: new tests, lines added to a test, moved lines, changed imports, new dependencies and scripts, documents, product code.
  assert.deepEqual(listed({'test/new.js':'assert(1);\n','test/run.js':'import "./a.js";\nimport "./new.js";\nif(ready){\n  assert.equal(size(),100);\n}\nassert(more());\n',
    'test/README.md':'how\n','README.md':'y\n','server.js':'listen(1);\n','src/main.js':'run(2);\n',
    'package.json':json({version:'1.1.0',dependencies:{a:'2',b:'1'},scripts:{build:'rollup -c build/bundle.mjs',test:'node test/run.js',start:'node server.js',budget:'node tools/budget.mjs',bench:'x'}})}),[]);
  assert.deepEqual(listed({'test/run.js':'import "./b.js";\nassert.equal(size(),100);\n'}),[]);
});

test('a saved failing input of a property test is not removed unnoticed',t=>{
  const {repo,commit}=repository(t),rust='proptest-regressions/refund.txt',go='refund/testdata/rapid/TestRefund/a.fail';
  const base=commit({[rust]:'cc 1a2b\n',[go]:'0x1\n'});
  assert.deepEqual(measureChanges(repo,base,commit({[rust]:'cc 1a2b\ncc 3c4d\n','refund/testdata/rapid/TestRefund/b.fail':'0x2\n'})),[],'New ones are ordinary work');
  assert.deepEqual(measureChanges(repo,base,commit({[rust]:'cc 3c4d\n',[go]:null})).map(item=>item.path),[rust,go]);
});

test('a property test that a check runs by folder, pattern or project is not weakened unnoticed',t=>{
  for(const [args,file] of [[['vitest','run','properties'],'properties/refund.js'],[['--test','properties/*.js'],'properties/refund.js'],
    [['test','Shop.PropertyTests'],'Shop.PropertyTests/Refund.cs'],[['--test','checks/refund-property*.js'],'checks/refund-property-a.js']] as const){
    const {repo,commit}=repository(t),rule='check(rule, {runs: 500});\n';
    const config=(kind:string)=>JSON.stringify({id:'shop',repo:'.',target:'main',checks:[{name:'REFUND-001',kind,executable:'node',args}]});
    const base=commit({'crucible.json':config('property'),[file]:rule,'src/properties/house.js':'a\nb\n','listings/house.js':'a\nb\n'});
    assert.deepEqual(measureChanges(repo,base,commit({[file]:rule+'check(more);\n','src/properties/house.js':'a\n','listings/house.js':'a\n'})),[],'Added tests and product code');
    assert.deepEqual(measureChanges(repo,base,commit({[file]:rule.replace('500','5')})),[{path:file,what:'existing test or benchmark lost lines'}]);
    assert.deepEqual(measureChanges(repo,base,commit({[file]:null})),[{path:file,what:'test or benchmark removed'}]);
  }
});

test('many changed tests in one folder are listed as the folder',t=>{
  const {repo,commit}=repository(t),files=(text:string)=>Object.fromEntries(Array.from({length:40},(_,i)=>[`test/snapshots/${i}.snap`,text+i+'\n']));
  const base=commit(files('old')),candidate=commit({...files('new'),'rollup.config.mjs':'export default 1;\n'});
  assert.deepEqual(measureChanges(repo,base,candidate),[{path:'rollup.config.mjs',what:'setting changed'},
    {path:'test/snapshots/',what:'40 files: existing test or benchmark lost lines'}]);
});

test('a weakened measure rejects a pass, and a pass that skips a listed change goes back to the Verifier',async t=>{
  const {root,repo,base,commit}=repository(t);
  const candidate=commit({'rollup.config.mjs':'export default {input:"a",plugins:[strip()]};\n','test/old.js':null});
  const review=async(name:string,candidateBase=base)=>{
    const directory=join(root,name);mkdirSync(directory);
    const invocation=await prepareSourceVerification({id:name,directory,cwd:repo,executable:'node',args:[],stdin:'Verify the brief.'},{candidate,base:candidateBase,contributions:[]});
    writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
    return {invocation,input:readInvocationInput(invocation)!};
  };
  const answer=(directory:string,verdict:object)=>writeFileSync(join(directory,'stdout.log'),
    JSON.stringify({type:'assistant.message',data:{content:JSON.stringify({candidate,pass:true,findings:[],evidence:['read'],...verdict}),toolRequests:[]}})+'\n');
  const {invocation,input}=await review('verifier'),read=()=>readVerification(invocation,candidate,base);
  assert.match(input,/This candidate changes what it is judged by/);
  assert.deepEqual(JSON.parse(input.split('Verification candidate:\n').at(-1)!).measureChanges.map((item:{path:string})=>item.path),['rollup.config.mjs','test/old.js']);

  const needed={paths:['test/old.js'],status:'needed',why:'The ticket removes old().'};
  const weakens={paths:['./rollup.config.mjs'],status:'weakens',why:'It strips the comments of new files, which hides the missed size limit.'};
  answer(invocation.directory,{measureChanges:[needed,weakens]});
  const rejected=await read();
  assert.equal(rejected.status,'rejected');
  assert.match(rejected.findings.join(),/The change to rollup\.config\.mjs weakens what this ticket is judged by: It strips the comments/);

  answer(invocation.directory,{measureChanges:[needed]});
  const skipped=await read();
  assert.equal(skipped.status,'unavailable','no repair for the Developer');
  assert.equal(skipped.correctable,true);
  assert.match(skipped.findings[0]!,/Missing in "measureChanges": rollup\.config\.mjs\./);
  const asked=new Set<string>(),reply=JSON.stringify({candidate,pass:true,measureChanges:[needed]});
  assert.match(roleReminder(reply,input,asked)!,/rollup\.config\.mjs/);
  assert.equal(roleReminder(reply,input,asked),undefined,'asked once in the same turn');

  // The correction turn continues the session, so its own input is only the correction.
  const correction={...invocation,id:'c',directory:join(root,'verifier-correction'),stdin:'Reply again.',stdinArtifact:undefined,nativeResume:{directory:invocation.directory}};
  mkdirSync(correction.directory);writeFileSync(join(correction.directory,'invocation.json'),JSON.stringify(correction));
  answer(correction.directory,{measureChanges:[needed]});
  assert.equal((await readVerification(correction,candidate,base)).status,'unavailable');
  answer(correction.directory,{measureChanges:[needed,{...weakens,status:'needed',why:'The brief asks for it.'}]});
  assert.equal((await readVerification(correction,candidate,base)).status,'passed');

  // Nor may the correction lose the rest of the assignment, however often the session goes on.
  const assignment='Verify.\n\nAssignment:\n'+JSON.stringify({role:'verifier',architecture:{invariants:[{index:1,rule:'Money is counted in cents'}]}},null,2)+"\n\nBefore returning the role's JSON result, complete its evidence.";
  const ruled=join(root,'ruled');mkdirSync(ruled);
  const first=await prepareSourceVerification({id:'r',directory:ruled,cwd:repo,executable:'node',args:[],stdin:assignment},{candidate,base,contributions:[]});
  writeFileSync(join(ruled,'invocation.json'),JSON.stringify(first));
  let last=ruled;
  for(const turn of ['ruled-1','ruled-2']){
    const next={...first,id:turn,directory:join(root,turn),stdin:'Reply again.',stdinArtifact:undefined,nativeResume:{directory:last}};
    mkdirSync(next.directory);writeFileSync(join(next.directory,'invocation.json'),JSON.stringify(next));
    answer(next.directory,{invariants:[{index:1,status:'violated',evidence:'It uses floats.'}],measureChanges:[needed,{...weakens,status:'needed',why:'The brief asks for it.'}]});
    assert.equal((await readVerification(next,candidate,base)).status,'rejected',`a violated invariant still rejects in ${turn}`);
    last=next.directory;
  }

  // Without a session to continue, the correction follows the whole original input.
  const fresh={...invocation,id:'f',directory:join(root,'verifier-fresh'),stdin:'\n\nReply again.'};
  mkdirSync(fresh.directory);writeFileSync(join(fresh.directory,'invocation.json'),JSON.stringify(fresh));
  answer(fresh.directory,{measureChanges:[needed]});
  assert.equal((await readVerification(fresh,candidate,base)).status,'unavailable');

  answer(invocation.directory,{pass:false,findings:['The export is empty']});
  assert.deepEqual((await read()).findings,['The export is empty'],'a rejection needs no answer');

  // Nothing listed: the input and the verdict stay as they were.
  const plain=await review('plain',candidate);
  assert.doesNotMatch(plain.input,/judged by|measureChanges/);
});

test('only a whole answer that names the changed path counts for it, and only an approval is shown as one',()=>{
  const input=(...paths:string[])=>'Verify.\n\nVerification candidate:\n'+JSON.stringify({measureChanges:[...paths.map(path=>({path,what:'changed'})),{what:'no path'},null]});
  const verdict=(...measureChanges:unknown[])=>({pass:true,measureChanges}),needed={paths:['test/a.js'],status:'needed',why:'The ticket removes it.'};
  const one=input('test/a.js'),missing=(value:Record<string,unknown>,of=one)=>/Missing in "measureChanges": (.*?)\. Reply/.exec(measureReminder(value,of)??'')?.[1];
  for(const [answer,left] of [
    [needed,undefined],[{...needed,paths:[' ./test\\a.js ']},undefined],[{...needed,paths:['test/']},undefined],
    [{...needed,status:'weakens'},undefined],
    [{...needed,status:'fine'},'test/a.js'],[{...needed,status:undefined},'test/a.js'],[{...needed,why:' '},'test/a.js'],[{...needed,why:undefined},'test/a.js'],
    [{...needed,paths:'test/a.js'},'test/a.js'],[{...needed,paths:[7,' ']},'test/a.js'],[null,'test/a.js'],
    // A folder needs its slash, and a name inside another one is not that file.
    [{...needed,paths:['test']},'test/a.js'],[{...needed,paths:['te']},'test/a.js'],[{...needed,paths:['src/']},'test/a.js'],[{...needed,paths:['a.js']},'test/a.js'],
  ] as const)assert.equal(missing(verdict(answer)),left,JSON.stringify(answer));
  assert.equal(measureReminder(undefined,one),undefined);
  assert.equal(measureReminder({pass:false},one),undefined,'a rejection owes no answer');
  const names=(count:number)=>Array.from({length:count},(_,index)=>`t${index}.js`);
  assert.equal(missing(verdict(),input(...names(20))),names(20).join(', '));
  assert.equal(missing(verdict(),input(...names(23))),names(20).join(', ')+' and 3 more');
  const mixed=verdict({...needed,why:' The ticket removes it. '},{paths:['lint.json'],status:'weakens',why:' It hides the error. '});
  assert.deepEqual(approvedMeasures(mixed),['Approved change to what the ticket is judged by (test/a.js): The ticket removes it.']);
  assert.deepEqual(measureFindings(mixed).map(text=>text.split(' Undo')[0]),['The change to lint.json weakens what this ticket is judged by: It hides the error.']);
});

test('the dashboard names a weakened measure as the reason and shows the approved ones',()=>{
  const verdict=(status:string)=>({pass:true,summary:'passed',criteria:[{met:true,note:'done'}],findings:[],evidence:[],measureChanges:[{paths:['rollup.config.mjs'],status,why:'It strips comments.'}]});
  const rejected=verdictView(verdict('weakens'),true)!;
  assert.equal(rejected.pass,false);
  assert.equal(rejected.summary,'Rejected by Crucible: the candidate weakens what it is judged by');
  assert.match(rejected.points[0]!,/rollup\.config\.mjs weakens/);
  assert.match(verdictView({...verdict('weakens'),pass:false})!.points[0]!,/rollup\.config\.mjs weakens/,'the Verifier rejected it itself and adds no finding');
  assert.deepEqual(verdictView(verdict('needed'))!.points,['Met: done','Approved change to what the ticket is judged by (rollup.config.mjs): It strips comments.']);
});

test('the YAML file of an Azure pipeline that a check waits for is listed wherever it is',t=>{
  const {commit,repo}=repository(t),checks=[{kind:'ci',name:'Build',provider:'azure-pipelines',remote:'origin',branchPrefix:'crucible/ci',workflow:'src/ci/build.yml'}];
  const base=commit({'crucible.json':JSON.stringify({id:'p',checks}),'src/ci/build.yml':'steps:\n- script: npm test\n','src/ci/other.yml':'x: 1\n'});
  const candidate=commit({'src/ci/build.yml':'steps: []\n','src/ci/other.yml':'x: 2\n'});
  assert.deepEqual(measureChanges(repo,base,candidate).map(({path})=>path),['src/ci/build.yml']);
});
