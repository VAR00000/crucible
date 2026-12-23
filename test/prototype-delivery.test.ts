import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {LESSONS_FILE} from '../src/checks/lessons.ts';
import {validateIntakeReply} from '../src/work/planning.ts';
import {prototypeCodePaths,prototypeDelivery,refusesPrototypeOnBootstrap} from '../src/project/prototype-delivery.ts';
import {roleInvocationPolicy} from '../src/guard/role-invocation-policy.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import type {Project} from '../src/project/project.ts';

type Verdict={pass:boolean;status:string;findings:string[]};
const activities:string='../src/temporal/activities.mjs';
const {readVerification}=await import(activities) as {readVerification:(invocation:object,candidate:string,base:string)=>Promise<Verdict>};
const input=(assignment:object)=>'GUIDANCE'+ROLE_ASSIGNMENT+JSON.stringify(assignment,null,2)+ROLE_EVIDENCE+', complete its evidence.';

test('intake marks a throwaway prototype on the brief or a plan ticket; anything but true is refused',()=>{
  const reply=(prototype:unknown,plan?:object[])=>validateIntakeReply({message:'m',notes:'n',ready:true,start:true,
    brief:{outcome:'o',acceptance:['a'],dependencies:[],prototype},...(plan?{plan}:{})},false);
  assert.equal(reply(true).brief!.prototype,true);
  assert.equal(reply(undefined).brief!.prototype,undefined);
  assert.equal(reply(false).brief!.prototype,undefined,'false is the same as leaving it out');
  assert.throws(()=>reply('yes'),/prototype must be true/);
  const planned=reply(undefined,[{key:'spike',outcome:'Try streaming',acceptance:['a'],covers:[0],dependencies:[],prototype:true}]);
  assert.equal(planned.plan![0]!.prototype,true);
  assert.throws(()=>reply(undefined,[{key:'spike',outcome:'Try streaming',acceptance:['a'],covers:[0],dependencies:[],prototype:1}]),/prototype must be true/);
  // A prototype delivers no code, so it cannot also carry work that must land on the target.
  const combined=(extra:object)=>()=>validateIntakeReply({message:'m',notes:'n',ready:true,start:true,
    brief:{outcome:'o',acceptance:['a'],dependencies:[],prototype:true,...extra}},false);
  assert.throws(combined({changesDecision:[1]}),/separate delivery ticket/);
  assert.throws(combined({documents:[{path:'ARCHITECTURE.md',content:'# A'}]}),/separate delivery ticket/);
  assert.throws(()=>reply(undefined,[{key:'spike',outcome:'Try streaming',acceptance:['a'],covers:[0],dependencies:[],prototype:true,
    team:[{slice:'a',files:['x.js'],acceptance:['a']}]}]),/separate delivery ticket/);
  assert.equal(combined({changesDecision:[]})().brief!.prototype,true,'an empty changesDecision changes nothing');
  assert.throws(()=>reply(true,[{key:'spike',outcome:'Try streaming',acceptance:['a'],covers:[0],dependencies:[]}]),
    /on the prototype ticket, not on the brief/,'a plan ignores the brief flag, so it is refused');
});

test('only Markdown decision notes under docs/prototypes count as a prototype delivery',()=>{
  assert.deepEqual(prototypeCodePaths(['docs/prototypes/csv-streaming.md','docs\\prototypes\\x.md']),[]);
  assert.deepEqual(prototypeCodePaths(['prototype/csv-streaming.js','PROTOTYPE-VERDICT.md','docs/prototypes/bench.js',
    'docs/prototypes/../src/app.md','src/export.js','.factory/lessons.md']),
    ['prototype/csv-streaming.js','PROTOTYPE-VERDICT.md','docs/prototypes/bench.js','docs/prototypes/../src/app.md','src/export.js']);
  assert.deepEqual(prototypeCodePaths([LESSONS_FILE]),[],'the lessons file the Runner asks for after a recurring finding is allowed');
  assert.match(prototypeDelivery,/artifactDirectory, outside the worktree/);
});

