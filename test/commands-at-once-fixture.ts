// What the tests of two commands at the same moment share.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import type {TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {archivedProjects} from '../src/project/dashboard-archive.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {readGoalPauses} from '../src/work/factory-pause.ts';
import {runCommand,type Command} from './commands-at-once-commands.ts';

export const git=(repo:string,...args:string[])=>{
  const result=spawnSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,args.join(' ')+': '+result.stderr);
  return result.stdout.trim();
};

export function template(root:string){
  const repo=join(root,'repo');
  mkdirSync(repo,{recursive:true});
  git(repo,'init','-q','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'test',executable:'node',args:['test.js']}]},null,2)+'\n');
  writeFileSync(join(repo,'a.txt'),'1\n');
  git(repo,'add','.');git(repo,'commit','-q','-m','base');
  const base=git(repo,'rev-parse','HEAD');
  const candidate=(name:string)=>{
    git(repo,'switch','-q','-c',name,base);writeFileSync(join(repo,'a.txt'),name+'\n');git(repo,'commit','-q','-am',name);
    const made=git(repo,'rev-parse','HEAD');git(repo,'switch','-q','main');return made;
  };
  return {base,one:candidate('one'),two:candidate('two')};
}
export function fresh(source:string,parent:string){
  const root=mkdtempSync(join(parent,'run-')),state=join(root,'state'),repo=join(root,'repo');
  cpSync(source,root,{recursive:true});mkdirSync(state);
  git(repo,'status'); // Refreshes the copied files in Git's index.
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(join(repo,'crucible.json'),undefined,state));}finally{store.close();}
  return root;
}
/** Everything the commands change, without the folder's own path. */
export function outcome(root:string){
  const state=join(root,'state'),repo=join(root,'repo'),store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const settings=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
    return JSON.parse(JSON.stringify({settings,status:git(repo,'status','--porcelain'),main:git(repo,'rev-parse','main'),a:readFileSync(join(repo,'a.txt'),'utf8'),
      projects:store.projects(),goals:store.intakes('sample').map(item=>item.messages[0]!.content).sort(),
      archived:archivedProjects(state).sort(),paused:Object.keys(readGoalPauses(state)).sort(),
      leftovers:[...readdirSync(repo),...readdirSync(state)].filter(name=>/\.tmp$/.test(name)),
      ownSettings:existsSync(join(repo,'.git','crucible-saved-settings.json'))}).replaceAll(JSON.stringify(root).slice(1,-1),'ROOT'));
  }finally{store.close();}
}

/** A process that waits for commands, so that the time it needs to start does not decide which command comes first. */
export async function runner(t:TestContext){
  const child=spawn(process.execPath,[fileURLToPath(new URL('./command-at-once.ts',import.meta.url))],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  t.after(()=>child.kill());
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value,'ready');
  return async(root:string,command:Command,at:number)=>{
    child.stdin.write(JSON.stringify({root,command,at})+'\n');
    return JSON.parse((await lines.next()).value!) as Awaited<ReturnType<typeof runCommand>>;
  };
}

/** Every one of these is tried together with each other one. */
export const core=({base,one,two}:{base:string;one:string;two:string}):Record<string,Command>=>({
  'setup checks add lint':{name:'setup',command:'setup checks add',args:['lint'],check:['node','lint.js']},
  'setup checks add integration':{name:'setup',command:'setup checks add',args:['integration'],check:['node','integration.js']},
  'setup budget':{name:'setup',command:'setup budget',options:{goal:'1000'}},
  'setup sync':{name:'sync'},
  'project remove':{name:'remove'},
  'a new goal':{name:'goal',text:'First'},
  'deliver one':{name:'publish',candidate:one,base},
  'deliver two':{name:'publish',candidate:two,base},
  'project archive a':{name:'archive',project:'a'},
  'project archive b':{name:'archive',project:'b'},
  'pause goal a':{name:'pause',goal:'a'},
  'pause goal b':{name:'pause',goal:'b'},
});
/** The random cases also take these. */
export const more:Record<string,Command>={
  'setup coverage':{name:'setup',command:'setup coverage',options:{report:'coverage/lcov.info','min-lines':'80'},check:['node','coverage.js']},
  'setup decline':{name:'setup',command:'setup decline',args:['remote']},
  'setup intake':{name:'setup',command:'setup intake',args:['auto']},
  'setup reviewers':{name:'setup',command:'setup reviewers',args:['nora']},
  'setup tracker none':{name:'setup',command:'setup tracker none'},
  'another goal':{name:'goal',text:'Second'},
  'project unarchive a':{name:'unarchive',project:'a'},
  'resume goal a':{name:'resume',goal:'a'},
};

/** Runs both commands at once after `before`, and describes the end when no order of the two explains it. */
export async function together(parent:string,source:string,commands:Record<string,Command>,runners:Awaited<ReturnType<typeof runner>>[],[first,second]:readonly [string,string],before:string[]=[],lead=0){
  const word=(answer:Awaited<ReturnType<typeof runCommand>>)=>answer==='done'?'done':'refused';
  const clean=(root:string)=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  const serial=async(...order:string[])=>{
    const root=fresh(source,parent),answers:Record<string,string>={};
    for(const name of before)await runCommand(root,commands[name]!);
    for(const name of order)answers[name]=word(await runCommand(root,commands[name]!));
    const end=outcome(root);clean(root);
    return {answers,end};
  };
  const allowed=[await serial(first,second),await serial(second,first)];
  const root=fresh(source,parent);
  for(const name of before)await runCommand(root,commands[name]!);
  const at=Date.now()+20,[a,b]=await Promise.all([runners[0]!(root,commands[first]!,at),runners[1]!(root,commands[second]!,at+lead)]);
  const end=outcome(root),answers={[first]:word(a),[second]:word(b)};
  clean(root);
  const same=(value:typeof allowed[number])=>{try{assert.deepEqual({answers,end},value);return true;}catch{return false;}};
  if(allowed.some(same))return;
  // A command may also refuse because the other one is running. Then it must have changed nothing.
  const alone=async(name:string,other:string)=>{const only=await serial(name);return {answers:{...only.answers,[other]:'refused'},end:only.end};};
  if(a!=='done'&&same(await alone(second,first))||b!=='done'&&same(await alone(first,second)))return;
  return `${[...before.map(name=>name+', then '),first].join('')} + ${second}: ${JSON.stringify({a,b,end})}\n  one order: ${JSON.stringify(allowed[0])}\n  the other: ${JSON.stringify(allowed[1])}`;
}
export function setup(t:TestContext){
  const parent=mkdtempSync(join(tmpdir(),'hf-commands-at-once-')),source=join(parent,'template');
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return {parent,source,commands:core(template(source))};
}
