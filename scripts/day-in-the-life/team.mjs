#!/usr/bin/env node
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,readlinkSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

/*
 * A team day: three people build one product, each with their own Crucible (home folder, state, installation, dashboard, Temporal
 * namespace and clone), and share only a Git remote and GitHub's issue list. Git, Crucible and Claude are real; GitHub's issues come from
 * github.mjs, a stand-in for `gh`.
 *
 *   temporal server start-dev --port 7270 --ui-port 8270 --headless --db-filename <file> --namespace ana --namespace ben --namespace cleo
 *   node scripts/day-in-the-life/team.mjs --checkout <crucible checkout> --root <empty scratch directory> --address 127.0.0.1:7270
 *     [--only <part,part>] [--capture <directory>] [--max-tokens 15000000]
 *
 * Crucible delivers into a person's own clone; people pull and push themselves, in the ways people do: one merges, one rebases. The parts:
 * different tickets at once, a pull while the own ticket runs, the same lines in two tickets, one ticket started by two people, a shared
 * settings change, and feature branches. After each part a fresh clone of the remote must hold everyone's work and pass the checks, and
 * every person's dashboard must still call their own tickets delivered. The run ends with a JSON report; exit code 1 when anything was found.
 *
 * All models are claude-haiku-5-5 at low effort. Linux only, as an unprivileged user; the token comes from the environment (live.mjs).
 */
const {values:input}=parseArgs({options:{checkout:{type:'string'},root:{type:'string'},address:{type:'string'},only:{type:'string'},capture:{type:'string'},
  port:{type:'string',default:'8310'},'max-tokens':{type:'string',default:'15000000'},'goal-minutes':{type:'string',default:'30'},view:{type:'string'}}});
const from=path=>pathToFileURL(join(realpathSync(input.checkout),...path.split('/'))).href;

// One person's dashboard model, read in their own environment: a line in asks for it, a line out is the answer.
if(input.view){
  const {DashboardData}=await import(from('src/dashboard/dashboard-data.ts')),{FactoryStore}=await import(from('src/store.ts'));
  const {WatchQueue}=await import(from('src/superagent/watch-queue.ts')),{stuckStates}=await import(from('test/temporal/stuck-state-oracle.mjs'));
  const {withSuperagentDashboard}=await import(from('src/dashboard/dashboard-superagent.ts')),{withStallNotices}=await import(from('src/dashboard/dashboard-stall-view.ts'));
  const {readDashboardProject}=await import(from('src/dashboard/dashboard-project.ts'));
  const data=new DashboardData(input.view,'http://localhost:8233');
  for await(const line of createInterface({input:process.stdin})){
    let answer;
    try{
      const view=await data.refresh(),queue=new WatchQueue(input.view),store=new FactoryStore(join(input.view,'factory.sqlite'),{readOnly:true});
      try{
        const events=queue.superagents.snapshot(Date.now(),[],false,true).events;
        answer={view,events,stuck:stuckStates({view,store,events})};
        if(line==='capture'){
          const superagent=queue.superagents.snapshot(Date.now(),[...view.needsYou,...view.running,...view.drafts,...view.history].map(goal=>goal.id));
          answer.capture={...withStallNotices(withSuperagentDashboard(view,superagent),queue.openStalls()),superagent,projectDetails:{shop:await readDashboardProject(input.view,'shop',{view})}};
        }
      }finally{queue.close();store.close();}
    }catch(error){answer={problem:String(error?.stack??error).slice(0,500)};}
    process.stdout.write(JSON.stringify(answer)+'\n');
  }
  process.exit(0);
}

if(!input.checkout||!input.root||!input.address)throw Error('Usage: node scripts/day-in-the-life/team.mjs --checkout <path> --root <empty directory> --address <temporal>');
const root=resolve(input.root),goalMs=Number(input['goal-minutes'])*60_000;
if(existsSync(join(root,'origin.git')))throw Error('Use a fresh --root: a previous run is there.');
const token=process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN||process.env.CLAUDE_CODE_OAUTH_TOKEN;
if(!token)throw Error('Set CRUCIBLE_TRIAL_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN for the Claude workers.');
const redact=text=>String(text).split(token).join('***').replace(/sk-ant-[A-Za-z0-9_-]{8,}/g,'sk-ant-***');
const base=Object.fromEntries(Object.entries(process.env).filter(([name])=>
  !/^(?:CLAUDECODE|ANTHROPIC_.*|AI_AGENT|GIT_.*|CRUCIBLE_.*|HERDR_.*|XDG_.*|CBM_.*|DISPLAY|(?:LOCAL)?APPDATA|CLAUDE_.+)$/i.test(name)));
