#!/usr/bin/env node
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,readlinkSync,realpathSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

/*
 * The day in the life on real Crucible (#907): a Crucible checkout and a fresh state, the real dashboard (which supervises the
 * real worker), real Orchestrator and worker models, and a fixture project driven through the real CLI by the owner and a
 * superagent identity for several "days". The stuck-state oracle (test/temporal/stuck-state-oracle.mjs) reads the real state
 * every poll; a problem that persists for --stuck-minutes is a finding. A way out that a hold offers and the CLI refuses is a
 * finding too. The run ends with a JSON report and exit code 1 when anything was found.
 *
 * The scripted day-in-the-life test proves the joins with scripted models in minutes; this run finds what real model output,
 * real process restarts and real timing do to the same flows. Use claude-haiku-5-5 at low effort (AGENTS.md) unless the owner
 * asks for the production models: a --config that binds any other model or effort is refused unless --production-models is given.
 *
 *   node scripts/day-in-the-life/live.mjs --checkout <crucible checkout> --root <empty scratch directory>
 *     --address 127.0.0.1:7260 --namespace day [--night-minutes 5] [--stuck-minutes 10] [--config config.json]
 *
 * Token use: every role runs claude-haiku-5-5 at low effort (one default binding, inherited by triage and ruling review), the tickets
 * are one-file changes, and the run stops once the goals' recorded usage passes --max-tokens (default 4,000,000). The report
 * lists the tokens per goal and in total.
 *
 * The token comes from CRUCIBLE_TRIAL_OAUTH_TOKEN, CRUCIBLE_TRIAL_OAUTH_TOKEN_FILE or CLAUDE_CODE_OAUTH_TOKEN (claude setup-token).
 * On Linux, run it as an unprivileged user: Claude workers refuse --dangerously-skip-permissions as root.
 *
 * A power-off stops every process the run owns: the dashboard and worker trees, and any process whose command line (or, on
 * Linux, working directory or environment) names this run's --root. Nothing else is stopped.
 *
 * Codebase Memory is on for the fixture project (--no-codebase-memory turns it off), with codebaseMemoryLimits.minTrackedFiles 1 so the
 * 4-file fixture is indexed despite the small-repo threshold (a --config that sets the threshold keeps its own). The report's `graph`
 * section lists graph, native and shell reads by role and each run's graph and refresh receipts; a role without a ready graph, a refresh that did not finish after a Developer's commit and a run in which
 * no worker queries a ready graph are findings. The `callers` ticket asks for a graph lookup, so a graph that is never used there shows plainly.
 */

const {values:input}=parseArgs({options:{checkout:{type:'string'},root:{type:'string'},address:{type:'string'},namespace:{type:'string'},
  config:{type:'string'},'night-minutes':{type:'string',default:'5'},'stuck-minutes':{type:'string',default:'10'},
  'goal-minutes':{type:'string',default:'40'},'max-tokens':{type:'string',default:'4000000'},port:{type:'string',default:'8240'},
  'production-models':{type:'boolean',default:false},'no-codebase-memory':{type:'boolean',default:false},
  'codebase-memory-version':{type:'string'}}});
if(!input.checkout||!input.root||!input.address||!input.namespace)
  throw Error('Usage: node scripts/day-in-the-life/live.mjs --checkout <path> --root <empty directory> --address <temporal> --namespace <namespace>');
const checkout=realpathSync(input.checkout),root=resolve(input.root);
if(existsSync(join(root,'state')))throw Error('Use a fresh --root: a previous run is there.');
const state=join(root,'state'),repo=join(root,'repo'),launcher=join(checkout,'scripts','crucible.mjs');
const nightMs=Number(input['night-minutes'])*60_000,stuckMs=Number(input['stuck-minutes'])*60_000,goalMs=Number(input['goal-minutes'])*60_000;
mkdirSync(join(state,'appdata','roaming'),{recursive:true});
mkdirSync(repo,{recursive:true});

// The token reaches the Claude workers as CLAUDE_CODE_OAUTH_TOKEN; a parent Claude Code session's routing must not.
const token=process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN||(process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN_FILE&&
  readFileSync(process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN_FILE,'utf8').trim())||process.env.CLAUDE_CODE_OAUTH_TOKEN;
if(!token&&!process.env.ANTHROPIC_API_KEY)throw Error('Set CRUCIBLE_TRIAL_OAUTH_TOKEN (or _FILE) or CLAUDE_CODE_OAUTH_TOKEN for the Claude workers.');
const secrets=[token,process.env.ANTHROPIC_API_KEY].filter(value=>value&&value.length>=8);
// Each superagent identity's token and its one chat run, as a chat session gives it one.
const identities=new Map();
const redact=text=>{let out=String(text);for(const secret of [...secrets,...[...identities.values()].map(item=>item.token)])out=out.split(secret).join('***');
  return out.replace(/sk-ant-[A-Za-z0-9_-]{8,}/g,'sk-ant-***').replace(/((?:CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|CRUCIBLE_SUPERAGENT_TOKEN)=)\S+/g,'$1***');};
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
  !/^(?:CLAUDECODE|ANTHROPIC_BASE_URL|AI_AGENT|CRUCIBLE_TRIAL_OAUTH_TOKEN(?:_FILE)?|GIT_.*|CRUCIBLE_.*|HERDR_FACTORY_.*|HERDR_TEMPORAL_.*|(?:LOCAL)?APPDATA|CLAUDE_(?!CONFIG_DIR$|CODE_OAUTH_TOKEN$).+)$/i.test(name)));
