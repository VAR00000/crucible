import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {generator} from './properties.ts';
import {offered} from './offered-commands.ts';
import {archivedProjects} from '../src/project/dashboard-archive.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {readGoalPauses} from '../src/work/factory-pause.ts';
import {runCommand,type Command} from './commands-at-once-commands.ts';

// Two state-changing commands at the same moment must end as if one had run after the other. Every pair is tried, so a new command in this
// list is checked against all the others.
const git=(repo:string,...args:string[])=>{
  const result=spawnSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,args.join(' ')+': '+result.stderr);
  return result.stdout.trim();
};

function template(root:string){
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
function fresh(source:string,parent:string){
  const root=mkdtempSync(join(parent,'run-')),state=join(root,'state'),repo=join(root,'repo');
  cpSync(source,root,{recursive:true});mkdirSync(state);
  git(repo,'status'); // Refreshes the copied files in Git's index.
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(join(repo,'crucible.json'),undefined,state));}finally{store.close();}
  return root;
}
/** Everything the commands change, without the folder's own path. */
function outcome(root:string){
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
async function runner(t:TestContext){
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
const core=({base,one,two}:{base:string;one:string;two:string}):Record<string,Command>=>({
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
const more:Record<string,Command>={
  'setup coverage':{name:'setup',command:'setup coverage',options:{report:'coverage/lcov.info','min-lines':'80'},check:['node','coverage.js']},
  'setup decline':{name:'setup',command:'setup decline',args:['remote']},
  'setup intake':{name:'setup',command:'setup intake',args:['auto']},
  'setup tracker none':{name:'setup',command:'setup tracker none'},
  'another goal':{name:'goal',text:'Second'},
  'project unarchive a':{name:'unarchive',project:'a'},
  'resume goal a':{name:'resume',goal:'a'},
};

/** What the two tests below do not cover, and why. A new command belongs here or in the lists above, so nobody forgets to decide. */
const elsewhere:Record<string,string[]>={
  'only read, or print what another program shows':['architecture check','architecture copies','architecture knowledge','architecture template','config','contract check','conversation','doctor','env check','env list',
    'remote-run brief','remote-run list','schedule list','setup status','status','superagent brief','superagent list','superagent log','version','watch','watch list','watch wait','whatsnew'],
  'change one row in a transaction of the superagent database: test/superagent-queue*.test.ts':['notify escalate','notify handled','schedule add','schedule pause','schedule remove','schedule resume','superagent answer','superagent claim',
    'superagent complete','superagent connect','superagent defer','superagent heartbeat','superagent install','superagent limits','superagent note','superagent pause','superagent permissions','superagent release','superagent remove',
    'superagent reset-session','superagent resume','superagent scope','watch ack','watch register','watch unregister'],
  'steer a running goal, which needs the Temporal server: test/temporal/':['amend','cancel','continue-dependants','delegate','discard','dismiss','intake','land','narrow','pull-request','recheck','retry','revoke','run','submit',
    'remote-run cancel-request','remote-run failed','remote-run finished','remote-run started'],
  'start, stop or replace programs of the installation':['cleanup','dashboard','init','open','release','tray','uninstall','update','notify test','superagent council','superagent open','superagent refresh-skill','superagent reopen'],
  'asks the tracker over the network first, then saves like the other setup commands':['setup tracker scope'],
};
test('every command is tried at the same moment as others, or it says here why not',()=>{
  const tried=new Set([...Object.keys(core({base:'',one:'',two:''})),...Object.keys(more)]);
  // `pause` and `resume` of the whole installation share their names with those of a goal.
  const named=(command:string)=>[...tried].some(name=>name===command||name.startsWith(command+' '))||['setup','--help','--version'].includes(command);
  const listed=Object.values(elsewhere).flat(),offeredNow=[...offered().keys()];
  assert.deepEqual(offeredNow.filter(command=>!named(command)&&!listed.includes(command)),[],'try these in test/commands-at-once.test.ts, or add them to `elsewhere` with the reason');
  assert.deepEqual(listed.filter(command=>!offeredNow.includes(command)||named(command)),[],'these are gone or tried now');
});

/** Runs both commands at once after `before`, and describes the end when no order of the two explains it. */
async function together(parent:string,source:string,commands:Record<string,Command>,runners:Awaited<ReturnType<typeof runner>>[],[first,second]:readonly [string,string],before:string[]=[],lead=0){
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
function setup(t:TestContext){
  const parent=mkdtempSync(join(tmpdir(),'hf-commands-at-once-')),source=join(parent,'template');
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return {parent,source,commands:core(template(source))};
}

test('every pair of state-changing commands at the same moment ends as one after the other',{timeout:600_000},async t=>{
  const {parent,source,commands}=setup(t),names=Object.keys(commands),failures:string[]=[];
  const pairs=names.flatMap((left,index)=>names.slice(index+1).map(right=>[left,right] as const));
  await Promise.all(Array.from({length:3},async(_,lane)=>{
    const runners=[await runner(t),await runner(t)];
    for(let index=lane;index<pairs.length;index+=3){const failure=await together(parent,source,commands,runners,pairs[index]!);if(failure)failures.push(failure);}
  }));
  assert.equal(failures.length,0,`${failures.length} of ${pairs.length} pairs:\n${failures.join('\n')}`);
});

test('random commands at nearly the same moment, after random others, end as one after the other',{timeout:600_000},async t=>{
  const shared=setup(t),commands={...shared.commands,...more},names=Object.keys(commands),seed=Number(process.env.CRUCIBLE_PROPERTY_SEED??1450),failures:string[]=[];
  await Promise.all(Array.from({length:3},async(_,lane)=>{
    const runners=[await runner(t),await runner(t)];
    for(let index=lane;index<24;index+=3){
      const random=generator(seed*1000+index),[first,second,...rest]=random.shuffle(names);
      const failure=await together(shared.parent,shared.source,commands,runners,[first!,second!],rest.slice(0,random.int(4)),random.int(40));
      if(failure)failures.push(`seed ${seed}, case ${index}: ${failure}`);
    }
  }));
  assert.equal(failures.length,0,failures.join('\n'));
});

test('what the owner saves in the project file while setup commands run is kept (#1450)',async t=>{
  const parent=mkdtempSync(join(tmpdir(),'hf-setup-owner-edit-')),source=join(parent,'template');
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:5}));
  template(source);
  const root=fresh(source,parent),file=join(root,'repo','crucible.json'),checks=()=>JSON.parse(readFileSync(file,'utf8')).checks.map((check:{name:string})=>check.name);
  const add=(name:string)=>runCommand(root,{name:'setup',command:'setup checks add',args:[name],check:['node',name+'.js']});
  const saving=Promise.all([add('lint'),add('integration')]);
  // The command has read the file and now asks Git about it.
  const own=JSON.parse(readFileSync(file,'utf8'));
  own.checks.push({name:'mine',executable:'node',args:['mine.js']});
  writeFileSync(file,JSON.stringify(own,null,2)+'\n');
  assert.deepEqual(await saving,['done','done']);
  assert.deepEqual(checks().sort(),['integration','lint','mine','test']);
  const store=new FactoryStore(join(root,'state','factory.sqlite'));
  try{assert.deepEqual(store.project('sample').checks.map(check=>check.name).sort(),['integration','lint','mine','test']);}finally{store.close();}
});