const started=Date.now(),findings=[],observations=[],timeline=[];
const say=(kind,line)=>{const entry=`${new Date().toISOString()} ${redact(line)}`;console.log((kind?kind+' ':'')+entry);timeline.push((kind?kind+' ':'')+entry);return entry;};
const note=line=>say('',line);
const finding=line=>{if(!findings.some(item=>item.slice(25)===redact(line)))findings.push(say('FINDING',line));};
/** What Crucible said or left out in a situation the documentation promises nothing about. */
const observe=line=>{if(!observations.some(item=>item.slice(25)===redact(line)))observations.push(say('SEEN',line));};
const run=(program,args,{cwd,env,stdin}={})=>new Promise(done=>{
  const child=spawn(program,args,{cwd,env,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  child.on('error',error=>done({status:1,stdout,stderr:String(error)}));child.on('close',status=>done({status,stdout,stderr}));
  child.stdin.on('error',()=>{});child.stdin.end(stdin??'');
});
// Crucible's workers get a login environment, so each person's .profile must give them the token. It asks this process for it over a socket
// only this user can open: the token is never written to a file or a command line.
const tokenFolder=join(root,'sign-in');mkdirSync(tokenFolder,{recursive:true,mode:0o700});
const signIn=createServer(socket=>socket.on('error',()=>{}).end(token));
await new Promise((done,fail)=>signIn.once('error',fail).listen(join(tokenFolder,'ask'),done));
writeFileSync(join(tokenFolder,'ask.mjs'),`import {connect} from 'node:net';\nconnect(${JSON.stringify(join(tokenFolder,'ask'))}).on('error',()=>{}).pipe(process.stdout);\n`);
const quoted=value=>`'${String(value).replaceAll("'","'\\''")}'`;
const words=result=>(result.stderr.trim()||result.stdout.trim()).slice(0,700);

// The shared remote with the product, and GitHub's issue list.
const origin=join(root,'origin.git'),github=join(root,'github','issues.json'),standIn=join(dirname(fileURLToPath(import.meta.url)),'github.mjs');
mkdirSync(join(root,'github'),{recursive:true});
const seedEnv={...base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Team',GIT_AUTHOR_EMAIL:'team@example.invalid',GIT_COMMITTER_NAME:'Team',GIT_COMMITTER_EMAIL:'team@example.invalid'};
{
  const seed=join(root,'seed'),put=(path,text)=>{mkdirSync(dirname(join(seed,path)),{recursive:true});writeFileSync(join(seed,path),text);};
  put('package.json',JSON.stringify({name:'shop',type:'module',private:true,scripts:{test:'node --test'}},null,2)+'\n');
  put('src/price.mjs','/** The price in cents after a discount in percent. */\nexport function discount(cents, percent) {\n  return Math.round(cents * (1 - percent / 100));\n}\n');
  put('src/cart.mjs','/** The sum of a cart in cents. Each line has cents and quantity. */\nexport function total(cart) {\n  return cart.reduce((sum, line) => sum + line.cents * line.quantity, 0);\n}\n');
  put('src/currencies.mjs',"/** The currencies the shop takes. */\nexport const currencies = [\n  {code: 'EUR', symbol: '€', digits: 2},\n];\n");
  put('test/price.test.mjs',"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {discount} from '../src/price.mjs';\n\ntest('discount', () => assert.equal(discount(1000, 25), 750));\n");
  put('test/cart.test.mjs',"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {total} from '../src/cart.mjs';\n\ntest('total', () => assert.equal(total([{cents: 250, quantity: 2}]), 500));\n");
  put('test/currencies.test.mjs',"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {currencies} from '../src/currencies.mjs';\n\ntest('every currency is complete', () => {\n  for (const {code, symbol, digits} of currencies) assert.ok(/^[A-Z]{3}$/.test(code) && symbol && Number.isInteger(digits));\n});\n");
  put('README.md','# Shop\n\nThe price, cart and currency rules of a small shop. Run the tests with `node --test`.\n');
  put('crucible.json',JSON.stringify({id:'shop',repo:'.',target:'main',codebaseMemory:false,tracker:{type:'github',repo:'example/shop'},deliveryBranches:['feature/*'],
    checks:[{name:'test',executable:'node',args:['--test']}]},null,2)+'\n');
  const git=(...args)=>execFileSync('git',args,{cwd:seed,env:seedEnv,encoding:'utf8'});
  git('init','-q','-b','main');git('add','-A');git('commit','-q','-m','The shop');
  execFileSync('git',['clone','-q','--bare',seed,origin],{env:seedEnv});
}

let tokens=0;
const makePerson=(name,index)=>{
  const home=join(root,name),state=join(home,'crucible-state'),repo=join(home,'shop'),installation=join(home,'Crucible'),bin=join(home,'bin'),runtime=join('/tmp','cbm-'+createHash('sha256').update(home).digest('hex').slice(0,12));
  for(const path of [join(state,'appdata','roaming'),bin,join(home,'tmp'),join(home,'messages')])mkdirSync(path,{recursive:true});
  mkdirSync(runtime,{recursive:true,mode:0o700});
  // Hard links: a private copy of the installation that costs no space.
  execFileSync('cp',['-al',realpathSync(input.checkout),installation]);
  writeFileSync(join(bin,'gh'),`#!/bin/sh\nexec '${process.execPath}' '${standIn}' '${github}' '${name}' "$@"\n`);chmodSync(join(bin,'gh'),0o755);
  symlinkSync(join(installation,'scripts','crucible.mjs'),join(bin,'crucible'));
  // Crucible looks for Herdr Core in the person's own home folder.
  mkdirSync(join(home,'.local','bin'),{recursive:true});
  for(const program of ['herdr-core','hc'])symlinkSync(realpathSync(join(homedir(),'.local','bin',program)),join(home,'.local','bin',program));
  writeFileSync(join(home,'.profile'),[...['HTTPS_PROXY','NO_PROXY','NODE_USE_ENV_PROXY','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','GIT_SSL_CAINFO','CURL_CA_BUNDLE']
    .filter(item=>process.env[item]).map(item=>`export ${item}=${quoted(process.env[item])}`),`export PATH=${quoted(bin+':'+process.env.PATH)}`,`export CBM_RUNTIME_DIR=${quoted(runtime)}`,
    `export CLAUDE_CODE_OAUTH_TOKEN="$(timeout 10 ${quoted(process.execPath)} ${quoted(join(tokenFolder,'ask.mjs'))})"`,''].join('\n'));
  writeFileSync(join(home,'.gitconfig'),`[user]\n\tname = ${name}\n\temail = ${name}@example.invalid\n[init]\n\tdefaultBranch = main\n[safe]\n\tdirectory = *\n`);
  writeFileSync(join(state,'config.json'),JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}}));
  const env={...base,HOME:home,CLAUDE_CODE_OAUTH_TOKEN:token,CLAUDE_CONFIG_DIR:join(state,'claude'),LOCALAPPDATA:join(state,'appdata'),APPDATA:join(state,'appdata','roaming'),
    CRUCIBLE_CONFIG:join(state,'config.json'),CRUCIBLE_STATE:state,CRUCIBLE_DEFAULT_STATE:state,HERDR_TEMPORAL_ADDRESS:input.address,HERDR_TEMPORAL_NAMESPACE:name,
    GIT_CONFIG_GLOBAL:join(home,'.gitconfig'),GIT_CONFIG_NOSYSTEM:'1',GIT_EDITOR:'true',TMPDIR:join(home,'tmp'),TEMP:join(home,'tmp'),TMP:join(home,'tmp'),
    CRUCIBLE_LINUX_JOB_DIRECTORY:join(home,'jobs'),CBM_RUNTIME_DIR:runtime,CRUCIBLE_DASHBOARD_PORT:String(Number(input.port)+index),PATH:bin+':'+process.env.PATH};
  const self={name,home,folder:state,repo,env,goals:new Map(),requests:new Map(),last:undefined,handled:new Set(),needSince:new Map(),spent:new Map(),stuck:new Map()};
  const file=(text,kind='txt')=>{const path=join(home,'messages',randomUUID()+'.'+kind);writeFileSync(path,text);return path;};
  self.file=file;self.project=join(repo,'crucible.json');
  self.git=(...args)=>run('git',args,{cwd:repo,env});
  self.gh=(args,stdin)=>run(join(bin,'gh'),args,{cwd:repo,env,stdin});
  self.cli=(args,{as,cwd=repo}={})=>{
    const own=args.includes('--')?args.indexOf('--'):args.length;
    return run(process.execPath,[join(installation,'scripts','crucible.mjs'),...args.slice(0,own),'--state',state,...as?['--as',self.helper.name]:[],...args.slice(own)],
      {cwd,env:{...env,...as?{CRUCIBLE_SUPERAGENT_TOKEN:self.helper.token,CRUCIBLE_SUPERAGENT_RUN:self.helper.run}:{}}});
  };
  self.must=async(args,options)=>{const result=await self.cli(args,options);if(result.status!==0)throw Error(`${name}: crucible ${args.join(' ')} failed: ${words(result)}`);return result;};
  // The reader process of this person's dashboard model.
  const waiting=[];
  self.look=ask=>new Promise(done=>{
    if(!self.reader){
      self.reader=spawn(process.execPath,['--no-warnings',fileURLToPath(import.meta.url),'--checkout',installation,'--view',state],{cwd:home,env,stdio:['pipe','pipe','ignore']});
      createInterface({input:self.reader.stdout}).on('line',line=>waiting.shift()?.(JSON.parse(line)));
      self.reader.on('close',()=>{self.reader=undefined;for(const answer of waiting.splice(0))answer({problem:'the reader ended'});});
    }
    waiting.push(done);self.reader.stdin.write((ask??'look')+'\n');
  });
  const every=view=>[...view.needsYou,...view.running,...view.drafts,...view.history];
  /** The newest request of a label (a continuation replaces the first). */
  self.goal=label=>{const all=self.last?every(self.last):[];let id=self.goals.get(label);
    for(let next;(next=all.find(goal=>goal.continuationOf===id));)id=next.id;return all.find(goal=>goal.id===id);};
  /** Opens a request as the owner, or as the person's superagent. */
  self.ask=async(label,text,{as,options=[]}={})=>{
    const result=await self.cli(['intake',self.project,file(text),...options,'--json'],{as});
    let id;try{id=JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))).id;}catch{}
    if(!id)for(let tries=0;!id&&tries<5;tries++){const {view}=await self.look();id=view&&every(view).find(goal=>!self.requests.has(goal.id)&&(goal.request??goal.title??'').startsWith(text.slice(0,30)))?.id;if(!id)await delay(3000);}
    if(id){self.goals.set(label,id);self.requests.set(id,text);note(`${name} asks for ${label}${as?' through the superagent':''}: ${id}`);}
    if(result.status!==0)note(`${name}: intake of ${label} exited ${result.status}: ${words(result)}`);
    return {...result,id};
  };
  /** Reads the dashboard and takes the way out of whatever waits for the person. */
  self.step=async()=>{
    const read=await self.look();
    if(read.problem){note(`${name}: the dashboard model could not be read: ${read.problem.split('\n')[0]}`);return;}
    self.last=read.view;self.events=read.events;
    for(const goal of every(read.view))if(goal.spend)self.spent.set(goal.id,Math.max(self.spent.get(goal.id)??0,goal.spend.tokens??0));
    const now=Date.now(),current=new Set(read.stuck);
    for(const problem of current){if(!self.stuck.has(problem))self.stuck.set(problem,now);else if(now-self.stuck.get(problem)>600_000)finding(`${name}: stuck for 10 min: ${problem}`);}
    for(const problem of self.stuck.keys())if(!current.has(problem))self.stuck.delete(problem);
    for(const goal of read.view.needsYou){
      const need=(goal.needs??(goal.need?[goal.need]:[])).find(item=>!item.answered&&!item.deferred&&item.kind!=='external-wait');
      if(!need)continue;
      const key=goal.id+':'+need.summary;
      if(!self.needSince.has(key)){self.needSince.set(key,now);note(`${name} is asked (${need.kind}) on ${label(goal.id)}: ${String(need.summary).slice(0,500)}`);}
      if(self.handled.has(key)||now-self.needSince.get(key)<20_000||self.hold?.(goal,need))continue;
      self.handled.add(key);
      const event=read.events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
      const way=need.suggestions?.find(item=>item.primary&&!item.rare);
      const answer=value=>self.cli(['superagent','answer',event?.event.id??'none',file(JSON.stringify(value),'json')]);
      let result,what;
      if(need.kind==='owner-decision'&&!way?.answer){
        // A started ticket is not talked to: the owner's word is an amendment of it.
        what='an amendment';
        const read=await self.cli(['status','--intake',goal.id,'--json']);
        const revision=read.status===0?JSON.parse(read.stdout).controlRevision:undefined;
        result=revision===undefined?read:await self.cli(['amend','--intake',goal.id,String(revision),randomUUID(),
          file(self.word?.(goal)??'Do what the request says in its own words and change nothing that it does not name.'),...need.outcome?[need.outcome]:[]]);
      }else if(need.kind==='question'||['answer','reply','compose'].includes(way?.action)&&!way?.answer){
        what='an answer in words';
        result=await self.cli(['intake',self.project,file('Do what the request says in its own words, with a test, and keep the change minimal. Otherwise go with your recommendation. Start when that is settled.'),goal.id,'--json']);
      }else if(way?.action==='recheck'){what=way.label;result=await self.cli(['recheck','--intake',goal.id,...way.outcome??need.outcome?[way.outcome??need.outcome]:[]]);}
      else if(way?.action==='start'){what=way.label;result=await self.cli(['delegate',goal.id,String(goal.revision)]);}
      else if(way?.action==='continue-dependants'){what=way.label;result=await self.cli(['continue-dependants',goal.id]);}
      else if(way?.answer||['approve','decline'].includes(way?.action)){what=way.label;result=await answer({answer:way.answer??way.action,reason:'The owner took the offered way.'});}
      else if(event){what='a ruling';result=await answer({decision:'Do what the request says in its own words and change nothing that it does not name.',reason:'The owner decides.'});}
      if(!result)finding(`${name}: ${label(goal.id)} waits for the owner and offers no way the run can take: ${need.summary}`);
      else if(result.status===0)note(`${name} gave ${what} on ${label(goal.id)}`);
      // A teammate has the issue (#1113): the plan came back, and the next pass starts it anyway.
      else if(/To start it anyway: crucible delegate/.test(result.stderr))observe(`${name} is told on ${label(goal.id)}: ${words(result)}`);
      else finding(`${name}: ${what} on ${label(goal.id)} was refused: ${words(result)}`);
    }
  };
  const label=id=>[...self.goals].find(([,goal])=>goal===id)?.[0]??id;
  self.state=label=>{const goal=self.goal(label);return goal&&self.last.history.some(item=>item.id===goal.id)?goal.state:goal?'open':undefined;};
  self.until=async(what,test,ms=goalMs)=>{for(const end=Date.now()+ms;Date.now()<end;await delay(2000))if(await test())return true;finding(`${name}: ${what} did not happen within ${Math.round(ms/60_000)} min`);return false;};
  self.done=label=>self.until(`${label} finishing`,()=>!['open',undefined].includes(self.state(label)));
  self.working=label=>self.until(`${label} reaching its Developer`,()=>/Developer|Verifier|Checks/i.test(JSON.stringify(self.goal(label)?.outcomes?.map(item=>item.step)??''))||!['open',undefined].includes(self.state(label)),10*60_000);
  /** Pulls and pushes as this person does: by merge or by rebase. Returns the files in conflict, if any. */
  self.share=async(how=self.style??'merge',branch='main')=>{
    for(let tries=0;tries<6;tries++){
      const pull=await self.git('pull',how==='rebase'?'--rebase':'--no-rebase','--no-edit','-q','origin',branch);
      const conflict=(await self.git('diff','--name-only','--diff-filter=U')).stdout.trim();
      if(conflict)return conflict.split('\n');
      if(pull.status!==0){finding(`${name}: git pull failed: ${words(pull)}`);return;}
      const push=await self.git('push','-q','origin',branch);
      if(push.status===0){note(`${name} pulled (${how}) and pushed`);return;}
      await delay(1000);
    }
    finding(`${name}: could not push after 6 tries`);
  };
  self.capture=async(text,phone=false)=>{
    if(!input.capture)return;
    const {capture,problem}=await self.look('capture');
    if(!capture)return note(`${name}: capture failed: ${problem}`);
    mkdirSync(input.capture,{recursive:true});
    writeFileSync(join(input.capture,`${String(++captured).padStart(2,'0')}.json`),JSON.stringify({label:`${name}: ${text}`,phone,view:capture}));
    note(`captured ${name}'s view: ${text}`);
  };
  return self;
};
let captured=0;
const [ana,ben,cleo]=['ana','ben','cleo'].map(makePerson),team=[ana,ben,cleo];
ben.style='rebase';