// With a subscription token, no API key may bill the workers instead.
if(token)delete env.ANTHROPIC_API_KEY;
Object.assign(env,{...(token?{CLAUDE_CODE_OAUTH_TOKEN:token}:{}),CLAUDE_CONFIG_DIR:join(state,'claude'),
  LOCALAPPDATA:join(state,'appdata'),APPDATA:join(state,'appdata','roaming'),CRUCIBLE_CONFIG:join(state,'config.json'),
  CRUCIBLE_STATE:state,CRUCIBLE_DEFAULT_STATE:state,HERDR_TEMPORAL_ADDRESS:input.address,HERDR_TEMPORAL_NAMESPACE:input.namespace,
  GIT_CONFIG_GLOBAL:join(state,'gitconfig'),GIT_CONFIG_NOSYSTEM:'1',
  // Each run has its own temporary files and Linux job records: runs on one machine cannot see each other's checks.
  TMPDIR:join(root,'tmp'),TEMP:join(root,'tmp'),TMP:join(root,'tmp'),CRUCIBLE_LINUX_JOB_DIRECTORY:join(root,'jobs')});
mkdirSync(join(root,'tmp'),{recursive:true});
// Codebase Memory's CLI coordinates through a Unix socket under its runtime root, and a socket path is capped near 108 bytes: under a deep
// run root the graph fails with "secure CLI coordination could not be created (endpoint)". Give Linux runs a short runtime root.
if(process.platform==='linux'&&!env.CBM_RUNTIME_DIR){
  env.CBM_RUNTIME_DIR=join('/tmp','cbm-'+createHash('sha256').update(root).digest('hex').slice(0,12));
  mkdirSync(env.CBM_RUNTIME_DIR,{recursive:true,mode:0o700});
}
const config=input.config?readFileSync(input.config,'utf8'):JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}});
// Every binding in the config (the default and any per-role one) must be Haiku at low effort unless the owner asked otherwise.
const bindings=[];
const collect=value=>{if(!value||typeof value!=='object')return;if('model' in value||'reasoning' in value||'cli' in value)bindings.push(value);
  for(const child of Object.values(value))collect(child);};
collect(JSON.parse(config));
const offModel=bindings.filter(item=>(item.cli??'claude')!=='claude'||item.model!=='claude-haiku-5-5'||item.reasoning!=='low');
if(!bindings.length||offModel.length&&!input['production-models'])
  throw Error(`The config binds ${offModel.length?JSON.stringify(offModel):'no model'}: live runs use claude-haiku-5-5 at low effort (AGENTS.md). Pass --production-models only when the owner asked for them.`);
// The fixture repository has 4 tracked files, under Codebase Memory's small-repo threshold (#927, default 100), so every worker would
// skip the graph and the graph report would only find that. Index it anyway, so the graph path (and the `callers` lookup) stays covered,
// unless the given config sets its own threshold.
const written=JSON.parse(config);
if(!input['no-codebase-memory']&&written.codebaseMemoryLimits?.minTrackedFiles===undefined)
  written.codebaseMemoryLimits={...written.codebaseMemoryLimits,minTrackedFiles:1};
writeFileSync(join(state,'config.json'),JSON.stringify(written));
writeFileSync(join(state,'gitconfig'),'[user]\n\tname = Day Owner\n\temail = owner@example.invalid\n[init]\n\tdefaultBranch = main\n');
// The oracle and the dashboard reader run in this process against the same state.
Object.assign(process.env,{LOCALAPPDATA:env.LOCALAPPDATA,CRUCIBLE_CONFIG:env.CRUCIBLE_CONFIG,HERDR_TEMPORAL_ADDRESS:input.address,
  HERDR_TEMPORAL_NAMESPACE:input.namespace});

// Everything this process reads comes from the checkout under test, so its schema and dashboard model match the CLI's.
const from=path=>pathToFileURL(join(checkout,...path.split('/'))).href;
const {stuckStates}=await import(from('test/temporal/stuck-state-oracle.mjs'));
const {DashboardData}=await import(from('src/dashboard-data.ts'));
const {FactoryStore}=await import(from('src/store.ts'));
const {WatchQueue}=await import(from('src/watch-queue.ts'));
// Install Codebase Memory at the pinned release before setup, so the workers get a ready graph.
if(!input['no-codebase-memory']){
  const {installCodebaseMemory,installedCodebaseMemory}=await import(from('src/codebase-memory.ts'));
  const {readUpstreamPins}=await import(from('src/upstream-pins.ts'));
  if(!await installedCodebaseMemory(env.LOCALAPPDATA)){
    // The release upstream.json pins, unless one is named.
    const version=input['codebase-memory-version']??readUpstreamPins().codebaseMemory.version;
    let installed;
    try{installed=await installCodebaseMemory(env.LOCALAPPDATA,version.replace(/^v/,''));}
    catch(error){throw Error(`Codebase Memory ${version} could not be installed (${String(error).split('\n')[0].slice(0,300)}); pass --codebase-memory-version or --no-codebase-memory.`);}
    console.log(`${new Date().toISOString()} Codebase Memory ${installed.version} installed`);
  }
}

const started=Date.now(),timeline=[],findings=[];
const note=line=>{const entry=`${new Date().toISOString()} ${redact(line)}`;timeline.push(entry);console.log(entry);};
const finding=raw=>{const line=redact(raw);if(findings.some(item=>item.endsWith(line)))return;const entry=`${new Date().toISOString()} ${line}`;findings.push(entry);console.log('FINDING '+entry);};
const git=(...args)=>execFileSync('git',args,{cwd:repo,env,encoding:'utf8'}).trim();

