#!/usr/bin/env node
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,readlinkSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {homedir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {week} from './week.mjs';

/*
 * The day in the life on real Crucible (#907): a Crucible checkout and a fresh state, the real dashboard (which supervises the
 * real worker), real Orchestrator and worker models, and a fixture project driven through the real CLI by the owner and a
 * superagent identity for several "days". The stuck-state oracle (test/temporal/stuck-state-oracle.mjs) reads the real state
 * every poll; a problem that persists for --stuck-minutes is a finding. A way out that a hold offers and the CLI refuses is a
 * finding too. The run ends with a JSON report and exit code 1 when anything was found.
 *
 * The scripted day-in-the-life test proves the joins with scripted models in minutes; this run finds what real model output,
 * real process restarts and real timing do to the same flows. Use claude-haiku-5-5 at low effort unless the owner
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
 * Days 4 to 6 of the comprehensive storyline are in week.mjs.
 *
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
  'codebase-memory-version':{type:'string'},
  // The comprehensive storyline (three days, two projects, owner actions, harder goals); see comprehensive() below.
  comprehensive:{type:'boolean',default:false},size:{type:'string',default:'small'},
  // Day 1 runs on this older Crucible checkout; day 2 swaps the worker and CLI to --checkout with goals in flight.
  'previous-checkout':{type:'string'},
  // A real Claude Code chat (in a Herdr Core terminal) answers as superagent scout; an event it leaves open for --chat-minutes is a finding.
  chat:{type:'boolean',default:false},'chat-minutes':{type:'string',default:'10'},
  // The chat runs in a tab of the real Herdr window (herdr-app on PATH, DISPLAY set). Night 2 takes both, and on day 3 the chat must come back
  // by itself once the window opens (#1063).
  window:{type:'boolean',default:false},
  // Writes the owner's view at each checkpoint for `scripts/portal-walk/walk.mjs --captures <dir> --live`.
  capture:{type:'string'},
  // How many days the comprehensive storyline has: 3, or up to 6 with the busy day, the bad day and the day of second thoughts (week.mjs).
  days:{type:'string',default:'3'},
  // Goes on with a stopped comprehensive run's --root at the boot of a day, or at day 2's update: a long run fits several sessions.
  resume:{type:'string'},
  // With --resume day-4 or later: the installation becomes --checkout before that day's boot, as an update in the morning.
  'update-first':{type:'boolean',default:false}}});
if(!input.checkout||!input.root||!input.address||!input.namespace)
  throw Error('Usage: node scripts/day-in-the-life/live.mjs --checkout <path> --root <empty directory> --address <temporal> --namespace <namespace>');
const checkout=realpathSync(input.checkout),root=resolve(input.root);
const resume=input.resume;
if(resume&&(!['day-2','update','day-3','day-4','day-5','day-6'].includes(resume)||!input.comprehensive))throw Error('--resume is update or day-2 to day-6, with --comprehensive.');
if(!/^[3-6]$/.test(input.days))throw Error('--days is 3, 4, 5 or 6.');
if(!resume&&existsSync(join(root,'state')))throw Error('Use a fresh --root: a previous run is there.');
// What a resumed run needs from the stopped one: the superagents' tokens, the goals by label and their requests. Private, like the state.
const recordFile=join(root,'run.json'),record=resume?JSON.parse(readFileSync(recordFile,'utf8')):undefined;
// The storyline's options belong to the run, so a resumed one keeps them.
if(record)Object.assign(input,record.options);
if(!['small','full'].includes(input.size))throw Error('--size is small or full.');
if((input.chat||input['previous-checkout']||input.capture)&&!input.comprehensive)throw Error('--chat, --previous-checkout and --capture need --comprehensive.');
if(input.window&&(!input.chat||!process.env.DISPLAY))throw Error('--window needs --chat, herdr-app on PATH and DISPLAY.');
const state=join(root,'state'),repo=join(root,'repo');
// A state belongs to one installation path, so the older release runs from a copy that the update replaces with --checkout, as
// `crucible update` replaces the installed files. Without --previous-checkout everything runs from --checkout.
const installed=record?.installation??(input['previous-checkout']?root+'-installation':checkout),launcher=join(installed,'scripts','crucible.mjs');
if(installed!==checkout&&!resume&&existsSync(installed))throw Error(`Remove ${installed} first: an earlier run left it.`);
if(installed!==checkout&&!resume)cpSync(realpathSync(input['previous-checkout']),installed,{recursive:true,verbatimSymlinks:true});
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
// A superagent that Crucible wakes by itself calls `crucible`, which a checkout does not put on PATH as an installation does. The command
// names the run's settings, as an installed one does: a wake keeps few variables, and a planning answer needs the worker's environment.
// With --window the owner's own command does this.
if(process.platform!=='win32'&&!input.window){
  const bin=join(root,'bin'),settings=['CRUCIBLE_CONFIG','CRUCIBLE_STATE','CRUCIBLE_DEFAULT_STATE','HERDR_TEMPORAL_ADDRESS','HERDR_TEMPORAL_NAMESPACE','CBM_RUNTIME_DIR'];
  mkdirSync(bin,{recursive:true,mode:0o700});
  writeFileSync(join(bin,'crucible'),'#!/bin/sh\n'+settings.filter(name=>env[name]).map(name=>`export ${name}='${env[name].replaceAll("'","'\\''")}'\n`).join('')+
    `exec "${process.execPath}" "${launcher}" "$@"\n`,{mode:0o755});
  env.PATH=`${bin}:${env.PATH}`;
}
const config=input.config?readFileSync(input.config,'utf8'):JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}});
// Every binding in the config (the default and any per-role one) must be Haiku at low effort unless the owner asked otherwise.
const bindings=[];
const collect=value=>{if(!value||typeof value!=='object')return;if('model' in value||'reasoning' in value||'cli' in value)bindings.push(value);
  for(const child of Object.values(value))collect(child);};
collect(JSON.parse(config));
const offModel=bindings.filter(item=>(item.cli??'claude')!=='claude'||item.model!=='claude-haiku-5-5'||item.reasoning!=='low');
if(!bindings.length||offModel.length&&!input['production-models'])
  throw Error(`The config binds ${offModel.length?JSON.stringify(offModel):'no model'}: live runs use claude-haiku-5-5 at low effort. Pass --production-models only when the owner asked for them.`);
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
const {kindsNotMet,planningProblems,questionProblems,waitProblems}=await import(from('test/temporal/owner-question-oracle.mjs'));
const {DashboardData}=await import(from('src/dashboard/dashboard-data.ts'));
const {FactoryStore}=await import(from('src/store.ts'));
const {WatchQueue}=await import(from('src/superagent/watch-queue.ts'));
const {deadlineMissed}=await import(from('src/superagent/superagent-queue.ts'));
const {waitsOn}=await import(from('src/superagent/watch-events.ts'));
// Install Codebase Memory at the pinned release before setup, so the workers get a ready graph.
if(!input['no-codebase-memory']){
  const {installCodebaseMemory,installedCodebaseMemory}=await import(from('src/memory/codebase-memory.ts'));
  const {readUpstreamPins}=await import(from('src/platform/upstream-pins.ts'));
  if(!await installedCodebaseMemory(env.LOCALAPPDATA)){
    // The release upstream.json pins, unless one is named.
    const version=input['codebase-memory-version']??readUpstreamPins().codebaseMemory.version;
    let installed;
    // In a child, tried again: behind a proxy, Node's fetch can end the whole process with an internal assertion mid-download.
    const child=`const {installCodebaseMemory}=await import(${JSON.stringify(from('src/memory/codebase-memory.ts'))});await installCodebaseMemory(${JSON.stringify(env.LOCALAPPDATA)},${JSON.stringify(version.replace(/^v/,''))});`;
    for(let tries=0;tries<6&&!installed;tries++){
      try{execFileSync(process.execPath,['--no-warnings','--input-type=module','-e',child],{stdio:'ignore',timeout:120_000});}catch{}
      installed=await installedCodebaseMemory(env.LOCALAPPDATA);
    }
    // The last try runs here, so a real refusal is reported with its reason.
    try{installed??=await installCodebaseMemory(env.LOCALAPPDATA,version.replace(/^v/,''));}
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

const cli=(args,as,cwd=root)=>new Promise(done=>{
  // What follows -- belongs to another program.
  const own=args.includes('--')?args.indexOf('--'):args.length;
  const child=spawn(process.execPath,[launcher,...args.slice(0,own),'--state',state,...(as?['--as',as]:[]),...args.slice(own)],
    {cwd,env:{...env,...(as?{CRUCIBLE_SUPERAGENT_TOKEN:identities.get(as).token,CRUCIBLE_SUPERAGENT_RUN:identities.get(as).run}:{})},stdio:['ignore','pipe','pipe']});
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
 * Whether a superagent handed this hold to the owner, who has not decided yet. It may have acknowledged the event as well. An escalation
 * by a missed deadline is nobody's handing over, and an acknowledged event reads as handled like a settled one, so only the newest counts.
 */
const handedOver=(item,goal,events)=>!!item.escalatedAt&&!deadlineMissed(item.escalation??null)&&
  (goal?.needs??(goal?.need?[goal.need]:[])).some(need=>!need.answered)&&
  !(item.status==='handled'&&events.some(other=>other.event.kind==='needs-owner'&&other.event.goal===item.event.goal&&other.event.time>item.event.time));

/**
 * The owner's way out of a need. The dashboard is read-only (#976), so the owner acts in the superagent chat: each way is the CLI
 * command the chat runs as the owner, and an answer to a hold goes through the hold's superagent event.
 */
const ownerWay=async(goal,need,way,events)=>{
  const outcome=way.outcome??need.outcome;
  const answer=value=>{
    const event=events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&(item.status!=='handled'||handedOver(item,goal,events)));
    if(!event)return {status:1,stdout:'',stderr:'the hold raised no superagent event to answer it through'};
    return cli(['superagent','answer',event.event.id,file('answer.json',JSON.stringify({answer:value,reason:'The owner took the offered way.'})),'--json']);
  };
  switch(way.action){
    case 'amend':return answer(way.answer);
    case 'approve':case 'decline':return answer(way.action);
    case 'answer':case 'reply':return cli(['intake',projects.get(goal.project)??project,file('reply.txt',goal.replies?.[0]??reply(goal.id)),goal.id,'--json']);
    case 'recheck':
      // A turn held at its cost budget is held again at the same limit (#1015), so the owner raises the limit first and commits it.
      if(need.kind==='cost-budget'){
        const at=goal.project??'day',raised=await cli(['setup','budget','--project',at,'--goal','3000000']);
        if(raised.status!==0)return raised;
        const cwd=dirname(projects.get(at)??project);
        if(execFileSync('git',['status','--porcelain','--','crucible.json'],{cwd,env,encoding:'utf8'}).trim())
          execFileSync('git',['commit','-q','-m','Raise the goal budget','--','crucible.json'],{cwd,env});
        note(`owner raised the goal budget of project ${at} for ${goal.id}`);
      }
      return cli(['recheck','--intake',goal.id,...outcome?[outcome]:[]]);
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
const project=join(repo,'crucible.json');
if(!resume){
writeFileSync(join(repo,'package.json'),JSON.stringify({name:'day-fixture',type:'module',private:true,scripts:{test:'node --test'}},null,2)+'\n');
mkdirSync(join(repo,'src'));mkdirSync(join(repo,'test'));
writeFileSync(join(repo,'src','math.mjs'),'export function add(a, b) {\n  return a + b;\n}\n');
writeFileSync(join(repo,'test','math.test.mjs'),"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {add} from '../src/math.mjs';\n\ntest('add', () => assert.equal(add(2, 3), 5));\n");
// Real Codebase Memory (#71): the graph is indexed at each worker's startup, refreshed after a Developer's commit, and the report says who queried it.
writeFileSync(project,JSON.stringify({id:'day',repo:'.',target:'main',codebaseMemory:!input['no-codebase-memory'],
  checks:[{name:'test',executable:process.execPath,args:['--test']}]},null,2)+'\n');
// The comprehensive storyline's project carries the owner's quality rules (#939, #760, #998): a review guide, a scoped named rule and
// an eval set up as an ordinary check.
if(input.comprehensive){
  writeFileSync(join(repo,'REVIEW.md'),'# Review guide\n\nBlock a change that adds an exported function without a JSDoc comment above it.\n');
  mkdirSync(join(repo,'docs','invariants'),{recursive:true});
  writeFileSync(join(repo,'docs','invariants','math.md'),'## MATH-001\n\n**Numbers in, a number out.** Every function in src/math.mjs returns a number for number inputs or throws a RangeError.\nscope: src/**\n');
  mkdirSync(join(repo,'evals'));
  writeFileSync(join(repo,'evals','math.eval.mjs'),"import {add} from '../src/math.mjs';\nconst cases=[[1,2,3],[0,0,0],[-1,1,0]];\n"+
    "const failed=cases.filter(([a,b,sum])=>add(a,b)!==sum);\nif(failed.length){console.error('eval failed:',JSON.stringify(failed));process.exit(1);}\nconsole.log(`eval: ${cases.length} of ${cases.length}`);\n");
  writeFileSync(project,JSON.stringify({id:'day',repo:'.',target:'main',codebaseMemory:!input['no-codebase-memory'],
    checks:[{name:'test',executable:process.execPath,args:['--test']},{name:'eval',executable:process.execPath,args:['evals/math.eval.mjs']}]},null,2)+'\n');
}
execFileSync('git',['init','-q','-b','main'],{cwd:repo,env});
git('add','-A');git('commit','-q','-m','Fixture project');
}
// Every registered project by id, for the owner's replies; the comprehensive storyline adds a second one.
const projects=new Map([['day',project],...record?.projects??[]]);
// Which superagent answers for a project; scout and porter have the first two.
const actors=new Map(record?.actors??[]);
const side=join(root,'side'),sideProject=join(side,'crucible.json');
if(input.comprehensive)projects.set('side',sideProject);
if(input.comprehensive&&!resume){
  mkdirSync(join(side,'src'),{recursive:true});mkdirSync(join(side,'test'));
  writeFileSync(join(side,'package.json'),JSON.stringify({name:'side-fixture',type:'module',private:true,scripts:{test:'node --test'}},null,2)+'\n');
  writeFileSync(join(side,'src','text.mjs'),"export function shout(text) {\n  return text.toUpperCase() + '!';\n}\n");
  writeFileSync(join(side,'test','text.test.mjs'),"import assert from 'node:assert/strict';\nimport {test} from 'node:test';\nimport {shout} from '../src/text.mjs';\n\ntest('shout', () => assert.equal(shout('hi'), 'HI!'));\n");
  // A small per-goal budget, so one goal of this project holds on its budget (#765, budgets.md).
  writeFileSync(sideProject,JSON.stringify({id:'side',repo:'.',target:'main',codebaseMemory:false,costBudgets:{goal:{tokens:400000}},
    checks:[{name:'test',executable:process.execPath,args:['--test']}]},null,2)+'\n');
  execFileSync('git',['init','-q','-b','main'],{cwd:side,env});
  execFileSync('git',['add','-A'],{cwd:side,env});execFileSync('git',['commit','-q','-m','Side project'],{cwd:side,env});
}

// The real dashboard, which supervises the worker as it does after boot. Killing it and the worker is a power-off.
let dashboard;
// A dashboard left from an earlier run holds the port, and this run's dashboard then stops on EADDRINUSE: refuse to start.
const portFree=()=>new Promise(done=>{const server=createServer().once('error',()=>done(false))
  .listen(Number(input.port),'127.0.0.1',()=>server.close(()=>done(true)));});
if(!await portFree())throw Error(`Port ${input.port} is in use, probably by a dashboard an earlier run left: stop it or pass --port.`);
// `crucible dashboard --no-open` starts the dashboard detached and exits once it owns its listener. The run waits for that:
// an owner intake meanwhile would start a second dashboard for the same state (announceDashboard), and the two race for
// the port (EADDRINUSE, "could not verify ownership of its listener").
/** The owner starts the dashboard; at a `boot` the autostart does (`--ensure`), which also queues the chats' resume digest (#905). */
const startDashboard=(boot=false)=>new Promise(done=>{
  const how=boot?'--ensure':'--no-open';
  dashboard=spawn(process.execPath,[launcher,'dashboard',how,'--state',state],{cwd:root,env:{...env,PORT:input.port},stdio:['ignore','pipe','pipe']});
  let stderr='';
  dashboard.stdout.on('data',()=>{});dashboard.stderr.on('data',chunk=>{stderr+=chunk;});
  dashboard.on('close',status=>{
    if(status===0)note('dashboard started');
    else finding(`crucible dashboard ${how} exited ${status}: ${stderr.trim().slice(0,400)}`);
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
      const herdrCore=command.some(arg=>/(?:^|\/)herdr-(?:core|app)$/.test(arg))&&startedAt(pid)>=started-1000;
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
// With --previous-checkout the store is created by that release's code, so the registration uses it too.
if(!resume){
  // An older release may still keep src/ flat, so its modules are found by file name.
  const {sourceModule}=await import(from('test/fixtures/source-module.mjs'));
  const code=name=>pathToFileURL(sourceModule(join(installed,'src'),name)).href;
  const {FactoryStore:Store}=await import(code('store.ts')),{loadProject}=await import(code('project.ts'));
  for(const path of projects.values()){
    await must(['config',path,'--json']);
    const registered=new Store(join(state,'factory.sqlite'));
    try{registered.registerProject(loadProject(path));}finally{registered.close();}
  }
}

const install=async(name,scope='day')=>{
  const installed=JSON.parse((await must(['superagent','install',name,'--tool','claude','--project',scope,'--json'])).stdout);
  identities.set(name,{token:readFileSync(installed.tokenFile??installed.token?.file,'utf8').trim(),run:randomUUID()});
};
if(resume)for(const [name,identity] of Object.entries(record.identities))identities.set(name,identity);
else{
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
if(input.comprehensive){
  // The second project's superagent: start, answer, recheck and owner authority for project side only.
  await install('porter','side');
  await must(['superagent','permissions','porter','--grant','start,recheck,answer,amend','--project','side']);
  await must(['superagent','permissions','porter','--grant','owner','--project','side']);
  note('superagent porter installed with start, recheck, answer, amend and owner for project side');
}
await startDashboard();
}

// One poll: the oracle on the real state, persistent problems become findings, open holds get their way out.
const seen=new Map(),handled=new Set();
// The kinds of question and wait that this run raised, each with the places that raised it (#1357).
const asked={};
// Superagents that the dashboard wakes for their holds: the run leaves those to them.
const wakesAlone=new Set();
// The person's answer to any question the Orchestrator asks: it names the acceptance and leaves the rest to the recommendation.
// It names the request's own result (a docs change needs no test) and leaves the rest to the recommendation.
const requests=new Map();
// Repeating the request cannot settle a contradiction in it, so from the second reply on the owner takes the recommendation.
const replied=new Map();
const reply=goal=>{
  // A continuation answers for the request it continues.
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let id=goal;
  try{const intakes=store.intakes();for(let hops=0;id&&!requests.has(id)&&hops<20;hops++)id=intakes.find(item=>item.id===id)?.continuationOf;}
  finally{store.close();}
  const times=replied.get(id)??0;
  replied.set(id,times+1);
  if(times)return 'Go with your recommendation, also where it changes what I asked for first. Start with that; I have no further wishes.';
  const text=requests.get(id);
  const result=!text?'the requested change is in place':/README|JSDoc|comment|crucible\.json/i.test(text)?
    `this is done: ${text.replace(/\.$/,'')}, and the project's checks still pass`:
    `this is done: ${text.replace(/\.$/,'')}, with a test for it, and the project's checks pass`;
  return `Accept it when ${result}. Otherwise go with your recommendation and keep the change minimal.`;
};
// The owner leaves a need to the superagent first: it acts only on needs open for this long, and not twice on one goal within it.
const ownerDelayMs=90_000,needSince=new Map(),ownerActed=new Map();
// The most each goal has recorded so far: a goal that leaves the dashboard keeps its tokens in the total.
const usage={};
let unreported=false;
const budget=()=>{
  const total=Object.values(usage).reduce((sum,item)=>sum+item.tokens,0)+chatTokens();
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
    const now=Date.now(),current=new Set([...stuckStates({view,store,events}),...questionProblems(view,asked),...planningProblems(view,asked),...waitProblems(view,asked)]);
    for(const problem of current){if(!seen.has(problem))seen.set(problem,now);else if(now-seen.get(problem)>=stuckMs)finding(`stuck for ${input['stuck-minutes']} min: ${problem}`);}
    for(const problem of seen.keys())if(!current.has(problem))seen.delete(problem);
  }finally{queue.close();store.close();}
  return {view,events};
};

/** The superagent answers what it can through its own commands; everything else gets the owner's dashboard way out. */
const unblock=async({view,events})=>{
  for(const item of events){
    const {event}=item;
    const escalated=handedOver(item,view.needsYou.find(goal=>goal.id===event.goal),events);
    if(event.kind!=='needs-owner'||item.status==='handled'&&!escalated||handled.has(event.id)||item.deferred)continue;
    // A superagent that hands a hold to the owner has done its part: the owner decides, as offered or in their own words.
    if(escalated){
      if(released.has(event.id))continue;
      released.add(event.id);
      const goal=view.needsYou.find(goal=>goal.id===event.goal);
      if((goal?.needs??[goal?.need]).some(need=>need?.suggestions?.some(way=>way.primary&&!way.rare&&!['compose','review','open'].includes(way.action))))continue;
      handled.add(event.id);
      const ruled=await cli(['superagent','answer',event.id,file('ruling.json',JSON.stringify({decision:'The result that the request asks for is right. What contradicts it may change, a test included, and nothing else.',
        reason:'The owner decides after the escalation.'}))]);
      if(ruled.status===0)note(`owner ruling on the escalated hold of ${event.goal}`);
      else finding(`the owner's ruling on the escalated hold of ${event.goal} was refused: ${(ruled.stderr||ruled.stdout).trim().slice(0,600)}`);
      continue;
    }
    // Each project's own superagent takes its holds: porter for project side, scout for the rest.
    const actor=actors.get(event.project)??(item.registrations?.includes('porter')&&!item.registrations.includes('scout')?'porter':'scout');
    // With a real chat, scout's holds are the chat's: the run steps in only after the chat left one open for --chat-minutes.
    const woken=[...wakesAlone].find(name=>item.registrations?.includes(name));
    if(woken){
      if(!chatSeen.has(event.id))chatSeen.set(event.id,Date.now());
      if(Date.now()-chatSeen.get(event.id)<chatMs)continue;
      if(!handled.has(event.id))finding(`superagent ${woken}, which wakes automatically, left ${event.id} (${event.goal}) ${item.status} for ${input['chat-minutes']} min`);
      handled.add(event.id);released.add(event.id);
      continue;
    }
    if(chatOn&&actor==='scout'){
      if(!chatSeen.has(event.id))chatSeen.set(event.id,Date.now());
      if(item.status==='claimed'&&item.claim?.name==='scout'||Date.now()-chatSeen.get(event.id)<chatMs)continue;
      finding(`the superagent chat left ${event.id} (${event.goal}) ${item.status} for ${input['chat-minutes']} min; the run answers it instead`);
    }
    handled.add(event.id);
    // Asking again at the same cost limit is held again at once: the owner raises it below (#1015).
    if(waitsOn(event,{kind:'budget'})){released.add(event.id);continue;}
    const as=actor;
    const claim=await cli(['superagent','claim',event.id],as);
    if(claim.status!==0){note(`superagent cannot claim ${event.id}: ${claim.stderr.trim()}`);released.add(event.id);continue;}
    const brief=JSON.parse((await must(['superagent','brief',event.id,'--json'],as)).stdout);
    const take=async(args,label)=>{
      const result=await cli(args,as);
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
        await cli(['superagent','release',event.id],as);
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
      await cli(['superagent','release',event.id],as);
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
let updated=record?.updated??false;
const saveRecord=()=>{if(input.comprehensive)writeFileSync(recordFile,JSON.stringify({installation:installed,updated,options:{size:input.size,chat:input.chat,window:input.window,'previous-checkout':input['previous-checkout']},identities:Object.fromEntries(identities),
  goals:Object.fromEntries(goals),requests:Object.fromEntries(requests),projects:[...projects],actors:[...actors]},null,2)+'\n',{mode:0o600});};
if(resume){for(const [label,id] of Object.entries(record.goals))goals.set(label,id);for(const [id,text] of Object.entries(record.requests))requests.set(id,text);}
const requested=(label,id)=>{goals.set(label,id);saveRecord();note(`${label} opened as ${id}`);};
const latest=(store,id)=>store.intakes().filter(item=>item.id===id||item.continuationOf===id).at(-1);
const deadEnds=new Set();
const driveUntil=async(labels,condition,limitMs=goalMs)=>{
  const deadline=Date.now()+limitMs;
  for(;;){
    const polled=await poll();
    const idle=progressing(polled.view);
    await unblock(polled);
    await onPoll(polled);
    const all=[...polled.view.needsYou,...polled.view.running,...polled.view.drafts,...polled.view.history];
    const shown=labels.map(label=>{
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      try{const id=latest(store,goals.get(label))?.id;return all.find(goal=>goal.id===id);}finally{store.close();}
    });
    const states=shown.map(goal=>goal&&polled.view.history.some(item=>item.id===goal.id)?goal.state:'open');
    // A goal that ended without delivering and offers no way out but Dismiss is a dead end: report it now, not at the deadline.
    // One that the owner cancelled ended as they wanted.
    for(const [index,goal] of shown.entries())if(goal&&['blocked','stopped'].includes(goal.state)&&goal.step!=='Cancelled'&&!deadEnds.has(goal.id)&&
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
// A running turn reports its usage while it works, so one long turn arrives as many jumps: the limit is above what a turn uses.
// With many requests at once a turn of every one of them can end before any of them changes.
const idleTokens=Math.min(Number(input.days)>3||/^day-[4-6]$/.test(resume??'')?5_000_000:1_500_000,Number(input['max-tokens'])/4);
// Usage often arrives a poll after its step already moved on.
// Only a second jump with no goal changing in between counts toward the loop rule.
let progress={shape:'',tokens:0,spent:0,jumps:0,at:Date.now()};
// Returns how long neither a goal's state or step nor the recorded tokens changed.
const progressing=view=>{
  const shape=JSON.stringify([...view.history,...view.running,...view.needsYou,...view.drafts].map(goal=>[goal.id,goal.state,goal.step,...goal.outcomes.map(outcome=>outcome.state+outcome.step)]).sort());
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
const ended=state=>state!=='open'&&state!=='unknown';
const intake=async(label,text,as,path=project,options=[])=>{
  const before=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let ids;try{ids=new Set(before.intakes().map(item=>item.id));}finally{before.close();}
  const result=await cli(['intake',path,file('request.txt',text),...options,'--json'],as);
  // A failed planning turn still retains the request, with a way to retry it: that is a hold, not a refusal.
  const after=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  let opened;
  // Several requests can be on their way at once, so its own words tell which one this is.
  try{opened=after.intakes().find(item=>!ids.has(item.id)&&item.messages[0]?.content.trim()===text.trim());}finally{after.close();}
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
  let handIns=0;
  const look=(directory,depth)=>{
    // native/<goal>/artifacts/temporal-<n>/<ticket>/<role> sits six levels down.
    if(depth>7||seenDirectories.has(directory))return;
    seenDirectories.add(directory);
    if(basename(directory).startsWith('developer-invariants-'))handIns++;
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
  // MATH-001 has a scope, so a Developer starts with its title and gets its text at the hand-in, as a turn of its own (#1209).
  if(input.comprehensive&&!handIns)finding('no Developer was given the text of the scoped invariant MATH-001 at its hand-in');
  note(`turns that compared a commit with a scoped invariant: ${handIns}`);
  const calls=ready.reduce((sum,run)=>sum+(run.usage?.graphCalls??0),0);
  // Only the short storyline has a ticket (`callers`) that asks for a graph lookup.
  if(ready.length&&!calls&&!input.comprehensive)finding(`no worker queried the graph: ${ready.length} runs had a ready graph, ${ready.reduce((sum,run)=>sum+(run.usage?.nativeReads??0),0)} native reads, ${ready.reduce((sum,run)=>sum+(run.usage?.shellReads??0),0)} shell reads, 0 graph calls, ${ready.reduce((sum,run)=>sum+(run.usage?.graphRejected??0),0)} graph calls rejected by the guard`);
  note('graph calls by role: '+JSON.stringify(byRole));
  return {byRole,handIns,runs:runs.map(run=>({directory:run.directory,role:run.role,graph:run.graph,startup:run.startup?.status,startupCommit:run.startup?.commit,refresh:run.refresh,usage:run.usage}))};
}

// ---- The comprehensive storyline (--comprehensive): its chat, captures, owner actions and days. ----
let lostChat;
const chatOn=input.chat,chatMs=Number(input['chat-minutes'])*60_000,chatSeen=new Map();
// The chat runs outside --root, so a power-off (which stops everything naming the root) leaves it to the storyline: the
// owner's chat survives an update, and the night ends it on purpose.
const chatDir=join('/tmp','dil-chat-'+createHash('sha256').update(root).digest('hex').slice(0,12)),chatName='scout-chat-'+createHash('sha256').update(root).digest('hex').slice(0,6);
// The chat runs in a Herdr Core terminal (`hc`), the runtime Crucible's own workers use: started, typed into, read and ended by name.
const hc=(...args)=>{try{return execFileSync('hc',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});}catch{return '';}};
const shim=()=>{
  mkdirSync(join(chatDir,'bin'),{recursive:true,mode:0o700});
  writeFileSync(join(chatDir,'bin','crucible'),`#!/bin/sh\nexport CRUCIBLE_STATE="${state}" CRUCIBLE_DEFAULT_STATE="${state}"\n`+
    `exec "${process.execPath}" "${launcher}" "$@"\n`,{mode:0o755});
};
/** Tokens the chat's own turns used, from its Claude Code transcripts (each message once, with cache reads, as the goals count them). */
const chatTokens=()=>{
  if(!chatOn)return 0;
  const directory=join(env.CLAUDE_CONFIG_DIR,'projects',chatDir.replace(/[^A-Za-z0-9]/g,'-'));
  const seenMessages=new Set();let total=0;
  let names=[];try{names=readdirSync(directory).filter(name=>name.endsWith('.jsonl'));}catch{return 0;}
  for(const name of names)for(const line of readFileSync(join(directory,name),'utf8').split('\n')){
    let entry;try{entry=JSON.parse(line);}catch{continue;}
    const message=entry?.message,used=message?.usage;
    if(!used||!message.id||seenMessages.has(message.id))continue;
    seenMessages.add(message.id);
    total+=(used.input_tokens??0)+(used.output_tokens??0)+(used.cache_read_input_tokens??0)+(used.cache_creation_input_tokens??0);
  }
  return total;
};
/** Everything the chat was sent, from its transcripts: the run checks that a boot reached it as one resume digest. */
const chatText=since=>{
  const directory=join(env.CLAUDE_CONFIG_DIR,'projects',chatDir.replace(/[^A-Za-z0-9]/g,'-'));
  let names=[];try{names=readdirSync(directory).filter(name=>name.endsWith('.jsonl'));}catch{return '';}
  // Only what was written since `since`: an earlier day's digest does not count for this one.
  return names.flatMap(name=>readFileSync(join(directory,name),'utf8').split('\n')).filter(line=>{
    try{return Date.parse(JSON.parse(line).timestamp)>=since;}catch{return false;}}).join('\n');
};
// Crucible sends each chat message with `claude -p` in a reduced environment that carries no token and names no model: it relies on the
// owner's sign-in and default model on disk. The run's own Claude settings supply both, so a send is Haiku at low effort too.
const settingsFile=join(env.CLAUDE_CONFIG_DIR,'settings.json');
let claudeEnv={};
const chatSettings=signedIn=>{
  let current={};try{current=JSON.parse(readFileSync(settingsFile,'utf8'));}catch{}
  const {env:ignored,...rest}=current;
  mkdirSync(env.CLAUDE_CONFIG_DIR,{recursive:true,mode:0o700});
  writeFileSync(settingsFile,JSON.stringify({...rest,model:'claude-haiku-5-5',effortLevel:'low',
    ...signedIn&&token?{env:{CLAUDE_CODE_OAUTH_TOKEN:token,...claudeEnv}}:{}},null,2)+'\n',{mode:0o600});
};
/** Settings that every Claude Code started from now on reads: an address nobody answers at makes Claude unreachable. */
const setClaudeEnv=values=>{claudeEnv=values;chatSettings(true);};
// With --window the owner's shell finds the run through this command. An installed Crucible keeps its own.
const ownerCommand=join(homedir(),'.local','bin','crucible'),shimMark='# day-in-the-life run';
const ownShim=()=>{
  try{return lstatSync(ownerCommand).isFile()&&readFileSync(ownerCommand,'utf8').split('\n')[1]===shimMark;}
  catch(error){if(error.code==='ENOENT')return true;throw error;}
};
if(input.window&&!ownShim())throw Error(`--window writes ${ownerCommand}, which belongs to an installed Crucible. Run it as a user without one.`);
const signOut=()=>{chatSettings(false);rmSync(chatDir,{recursive:true,force:true});if(input.window&&ownShim())rmSync(ownerCommand,{force:true});};
if(chatOn){
  chatSettings(true);
  // An interrupted run leaves no sign-in and no chat behind; its state stays for --resume.
  for(const [signal,code] of [['SIGINT',130],['SIGTERM',143],['SIGHUP',129]])process.once(signal,()=>{stopChat(signal);signOut();process.exit(code);});
}
// The chat's terminal in the Herdr window, with --window; otherwise a background terminal named after the chat.
let terminal;
const app=async(name,args)=>{try{return JSON.parse(execFileSync('herdr-app',['do',name,...Object.entries(args).flatMap(([key,value])=>['--'+key,String(value)])],
  {encoding:'utf8',stdio:['ignore','pipe','pipe']})||'null');}catch(error){note(`herdr-app ${name}: ${String(error.stderr||error).trim().slice(0,200)}`);}};
const spaces=()=>{try{return JSON.parse(execFileSync('herdr-app',['ls'],{encoding:'utf8',stdio:['ignore','pipe','pipe']})).spaces;}catch{return [];}};
const tabs=()=>spaces().flatMap(space=>space.tabs??[]);
const windowOpen=()=>{try{execFileSync('herdr-app',['ls'],{stdio:'ignore'});return true;}catch{return false;}};
/** The owner opens Herdr. Its own process, as from a desktop icon: it outlives nothing but the power. */
const openWindow=async()=>{
  if(windowOpen())return;
  spawn('herdr-app',[],{detached:true,stdio:'ignore',env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^CRUCIBLE_/.test(name)))}).unref();
  for(let tries=0;tries<60&&!windowOpen();tries++)await delay(1000);
  if(!windowOpen())throw Error('The Herdr window did not open.');
  note('owner opened the Herdr window');
};
const type=text=>hc('send',terminal??chatName,text);
const screen=()=>hc('read',terminal??chatName).split('\n').slice(-60).join('\n');
/** The recorded chat of a superagent, and whether Crucible can reach it now. */
const chatOf=name=>{const queue=new WatchQueue(state);try{return queue.connectedChats().find(item=>item.name===name);}finally{queue.close();}};
/** Starts the owner's Claude Code chat for scout (Haiku, low effort, its own permissions skipped) and has it connect. */
const startChat=async label=>{
  if(!chatOn)return;
  shim();
  // The chat process does not name the state, or a power-off would count it as the run's; its `crucible` wrapper does, as the worker's
  // launch environment must match for an answer.
  const chatEnv={...env,PATH:`${join(chatDir,'bin')}:${process.env.PATH}`,CRUCIBLE_SUPERAGENT_TOKEN:identities.get('scout').token};
  delete chatEnv.CRUCIBLE_STATE;delete chatEnv.CRUCIBLE_DEFAULT_STATE;
  const script=join(chatDir,'chat.sh');
  writeFileSync(script,'#!/bin/sh\ncd "$(dirname "$0")"\n'+Object.entries(chatEnv).map(([key,value])=>`export ${key}='${String(value).replaceAll("'","'\\''")}'`).join('\n')+
    `\nexec claude -n ${chatName} --model claude-haiku-5-5 --effort low --dangerously-skip-permissions\n`,{mode:0o700});
  if(input.window){
    // The owner's way: a shell in a Herdr tab, the chat started in it. `crucible` on their PATH opens the chat again after a restart.
    // A superagent that Crucible wakes calls it too, with its own credential, which stays.
    writeFileSync(ownerCommand,`#!/bin/sh\n${shimMark}\n`+Object.entries(chatEnv).map(([key,value])=>
      (key==='CRUCIBLE_SUPERAGENT_TOKEN'?`[ -n "$${key}" ] || `:'')+`export ${key}='${String(value).replaceAll("'","'\\''")}'`).join('\n')+
      `\nexec '${join(chatDir,'bin','crucible')}' "$@"\n`,{mode:0o700});
    await openWindow();
    if(terminal)await app('terminal.kill',{terminal});
    const before=new Set(tabs().flatMap(tab=>(tab.terminals??[]).map(item=>item.terminal)));
    // Herdr's first tab starts a space.
    await app(spaces().length?'tab.new':'space.new',{folder:chatDir});
    for(let tries=0;tries<20&&(!terminal||before.has(terminal));tries++){
      await delay(1000);
      terminal=tabs().flatMap(tab=>(tab.terminals??[]).map(item=>item.terminal)).find(item=>!before.has(item));
    }
    if(!terminal)throw Error('Herdr opened no tab for the chat.');
    hc('send',terminal,script);
  }else{
    hc('kill',chatName);hc('rm',chatName);
    // Herdr Core starts terminals with its own login environment, so the script carries the chat's environment itself.
    execFileSync('hc',['run','--bg','--name',chatName,'--no-parent','--outlive-parent','--cwd',chatDir,script],{stdio:'ignore'});
  }
  // First-start screens: theme, safety note, folder trust (whose default is No), bypass-permissions confirmation.
  for(let tries=0;tries<20;tries++){
    await delay(3000);
    const shown=screen();
    if(/Trust this folder|trust this folder/.test(shown)){hc('keys',terminal??chatName,'down','enter');continue;}
    if(/Bypass Permissions mode/i.test(shown)&&/Yes, I accept/.test(shown)){hc('keys',terminal??chatName,'down','enter');continue;}
    if(/enter to (?:continue|confirm)|Press Enter/i.test(shown)){hc('keys',terminal??chatName,'enter');continue;}
    if(/\? for shortcuts|bypass permissions on/i.test(shown))break;
  }
  // The registration still names the chat of the day before: only a new session is this one.
  const recorded=()=>{try{return chatOf('scout')?.session;}catch{}};
  const earlier=recorded();
  // The version before the update may not find the chat's session by itself, so the owner names it.
  const ask=`You are the Crucible superagent "scout" for project day, in the owner's chat. Run this command once now: crucible superagent connect --session ${chatName} --accept-messages --as scout --json `+
    'Then wait. Each message that starts with "Crucible:" is from Crucible: handle it with your crucible skills (brief, claim, answer, recheck as scout; use --as scout on every crucible command), keep each change minimal, and reply in one short line. Do not ask me questions; decide as the skills recommend.';
  type(ask);
  // A chat that opens without first-start screens can drop what is typed before it is ready.
  await delay(5000);
  if(!screen().includes('You are the Crucible superagent'))type(ask);
  for(const end=Date.now()+240_000;Date.now()<end;await delay(10_000)){
    const now=recorded();
    if(now&&now!==earlier){note(`${label}: superagent chat ${chatName} connected`);return;}
  }
  finding(`${label}: the superagent chat did not connect within 4 min: ${screen().trim().split('\n').slice(-8).join(' | ').slice(0,600)}`);
};
const stopChat=label=>{if(chatOn){hc('kill',terminal??chatName);hc('rm',terminal??chatName);terminal=undefined;note(`${label}: superagent chat stopped`);}};
/** Whether the current chat's process is there. */
const chatRuns=()=>{const own=chatOf('scout')?.process;if(!own)return false;try{process.kill(Number(own.split(' ')[0]),0);return true;}catch{return false;}};
/** Asks the chat something and returns the first line of its transcript since then that matches. */
const askChat=async(text,pattern,limitMs=180_000)=>{
  const since=Date.now();
  type(text);
  for(const end=since+limitMs;Date.now()<end;await delay(5000)){
    // The question itself is in the transcript as well, so only the chat's own words count.
    const said=chatText(since).split('\n').filter(line=>{try{return JSON.parse(line).type==='assistant';}catch{return false;}}).join('\n');
    const match=pattern.exec(said);
    if(match)return match[1]??match[0];
  }
};

/** The owner's view at a checkpoint, as the dashboard serves it, for the portal walk's --live mode. */
const {withSuperagentDashboard}=await import(from('src/dashboard/dashboard-superagent.ts'));
const {withStallNotices}=await import(from('src/dashboard/dashboard-stall-view.ts'));
const {readDashboardProject}=await import(from('src/dashboard/dashboard-project.ts'));
let captured=input.capture&&existsSync(input.capture)?readdirSync(input.capture).filter(name=>name.endsWith('.json')).length:0;
const capture=async(label,phone=false)=>{
  if(!input.capture)return;
  mkdirSync(input.capture,{recursive:true});
  try{
    const view=await data.refresh(),queue=new WatchQueue(state);
    try{
      const superagent=queue.superagents.snapshot(Date.now(),[...view.needsYou,...view.running,...view.drafts,...view.history].map(goal=>goal.id));
      const projectDetails={};
      for(const id of projects.keys())try{projectDetails[id]=await readDashboardProject(state,id,{view});}catch(error){projectDetails[id]={problem:String(error).slice(0,200)};}
      writeFileSync(join(input.capture,`${String(++captured).padStart(2,'0')}.json`),
        JSON.stringify({label,phone,view:{...withStallNotices(withSuperagentDashboard(view,superagent),queue.openStalls()),superagent,projectDetails}}));
      note(`captured the owner's view: ${label}`);
    }finally{queue.close();}
  }catch(error){note(`capture ${label} failed: ${String(error).slice(0,300)}`);}
};
// A checkpoint taken the first time its condition holds while the run drives goals (a question waiting, a held ticket).
const pending=[];
const captureWhen=(label,condition,phone=false)=>pending.push({label,condition,phone});
// Something the owner does the first time the page offers it; the action gets what `find` returned.
const chances=[];
const onChance=(find,act)=>chances.push({find,act});
const onPoll=async({view})=>{
  for(const item of [...pending])if(item.condition(view)){pending.splice(pending.indexOf(item),1);await capture(item.label,item.phone);}
  for(const item of [...chances]){const found=item.find(view);if(found){chances.splice(chances.indexOf(item),1);await item.act(found);}}
};

/** The id of a labelled goal's newest request (a continuation replaces it). */
const goalId=label=>{const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});try{return latest(store,goals.get(label))?.id;}finally{store.close();}};
/** Runs an owner command and records a refusal as a finding: each is a way the owner acts from their chat or terminal. */
const owner=async(args,label)=>{
  const result=await cli(args);
  if(result.status!==0)finding(`owner ${label} was refused: ${(result.stderr||result.stdout).trim().slice(0,500)}`);
  else note(`owner ${label}`);
  return result;
};
/** Waits until the labelled goal shows as running with a Developer or check step, or ends. */
const untilWorking=async label=>{
  for(const end=Date.now()+goalMs;Date.now()<end;await delay(5000)){
    const polled=await poll();progressing(polled.view);await unblock(polled);await onPoll(polled);
    const id=goalId(label),goal=polled.view.running.find(item=>item.id===id);
    if(goal&&/^(?:Developer|Checks)/.test(goal.step??''))return goal;
    if(polled.view.history.some(item=>item.id===id))return undefined;
  }
};
const replaceInstallation=async()=>{
  renameSync(installed,`${installed}-before-${Date.now()}`);
  cpSync(checkout,installed,{recursive:true,verbatimSymlinks:true});
  updated=true;saveRecord();
  note(`updated: ${installed} now holds ${checkout}`);
};
/** `crucible update` on Linux: the installation's files become the candidate's with goals in flight, which must replay there. */
const update=async()=>{
  if(installed===checkout||updated){
    note(updated?'the installation is already updated':'no --previous-checkout: the update step is skipped');
    if(resume==='update'){await startDashboard();await booted('resumed');}
    return;
  }
  // An update stops the dashboard and the worker only: the machine, Herdr Core, a working agent and the owner's chat stay up.
  const service=pid=>{try{return /src\/dashboard\.ts|\/(?:worker-supervisor|runner)-[0-9a-f-]+\.mjs/.test(readFileSync(`/proc/${pid}/cmdline`,'utf8').replaceAll('\0',' '));}catch{return false;}};
  const services=()=>[...owned()].filter(service);
  for(const pid of services())try{process.kill(pid,'SIGTERM');}catch{}
  for(let tries=0;services().length&&tries<30;tries++)await delay(1000);
  for(const pid of services())stop(pid);
  await replaceInstallation();
  await startDashboard();
  // `crucible update` starts the worker it stopped. The dashboard leaves a worker that was stopped on request alone.
  const running=(await poll()).view.running[0];
  if(running)await cli(['run','--intake',running.id]);
  await booted('after the update');
};
const actions={pause:0,cancel:0,remove:0,notices:0};

/** Day 1: work in two projects at once, conflicting requirements, a review rule, a cost budget, and the owner's own commands. */
const day1=async full=>{
  note(`comprehensive storyline (${input.size}) day 1`);
  await startChat('day 1');
  await capture('morning (day 1)',true);
  captureWhen('question waiting (day 1)',view=>view.needsYou.length>0);
  await intake('subtract','Add subtract(a, b) to src/math.mjs, exported next to add, with a node:test test in test/math.test.mjs.','scout');
  await intake('readme','Add a README.md with a short Usage section that shows add(2, 3) returning 5.');
  await intake('repeat','Add repeat(text, n) to src/text.mjs that repeats text n times, with a node:test test.','porter',sideProject);
  // Conflicting requirements: the request contradicts a test it may not change, so somebody has to be asked.
  await intake('conflict','Change add(a, b) in src/math.mjs so that add(2, 3) returns 6. Do not edit test/math.test.mjs.','scout');
  // REVIEW.md asks for a JSDoc comment on every new exported function; the request does not mention it.
  await intake('multiply','Add multiply(a, b) to src/math.mjs with a node:test test.','scout');
  if(full){
    await intake('strings','Add src/strings.mjs with two independent functions, planned as two tickets: capitalize(text) and reverse(text), each with its own node:test test file.','scout');
    await intake('divide','Once subtract(a, b) is delivered, add divide(a, b) to src/math.mjs that throws a RangeError when b is 0, with tests for both cases.','scout');
  }
  await capture('parallel work (day 1)');
  await driveUntil(['subtract','readme','repeat','conflict','multiply',...full?['strings','divide']:[]],ended);
  await capture('evening (day 1)');
};

/** Day 2 begins: the boot digest, two requests, and a message to a working goal. */
const day2=async()=>{
  note('day 2: boot');
  await startDashboard(true);
  await booted('day 2 boot');
  await startChat('day 2');
  if(chatOn){
    await wait(90_000,true);
    if(!/Crucible: resume for scout, away since/.test(chatText(started)))finding('day 2: the reconnected superagent chat got no "Crucible: resume" digest after the night');
    else note('day 2: the chat got the resume digest');
  }
  await capture('morning (day 2)');
  captureWhen('question waiting (day 2)',view=>view.needsYou.length>0,true);
  await intake('jsdoc','Add a JSDoc comment to every exported function in src/math.mjs.','scout');
  await intake('dropped','Add a CHANGELOG entry for every function in src/math.mjs.');
  await capture('work in progress (day 2)');
  const working=await untilWorking('jsdoc');
  if(!working)finding('jsdoc never reached its Developer or checks, so the update could not run with a goal in flight');
};
/** Day 2 goes on: the update with goals in flight, a goal cancelled and one paused after it, and a stale start grant. */
const day2Update=async full=>{
  await update();
  if(resume==='update')await startChat('day 2');
  // Until the new worker answered, the dashboard cannot read the goals that were in flight.
  await driveUntil(['jsdoc'],state=>state!=='unknown',5*60_000);
  await capture('after the update (day 2)',true);
  // The owner changes their mind about one goal before it delivers. A goal that is still being planned or started refuses that.
  const dropped=goalId('dropped');
  for(const end=Date.now()+5*60_000;;await delay(10_000)){
    const result=await cli(['cancel','--intake',dropped]);
    if(result.status===0){actions.cancel++;note(`owner cancelled ${dropped}`);break;}
    if(!/no acknowledged Temporal run|still being planned/.test(result.stderr)||Date.now()>end){finding(`owner cancel ${dropped} was refused: ${result.stderr.trim().slice(0,500)}`);break;}
  }
  // The Factory-wide `crucible pause` is part of the Windows installer; here the owner pauses one goal.
  const control=async(action,id)=>{
    const result=await ownerWay({id},{},{action});
    if(result.status!==0)finding(`owner ${action} ${id} was refused: ${(result.stderr||result.stdout).trim().slice(0,500)}`);
    else note(`owner ${action} ${id}`);
    return result;
  };
  const paused=goalId('jsdoc');
  if(!(await data.refresh()).running.some(goal=>goal.id===paused))note('jsdoc ended before the owner could pause it: the pause is skipped');
  else if((await control('pause',paused)).status===0){
    actions.pause++;
    await wait(45_000,true);
    await capture('goal paused (day 2)');
    await control('resume',paused);
  }
  await driveUntil(['jsdoc'],ended);
  if(chatOn){
    // The owner gives the chat a name that points at another superagent; the chat must still know which one it is (#1043).
    type('/rename porter-notes');
    await delay(5000);
    const identity=await askChat('Which Crucible superagent identity does this chat have? Find it out with a crucible command, do not guess from names. Answer with exactly one line: IDENTITY=<name>',/IDENTITY=([a-z][\w-]*)/);
    if(identity==='scout')note('the renamed chat knows it is scout');
    else finding(`the chat renamed to porter-notes said it is ${identity??'nothing within 3 min'}, not scout (#1043)`);
  }
  if(input.window)await owner(['superagent','reopen','on'],'reopen on');
  // A requirement in passing, which planning can drop: the final review has the owner's own words (#1076). verifyDelivered() runs it.
  await intake('average','Add average(numbers) to src/math.mjs with a node:test test. It takes a list and returns the mean. By the way, some of our lists are empty and I want 0 for those.','scout');
  // A delivered goal changes the checks, so the start-only grant goes stale and the owner re-approves it.
  await intake('lint-check','In crucible.json, add a check named "syntax" that runs node --check src/math.mjs. Keep the other checks.','scout');
  if(full)await intake('trim','Add trim(text) to src/text.mjs that removes surrounding spaces, with a node:test test.','porter',sideProject);
  if((await driveUntil(['lint-check','average',...full?['trim']:[]],ended))[0]==='delivered'){
    await wait(60_000,true);
    const refused=await cli(['intake',project,file('request.txt','Add a JSDoc comment to add(a, b).'),'--json'],'starter');
    if(refused.status===0)finding('superagent starter (start grant only) opened a request after the delivered checks change');
    else note('stale start grant refused the next request: '+refused.stderr.trim().slice(0,200));
    await must(['superagent','permissions','starter','--grant','start','--project','day']);
    await must(['superagent','permissions','scout','--grant','start','--project','day']);
    note('owner re-approved the start grants');
  }
  if(full){
    // The worker crashes in the middle of a goal; the dashboard brings it back and the goal goes on.
    await intake('clamp','Add clamp(value, low, high) to src/math.mjs with a node:test test.','scout');
    if(await untilWorking('clamp')){
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      try{const pid=store.runnerOwner()?.pid;if(pid&&owned().has(pid)&&stop(pid))note(`worker ${pid} crashed on purpose`);}finally{store.close();}
      await booted('after the crash');
    }
    await driveUntil(['clamp'],ended);
  }
  await capture('evening (day 2)');
};

/** Day 3: work starts while the chat is away, owner notices are read, and a finished project is removed and registered again. */
const day3=async full=>{
  note('day 3: boot');
  await startDashboard(true);
  await booted('day 3 boot');
  await intake('square','Add square(x) to src/math.mjs with a node:test test.','scout');
  await wait(90_000,true);
  await capture('superagent chat away (day 3)',true);
  if(input.window&&lostChat){
    await openWindow();
    let back=false;
    for(const end=Date.now()+180_000;!back&&Date.now()<end;await delay(5000)){await poll();back=chatRuns();}
    const now=chatOf('scout'),tab=tabs().find(item=>item.terminals?.some(pane=>pane.terminal===now?.terminal));
    if(!back)finding(`day 3: the superagent chat did not come back within 3 min of opening Herdr (#1063): ${(await cli(['superagent','reopen'])).stdout.trim().slice(0,400)}`);
    else{
      terminal=now.terminal;
      if(now.session!==lostChat.session)finding(`day 3: Herdr opened another conversation (${now.session}) than the lost one (${lostChat.session})`);
      if(tab?.name!=='🔥 day superagent')finding(`day 3: the chat's tab is named "${tab?.name}", not "🔥 day superagent"`);
      note(`day 3: the chat came back by itself in tab "${tab?.name}"`);
    }
    if(!back)await startChat('day 3');
  }else await startChat('day 3');
  await driveUntil(['square'],ended);
  // Notices of actions a superagent took under owner authority are the owner's record until marked handled.
  {
    const queue=new WatchQueue(state);
    let notices=[];
    try{notices=queue.superagents.snapshot(Date.now(),[],false,true).events.filter(item=>item.status!=='handled'&&item.event.kind==='banner'&&
      /^Action log entry #\d+: Superagent \S+ used owner authority/.test(String(item.event.detail??'')));}finally{queue.close();}
    for(const item of notices.slice(0,3))if((await owner(['notify','handled',item.event.id,'--reason','Seen in the day-in-the-life run.'],`notify handled ${item.event.id}`)).status===0)actions.notices++;
    if(!notices.length)note('no owner-authority notices were open to mark handled');
  }
  if((await owner(['project','remove','side','--confirm','side','--json'],'remove project side')).status===0){
    actions.remove++;
    // The removal took the project's goals with it.
    for(const label of ['repeat','trim'])goals.delete(label);
    saveRecord();
    await capture('project side removed (day 3)');
    await must(['config',sideProject,'--json']);
    const store=new FactoryStore(join(state,'factory.sqlite'));
    try{store.registerProject((await import(from('src/project/project.ts'))).loadProject(sideProject));}finally{store.close();}
    await owner(['superagent','permissions','porter','--grant','start,recheck,answer,amend','--project','side'],'grant porter project side again');
    await owner(['superagent','permissions','porter','--grant','owner','--project','side'],'grant porter owner authority again');
    if(full){
      await intake('side-again','Add a node:test test that shout("") returns "!".','porter',sideProject);
      await driveUntil(['side-again'],ended);
    }
  }
  await folderNames();
  if(full&&chatOn)await waking();
  await verifyDelivered();
  await capture('evening (day 3)',true);
};

/** Two folders of one name are two projects, a renamed folder keeps its project, and an unknown project is refused (#1045, #1046). */
const folderNames=async()=>{
  const at=(...parts)=>join(root,'clients',...parts);
  const init=async cwd=>{
    mkdirSync(cwd,{recursive:true});
    writeFileSync(join(cwd,'package.json'),JSON.stringify({name:'shop',private:true,type:'module',scripts:{test:'node --test'}})+'\n');
    execFileSync('git',['init','-q','-b','main'],{cwd,env});execFileSync('git',['add','-A'],{cwd,env});execFileSync('git',['commit','-q','-m','Shop'],{cwd,env});
    const result=await cli(['init',cwd,'--check','test=node --test']);
    if(result.status!==0)finding(`crucible init ${cwd} was refused: ${(result.stderr||result.stdout).trim().slice(0,500)}`);
    try{return JSON.parse(readFileSync(join(cwd,'crucible.json'),'utf8')).id;}catch{return undefined;}
  };
  const first=await init(at('a','shop')),second=await init(at('b','shop'));
  if(!first||!second||first===second)finding(`two folders named shop got the project IDs ${first} and ${second} (#1045)`);
  else note(`two folders named shop are the projects ${first} and ${second}`);
  renameSync(at('a','shop'),at('a','store'));
  const synced=await cli(['setup','sync'],undefined,at('a','store'));
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{
    const path=store.project(first).configFile;
    if(synced.status!==0||!String(path).includes(at('a','store')))finding(`setup sync did not move project ${first} to its renamed folder: ${(synced.stderr||synced.stdout).trim().slice(0,400)} (${String(path).slice(0,200)})`);
    else note(`project ${first} moved with its renamed folder`);
  }finally{store.close();}
  const ghost=await cli(['superagent','install','ghost','--tool','claude','--project','no-such-project','--json']);
  if(ghost.status===0)finding('superagent install accepted a project that does not exist (#1046)');
  else note('an unknown project is refused: '+(ghost.stderr||ghost.stdout).trim().slice(0,200));
};

/** A superagent without a chat is woken for a hold, by the dashboard, with the real CLI (#1056). */
const waking=async()=>{
  const directory=join(homedir(),'lookout-'+randomUUID().slice(0,6));
  mkdirSync(directory,{recursive:true,mode:0o700});
  await owner(['superagent','install','lookout','--tool','claude','--project','side','--launcher','auto','--launcher-cwd',directory,'--','--model','claude-haiku-5-5','--effort','low','--dangerously-skip-permissions'],'install lookout with automatic waking');
  await must(['superagent','permissions','lookout','--grant','start,recheck,answer,amend','--project','side']);
  await must(['superagent','permissions','lookout','--grant','owner','--project','side']);
  await owner(['superagent','pause','porter'],'pause porter');
  wakesAlone.add('lookout');
  // It contradicts a test it may not change, so somebody has to be asked.
  await intake('woken','Change shout(text) in src/text.mjs so that shout("hi") returns "hi!". Do not edit test/text.test.mjs.',undefined,sideProject);
  await driveUntil(['woken'],ended);
  const queue=new WatchQueue(state);
  try{
    const handled=queue.superagents.snapshot(Date.now(),[],false,true).events.filter(item=>item.event.goal===goals.get('woken')&&item.event.kind==='needs-owner');
    note(`events of the woken goal: ${handled.map(item=>`${item.status} by ${item.handledBy??item.claim?.name??'?'}`).join(', ')||'none'}`);
  }finally{queue.close();}
};

/** Whether a claim about a module of the target branch is true there. */
const holdsOnMain=(label,module,claim)=>{
  const path=join(root,'tmp',`${label}-${randomUUID()}.mjs`);
  writeFileSync(path,git('show',`main:src/${module}.mjs`));
  const names=[...new Set(claim.match(/\b(?:add|subtract|multiply|average|square|divide|clamp|capitalize|reverse)\b/g))];
  return execFileSync(process.execPath,['--input-type=module','-e',`import {${names}} from ${JSON.stringify(pathToFileURL(path).href)};console.log(${claim});`],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()==='true';
};

/** Delivered has to be true: the run calls what each delivered goal added, on the target branch (#1076 for average). */
const verifyDelivered=async()=>{
  const claims={subtract:['math','subtract(5,3)===2'],multiply:['math','multiply(4,3)===12'],average:['math','average([1,2,3])===2&&average([])===0'],square:['math','square(-3)===9'],
    divide:['math','divide(6,3)===2&&(()=>{try{divide(1,0);return false;}catch(error){return error instanceof RangeError;}})()'],clamp:['math','clamp(5,0,3)===3&&clamp(-1,0,3)===0&&clamp(2,0,3)===2'],
    strings:['strings','capitalize("ab")==="Ab"&&reverse("ab")==="ba"']};
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true}),view=await data.refresh();
  try{
    for(const [label,[module,claim]] of Object.entries(claims)){
      if(!goals.has(label)||view.history.find(goal=>goal.id===latest(store,goals.get(label))?.id)?.state!=='delivered')continue;
      let right=false,problem='';
      try{right=holdsOnMain(label,module,claim);}
      catch(error){problem=String(error.stderr??error).trim().split('\n').slice(-3).join(' ').slice(0,300);}
      if(right)note(`${label}: delivered and true (${claim.slice(0,80)})`);
      else finding(`${label} is Delivered but ${claim} is false on main ${problem}`);
    }
  }finally{store.close();}
};

const night=async(label,ms)=>{
  // Once chats reopen with Herdr, the power takes the chat as well: nobody closes it.
  if(input.window&&updated&&chatRuns()){
    lostChat=chatOf('scout');
    await powerOff();
    const own=Number(lostChat.process.split(' ')[0]);
    if(chatRuns())stop(own);
    terminal=undefined;
    note(`${label}: the chat (${lostChat.session}) was lost with the power`);
    await wait(ms,false);
    return;
  }
  if(input.window&&updated)finding(`${label}: Crucible has no running process on record for the connected chat, so Herdr could not open it again after a restart (#1088)`);
  stopChat(label);
  await powerOff();
  await wait(ms,false);
};
/** The owner registers a project, as `crucible init` or a first intake would. */
const {loadProject}=await import(from('src/project/project.ts'));
const register=path=>{const store=new FactoryStore(join(state,'factory.sqlite'));try{store.registerProject(loadProject(path));}finally{store.close();}};
const readStore=use=>{const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});try{return use(store);}finally{store.close();}};
const later=week({note,finding,cli,must,owner,intake,driveUntil,poll,progressing,unblock,onPoll,untilWorking,goalId,wait,capture,captureWhen,onChance,booted,startDashboard,
  startChat,owned,stop,install,actors,projects,goals,file,env,root,input,register,saveRecord,data,readStore,setClaudeEnv,ended,night,nightMs,wakesAlone});
async function comprehensive(){
  if(process.platform==='win32')throw Error('--comprehensive runs in a Linux development container.');
  const full=input.size==='full';
  const first=Number(/^day-([4-6])$/.exec(resume??'')?.[1]??0),last=Math.max(Number(input.days),first);
  if(first){
    if(input['update-first']){updated=false;await replaceInstallation();}
    for(let day=first;day<=last;day++){
      await later['day'+day]();
      if(day<last)await night('night '+day,nightMs);
    }
    return;
  }
  saveRecord();
  if(!resume){await day1(full);await night('night',nightMs);}
  if(!resume||resume==='day-2')await day2();
  if(resume!=='day-3'){await day2Update(full);await night('night 2',Math.min(nightMs,5*60_000));}
  await day3(full);
  const labels=[...goals.keys()].filter(label=>label!=='dropped'),states=await driveUntil(labels,ended,10*60_000);
  // The owner's answer to the contradiction in conflict and woken can also be to leave everything as it is (#1042).
  const settled=(label,reached)=>reached==='delivered'||['conflict','woken'].includes(label)&&reached==='finished';
  labels.forEach((label,index)=>{if(!settled(label,states[index]))finding(`${label} (${goals.get(label)}) ended ${states[index]}, not delivered`);});
  if(states[labels.indexOf('conflict')]==='finished'&&!holdsOnMain('conflict','math','add(2,3)===5'))finding('conflict ended with nothing delivered, but add(2, 3) on main is no longer 5');
  for(let day=4;day<=last;day++){await night('night '+(day-1),nightMs);await later['day'+day]();}
}

try{
  if(input.comprehensive)await comprehensive();
  else{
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
  await startDashboard(true);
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
  }
}catch(error){
  finding('the run stopped: '+(error?.stack??error));
}finally{
  await poll().catch(()=>{});
  if(input.comprehensive)stopChat('run ended');
  await powerOff();
  // The run's records stay on disk; the sign-in and the chat's start script do not.
  if(chatOn)signOut();
  // Workflows still open in the namespace end with the run, so nothing keeps working (or spending) after it.
  try{
    const {Connection,Client}=await import(pathToFileURL(createRequire(join(checkout,'package.json')).resolve('@temporalio/client')).href);
    const connection=await Connection.connect({address:input.address});
    try{
      const client=new Client({connection,namespace:input.namespace}).workflow;
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      // Goals of a project that someone else added to this Crucible are theirs: they go on when it starts again.
      const mine=new Set([...projects.keys(),'day']);
      let admissions;try{admissions=store.intakes().filter(item=>mine.has(item.project)).map(item=>item.temporalAdmission).filter(item=>item?.runId);}finally{store.close();}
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
    tokens:{total:Object.values(usage).reduce((sum,item)=>sum+item.tokens,0)+chatTokens(),byGoal:usage,chat:chatTokens(),unreported},
    ...input.comprehensive?{storyline:{size:input.size,chat:chatOn,update:updated,actions}}:{},
    questions:{raised:Object.fromEntries(Object.entries(asked).map(([kind,places])=>[kind,places.size])),notRaised:kindsNotMet(asked)},graph,findings,timeline};
  writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(`\n${findings.length} finding(s), ${report.tokens.total} tokens. Report: ${join(root,'report.json')}`);
  process.exitCode=findings.length?1:0;
}

export {};