// This script and what started it, such as a shell whose folder is the run's root.
const mine=new Set([process.pid]);
for(let pid=process.ppid;pid>1&&!mine.has(pid);){
  mine.add(pid);
  try{pid=Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,'utf8'))?.[1]??0);}catch{break;}
}
// A process of one of the three: its environment or folder names the run's root.
const owned=()=>readdirSync('/proc').filter(name=>/^\d+$/.test(name)&&!mine.has(Number(name))).filter(pid=>{
  try{
    if(Number(/^Uid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,'utf8'))?.[1])!==process.getuid())return false;
    let cwd='';try{cwd=readlinkSync(`/proc/${pid}/cwd`);}catch{}
    return cwd.startsWith(root+'/')||readFileSync(`/proc/${pid}/environ`,'utf8').includes(root+'/');
  }catch{return false;}
}).map(Number);

for(const person of team){
  const {name,home,repo,env}=person;
  execFileSync('git',['clone','-q',origin,repo],{cwd:home,env});
  await person.must(['config',person.project,'--json']);
  const {FactoryStore}=await import(from('src/store.ts')),{loadProject}=await import(from('src/project/project.ts'));
  const store=new FactoryStore(join(person.folder,'factory.sqlite'));
  try{store.registerProject(loadProject(person.project));}finally{store.close();}
  // Each person's own superagent identity: holds become events the owner can answer, and a request can come through its start grant.
  const installed=JSON.parse((await person.must(['superagent','install',name+'-helper','--tool','claude','--project','shop','--json'])).stdout);
  person.helper={name:name+'-helper',token:readFileSync(installed.tokenFile??installed.token?.file,'utf8').trim(),run:randomUUID()};
  await person.must(['superagent','permissions',person.helper.name,'--grant','start','--project','shop']);
  const dashboard=await person.cli(['dashboard','--no-open']);
  if(dashboard.status!==0)finding(`${name}: the dashboard did not start: ${words(dashboard)}`);
  note(`${name} has a Crucible of their own on port ${env.CRUCIBLE_DASHBOARD_PORT}`);
}
let over=false,broken;
const watching=team.map(async person=>{
  while(!over){
    await person.step();
    tokens=team.reduce((sum,item)=>sum+[...item.spent.values()].reduce((all,one)=>all+one,0),0);
    if(tokens>Number(input['max-tokens']))broken??=Error(`Token budget reached: ${tokens} tokens.`);
    await delay(6000);
  }
});
const fresh=async()=>{const path=mkdtempSync(join(root,'fresh-'));execFileSync('git',['clone','-q',origin,path],{env:seedEnv});return path;};
/** What the shared remote really holds: the checks pass in a fresh clone and each expression is true. */
const shared=async(part,facts)=>{
  const path=await fresh();
  try{
    const checks=await run(process.execPath,['--test'],{cwd:path,env:seedEnv});
    if(checks.status!==0)finding(`${part}: the checks fail on the shared main: ${checks.stdout.slice(-900)}`);
    for(const [module,expression] of facts){
      const result=await run(process.execPath,['--input-type=module','-e',`import * as it from ${JSON.stringify(pathToFileURL(join(path,'src',module)).href)};process.exit((${expression})?0:1)`],{cwd:path,env:seedEnv});
      if(result.status!==0)finding(`${part}: not true on the shared main: ${module} ${expression} ${result.stderr.split('\n').find(line=>/Error/.test(line))??''}`);
    }
    if(checks.status===0)note(`${part}: the shared main holds everyone's work, its checks pass (${facts.length} facts looked at)`);
  }finally{rmSync(path,{recursive:true,force:true});}
};
/** Every person's dashboard still calls their finished tickets delivered, now that teammates' commits came in. */
const stillDelivered=async part=>{
  await delay(12_000);
  for(const person of team)for(const label of person.goals.keys()){
    const goal=person.goal(label),state=person.state(label);
    if(state!=='delivered')finding(`${part}: ${person.name}'s dashboard shows ${label} as ${state} (${goal?.step??'no step'}${goal?.reason?': '+goal.reason:''})`);
  }
};
const issues=()=>JSON.parse(readFileSync(github,'utf8')).issues;
const fileIssue=async(person,title,body)=>{const made=await person.gh(['issue','create','--repo','example/shop','--title',title,'--body-file','-'],body);
  if(made.status!==0)throw Error(words(made));return /(\d+)\s*$/.exec(made.stdout)[1];};
