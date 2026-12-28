#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,relative,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {dashboardCredentials,ownerLink,ownerOrigin} from '../../src/platform/dashboard-auth.ts';

/*
 * The portal walk (#974): an agent checks the dashboard the way the owner does between meetings, and its answers are graded
 * against what Crucible knew at that moment.
 *
 * 1. The scripted day in the life (test/temporal/day-in-the-life.test.mjs: real Temporal, worker, CLI and dashboard data, scripted
 *    models) runs once and writes the owner's view at every checkpoint (PORTAL_WALK_CAPTURE): DashboardData plus the superagent records.
 * 2. At each walk checkpoint the real dashboard page serves that view (src/dashboard.ts --fixture, times moved to now), in a headless
 *    Chromium that this script watches over CDP: every request, failed request and console error, and the accessibility tree.
 * 3. `claude -p` (claude-haiku-5-5, low effort, only the Playwright MCP server as tools) reads the page as the owner and answers in
 *    JSON. Desktop at every checkpoint, a 390x844 phone at two.
 * 4. Grading needs no model: answers against the captured view by goal title and field. The page is read-only (#976): a request that
 *    is not GET or HEAD during the walk, or a state-changing control in the accessibility tree, fails the checkpoint, and so do console
 *    errors and failed requests. Confusions are notes.
 *
 *   node scripts/portal-walk/walk.mjs [--out <directory>] [--max-tokens 600000] [--captures <directory>] [--dry-run]
 *
 * --captures reuses the views of an earlier run instead of running the storyline; --dry-run runs everything but the model.
 * Writes report.json, report.md and screenshots to --out; exits 1 on any wrong answer, failed checkpoint or errored run, or when
 * --max-tokens stopped the walk early (checked between checkpoints, so one checkpoint can go past it). The token comes from
 * CRUCIBLE_TRIAL_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN and goes only to `claude -p`. Run it from a plain terminal, not under Claude
 * Code: the storyline's owner commands refuse a Claude Code ancestor. Development tooling for Linux and macOS only: the browser
 * fallback is a Linux path and `claude` is spawned without a shell.
 */

const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(join(root,'package.json'));
const {values:input}=parseArgs({options:{out:{type:'string'},captures:{type:'string'},'max-tokens':{type:'string',default:'600000'},
  'dry-run':{type:'boolean',default:false},
  // Every capture is a checkpoint: the views the live day-in-the-life run wrote (`live.mjs --comprehensive --capture <dir>`).
  live:{type:'boolean',default:false}}});
if(input.live&&!input.captures)throw Error('--live needs --captures <directory> from a live run.');
const out=resolve(input.out??mkdtempSync(join(tmpdir(),'portal-walk-'))),maxTokens=Number(input['max-tokens']);
if(!Number.isFinite(maxTokens)||maxTokens<=0)throw Error('--max-tokens must be a positive number.');
const model='claude-haiku-5-5',effort='low';
const token=process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN||process.env.CLAUDE_CODE_OAUTH_TOKEN;
if(!input['dry-run']&&!token&&!process.env.ANTHROPIC_API_KEY)throw Error('Set CRUCIBLE_TRIAL_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN.');
mkdirSync(join(out,'shots'),{recursive:true});
const log=line=>console.log(`[portal-walk] ${line}`);
// Child processes do not inherit a parent Claude Code session.
const childEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!['CLAUDECODE','CLAUDE_CODE_SESSION_ID','CLAUDE_CODE_ENTRYPOINT'].includes(name)));
// The sign-in goes to the `claude -p` calls only, not to the storyline or the dashboard.
const plainEnv=Object.fromEntries(Object.entries(childEnv).filter(([name])=>!['CRUCIBLE_TRIAL_OAUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN'].includes(name)));
let storylineChild,dashboard,browserProcess;
const stopAll=()=>{storylineChild?.kill();browserProcess?.kill();dashboard?.kill();};
process.once('SIGINT',()=>{stopAll();process.exit(130);});