/** The real CLI, as the owner or (with `as`) as the superagent. */
// The superagent's one run, as a chat session gives it one.

const cli=(args,as)=>new Promise(done=>{
  const child=spawn(process.execPath,[launcher,...args,'--state',state,...(as?['--as',as]:[])],
    {cwd:root,env:{...env,...(as?{CRUCIBLE_SUPERAGENT_TOKEN:identities.get(as).token,CRUCIBLE_SUPERAGENT_RUN:identities.get(as).run}:{})},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  child.on('close',status=>done({status,stdout,stderr}));
});
const must=async(args,as)=>{
  const result=await cli(args,as);
  if(result.status!==0)throw Error(`crucible ${args.join(' ')}${as?' --as '+as:''} failed: ${result.stderr||result.stdout}`);
  return result;
};
const file=(name,text)=>{const path=join(root,'messages',randomUUID()+'-'+name);mkdirSync(join(root,'messages'),{recursive:true});writeFileSync(path,text);return path;};

/**
 * The owner's way out of a need. The dashboard is read-only (#976), so the owner acts in the superagent chat: each way is the CLI
 * command the chat runs as the owner, and an answer to a hold goes through the hold's superagent event.
 */
const ownerWay=async(goal,need,way,events)=>{
  const outcome=way.outcome??need.outcome;
  const answer=value=>{
    const event=events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
    if(!event)return {status:1,stdout:'',stderr:'the hold raised no superagent event to answer it through'};
    return cli(['superagent','answer',event.event.id,file('answer.json',JSON.stringify({answer:value,reason:'The owner took the offered way.'})),'--json']);
  };
  switch(way.action){
    case 'amend':return answer(way.answer);
    case 'approve':case 'decline':return answer(way.action);
    case 'answer':case 'reply':return cli(['intake',project,file('reply.txt',goal.replies?.[0]??reply(goal.id)),goal.id,'--json']);
    case 'recheck':return cli(['recheck','--intake',goal.id,...outcome?[outcome]:[]]);
    case 'continue-dependants':return cli(['continue-dependants',goal.id]);
    case 'start':return cli(['delegate',goal.id,String(goal.revision)]);
    case 'dispatch-as-is':return cli(['delegate',goal.id,String(goal.revision),'--dispatch-as-is']);
    case 'pause':case 'resume':{
      const status=await cli(['status','--intake',goal.id,'--json']);
      const revision=status.status===0?JSON.parse(status.stdout).controlRevision:undefined;
      if(revision===undefined)return {status:1,stdout:'',stderr:'status --intake gave no control revision: '+status.stderr};
      return cli([way.action,'--intake',goal.id,String(revision),randomUUID(),...outcome?[outcome]:[]]);
    }
  }
  return {status:1,stdout:'',stderr:`no command for ${way.action}`};
};

// The fixture project: a small Node package with a real test check, its crucible.json committed on main.
writeFileSync(join(repo,'package.json'),JSON.stringify({name:'day-fixture',type:'module',private:true,scripts:{test:'node --test'}},null,2)+'\n');
mkdirSync(join(repo,'src'));mkdirSync(join(repo,'test'));
writeFileSync(join(repo,'src','math.mjs'),'export function add(a, b) {\n  return a + b;\n}\n');
writeFileSync(join(repo,'test','math.test.mjs'),"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {add} from '../src/math.mjs';\n\ntest('add', () => assert.equal(add(2, 3), 5));\n");
const project=join(repo,'crucible.json');
// Real Codebase Memory (#71): the graph is indexed at each worker's startup, refreshed after a Developer's commit, and the report says who queried it.
writeFileSync(project,JSON.stringify({id:'day',repo:'.',target:'main',codebaseMemory:!input['no-codebase-memory'],
  checks:[{name:'test',executable:process.execPath,args:['--test']}]},null,2)+'\n');
execFileSync('git',['init','-q','-b','main'],{cwd:repo,env});
git('add','-A');git('commit','-q','-m','Fixture project');

// The real dashboard, which supervises the worker as it does after boot. Killing it and the worker is a power-off.
let dashboard;
// A dashboard left from an earlier run holds the port, and this run's dashboard then stops on EADDRINUSE: refuse to start.
const portFree=()=>new Promise(done=>{const server=createServer().once('error',()=>done(false))
  .listen(Number(input.port),'127.0.0.1',()=>server.close(()=>done(true)));});
if(!await portFree())throw Error(`Port ${input.port} is in use, probably by a dashboard an earlier run left: stop it or pass --port.`);
// `crucible dashboard --no-open` starts the dashboard detached and exits once it owns its listener. The run waits for that:
// an owner intake meanwhile would start a second dashboard for the same state (announceDashboard), and the two race for
// the port (EADDRINUSE, "could not verify ownership of its listener").
const startDashboard=()=>new Promise(done=>{
  dashboard=spawn(process.execPath,[launcher,'dashboard','--no-open','--state',state],{cwd:root,env:{...env,PORT:input.port},stdio:['ignore','pipe','pipe']});
  let stderr='';
  dashboard.stdout.on('data',()=>{});dashboard.stderr.on('data',chunk=>{stderr+=chunk;});
  dashboard.on('close',status=>{
    if(status===0)note('dashboard started');
    else finding(`crucible dashboard --no-open exited ${status}: ${stderr.trim().slice(0,400)}`);
    done();
  });
});
// The processes this run owns: they name its root on the command line, or (Linux) run in it or carry its state in their
// environment. The runner itself and its ancestors are never among them.
const ancestors=()=>{
  const chain=new Set([process.pid]);
  if(process.platform==='linux')for(let pid=process.ppid;pid>1&&!chain.has(pid);){
    chain.add(pid);
    try{pid=Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`,'utf8'))?.[1]??0);}catch{break;}
  }
  else chain.add(process.ppid);
  return chain;
};
// When a Linux process started, in epoch milliseconds (from /proc/<pid>/stat and the boot time).
const bootSeconds=process.platform==='linux'?Number(/^btime\s+(\d+)/m.exec(readFileSync('/proc/stat','utf8'))?.[1]):0;
const startedAt=pid=>{
  const fields=readFileSync(`/proc/${pid}/stat`,'utf8').replace(/^.*\) /s,'').split(' ');
  return (bootSeconds+Number(fields[19])/100)*1000;
};
const owned=()=>{
  const mine=ancestors(),pids=new Set();
  if(process.platform==='win32'){
    const query=`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${root.replaceAll("'","''")}') } | ForEach-Object { $_.ProcessId }`;
    try{for(const line of execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{encoding:'utf8'}).split(/\s+/))
      if(/^\d+$/.test(line))pids.add(Number(line));}catch(error){note('cannot list processes: '+error.message);}
  }else for(const entry of readdirSync('/proc')){
    if(!/^\d+$/.test(entry))continue;
    const pid=Number(entry);
    try{
      const read=name=>readFileSync(`/proc/${pid}/${name}`,'utf8');
      // Only this user's processes: a wrapper another user started (runuser, sudo) is not the run's, and cannot be stopped.
      if(Number(/^Uid:\s*(\d+)/m.exec(read('status'))?.[1])!==process.getuid())continue;
      let cwd='';try{cwd=readlinkSync(`/proc/${pid}/cwd`);}catch{}
      const command=read('cmdline').split('\0');
      // A Herdr Core server or holder this user started after the run began runs the run's panes: a power-off ends it too.
      const herdrCore=command.some(arg=>/(?:^|\/)herdr-core$/.test(arg))&&startedAt(pid)>=started-1000;
      if(herdrCore||command.some(arg=>arg.includes(root))||cwd===root||cwd.startsWith(root+'/')||
        read('environ').split('\0').includes('CRUCIBLE_STATE='+state))pids.add(pid);
    }catch{}
  }
  for(const pid of mine)pids.delete(pid);
  return pids;
};
const stop=pid=>{
  try{
    if(process.platform==='win32')execFileSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{stdio:'ignore'});
    else process.kill(pid,'SIGKILL');
    return true;
  }catch{return false;}
};
const powerOff=async()=>{
  let stopped=0;
  // Twice: a process that a dying parent started in between is caught the second time.
  for(let round=0;round<2;round++){
    if(dashboard?.pid&&dashboard.exitCode===null&&stop(dashboard.pid))stopped++;
    for(const pid of owned())if(stop(pid))stopped++;
    await delay(1000);
  }
  // A process that was already exiting gets a few seconds before it counts as a survivor.
  let left=[...owned()];
  for(let wait=0;left.length&&wait<5;wait++){await delay(1000);left=[...owned()];}
  if(left.length)finding(`power-off left owned processes running: ${left.join(', ')}`);
  note(`power off (${stopped} processes stopped)`);
};

// The owner registers the project, as `crucible init` or a first intake would.
await must(['config',project,'--json']);
const registered=new FactoryStore(join(state,'factory.sqlite'));
try{registered.registerProject((await import(from('src/project.ts'))).loadProject(project));}finally{registered.close();}

const install=async name=>{
  const installed=JSON.parse((await must(['superagent','install',name,'--tool','claude','--project','day','--json'])).stdout);
  identities.set(name,{token:readFileSync(installed.tokenFile??installed.token?.file,'utf8').trim(),run:randomUUID()});
};
// The superagent: an identity scoped to the project, with start, recheck and owner authority for it.
await install('scout');
await must(['superagent','permissions','scout','--grant','start,recheck,answer,amend','--project','day']);
await must(['superagent','permissions','scout','--grant','owner','--project','day']);
note('superagent scout installed with start, recheck, answer, amend and owner for project day');
// A second identity with the start grant only: its requests go through the grant, while scout's run under its delegated
// owner authority, which a stale start grant does not gate.
await install('starter');
await must(['superagent','permissions','starter','--grant','start','--project','day']);
note('superagent starter installed with start only');
await startDashboard();

// One poll: the oracle on the real state, persistent problems become findings, open holds get their way out.
const seen=new Map(),handled=new Set();
// The person's answer to any question the Orchestrator asks: it names the acceptance and leaves the rest to the recommendation.
// It names the request's own result (a docs change needs no test) and leaves the rest to the recommendation.
const requests=new Map();
const reply=goal=>{
  // A continuation answers for the request it continues.
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let id=goal;
  try{const intakes=store.intakes();for(let hops=0;id&&!requests.has(id)&&hops<20;hops++)id=intakes.find(item=>item.id===id)?.continuationOf;}
  finally{store.close();}
  const text=requests.get(id);
  const result=!text?'the requested change is in place':/README|JSDoc|comment|crucible\.json/i.test(text)?
    `this is done: ${text.replace(/\.$/,'')}, and node --test still passes`:
    `this is done: ${text.replace(/\.$/,'')}, with a node:test test for it, and node --test passes`;
  return `Accept it when ${result}. Otherwise go with your recommendation and keep the change minimal.`;
};
// The owner leaves a need to the superagent first: it acts only on needs open for this long, and not twice on one goal within it.
const ownerDelayMs=90_000,needSince=new Map(),ownerActed=new Map();
// The most each goal has recorded so far: a goal that leaves the dashboard keeps its tokens in the total.
const usage={};
let unreported=false;
const budget=()=>{
  const total=Object.values(usage).reduce((sum,item)=>sum+item.tokens,0);
  if(total>Number(input['max-tokens']))throw Error(`Token budget reached: ${total} tokens recorded, limit ${input['max-tokens']}.`);
};
const released=new Set();
// How often the superagent answered each goal's planning questions. The planner rewords a question it keeps asking, so the
// count is per goal: a tiny ticket needs at most a route answer and one question, and a third question is a loop the
// answers cannot settle. The run records it and leaves the question to the owner (who answers it once).
const answered=new Map();
const data=new DashboardData(state,'http://localhost:8233');
const poll=async({oracle=true}={})=>{
  const view=await data.refresh();
  for(const goal of [...view.history,...view.running,...view.needsYou,...view.drafts])if(goal.spend){
    const tokens=Math.max(usage[goal.id]?.tokens??0,goal.spend.tokens??0);
    usage[goal.id]={tokens,unknown:goal.spend.unknown};
    // Usage nobody reported cannot count against the budget, so the run says so once.
    if(goal.spend.unreported&&!unreported){unreported=true;finding(`${goal.id} has usage that was not reported; the token budget cannot see it`);}
  }
  budget();
  if(!oracle)return {view,events:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let queue,events;
  // The dashboard process writes the watcher queue; a busy database is read again at the next poll.
  try{queue=new WatchQueue(state);}catch(error){store.close();if(/locked|busy/i.test(String(error)))return {view,events:[]};throw error;}
  try{
    events=queue.superagents.snapshot(Date.now(),[],false,true).events;
    const now=Date.now(),current=new Set(stuckStates({view,store,events}));
    for(const problem of current){if(!seen.has(problem))seen.set(problem,now);else if(now-seen.get(problem)>=stuckMs)finding(`stuck for ${input['stuck-minutes']} min: ${problem}`);}
    for(const problem of seen.keys())if(!current.has(problem))seen.delete(problem);
  }finally{queue.close();store.close();}
  return {view,events};
};

/** The superagent answers what it can through its own commands; everything else gets the owner's dashboard way out. */
const unblock=async({view,events})=>{
  for(const item of events){
    const {event}=item;
    if(event.kind!=='needs-owner'||item.status==='handled'||handled.has(event.id)||item.deferred)continue;
    handled.add(event.id);
    const claim=await cli(['superagent','claim',event.id],'scout');
    if(claim.status!==0){note(`superagent cannot claim ${event.id}: ${claim.stderr.trim()}`);released.add(event.id);continue;}
    const brief=JSON.parse((await must(['superagent','brief',event.id,'--json'],'scout')).stdout);
    const take=async(args,label)=>{
      const result=await cli(args,'scout');
      if(result.status!==0)finding(`the superagent's offered ${label} on ${event.goal} was refused: ${(result.stderr||result.stdout).trim().slice(0,600)}`);
      else note(`superagent ${label} on ${event.goal}`);
    };
    if(brief.ways?.some(way=>way.answer==='recheck')){
      const file=join(root,randomUUID()+'.json');
      writeFileSync(file,JSON.stringify({answer:'recheck',reason:'Day-in-the-life run: re-check as offered.'}));
      await take(['superagent','answer',event.id,file],'Re-check');
    }
    // A way out alone (Run again, Continue) is the owner's: only an offered answer or a planning reply is taken here.
    else if(brief.commands?.some(command=>command.startsWith('crucible superagent answer '))&&(brief.proposal||brief.holdType==='planning')){
      const offered=brief.proposal?.suggestions?.[0];
      const question=String(brief.goal?.question??'');
      const asked=event.goal,times=answered.get(asked)??0;
      if(times>=2){
        finding(`${event.goal} asked again after ${times} answers (#57, #61): ${question.slice(0,300)}`);
        await cli(['superagent','release',event.id],'scout');
        released.add(event.id);
        continue;
      }
      answered.set(asked,times+1);
      const decision=offered?{answer:offered.id??offered.answer,reason:'The first offered answer.'}:
        {decision:/\bproceed\b/i.test(question)?'proceed':/"start"/.test(question)?'start':
          reply(event.goal),reason:'Day-in-the-life run.'};
      await take(['superagent','answer',event.id,file('decision.json',JSON.stringify(decision))],`answer ${JSON.stringify(decision.answer??decision.decision)}`);
    }else{
      note(`superagent has no command for ${event.id} (${brief.goal?.step}); releasing it to the owner`);
      await cli(['superagent','release',event.id],'scout');
      released.add(event.id);
    }
  }
  // The owner takes the primary way out of anything still under Needs you that the superagent left.
  for(const goal of view.needsYou){
    const need=(goal.needs??(goal.need?[goal.need]:[])).find(item=>!item.answered&&!item.deferred&&item.kind!=='external-wait');
    const way=need?.suggestions.find(item=>item.primary&&!item.rare);
    // A text box to fill in, a review or a file to open is the person's own work: the run leaves it for the oracle to judge.
    if(!way||['compose','review','open'].includes(way.action))continue;
    const key=`${goal.id}:${need?.summary}`;
    if(!needSince.has(key))needSince.set(key,Date.now());
    if(handled.has(key)||Date.now()-needSince.get(key)<ownerDelayMs||Date.now()-(ownerActed.get(goal.id)??0)<ownerDelayMs||
      events.some(item=>item.event.goal===goal.id&&item.status!=='handled'&&!released.has(item.event.id)))continue;
    handled.add(key);
    ownerActed.set(goal.id,Date.now());
    const result=await ownerWay(goal,need,way,events);
    if(result.status===0)note(`owner ${way.label} on ${goal.id}`);
    else finding(`the owner's offered ${way.label} on ${goal.id} was refused: ${(result.stderr||result.stdout).trim()}`);
  }
};

/** After a boot the dashboard must bring a worker up that this run owns; a boot that never gets one is a finding. */
const booted=async label=>{
  // The machine was off: the quiet time before the boot is not a stall.
  progress.at=Date.now();
  // The dashboard starts the worker when there is work; with nothing admitted there is nothing to wait for.
  if(!(await poll()).view.running.length){note(`${label}: nothing running`);return;}
  for(const end=Date.now()+180_000;Date.now()<end;await delay(5000)){
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    let pid;try{pid=store.runnerOwner()?.pid;}finally{store.close();}
    if(pid&&owned().has(pid)){note(`${label}: worker ${pid} up`);return;}
    if(dashboard.exitCode){finding(`${label}: the dashboard exited with ${dashboard.exitCode} before a worker came up`);return;}
  }
  finding(`${label}: no worker came up within 3 min of starting the dashboard`);
};

/** Polls until every named request has delivered, or the goal deadline passes. */
const goals=new Map();
const requested=(label,id)=>{goals.set(label,id);note(`${label} opened as ${id}`);};
const latest=(store,id)=>store.intakes().filter(item=>item.id===id||item.continuationOf===id).at(-1);
const deadEnds=new Set();
const driveUntil=async(labels,condition,limitMs=goalMs)=>{
  const deadline=Date.now()+limitMs;
  for(;;){
    const polled=await poll();
    const idle=progressing(polled.view);
    await unblock(polled);
    const all=[...polled.view.needsYou,...polled.view.running,...polled.view.drafts,...polled.view.history];
    const shown=labels.map(label=>{
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      try{const id=latest(store,goals.get(label))?.id;return all.find(goal=>goal.id===id);}finally{store.close();}
    });
    const states=shown.map(goal=>goal&&polled.view.history.some(item=>item.id===goal.id)?goal.state:'open');
    // A goal that ended without delivering and offers no way out but Dismiss is a dead end: report it now, not at the deadline.
    for(const [index,goal] of shown.entries())if(goal&&['blocked','stopped'].includes(goal.state)&&!deadEnds.has(goal.id)&&
      !(goal.needs??(goal.need?[goal.need]:[])).some(need=>!need.answered&&need.suggestions?.some(way=>!way.rare))){
      deadEnds.add(goal.id);
      finding(`${labels[index]} (${goal.id}) ended ${goal.state} with no way out: ${goal.step}${goal.reason?' - '+goal.reason:''}`);
    }
    if(labels.every((_,index)=>condition(states[index])||deadEnds.has(shown[index]?.id)))return states;
    if(idle>stuckMs){
      finding(`nothing changed for ${input['stuck-minutes']} min (no goal state or step, no tokens) while waiting for ${labels.map((label,index)=>`${label}=${shown[index]?.state??'open'}: ${shown[index]?.step??''}`).join(', ')}`);
      progress.at=Date.now();
      return states;
    }
    if(Date.now()>deadline){
      finding(`not finished within ${input['goal-minutes']} min: ${labels.map((label,index)=>`${label}=${states[index]}`).join(', ')}`);
      return states;
    }
    await delay(5000);
  }
};
/** Waits while still reading the recorded usage, so the budget holds during a night or a pause too. */
// With the machine off (oracle false) nothing is read: a dashboard read observes workers through Herdr Core, which starts
// its server again. Everything that could spend tokens was stopped, so the budget has nothing to count then.
const wait=async(ms,oracle)=>{if(!oracle){await delay(ms);return;}for(const end=Date.now()+ms;Date.now()<end;)
  {await delay(Math.min(30_000,Math.max(0,end-Date.now())));await poll({oracle});}};
const delivered=state=>state==='delivered';
// Tokens that keep growing while no goal changes state or step are spent on a loop: the run stops rather than spend more.
const idleTokens=Math.min(300_000,Number(input['max-tokens'])/4);
// Usage is recorded when a turn ends, so one normal turn arrives as one jump, often a poll after its step already moved on.
// Only a second jump with no goal changing in between counts toward the loop rule.
let progress={shape:'',tokens:0,spent:0,jumps:0,at:Date.now()};
// Returns how long neither a goal's state or step nor the recorded tokens changed.
const progressing=view=>{
  const shape=JSON.stringify([...view.history,...view.running,...view.needsYou,...view.drafts].map(goal=>[goal.id,goal.state,goal.step]).sort());
  const tokens=Object.values(usage).reduce((sum,item)=>sum+item.tokens,0);
  if(shape!==progress.shape){progress={shape,tokens,spent:tokens,jumps:0,at:Date.now()};return 0;}
  if(tokens!==progress.spent){
    // The first jump after a change is that change's own turn: it moves the baseline instead of counting.
    progress={...progress,jumps:progress.jumps+1,spent:tokens,at:Date.now(),...(progress.jumps===0?{tokens}:{})};
  }
  if(progress.jumps>=2&&tokens-progress.tokens>idleTokens)
    throw Error(`${tokens-progress.tokens} tokens over ${progress.jumps-1} more finished turns with no goal changing state or step: ${shape.slice(0,600)}`);
  return Date.now()-progress.at;
};
const ended=state=>state!=='open';
const intake=async(label,text,as)=>{
  const before=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let ids;try{ids=new Set(before.intakes().map(item=>item.id));}finally{before.close();}
  const result=await cli(['intake',project,file('request.txt',text),'--json'],as);
  // A failed planning turn still retains the request, with a way to retry it: that is a hold, not a refusal.
  const after=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let opened;
  try{opened=after.intakes().find(item=>!ids.has(item.id));}finally{after.close();}
  if(result.status!==0)note(`${label}: intake by ${as??'owner'} exited ${result.status}: ${result.stderr.trim().slice(0,300)}`);
  if(opened){requests.set(opened.id,text);requested(label,opened.id);}
  else finding(`${label}: intake by ${as??'owner'} refused: ${result.stderr.trim().slice(0,600)}`);
};

/**
 * Every worker run's graph receipts (#71): whether its graph was ready at startup, the refresh state after its commit, and its graph, native
 * and shell reads by role. Findings: a role without a ready graph, a Developer whose commit was not followed by a refreshed graph, and no
 * worker at all querying a graph that was ready (the cause is open: the report lists what the guard rejected).
 */
function graphReport(){
  const runs=[],seenDirectories=new Set();
  const look=(directory,depth)=>{
    // native/<goal>/artifacts/temporal-<n>/<ticket>/<role> sits six levels down.
    if(depth>7||seenDirectories.has(directory))return;
    seenDirectories.add(directory);
    let entries;try{entries=readdirSync(directory,{withFileTypes:true});}catch{return;}
    if(entries.some(entry=>entry.name==='codebase-memory.json')){
      const read=name=>{try{return JSON.parse(readFileSync(join(directory,name),'utf8'));}catch{return undefined;}};
      // The role is recorded with the run's spend; older runs named it in the invocation.
      const role=read('agent-spend.json')?.scope?.role??read('invocation.json')?.agent?.role??read('result.json')?.codebaseMemoryRole;
      runs.push({directory,role,graph:read('codebase-memory.json')?.status,startup:read('codebase-memory-index.json'),refresh:read('codebase-memory-refresh.json'),
        usage:read('result.json')?.codebaseMemoryUsage});
      return;
    }
    for(const entry of entries)if(entry.isDirectory())look(join(directory,entry.name),depth+1);
  };
  for(const name of ['invocations','native'])look(join(state,name),0);
  const byRole={};
  for(const run of runs){
    const role=run.role??'unknown',entry=byRole[role]??={runs:0,ready:0,graphCalls:0,nativeReads:0,shellReads:0,graphRejected:0};
    entry.runs++;if(run.graph==='ready')entry.ready++;
    entry.graphCalls+=run.usage?.graphCalls??0;entry.nativeReads+=run.usage?.nativeReads??0;entry.shellReads+=run.usage?.shellReads??0;entry.graphRejected+=run.usage?.graphRejected??0;
  }
  for(const run of runs){
    if(run.role==='developer'&&run.graph==='ready'&&run.refresh&&run.refresh.status!=='refreshed')
      finding(`graph refresh after a Developer's commit ended ${run.refresh.status}: ${run.refresh.error??''} (${run.directory})`);
    if(run.graph==='ready'&&run.startup?.status==='failed')finding(`a worker that had a ready graph has a failed startup receipt: ${run.startup.reason} (${run.directory})`);
  }
  const ready=runs.filter(run=>run.graph==='ready');
  if(!runs.length)finding('no worker run recorded any Codebase Memory state: the graph was not enabled or never reached a worker');
  else for(const role of ['developer','verifier'])
    if(byRole[role]&&!byRole[role].ready)finding(`no ${role} run had a ready graph (${byRole[role].runs} runs)`);
  const calls=ready.reduce((sum,run)=>sum+(run.usage?.graphCalls??0),0);
  if(ready.length&&!calls)finding(`no worker queried the graph: ${ready.length} runs had a ready graph, ${ready.reduce((sum,run)=>sum+(run.usage?.nativeReads??0),0)} native reads, ${ready.reduce((sum,run)=>sum+(run.usage?.shellReads??0),0)} shell reads, 0 graph calls, ${ready.reduce((sum,run)=>sum+(run.usage?.graphRejected??0),0)} graph calls rejected by the guard`);
  note('graph calls by role: '+JSON.stringify(byRole));
  return {byRole,runs:runs.map(run=>({directory:run.directory,role:run.role,graph:run.graph,startup:run.startup?.status,startupCommit:run.startup?.commit,refresh:run.refresh,usage:run.usage}))};
}

try{
  // Day 1.
  note('day 1');
  await intake('subtract','Add subtract(a, b) to src/math.mjs, exported next to add, with a node:test test in test/math.test.mjs.','scout');
  await intake('readme','Add a README.md with a short Usage section that shows add(2, 3) returning 5.');
  // A task where the graph is the natural tool: who calls add. A worker that never queries the graph here is a finding of the run.
  await intake('callers','List in CALLERS.md every function that calls add(a, b), found with the code graph tools (trace_path), one line each, and add a test that fails if CALLERS.md is missing.','scout');
  await intake('divide','Once subtract(a, b) is delivered, add divide(a, b) to src/math.mjs that throws a RangeError when b is 0, with tests for both cases.','scout');
  await driveUntil(['subtract','readme','callers'],delivered);
  // The machine goes off in the evening while divide may still run, and stays off longer than the downtime threshold.
  await powerOff();
  await wait(nightMs,false);
  note('day 2: boot');
  await startDashboard();
  await booted('day 2 boot');
  await driveUntil(['divide'],delivered);

  // Day 2: a delivered goal changes the project's checks, which makes the superagent's start grant stale.
  await intake('lint-check','In crucible.json, add a second check named "syntax" that runs node --check src/math.mjs. Keep the existing test check.','scout');
  await driveUntil(['lint-check'],delivered);
  // The grant goes stale only if the delivered commit really changed the checks: read them on the target branch, and in the
  // working tree the CLI reads, before expecting a refusal.
  const checksOf=text=>{try{return JSON.stringify(JSON.parse(text).checks??null);}catch{return 'unreadable';}};
  const before=checksOf(JSON.stringify({checks:[{name:'test',executable:process.execPath,args:['--test']}]}));
  let onTarget='missing';try{onTarget=checksOf(git('show','main:crucible.json'));}catch{}
  const inTree=checksOf(readFileSync(project,'utf8'));
  note(`checks after lint-check: on main ${onTarget}; in the working tree ${inTree}`);
  if(onTarget===before)note('the delivered lint-check did not change the checks on main, so no stale grant is expected');
  else{
    // The delivery's settlement (and its stale-grant escalation) is recorded just after the goal shows delivered.
    await wait(60_000,true);
    const refused=await cli(['intake',project,file('request.txt','Add a JSDoc comment to add(a, b).'),'--json'],'starter');
    if(refused.status===0)finding(`superagent starter (start grant only) opened a request although the delivered commit changed the checks on main (${
      inTree===before?'the working tree still has the old checks':'the working tree has the new checks too'})`);
    else note('stale start grant refused the next request as expected: '+refused.stderr.trim().slice(0,200));
  }
  await must(['superagent','permissions','starter','--grant','start','--project','day']);
  await must(['superagent','permissions','scout','--grant','start','--project','day']);
  note('owner re-approved the start grants');
  await intake('jsdoc','Add a JSDoc comment to every exported function in src/math.mjs.','scout');
  // The worker crashes while the goal's Developer or checks run (not while it is still planned), and the dashboard's
  // supervision must bring it back and the goal must continue.
  {
    const deadline=Date.now()+goalMs;
    for(;;){
      const polled=await poll();
      progressing(polled.view);
      await unblock(polled);
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      let id;try{id=latest(store,goals.get('jsdoc'))?.id;}finally{store.close();}
      const goal=[...polled.view.running,...polled.view.needsYou].find(item=>item.id===id);
      if(goal&&/^(?:Developer|Checks)/.test(goal.step??'')){note(`jsdoc is at "${goal.step}": crashing the worker`);break;}
      if(polled.view.history.some(item=>item.id===id)||Date.now()>deadline){
        finding('jsdoc never reached its Developer or checks while running, so the worker crash could not hit a running goal');
        break;
      }
      await delay(5000);
    }
  }
  {
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try{
      const owner=store.runnerOwner();
      if(owner?.pid&&owned().has(owner.pid)&&stop(owner.pid))note(`worker ${owner.pid} crashed on purpose`);
      else note(`no owned worker to crash (runner lock names ${owner?.pid??'none'})`);
    }finally{store.close();}
  }
  await booted('after the crash');
  await driveUntil(['jsdoc'],delivered);
  await driveUntil([...goals.keys()],ended,10*60_000);
}catch(error){
  finding('the run stopped: '+(error?.stack??error));
}finally{
  await poll().catch(()=>{});
  await powerOff();
  // Workflows still open in the namespace end with the run, so nothing keeps working (or spending) after it.
  try{
    const {Connection,Client}=await import(pathToFileURL(createRequire(join(checkout,'package.json')).resolve('@temporalio/client')).href);
    const connection=await Connection.connect({address:input.address});
    try{
      const client=new Client({connection,namespace:input.namespace}).workflow;
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      let admissions;try{admissions=store.intakes().map(item=>item.temporalAdmission).filter(item=>item?.runId);}finally{store.close();}
      for(const admission of admissions){
        const handle=client.getHandle(admission.workflowId,admission.runId);
        if((await handle.describe().catch(()=>undefined))?.status.name==='RUNNING'){
          await handle.terminate('Day-in-the-life run ended');note(`terminated ${admission.workflowId}`);
        }
      }
    }finally{await connection.close();}
  }catch(error){finding('could not end the open workflows: '+error.message);}
  data.close();
  const graph=input['no-codebase-memory']?undefined:graphReport();
  const report={checkout,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:checkout,encoding:'utf8'}).trim(),root,
    minutes:Math.round((Date.now()-started)/60_000),goals:Object.fromEntries(goals),
    models:offModel.length?offModel:'claude-haiku-5-5 at low effort',
    tokens:{total:Object.values(usage).reduce((sum,item)=>sum+item.tokens,0),byGoal:usage,unreported},graph,findings,timeline};
  writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(`\n${findings.length} finding(s), ${report.tokens.total} tokens. Report: ${join(root,'report.json')}`);
  process.exitCode=findings.length?1:0;
}

export {};