const build=(person,label,issue,extra={})=>person.ask(label,`Build issue #${issue}: https://github.com/example/shop/issues/${issue}`,{...extra,options:['--issue',issue,...extra.options??[]]});

const parts={
  // Three tickets at once, one of them sent by a superagent. Whoever finishes pulls and pushes while the others still work.
  async different(){
    const [vat,isEmpty,format]=[await fileIssue(ana,'Add VAT to a price','Add `withVat(cents, percent)` to src/price.mjs: the price in cents including VAT, rounded to a whole cent. withVat(1000, 21) is 1210. Add a test.\n'),
      await fileIssue(ana,'Tell whether a cart is empty','Add `isEmpty(cart)` to src/cart.mjs: true when no line has a quantity above 0. Add a test.\n'),
      await fileIssue(cleo,'Show a price as text','Add src/format.mjs with `format(cents, symbol)`: the symbol, the amount with two decimals. format(1210, "€") is "€12.10". Add a test in test/format.test.mjs.\n')];
    await Promise.all([build(ana,'vat',vat),build(ben,'isEmpty',isEmpty,{as:true}),build(cleo,'format',format)]);
    await Promise.all([[ana,'vat'],[ben,'isEmpty'],[cleo,'format']].map(async([person,label])=>{await person.done(label);await person.share();}));
    for(const person of team)await person.share();
    await shared('different tickets',[['price.mjs','it.withVat(1000,21)===1210'],['cart.mjs','it.isEmpty([])&&!it.isEmpty([{cents:1,quantity:1}])'],['format.mjs','it.format(1210,"€")==="€12.10"']]);
    for(const number of [vat,isEmpty,format]){const issue=issues()[number-1];if(issue.state!=='CLOSED')finding(`issue #${number} is still open after its delivery: ${issue.log.join('; ')}`);}
    await stillDelivered('different tickets');
  },
  // Teammates' commits come in while the own ticket runs. Ben's own delivered commit is not pushed yet, so his rebase rewrites it.
  async pullMeanwhile(){
    await ben.ask('count','Add count(cart) to src/cart.mjs: the sum of the quantities. Add a test.');
    await ben.done('count');
    await Promise.all([ben.ask('dearest','Add dearest(cart) to src/cart.mjs: the line with the highest cents, or undefined for an empty cart. Add a test.'),
      ana.ask('cheapest','Add cheapest(prices) to src/price.mjs: the lowest number of a list, or undefined for an empty list. Add a test.'),
      cleo.ask('parse','Add parse(text) to src/format.mjs: the cents of a text such as "€12.10", without floating point errors. Add a test in test/format.test.mjs.')]);
    await Promise.all([ben.working('dearest'),ana.working('cheapest')]);
    // A teammate without Crucible pushes a commit by hand.
    const path=await fresh();
    writeFileSync(join(path,'CONTRIBUTING.md'),'# Contributing\n\nPull before you push.\n');
    for(const args of [['add','-A'],['commit','-q','-m','Say how to contribute'],['push','-q','origin','main']])execFileSync('git',args,{cwd:path,env:seedEnv});
    rmSync(path,{recursive:true,force:true});
    note('a commit made by hand is on the shared main');
    await Promise.all([ben.share('rebase'),ana.share('merge')]);
    note('ben (by rebase) and ana (by merge) pulled while their tickets run');
    await Promise.all([[ana,'cheapest'],[ben,'dearest'],[cleo,'parse']].map(async([person,label])=>{await person.done(label);await person.share();}));
    for(const person of team)await person.share();
    await shared('a pull meanwhile',[['cart.mjs','it.count([{cents:1,quantity:2},{cents:1,quantity:3}])===5'],['cart.mjs','it.dearest([{cents:1},{cents:9}]).cents===9'],
      ['price.mjs','it.cheapest([3,1,2])===1'],['format.mjs','it.parse("€12.10")===1210']]);
    await stillDelivered('a pull meanwhile');
    await ben.capture('teammates\' commits came in',false);
  },
  // Two tickets change the same line. Ben's pull stops on the conflict while his next ticket wants to be delivered.
  async sameLines(){
    await Promise.all([ana.ask('usd',"Add the US dollar to the list in src/currencies.mjs: code 'USD', symbol '$', 2 digits, on its own line after the euro."),
      ben.ask('gbp',"Add the British pound to the list in src/currencies.mjs: code 'GBP', symbol '£', 2 digits, on its own line after the euro.")]);
    await Promise.all([ana.done('usd').then(()=>ana.share()),ben.done('gbp')]);
    await ben.ask('lineTotal','Add lineTotal(line) to src/cart.mjs: its cents times its quantity. Add a test.');
    await ben.working('lineTotal');
    const conflict=await ben.share('merge');
    if(!conflict){note('ben\'s pull had no conflict: this part shows less than planned');}
    else{
      note(`ben's pull stopped on a conflict in ${conflict.join(', ')}; his next ticket goes on meanwhile`);
      const told=await ben.until('a word about the unfinished merge, or the delivery beside it',()=>ben.state('lineTotal')==='delivered'||ben.last?.needsYou.some(goal=>goal.id===ben.goal('lineTotal')?.id),15*60_000);
      const goal=ben.goal('lineTotal');
      observe(`with ben's merge unfinished, his ticket lineTotal is ${ben.state('lineTotal')}: ${goal?.step??''} ${(goal?.needs?.[0]??goal?.need)?.summary??''}`);
      if(told)await ben.capture('his pull stopped on a conflict',true);
      const text=readFileSync(join(ben.repo,'src','currencies.mjs'),'utf8');
      if(!/^<<<<<<< /m.test(text)&&conflict.includes('src/currencies.mjs'))finding('ben\'s unfinished merge in src/currencies.mjs was changed under his hands');
      writeFileSync(join(ben.repo,'src','currencies.mjs'),text.replace(/^(?:<{7}|={7}|>{7}|\|{7}).*\n/gm,''));
      // Both tests say "directly after the euro", so only one can stay. Ben keeps his own, as he keeps his line first.
      for(const path of conflict.filter(path=>path!=='src/currencies.mjs'))await ben.git('checkout','--ours','--',path);
      await ben.git('add','-A');
      const commit=await ben.git('commit','--no-edit');
      if(commit.status!==0)finding(`ben's merge commit failed: ${words(commit)}`);
      note('ben kept both lines and finished the merge');
    }
    await ben.done('lineTotal');
    for(const person of [ben,ana,cleo,ben])await person.share('merge');
    await shared('the same lines',[['currencies.mjs','["EUR","USD","GBP"].every(code=>it.currencies.filter(item=>item.code===code).length===1)'],['cart.mjs','it.lineTotal({cents:5,quantity:3})===15']]);
    await stillDelivered('the same lines');
  },
  // Two people start the same issue. Nothing in the documentation says Crucible notices; the run writes down what each of them is told.
  async sameTicket(){
    const issue=await fileIssue(ben,'Free shipping','Add `shipping(cents)` to src/price.mjs: 0 from 5000 cents on, otherwise 495. Add a test.\n');
    await build(ana,'shipping',issue);
    await ana.working('shipping');
    // Cleo is told before anything starts, in her terminal and her portal, and starts it anyway (#1113).
    cleo.hold=goal=>goal.id===cleo.goals.get('shippingAgain');
    const asks=`#${issue} is assigned to ana, who may already be working on it`;
    let second=await build(cleo,'shippingAgain',issue);
    // The planner may ask about the scope first; the plan starts with her answer.
    if(second.id&&!words(second).includes(asks))second=await cleo.cli(['intake',cleo.project,cleo.file('Do what the request says and start.'),second.id]);
    if(!words(second).includes(asks))finding(`cleo starts issue #${issue} while ana's Crucible works on it, and is not told: ${words(second).slice(0,400)||'nothing'}`);
    if(await cleo.until('the question about the shared issue in the portal',()=>JSON.stringify(cleo.last?.needsYou??[]).includes(asks),60_000))
      observe(`cleo is told in her terminal and her portal: ${words(second).slice(0,400)}`);
    const holders=issues()[issue-1].assignees?.join()??'';
    if(holders!=='ana')finding(`issue #${issue} should be ana's while cleo is asked, but is assigned to "${holders}"`);
    await cleo.capture('a teammate has the ticket',true);
    const anyway=/crucible delegate (\S+) (\d+)/.exec(second.stderr);
    if(anyway){
      const started=await cleo.cli(['delegate',anyway[1],anyway[2]]);
      if(started.status!==0)finding(`cleo starts issue #${issue} anyway and is refused: ${words(started)}`);
      if(issues()[issue-1].assignees.join()!=='ana,cleo')finding(`issue #${issue} is not cleo's too after she started it anyway: ${issues()[issue-1].assignees.join()}`);
    }else finding(`the refusal does not name the command that starts issue #${issue} anyway: ${words(second)}`);
    cleo.hold=undefined;
    await ana.done('shipping');await ana.share();
    await cleo.done('shippingAgain');
    const found=issues()[issue-1];
    observe(`after both: ana's ticket ${ana.state('shipping')}, cleo's ${cleo.state('shippingAgain')}; issue log: ${found.log.join('; ')}`);
    const conflict=await cleo.share();
    observe(`cleo's pull of ana's version of the same ticket: ${conflict?'conflict in '+conflict.join(', '):'no conflict'}`);
    if(conflict){for(const path of conflict)await cleo.git('checkout','--theirs','--',path);await cleo.git('add','-A');await cleo.git('commit','--no-edit');await cleo.share();}
    const closed=await build(ben,'shippingClosed',issue);
    observe(`ben starts the issue after it was closed. Crucible says: ${words(closed).slice(0,400)||'nothing'}`);
    if(closed.id){await ben.git('pull','--no-rebase','--no-edit','-q','origin','main');await ben.done('shippingClosed');observe(`ben's request for the closed issue ended ${ben.state('shippingClosed')}: ${ben.goal('shippingClosed')?.step??''}`);await ben.share('merge');}
    for(const person of team)await person.share('merge');
    await shared('the same ticket',[['price.mjs','it.shipping(5000)===0&&it.shipping(4999)===495']]);
  },
  // Cleo changes the project's checks and adds a rule while the others work; the others get it by pulling.
  async settings(){
    await Promise.all([ana.ask('round','Add roundTo(cents, step) to src/price.mjs: the nearest multiple of step. roundTo(1212, 5) is 1210. Add a test.'),
      ben.ask('merge','Add merge(cart) to src/cart.mjs: one line per cents value with the quantities summed, in the order of first appearance. Add a test.')]);
    await ana.working('round');
    mkdirSync(join(cleo.repo,'docs','invariants'),{recursive:true});mkdirSync(join(cleo.repo,'scripts'),{recursive:true});
    writeFileSync(join(cleo.repo,'docs','invariants','shop.md'),'## SHOP-001\n\nEvery exported function in src has a comment above it that says what it returns.\nscope: src/**\n');
    writeFileSync(join(cleo.repo,'scripts','comments.mjs'),"import {readFileSync, readdirSync} from 'node:fs';\n\nlet missing = 0;\nfor (const file of readdirSync('src')) {\n  const lines = readFileSync('src/' + file, 'utf8').split('\\n');\n  lines.forEach((line, at) => {\n    if (/^export (?:async )?function/.test(line) && !/\\*\\/\\s*$|^\\/\\//.test(lines[at - 1] ?? '')) {\n      console.error(`src/${file}:${at + 1} has no comment above it`);\n      missing++;\n    }\n  });\n}\nprocess.exit(missing ? 1 : 0);\n");
    const settings=JSON.parse(readFileSync(cleo.project,'utf8'));settings.checks.push({name:'comments',executable:'node',args:['scripts/comments.mjs']});writeFileSync(cleo.project,JSON.stringify(settings,null,2)+'\n');
    const before=await run(process.execPath,['scripts/comments.mjs'],{cwd:cleo.repo,env:cleo.env});
    if(before.status!==0){note(`comments missing today: ${before.stderr.trim()}`);
      for(const line of before.stderr.trim().split('\n').reverse()){const [,path,at]=/^(\S+):(\d+) /.exec(line)??[];if(!path)continue;const lines=readFileSync(join(cleo.repo,path),'utf8').split('\n');lines.splice(at-1,0,'/** Returns what its name says. */');writeFileSync(join(cleo.repo,path),lines.join('\n'));}}
    await cleo.git('add','-A');await cleo.git('commit','-q','-m','Check that every function has a comment');
    const conflict=await cleo.share('merge');if(conflict)finding(`cleo's settings change conflicts in ${conflict.join(', ')}`);
    note('cleo put a new check and a new rule on the shared main');
    await ana.share('merge');
    note('ana pulled the new settings while her ticket runs');
    const status=await ana.cli(['setup','status','shop']);
    observe(`ana's setup status after the pull: ${status.stdout.split('\n').filter(line=>/grant|stale|check|policy|start/i.test(line)).slice(0,6).join(' | ').slice(0,700)}`);
    await Promise.all([ana.done('round').then(()=>ana.share('merge')),ben.done('merge')]);
    const late=await ben.share('merge');
    if(late)finding(`ben's pull of the new settings conflicts in ${late.join(', ')}`);
    // The start grant was given for the old settings.
    const sent=await ben.ask('average','Add average(cart) to src/cart.mjs: the mean price of one item in cents, rounded, and 0 for an empty cart. Add a test.',{as:true});
    observe(`ben's superagent starts a request after the settings changed: exit ${sent.status}: ${words(sent).slice(0,500)}`);
    if(sent.status!==0){
      const granted=await ben.cli(['superagent','permissions',ben.helper.name,'--grant','start','--project','shop']);
      if(granted.status!==0)finding(`ben cannot give the start grant again: ${words(granted)}`);
      await ben.ask('average','Add average(cart) to src/cart.mjs: the mean price of one item in cents, rounded, and 0 for an empty cart. Add a test.',{as:true});
    }
    await ben.done('average');
    const ran=JSON.stringify(ben.goal('average')??{});
    if(!/comments/.test(ran))observe('the new check "comments" is not named on ben\'s ticket average');
    for(const person of [ben,ana,cleo,ben])await person.share('merge');
    await shared('new settings',[['price.mjs','it.roundTo(1212,5)===1210'],['cart.mjs','it.merge([{cents:1,quantity:1},{cents:1,quantity:2}]).length===1'],['cart.mjs','it.average([{cents:100,quantity:1},{cents:200,quantity:1}])===150']]);
    const path=await fresh(),comments=await run(process.execPath,['scripts/comments.mjs'],{cwd:path,env:seedEnv});rmSync(path,{recursive:true,force:true});
    if(comments.status!==0)finding(`the new check fails on the shared main: ${comments.stderr.trim()}`);
    await stillDelivered('new settings');
    await ana.capture('the project\'s checks changed',false);
  },
  // Ben and Cleo deliver to feature branches and push those; Ana merges them into main. The others pull and delete their branches.
  async branches(){
    for(const person of [ben,cleo])await person.git('pull','--no-rebase','--no-edit','-q','origin','main');
    await Promise.all([ben.ask('search','Add src/search.mjs with find(items, text): the items whose name contains the text, ignoring case. Put a comment above the function and add a test in test/search.test.mjs.',{options:['--delivery-branch','feature/search']}),
      cleo.ask('stock','Add src/stock.mjs with available(stock, code): the number in stock for a code, 0 when unknown. Put a comment above the function and add a test in test/stock.test.mjs.',{options:['--delivery-branch','feature/stock']})]);
    await Promise.all([ben.done('search'),cleo.done('stock')]);
    await ben.ask('searchSorted','Make find in src/search.mjs return the items sorted by name. Extend its test.',{options:['--delivery-branch','feature/search']});
    await ben.done('searchSorted');
    for(const [person,branch] of [[ben,'feature/search'],[cleo,'feature/stock']]){const push=await person.git('push','-q','origin',branch);if(push.status!==0)finding(`${person.name} cannot push ${branch}: ${words(push)}`);}
    await ana.git('pull','--no-rebase','--no-edit','-q','origin','main');await ana.git('fetch','-q','origin');
    const plain=await ana.git('merge','--no-ff','--no-edit','origin/feature/search');if(plain.status!==0)finding(`merging feature/search failed: ${words(plain)}`);
    // As GitHub's "Squash and merge" does it.
    const squash=await ana.git('merge','--squash','origin/feature/stock');const commit=await ana.git('commit','-q','-m','Stock (squashed)');if(squash.status||commit.status)finding(`squashing feature/stock failed: ${words(squash)} ${words(commit)}`);
    await ana.share('merge');
    for(const [person,branch] of [[ben,'feature/search'],[cleo,'feature/stock']]){await person.share('merge');await person.git('branch','-D',branch);await person.git('push','-q','origin','--delete',branch);}
    note('ana merged both branches (one squashed); ben and cleo pulled and deleted them');
    await shared('feature branches',[['search.mjs','it.find([{name:"Tea"},{name:"green tea"}],"TEA").length===2'],['search.mjs','it.find([{name:"b tea"},{name:"a tea"}],"tea")[0].name==="a tea"'],['stock.mjs','it.available({A:2},"A")===2&&it.available({},"B")===0']]);
    await stillDelivered('feature branches');
  },
};
let failure;
try{
  for(const name of input.only?.split(',')??Object.keys(parts)){
    if(broken)throw broken;
    note(`--- ${name}`);
    await Promise.race([parts[name](),(async()=>{while(!broken&&!over)await delay(1000);if(broken)throw broken;})()]);
  }
  for(const person of team)await person.capture('the evening of the team day',person===cleo);
}catch(error){failure=redact(error.stack??error);finding(`the run stopped: ${failure}`);}
over=true;await Promise.all(watching);
const unknown=JSON.parse(existsSync(github)?readFileSync(github,'utf8'):'{"unknown":[]}').unknown;
for(const call of unknown)finding(`Crucible called gh in a way the stand-in does not know: ${call}`);
const report={started:new Date(started).toISOString(),ended:new Date().toISOString(),tokens,findings,observations,
  people:Object.fromEntries(team.map(person=>[person.name,Object.fromEntries([...person.goals].map(([label,id])=>[label,{id,state:person.state(label)??'gone',tokens:person.spent.get(id)??0}]))])),timeline};
writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2));
note(`finished: ${findings.length} findings, ${observations.length} observations, ${tokens} tokens`);
for(const person of team)person.reader?.kill();
for(let round=0;round<3;round++){for(const pid of owned())try{process.kill(pid,'SIGKILL');}catch{}await delay(500);}
process.exit(findings.length?1:0);