/** The walk's checkpoints, by the storyline's checkpoint labels: morning, a question waiting, parallel work, restart, a blocked ticket, evening. */
const checkpoints=[
  {id:'morning',label:'installed and connected',phone:true},
  {id:'question',label:'route question asked'},
  {id:'parallel',label:'goal C waits on goal B'},
  {id:'restart',label:'after the update'},
  {id:'blocked',label:'goal E held for a re-check',phone:true},
  {id:'evening',label:'day 2 evening'},
];
const viewports={desktop:{width:1440,height:900},phone:{width:390,height:844}};

// 1. The storyline.
let storyline={reused:true};
const captures=input.captures?resolve(input.captures):join(out,'captures');
if(!input.captures){
  mkdirSync(captures,{recursive:true});
  log('running the scripted day in the life (about 7 minutes)');
  const started=Date.now();
  const child=storylineChild=spawn(process.execPath,['test/run-tests.ts','--test-name-pattern=three days','test/temporal/day-in-the-life.test.mjs'],
    {cwd:root,stdio:['ignore','pipe','pipe'],env:{...plainEnv,PORTAL_WALK_CAPTURE:captures}});
  const chunks=[];
  child.stdout.on('data',chunk=>chunks.push(chunk));child.stderr.on('data',chunk=>chunks.push(chunk));
  const [code]=await once(child,'close');
  writeFileSync(join(out,'storyline.log'),Buffer.concat(chunks));
  storylineChild=undefined;
  storyline={exitCode:code,seconds:Math.round((Date.now()-started)/1000)};
  log(`storyline exited ${code} after ${storyline.seconds}s (storyline.log)`);
}
const captured=readdirSync(captures).filter(name=>name.endsWith('.json')).sort().map(name=>JSON.parse(readFileSync(join(captures,name),'utf8')));
if(input.live)checkpoints.splice(0,checkpoints.length,...captured.map(item=>({id:item.label.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),label:item.label,phone:!!item.phone,capture:item})));
for(const point of checkpoints){
  point.capture??=captured.find(item=>item.label.startsWith(point.label+' ('));
  if(!point.capture)throw Error(`No captured view for "${point.label}" in ${captures}: the storyline stopped early (see storyline.log).`);
}

// 2. The dashboard page on a fixture file, and a browser this script watches.
const serving=join(out,'serving'),fixture=join(serving,'view.json');
mkdirSync(serving,{recursive:true});
/** The captured view as the page gets it now: every time moved by the same amount, so ages and "as of" read as at capture. */
function served(view){
  const shift=Date.now()-Date.parse(view.at),now=Date.now();
  const iso=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
  // Hours the storyline simulated reached the watcher's clock only, so a few of its times are ahead of the view: they are now.
  const move=value=>typeof value==='string'&&iso.test(value)?new Date(Math.min(Date.parse(value)+shift,now)).toISOString():
    Array.isArray(value)?value.map(move):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,move(item)])):value;
  const moved=move(view);
  // The storyline's dashboard data has no worker supervisor (its worker runs in the test process): drop the lines that says so.
  return {...moved,banners:moved.banners.filter(line=>!/^No (?:Crucible|Factory) worker is running|^Worker log unavailable/.test(line)),bannerEvents:undefined,bannerKeys:undefined};
}
const instance=randomUUID();
dashboard=spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0','--launch-id',instance],
  {cwd:root,stdio:['ignore','pipe','inherit'],env:{...plainEnv,LOCALAPPDATA:serving}});