test('a prototype candidate that commits prototype code is rejected whatever the Verifier says; a decision note passes',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-prototype-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'export.js'),'export const exportCsv=rows=>rows.join("\\n");\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  mkdirSync(join(repo,'prototype'));
  writeFileSync(join(repo,'prototype','csv-streaming.js'),'function* lines(){}\n');writeFileSync(join(repo,'PROTOTYPE-VERDICT.md'),'String form wins.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','Prototype: string form beats a generator');
  const code=await git.command(repo,'rev-parse','HEAD');
  await git.command(repo,'checkout','-q','-b','note',base);
  mkdirSync(join(repo,'docs','prototypes'),{recursive:true});
  writeFileSync(join(repo,'docs','prototypes','csv-streaming.md'),'# Stream or build?\n\nKeep the string form.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','Record the CSV streaming decision');
  const note=await git.command(repo,'rev-parse','HEAD');
  const read=async(name:string,candidate:string,assignment:object)=>{
    const directory=join(root,name);mkdirSync(directory);await git.command(repo,'checkout','-q','--detach',candidate);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify({candidate,pass:true,findings:[]}),toolRequests:[]}})+'\n');
    return readVerification({id:name,cwd:repo,directory,stdin:input(assignment)},candidate,base);
  };
  const prototype={role:'verifier',prototype:{rule:prototypeDelivery,artifactDirectory:join(root,'artifacts')}};
  const rejected=await read('code',code,prototype);
  assert.equal(rejected.status,'rejected');
  assert.match(rejected.findings[0]!,/Throwaway prototype code is in the candidate: PROTOTYPE-VERDICT\.md, prototype\/csv-streaming\.js/);
  assert.equal((await read('note',note,prototype)).status,'passed','a decision note is the whole delivery');
  assert.equal((await read('empty',base,prototype)).status,'passed','a prototype may deliver nothing at all');
  assert.equal((await read('ordinary',code,{role:'verifier'})).status,'passed','an ordinary ticket may commit code');
  // Agreed documents the factory committed before the Developer started are not the prototype's delivery.
  await git.command(repo,'checkout','-q','-b','seeded',base);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Agreed\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','seed');
  const seed=await git.command(repo,'rev-parse','HEAD');
  const seededPrototype={...prototype,agreedDocuments:{commit:seed,paths:['ARCHITECTURE.md']}};
  assert.equal((await read('seeded',seed,seededPrototype)).status,'passed');
  assert.equal((await read('seeded-unknown',seed,prototype)).status,'rejected','without the seed commit the file is the Developer\'s');
});

test('only a prototype Developer gets its artifact directory as a write target',()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-prototype-policy-'));
  const instructions=captureInstructions(state);
  const job={id:'job-1',outcome:'Try streaming',instructions,artifactDirectory:join(state,'artifacts'),
    workspace:{path:join(state,'work'),branch:'factory/job-1',base:'a'.repeat(40)}};
  const project={repo:join(state,'repo'),target:'main',checks:[]} as unknown as Project;
  assert.equal(roleInvocationPolicy('developer',{...job,prototype:true},project).mvpArtifactDirectory,job.artifactDirectory);
  assert.equal(roleInvocationPolicy('developer',job,project).mvpArtifactDirectory,undefined);
  assert.equal(roleInvocationPolicy('verifier',{...job,prototype:true},project).mvpArtifactDirectory,undefined);
  rmSync(state,{recursive:true,force:true});
});

test('a prototype on a bootstrap project is refused before dispatch unless a setup ticket comes first',()=>{
  const bootstrap={bootstrap:true},configured={};
  const spike={prototype:true},setup={gateSetup:true};
  assert.equal(refusesPrototypeOnBootstrap({brief:{prototype:true}},bootstrap),true);
  assert.equal(refusesPrototypeOnBootstrap({brief:{prototype:true}},configured),false);
  assert.equal(refusesPrototypeOnBootstrap({brief:{}},bootstrap),false);
  assert.equal(refusesPrototypeOnBootstrap({brief:{prototype:true},plan:[spike]},bootstrap),true);
  assert.equal(refusesPrototypeOnBootstrap({plan:[setup,spike]},bootstrap),false,'tickets after setup run on the configured project');
  assert.equal(refusesPrototypeOnBootstrap({plan:[{}]},bootstrap),false);
});
