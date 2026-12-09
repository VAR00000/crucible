import {execFileSync, fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {FactoryStore} from '../src/store.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, ...options] = process.argv.slice(2);
const profile = options.includes('--profile');
const revision = options.find(option=>option.startsWith('--revision='))?.slice('--revision='.length);
const [profileDirectory,window] = options.filter(option=>!option.startsWith('--'));
if (mode !== 'idle' && mode !== 'client')
  throw Error('Usage: node scripts/profile-dashboard.mjs idle|client [--profile] [--revision=commit] [profile directory] [window ms]');
// History becomes eligible again at 60 seconds. Include multiple reconciliation ticks in every budget run.
const interval = 500, minimumWindow = 90_000, duration = Number(window ?? minimumWindow);
const warmup = 6_000, pollInterval = 2_000, cpuSampleUs = 1000;
if(!Number.isSafeInteger(duration)||duration<minimumWindow)throw Error('Use an observation window of at least 90 seconds to include history reconciliation.');
const profiles = resolve(profileDirectory ?? 'node_modules/.cache/dashboard-profiles');
if(profile)mkdirSync(profiles, {recursive:true});
// Keep extracted TypeScript outside node_modules so Node can strip its types.
const scratchDirectory = revision ? join(root,'.factory') : join(root,'node_modules','.cache');
mkdirSync(scratchDirectory,{recursive:true});
const commit = execFileSync('git', ['rev-parse','--verify','--end-of-options',(revision??'HEAD')+'^{commit}'],
  {cwd:root,encoding:'utf8'}).trim();
const scratch = mkdtempSync(join(scratchDirectory,'dashboard-profile-'));
const profilePath = join(profiles, commit+'-'+mode+'.cpuprofile');
const state = join(scratch, 'copy'), repo = join(scratch, 'repo');
const source = join(scratch, 'source');
let child;
let exited;
const cancel = new AbortController();
try {
  const checkout = revision ? join(scratch,'checkout') : root;
  if(revision){
    mkdirSync(checkout);
    const archive=join(scratch,'checkout.tar');
    execFileSync('git',['archive','--format=tar','--output='+archive,commit],{cwd:root,windowsHide:true});
    execFileSync('tar',['-xf','../checkout.tar'],{cwd:checkout,windowsHide:true});
  }
  mkdirSync(source);
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const store = new FactoryStore(join(source, 'factory.sqlite'));
  const reports = {};
  const history = 360, live = 8, drafts = 12, projectCount = 6;
  const startedAt = '2026-04-04T10:00:00.000Z', closedAt = '2026-04-04T10:30:00.000Z';
  try {
    for (let i=0;i<projectCount;i++) store.registerProject({id:'project-'+i, repo, target:'main', checks:[]});
    for (let i=0;i<history+live+drafts;i++) {
      const runId = 'goal-'+i, project = 'project-'+i%projectCount;
      const title = 'Implement the reporting change '+i%180;
      const intake = store.createIntake(project, title, {brief:{outcome:title,acceptance:['Retain the report history','Display the ticket status'],dependencies:[]}});
      if (i>=history+live) continue;
      const active = i>=history;
      const directory = join(state,'native',intake.id,'artifacts','developer');
      if(i%3===0){
        const artifact = join(source,'native',intake.id,'artifacts','developer'), id=randomUUID();
        mkdirSync(artifact,{recursive:true});
        writeFileSync(join(artifact,'child.json'),JSON.stringify({id,startedAt}));
        if(!active)writeFileSync(join(artifact,'result.json'),JSON.stringify({id,completedAt:closedAt,exitCode:0}));
      }
      const value = {runId,status:active?'RUNNING':'COMPLETED',startedAt,...(active?{}:{closedAt}),
        receipts:active?[]:[{key:'outcome',status:'Delivered'}],
        progress:[{key:'outcome',runId:'child-'+i,workflowId:'child-'+i,events:[
          {stage:'Working',at:startedAt,directory},...['Reviewing','Checking','Integrating','Delivered'].filter(()=>!active).map(stage=>({stage,at:closedAt,directory})),
        ]}]};
      store.updateIntake(intake.id,intake.revision,{temporalAdmission:{runId,workflowId:runId,
        namespace:'default',taskQueue:'profile',revision:0,fingerprint:runId,routeAttempt:'profile'}});
      reports[runId] = value;
    }
  } finally {store.close();}
  mkdirSync(join(source, 'dashboard'));
  writeFileSync(join(source,'dashboard','retained-reports.json'), JSON.stringify({reports:Object.fromEntries(
    Object.entries(reports).filter(([,value])=>value.status==='COMPLETED').map(([key,value])=>[key,{value,at:closedAt}]))}));
  cpSync(source,state,{recursive:true});
  const active = Object.values(reports).filter(value=>value.status==='RUNNING');
  const stub = 'data:text/javascript,'+encodeURIComponent(`const reports=${JSON.stringify(Object.fromEntries(active.map(value=>[value.runId,value])))};
    export function workerIntakeCandidates(){return [];}
    export async function inspectTemporalGoalReports(store,id){return reports[store.intake(id).temporalAdmission.runId];}`);
  const preload = join(scratch, 'profile.mjs');
  writeFileSync(preload, `
    import {Session} from 'node:inspector/promises';
    import {once} from 'node:events';
    import {registerHooks} from 'node:module';
    import {writeFileSync} from 'node:fs';
    import {Worker} from 'node:worker_threads';
    import {DashboardData} from ${JSON.stringify(pathToFileURL(join(checkout,'src','dashboard-data.ts')).href)};
    registerHooks({resolve(specifier,context,next){
      if(context.parentURL?.endsWith('/src/dashboard-data.ts')&&specifier==='./temporal-assignment-status.ts')
        return {url:${JSON.stringify(stub)},shortCircuit:true};
      return next(specifier,context);
    }});
    DashboardData.prototype.observeTemporal=async function(){this.health={value:{runs:new Set(${JSON.stringify(active.map(value=>value.runId))})}};};
    const sampler=new Worker(\`
      const {parentPort}=require('node:worker_threads');
      parentPort.once('message',()=>{
        const samples=[],recurring=[],initial=process.cpuUsage(),started=performance.now();
        let previous=initial,last=started;
        const timer=setInterval(()=>{
          const now=performance.now(),current=process.cpuUsage();
          const cpu=(current.user-previous.user+current.system-previous.system)/(now-last)/10;
          samples.push(cpu);
          if(last-started>=60_000)recurring.push(cpu);
          previous=current;last=now;
        },${interval});
        setTimeout(()=>{
          clearInterval(timer);
          const elapsed=performance.now()-started,cpu=process.cpuUsage(initial);
          parentPort.postMessage({elapsed,average:(cpu.user+cpu.system)/elapsed/10,maximum:Math.max(...samples),samples:samples.length,
            recurring:{samples:recurring.length,average:recurring.reduce((sum,cpu)=>sum+cpu,0)/recurring.length,maximum:Math.max(...recurring)}});
        },${duration});
      });
    \`,{eval:true,execArgv:[]});
    process.once('message',async()=>{
      const session=${profile}?new Session():undefined;
      if(session){
        session.connect();
        await session.post('Profiler.enable');
        await session.post('Profiler.setSamplingInterval',{interval:${cpuSampleUs}});
        await session.post('Profiler.start');
      }
      const sample=once(sampler,'message');
      sampler.postMessage('measure');
      const [usage]=await sample;
      if(session){
        const {profile}=await session.post('Profiler.stop');
        session.disconnect();
        writeFileSync(${JSON.stringify(profilePath)},JSON.stringify(profile));
      }
      process.send(usage);
    });`);
  child = fork(join(checkout,'src','dashboard.ts'), ['--state',state,'--port','0'], {
    execArgv:['--import',pathToFileURL(preload).href], cwd:checkout, windowsHide:true, stdio:['ignore','pipe','inherit','ipc'],
    env:{...process.env,LOCALAPPDATA:scratch,CRUCIBLE_CONFIG:join(scratch,'config.json'),CRUCIBLE_MACHINE_LEASES:'0',
      HERDR_FACTORY_DASHBOARD:'off',HF_DASHBOARD_PREVIEW:'0',HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'},
  });
  exited = once(child,'close');
  void exited.then(([code,signal])=>cancel.abort(Error('Dashboard exited: '+(code??signal))));
  const startup = AbortSignal.any([cancel.signal,AbortSignal.timeout(20_000)]);
  let port;
  let stdout = '';
  while (!port) {
    const [chunk] = await once(child.stdout,'data',{signal:startup});
    stdout += String(chunk);
    port = /Factory dashboard http:\/\/127\.0\.0\.1:(\d+) for /.exec(stdout)?.[1];
  }
  let polls = 0;
  const client = mode==='client' ? (async()=>{
    while(!cancel.signal.aborted){
      const result = await fetch('http://127.0.0.1:'+port+'/api/dashboard',{signal:cancel.signal});
      const payload = await result.text();
      if(result.status!==200 || !JSON.parse(payload).snapshot) throw Error('HTTP '+result.status+' '+payload.slice(0,250));
      polls++;
      await delay(pollInterval,undefined,{signal:cancel.signal});
    }
  })().catch(error=>{if(!cancel.signal.aborted)cancel.abort(error);}) : undefined;
  await delay(warmup,undefined,{signal:cancel.signal});
  const pending = once(child,'message',{signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(duration+15_000)])});
  child.send('measure');
  const [result] = await pending;
  cancel.abort();
  await client;
  const measurement={commit,mode,fixture:{history,live,drafts,projectCount},interval,duration,warmup,pollInterval,polls,...result};
  if(profile){
    console.log(JSON.stringify({...measurement,cpuSampleUs,profilePath,...profileSummary(profilePath,checkout)},null,2));
  }else{
    const averageLimit=mode==='idle'?2:5;
    const pass=result.average<averageLimit&&result.recurring.average<averageLimit&&
      (mode!=='idle'||result.maximum<=20);
    console.log(JSON.stringify({...measurement,pass},null,2));
    if(!pass)process.exitCode=1;
  }
} finally {
  cancel.abort();
  if(child && child.exitCode===null && child.signalCode===null) child.kill();
  await exited;
  rmSync(scratch,{recursive:true,force:true});
}