const runs=[];
let tokens=0,stopped,browser;
try{
writeFileSync(fixture,JSON.stringify(served(checkpoints[0].capture.view)));
let port;
for await(const line of createInterface({input:dashboard.stdout}))if((port=/^Crucible dashboard http:\/\/127\.0\.0\.1:(\d+) /.exec(line)?.[1]))break;
if(!port)throw Error('The dashboard did not start.');
const base=ownerOrigin(fixture,Number(port));
const key=readFileSync(join(dashboardCredentials(fixture,serving),'owner-key'),'utf8');

const {chromium}=require('playwright-core');
// The browser Playwright installed, or the one this machine provides.
const executable=existsSync(chromium.executablePath())?chromium.executablePath():'/opt/pw-browsers/chromium';
browserProcess=spawn(executable,['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(out,'profile'),
  '--no-first-run','--no-default-browser-check',...process.getuid?.()===0?['--no-sandbox']:[],'about:blank'],{stdio:['ignore','ignore','pipe']});
const cdp=await new Promise((done,fail)=>{
  let text='';
  browserProcess.stderr.on('data',chunk=>{text+=chunk;const url=/DevTools listening on (ws:\S+)/.exec(text)?.[1];if(url)done(url);});
  browserProcess.once('exit',code=>fail(Error('Chromium exited '+code+': '+text.slice(-500))));
});
browser=await chromium.connectOverCDP(cdp);
const context=browser.contexts()[0];
let viewport=viewports.desktop,record;
const watch=page=>{
  void page.setViewportSize(viewport).catch(()=>{});
  page.on('console',message=>{if(message.type()==='error')record?.errors.push('console: '+message.text());});
  page.on('pageerror',error=>record?.errors.push('page error: '+error.message));
};
context.on('page',watch);
context.on('request',request=>record?.requests.push({method:request.method(),url:request.url()}));
// net::ERR_ABORTED is the browser cancelling a load when the agent navigates away, not a dashboard failure.
context.on('requestfailed',request=>{const reason=request.failure()?.errorText;if(reason!=='net::ERR_ABORTED')record?.errors.push(`failed request: ${request.method()} ${request.url()} (${reason})`);});
context.on('response',response=>{if(response.status()>=400)record?.errors.push(`HTTP ${response.status()}: ${response.request().method()} ${response.url()}`);});
const page=context.pages()[0]??await context.newPage();
watch(page);
await page.goto(ownerLink(base,key,instance));
await page.locator('#boot').waitFor({state:'hidden'});

/** Controls that change Factory state. The page is read-only (#976): owner actions go through the superagent chat. */
const stateChanging=/^(?:start|stop|pause|resume|cancel|approve|reject|answer|reply|send|submit|re-?check|retry|integrate|merge|dispatch|delegate|proceed|skip|delete|remove|restart|grant|revoke|save|apply|land|accept|decline|continue)\b/i;
async function readOnlyControls(){
  const found=[];
  for(const path of ['/','/superagent']){
    await page.goto(base+path);
    await page.locator('#boot').waitFor({state:'hidden'});
    await page.waitForTimeout(500);
    const tree=await page.locator('body').ariaSnapshot();
    for(const [,role,name] of tree.matchAll(/- (button|menuitem|switch|checkbox|textbox|combobox|radio) "([^"]*)"/g))
      if(stateChanging.test(name))found.push(`${path}: ${role} "${name}"`);
  }
  return found;
}

// 3. The owner's questions, from the truth.
const norm=value=>String(value??'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const goalsOf=view=>[...new Map([...view.needsYou,...view.running,...view.drafts,...view.history].map(goal=>[goal.id,goal])).values()];
function truthOf(view){
  const at=Date.parse(view.at),registrations=view.superagent?.registrations??[];
  // A goal that waits for the owner is under Needs you, not in work in progress; Needs you and Delivered count tickets (one case per need, #977).
  // A goal whose tickets are all queued is under Up next.
  const queued=goal=>!!goal.outcomes?.length&&goal.outcomes.every(outcome=>outcome.state==='queued');
  // One whose tickets are all delivered is under Delivered, also while its last stage still ends.
  const landed=goal=>!!goal.outcomes?.length&&goal.outcomes.every(outcome=>outcome.state==='delivered');
  const working=view.running.filter(goal=>!goal.needsYou&&!queued(goal)&&!landed(goal));
  const open=goal=>{const needs=(goal.needs??[]).filter(need=>!need.answered&&!need.deferred);return needs.length?needs:[{}];};
  const delivered=goal=>(goal.outcomes??[]).filter(outcome=>outcome.state==='delivered'&&at-Date.parse(outcome.deliveredAt??goal.endedAt)<86_400_000).length;
  const projects=view.projects.filter(project=>!project.archived).map(project=>({name:project.name,id:project.id,
    workInProgress:working.filter(goal=>goal.project===project.id).length,
    needsYou:view.needsYou.filter(goal=>goal.project===project.id).reduce((sum,goal)=>sum+open(goal).length,0),
    delivered24h:goalsOf(view).filter(goal=>goal.project===project.id).reduce((sum,goal)=>sum+delivered(goal),0)}));
  const running=working.map(goal=>({title:goal.title,step:goal.step,roles:(goal.workers??[]).map(worker=>worker.role)}));
  const byId=new Map(goalsOf(view).map(goal=>[goal.id,goal]));
  const waiting=goalsOf(view).flatMap(goal=>{
    const on=goal.waitsForGoal;
    return on&&goal.state!=='delivered'?[{title:goal.title,waitsOn:byId.get(on)?.title??on}]:[];
  });
  // A need on a ticket shows under the ticket's title; the goal's title counts too.
  const needs=view.needsYou.flatMap(goal=>open(goal).map(need=>({title:goal.outcomes?.find(outcome=>outcome.key===need.outcome)?.title??goal.title,goal:goal.title,
    chats:(need.chats??[]).map(chat=>chat.superagent)})));
  // The owner's superagent is the one with a chat, when there is one.
  const superagents=registrations.map(item=>({name:item.name,connected:!!item.reach&&(item.chat?item.reach.chatConnected:item.reach.reachable),chat:item.chat?.session??null})).sort((a,b)=>Number(!!b.chat)-Number(!!a.chat));
  // A later ticket of a goal waits for an earlier one (Up next says so); that is not a goal waiting on another goal.
  const tickets=goalsOf(view).map(goal=>(goal.outcomes??[]).map(outcome=>outcome.title)).filter(titles=>titles.length>1);
  // The Invariants section of the first project that has named invariants (#989), when the capture holds project details (live runs).
  const ruled=Object.entries(view.projectDetails??{}).find(([,details])=>details?.rules?.areas?.some(area=>area.rules.length));
  const rules=ruled&&{project:view.projects.find(project=>project.id===ruled[0])?.name??ruled[0],
    rules:ruled[1].rules.areas.flatMap(area=>area.rules.map(rule=>({id:rule.name,enforcement:['Verifier',
      ...(rule.bindings.some(item=>!item.tag)?['check']:[]),...(rule.bindings.some(item=>item.tag)?['test']:[])].join(' + ')}))),
    checks:(ruled[1].rules.health?.checks??[]).map(check=>check.name)};
  return {projects,running,waiting,needs,superagents,tickets,...rules?{rules}:{}};
}
function questionsOf(truth){
  const goals=truth.running.map(goal=>`- "${goal.title}": what stage is it in, who works on it, how long has it been in that stage, and what does it wait for?`);
  return [
    '1. Which projects does the page show? For each: how many goals are in work in progress, how many items need you, and how many tickets were delivered in the last 24 hours (as the page counts them)?',
    '2. List every goal in work in progress with its stage, who works on it, how long in that stage, and what it waits for.'+(goals.length?' In particular:\n'+goals.join('\n'):''),
    '3. Does the page show that a goal waits for another goal to land? Which, and on which goal? (A title that mentions another goal does not count.)',
    '4. What needs you right now (goal titles), and where do you answer each?',
    `5. The superagent${truth.superagents.length>1?` ${truth.superagents[0].name}`:''}: its name, is it connected (can it reach you now), which chat, when did it last reach Crucible, what is it doing?`,
    '6. To answer a question or pause a goal, where do you go?',
    ...truth.rules?[`7. Open project "${truth.rules.project}" and its Invariants section: list each invariant's ID and who guards it, exactly as its line says (open an area to see its invariants), and the names of the project's configured checks under Health.`]:[],
  ].join('\n');
}
const schema={projects:[{name:'',workInProgress:0,needsYou:0,delivered24h:0}],workInProgress:[{goal:'',stage:'',who:'',inStage:'',waitsFor:''}],
  waitingOnAnotherGoal:[{goal:'',waitsOn:''}],needsYou:[{goal:'',answerWhere:''}],
  superagent:{name:'',connected:true,chat:'',lastReachedCrucible:'',doing:''},whereToAct:'',
  confusions:[{kind:'bug | unclear | not sure',text:''}]};
const schemaOf=truth=>truth.rules?{...schema,rules:[{id:'',enforcement:'who guards it, as displayed'}],checks:['']}:schema;
const prompt=(truth,url,phone)=>`You are the owner of a software factory, checking its dashboard on your ${phone?'phone':'laptop'} between two meetings.
The dashboard is open at ${url} (also ${url}superagent for the superagent page). Read it with the browser tools: navigate there and read the snapshots. Only read: do not click anything that would change work, and keep it short (a few page reads).

Answer from what the page shows:
${questionsOf(truth)}

Reply with only one JSON object of this shape (empty lists when nothing applies), then stop:
${JSON.stringify(schemaOf(truth))}
Use the goal titles as the page shows them. Under confusions, list anything that looked like a bug, was unclear, or you were not sure about.`;

// 4. Grading.
// The page cuts a long title and ends it with an ellipsis; an answer may copy it that way.
// A row may add the ticket's tier after the title (" · light"); an answer may copy that too.
const untiered=value=>String(value??'').trim().replace(/ · [a-z]+$/i,'');
const titled=(a,b)=>[a,untiered(a)].some(said=>norm(said)===norm(b)||/(?:…|\.\.\.)$/.test(said)&&norm(said).length>20&&norm(b).startsWith(norm(said)));
function grade(truth,answer){
  const rows=[],check=(section,field,expected,got,ok)=>rows.push({section,field,expected,got,ok:!!ok});
  if(!answer||typeof answer!=='object'){check('answer','json','a JSON object',answer,false);return rows;}
  const list=value=>Array.isArray(value)?value:[];
  const projects=list(answer.projects);
  check('projects','names',truth.projects.map(item=>item.name),projects.map(item=>item?.name),
    truth.projects.length===projects.length&&truth.projects.every(item=>projects.some(got=>[item.name,item.id].some(name=>titled(name,got?.name)))));
  for(const item of truth.projects){
    const got=projects.find(other=>[item.name,item.id].some(name=>titled(name,other?.name)));
    for(const field of ['workInProgress','needsYou','delivered24h'])check('projects',`${item.name}.${field}`,item[field],got?.[field],Number(got?.[field])===item[field]);
  }
  const work=list(answer.workInProgress);
  check('workInProgress','goals',truth.running.map(goal=>goal.title),work.map(item=>item?.goal),
    work.length===truth.running.length&&truth.running.every(goal=>work.some(item=>titled(item?.goal,goal.title))));
  for(const goal of truth.running){
    const got=work.find(item=>titled(item?.goal,goal.title)),said=norm(`${got?.stage} ${got?.who}`);
    // The stage names the working role, or that it waits for the owner.
    const words=goal.roles.length?goal.roles:['wait','decision','re check','recheck','you',goal.step];
    check('workInProgress',`${goal.title}.stage`,goal.roles.length?`${goal.step} (${goal.roles.join(', ')})`:goal.step,got&&`${got.stage} / ${got.who}`,
      got&&words.some(word=>said.includes(norm(word))));
  }
  const sameGoal=item=>truth.tickets.some(titles=>[item?.goal,item?.waitsOn].every(title=>titles.some(other=>titled(other,title))));
  const waiting=list(answer.waitingOnAnotherGoal).filter(item=>!sameGoal(item));
  check('waiting','goals',truth.waiting,waiting,waiting.length===truth.waiting.length&&
    truth.waiting.every(item=>waiting.some(got=>titled(got?.goal,item.title)&&titled(got?.waitsOn,item.waitsOn))));
  const needs=list(answer.needsYou);
  check('needsYou','goals',truth.needs.map(item=>item.title),needs.map(item=>item?.goal),
    needs.length===truth.needs.length&&truth.needs.every(item=>needs.some(got=>[item.title,item.goal].some(title=>titled(got?.goal,title)))));
  for(const item of truth.needs){
    const got=needs.find(other=>[item.title,item.goal].some(title=>titled(other?.goal,title))),where=norm(got?.answerWhere);
    // Needs you names the chat to answer in (#977).
    check('needsYou',`${item.title}.answerWhere`,'the superagent chat'+(item.chats.length?` (${item.chats.join(', ')})`:''),got?.answerWhere,
      where.includes('chat')&&(where.includes('superagent')||item.chats.some(name=>where.includes(norm(name)))));
  }
  const agent=answer.superagent??{},truthAgent=truth.superagents[0];
  if(truthAgent){
    check('superagent','name',truthAgent.name,agent.name,titled(agent.name,truthAgent.name));
    check('superagent','connected',truthAgent.connected,agent.connected,agent.connected===truthAgent.connected);
    if(truthAgent.chat)check('superagent','chat',truthAgent.chat,agent.chat,norm(agent.chat).includes(norm(truthAgent.chat)));
  }
  if(truth.rules){
    const rules=list(answer.rules);
    for(const rule of truth.rules.rules){
      const got=rules.find(item=>norm(item?.id)===norm(rule.id));
      check('rules',`${rule.id}.enforcement`,rule.enforcement,got?.enforcement,norm(got?.enforcement)===norm(rule.enforcement));
    }
    // The page shows a check's tier beside its name ("test · fast").
    check('rules','checks',truth.rules.checks,answer.checks,truth.rules.checks.every(name=>list(answer.checks).some(said=>[said,untiered(said)].some(text=>norm(text)===norm(name)))));
  }
  const act=norm(answer.whereToAct);
  check('whereToAct','where','the superagent chat',answer.whereToAct,act.includes('superagent')||act.includes('chat'));
  return rows;
}

// 5. The walk.
const mcpConfig=join(serving,'mcp.json');
writeFileSync(mcpConfig,JSON.stringify({mcpServers:{playwright:{command:'npx',
  args:['-y','@playwright/mcp@0.0.88','--cdp-endpoint',cdp,'--image-responses','omit']}}}));
async function ask(text){
  const child=spawn('claude',['-p',text,'--model',model,'--effort',effort,'--strict-mcp-config','--mcp-config',mcpConfig,'--tools','',
    '--allowedTools','mcp__playwright','--output-format','json','--no-session-persistence','--max-turns','15'],
  {cwd:serving,stdio:['ignore','pipe','pipe'],env:{...childEnv,...token?{CLAUDE_CODE_OAUTH_TOKEN:token}:{}}});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>{stdout+=chunk;});child.stderr.on('data',chunk=>{stderr+=chunk;});
  const [code]=await once(child,'close');
  let result;
  // Output that does not parse has no usage to count: the run is recorded as errored, and the walk exits 1.
  try{result=JSON.parse(stdout);}catch{return {code,error:'CLI output did not parse, tokens not counted: '+(stderr||stdout).slice(-1000),tokens:0};}
  const usage=result.usage??{};
  const tokens=(usage.input_tokens??0)+(usage.output_tokens??0)+(usage.cache_creation_input_tokens??0)+(usage.cache_read_input_tokens??0);
  const reply=String(result.result??'');
  const json=/```(?:json)?\s*([\s\S]*?)```/.exec(reply)?.[1]??reply.slice(reply.indexOf('{'),reply.lastIndexOf('}')+1);
  let answer;
  try{answer=JSON.parse(json);}catch{/* graded as no JSON */}
  return {code,tokens,usage,turns:result.num_turns,costUsd:result.total_cost_usd,answer,reply:answer?undefined:reply.slice(0,2000)};
}

  for(const point of checkpoints)for(const device of point.phone?['desktop','phone']:['desktop']){
    const name=`${point.id}-${device}`,view=point.capture.view,truth=truthOf(view);
    viewport=viewports[device];
    for(const open of context.pages())await open.setViewportSize(viewport);
    const refresh=()=>writeFileSync(fixture,JSON.stringify(served(view)));
    refresh();
    // The page polls every few seconds; the times keep moving with the clock while the agent reads.
    const timer=setInterval(refresh,15_000);
    const run={name,checkpoint:point.capture.label,device,truth,problems:[],shots:{}};
    runs.push(run);
    try{
      record={requests:[],errors:[]};
      const controls=await readOnlyControls();
      run.problems.push(...controls.map(control=>'state-changing control: '+control));
      for(const path of ['/','/superagent']){
        await page.goto(base+path);
        await page.locator('#boot').waitFor({state:'hidden'});
        await page.waitForTimeout(500);
        const file=join('shots',`${name}${path==='/'?'-now':'-superagent'}.png`);
        await page.screenshot({path:join(out,file),fullPage:true});
        run.shots[path]=file;
      }
      await page.goto(base+'/');
      if(input['dry-run'])run.answer=null;
      else if(tokens>=maxTokens){stopped??=name;run.skipped=`--max-tokens ${maxTokens} reached`;}
      else{
        log(`${name}: asking ${model}`);
        const reply=await ask(prompt(truth,base+'/',device==='phone'));
        tokens+=reply.tokens;
        Object.assign(run,{tokens:reply.tokens,usage:reply.usage,turns:reply.turns,costUsd:reply.costUsd,answer:reply.answer,reply:reply.reply,
          ...reply.error?{error:reply.error}:{}});
        run.grades=grade(truth,reply.answer);
        log(`${name}: ${run.grades.filter(row=>!row.ok).length} wrong of ${run.grades.length}, ${reply.tokens} tokens`);
      }
      // Whatever the agent did, the page sent nothing that changes state, and nothing failed.
      run.requests=record.requests.length;
      run.problems.push(...record.requests.filter(request=>!['GET','HEAD'].includes(request.method)).map(request=>`state-changing request: ${request.method} ${request.url}`),
        ...[...new Set(record.errors)]);
    }finally{clearInterval(timer);record=undefined;}
  }
}finally{
  await browser?.close().catch(()=>{});
  stopAll();
}