function profileSummary(path,checkout){
  const data = JSON.parse(readFileSync(path,'utf8'));
  const frames = new Map(data.nodes.map(node=>[node.id,node.callFrame]));
  const parents = new Map(data.nodes.flatMap(node=>(node.children??[]).map(child=>[child,node.id])));
  const groups = {
    assembly:/^(goalFacts|readFacts|classify|goalView|dashboardView)$/,
    watcher:/^(advanceWatch|watchObservation|collectStalls|observe|syncLog|reportDetector)$/,
    sqlite:/^(all|prepare|iterate)$/,
    serialization:/^(serialize|nativeOwnerTokens|redactCredentials)$/,
    temporal:/^(observeTemporal|inspectTemporalGoalReports)$/,
    tracker:/^(openTracker|captureIssue|nextIssue)$/,
  };
  const totals = new Map(Object.keys(groups).map(key=>[key,0]));
  const stacks = new Map();
  const times = new Map();
  for (const [i,id] of data.samples.entries()) {
    const frame = frames.get(id);
    const key = frame.functionName+' '+frame.url.replace(checkout.replaceAll('\\','/'), '');
    const ms=(data.timeDeltas[i]??0)/1000;
    times.set(key,(times.get(key)??0)+ms);
    if(!stacks.has(id)){
      const names=new Set();
      for(let node=id;node!==undefined;node=parents.get(node))names.add(frames.get(node).functionName);
      stacks.set(id,Object.entries(groups).filter(([,pattern])=>[...names].some(name=>pattern.test(name))).map(([group])=>group));
    }
    for(const group of stacks.get(id))totals.set(group,totals.get(group)+ms);
  }
  const top = [...times].sort((a,b)=>b[1]-a[1]).slice(0,16).map(([name,ms])=>[name,Math.round(ms)]);
  return {top,inclusiveMs:Object.fromEntries([...totals].map(([key,ms])=>[key,Math.round(ms)])),profiled:data.samples.length};
}