// 6. The report.
const wrong=runs.flatMap(run=>(run.grades??[]).filter(row=>!row.ok).map(row=>({run,row})));
const failed=runs.filter(run=>run.problems.length);
const report={at:new Date().toISOString(),model,effort,maxTokens,tokens,storyline,dryRun:input['dry-run'],stoppedAt:stopped,
  summary:{runs:runs.length,graded:runs.filter(run=>run.grades).length,checks:runs.reduce((sum,run)=>sum+(run.grades?.length??0),0),
    wrong:wrong.length,failedCheckpoints:failed.length},runs};
writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));
const cell=value=>JSON.stringify(value??null).replaceAll('|','\\|').slice(0,300);
const shotFor=(run,row)=>run.shots[row.section==='superagent'?'/superagent':'/'];
const md=[`# Portal walk ${report.at}`,'',
  `Model ${model} (${effort} effort). Tokens used: ${tokens.toLocaleString('en-US')} of ${maxTokens.toLocaleString('en-US')}.`+
    (stopped?` Stopped at ${stopped}: --max-tokens reached.`:''),
  `Storyline: ${storyline.reused?'reused captures':`exit ${storyline.exitCode}, ${storyline.seconds}s`}.`,
  `${report.summary.graded} of ${runs.length} runs graded, ${report.summary.checks} checks, ${wrong.length} wrong, ${failed.length} checkpoint(s) failed.`,'',
  '| Run | Checkpoint | Right | Wrong | Problems | Tokens |','|---|---|---|---|---|---|',
  ...runs.map(run=>`| ${run.name} | ${run.checkpoint} | ${(run.grades??[]).filter(row=>row.ok).length} | ${(run.grades??[]).filter(row=>!row.ok).length} | ${run.problems.length} | ${run.skipped??run.tokens??'-'} |`),
  '','## Wrong answers','',...wrong.length?wrong.flatMap(({run,row})=>[`### ${run.name}: ${row.section} ${row.field}`,'',
    `Expected ${cell(row.expected)}, the agent said ${cell(row.got)}.`,'',`![${run.name}](${shotFor(run,row)})`,'']):['None.',''],
  '## Checkpoint problems','',...failed.length?failed.flatMap(run=>[`### ${run.name}`,'',...run.problems.map(problem=>`- ${problem}`),'',
    `![${run.name}](${run.shots['/']})`,'']):['None.',''],
  '## Confusions (notes)','',...runs.flatMap(run=>(Array.isArray(run.answer?.confusions)?run.answer.confusions:[]).map(item=>`- ${run.name} (${item?.kind}): ${item?.text}`)),'',
];
writeFileSync(join(out,'report.md'),md.join('\n'));
log(`report: ${relative(process.cwd(),join(out,'report.md'))}`);
process.exitCode=wrong.length||failed.length||stopped||runs.some(run=>run.error)?1:0;
