import {execFileSync, fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, join, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {FactoryStore} from '../src/store.ts';
import {sourceModule} from '../test/fixtures/source-module.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, ...options] = process.argv.slice(2);
const profile = options.includes('--profile');
const stateOption=options.find(option=>option.startsWith('--state='));
if(stateOption==='--state='||options.some(option=>option==='--state'))throw Error('Use --state=<offline state directory>.');
const input=stateOption?realpathSync.native(stateOption.slice('--state='.length)):undefined;
const revision = options.find(option=>option.startsWith('--revision='))?.slice('--revision='.length);
const [profileDirectory,window] = options.filter(option=>!option.startsWith('--'));
if (mode !== 'idle' && mode !== 'client')
  throw Error('Usage: node scripts/profile-dashboard.mjs idle|client [--profile] [--state=directory] [--revision=commit] [profile directory] [window ms]');
// History becomes eligible again at 60 seconds. Include multiple reconciliation ticks in every budget run.
const interval = 500, minimumWindow = 90_000, duration = Number(window ?? minimumWindow);
const warmup = 6_000, pollInterval = 2_000, cpuSampleUs = 1000;
if(!Number.isSafeInteger(duration)||duration<(profile?2*interval:minimumWindow))
  throw Error('Use at least 90 seconds for a budget run or one second for a diagnostic profile.');
const profiles = resolve(profileDirectory ?? 'node_modules/.cache/dashboard-profiles');

// Keep extracted TypeScript outside node_modules so Node can strip its types.
const scratchDirectory = revision ? join(root,'.factory') : join(root,'node_modules','.cache');
if(input){
  // Resolve existing ancestors before creating anything, including output paths through junctions.
  for(let path of [scratchDirectory,...(profile?[profiles]:[])]){
    while(!lstatSync(path,{throwIfNoEntry:false}))path=dirname(path);
    const rel=relative(input,realpathSync.native(path));
    if(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep))throw Error('Keep profiler output outside the source state.');
  }
}
if(profile)mkdirSync(profiles,{recursive:true});
mkdirSync(scratchDirectory,{recursive:true});
const commit = execFileSync('git', ['rev-parse','--verify','--end-of-options',(revision??'HEAD')+'^{commit}'],
  {cwd:root,encoding:'utf8'}).trim();
const scratch = mkdtempSync(join(scratchDirectory,'dashboard-profile-'));
const profilePath = join(profiles, commit+'-'+mode+'-'+randomUUID()+'.cpuprofile');
const state = join(scratch, 'copy'), repo = join(scratch, 'repo');
const source = join(scratch, 'source');
// Only copy the offline dashboard inputs. Never import listeners, hooks, live credentials
// directories, installation configuration, job locks or links into the temporary state.
function copyFixture(directory){
  mkdirSync(state);
  for(const name of ['factory.sqlite','factory.sqlite-wal','native','ledgers','dashboard','worker.log','worker.log.1']){
    const sourceFile=join(directory,name);
    if(!lstatSync(sourceFile,{throwIfNoEntry:false}))continue;
    cpSync(sourceFile,join(state,name),{recursive:true,filter:path=>{
      const info=lstatSync(path);
      return info.isDirectory()||info.isFile();
    }});
  }
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{
    return {fixture:{source:'copy',intakes:store.intakes().length,projectCount:store.projects().length},active:[]};
  }finally{store.close();}
}

function syntheticFixture(){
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
  return {fixture:{history,live,drafts,projectCount},active};
}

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
  const {fixture,active}=input?copyFixture(input):syntheticFixture();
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
    import {DashboardData} from ${JSON.stringify(pathToFileURL(sourceModule(join(checkout,'src'),'dashboard-data.ts')).href)};
    import {WorkerSupervisor} from ${JSON.stringify(pathToFileURL(sourceModule(join(checkout,'src'),'worker-supervision.ts')).href)};
    if(${!!input})WorkerSupervisor.prototype.update=()=>undefined;
    const refresh=DashboardData.prototype.refresh;
    let completed=0,failed=0;
    DashboardData.prototype.refresh=async function(...args){
      try{
        const view=await refresh.apply(this,args);
        completed++;
        return view;
      }catch(error){failed++;throw error;}
    };
    registerHooks({resolve(specifier,context,next){
      if(context.parentURL?.endsWith('/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
        return {url:${JSON.stringify(stub)},shortCircuit:true};
      return next(specifier,context);
    }});
    DashboardData.prototype.observeTemporal=async function(){this.health=${input?'{unavailable:true}':'{value:{runs:new Set('+JSON.stringify(active.map(value=>value.runId))+')}}'};};
    const sampler=new Worker(\`
      const {parentPort}=require('node:worker_threads');
      parentPort.once('message',()=>{
        const recurring=[],initial=process.cpuUsage(),started=performance.now();
        let previous=initial,last=started,samples=0,maximum=-Infinity,peakAtMs;
        const timer=setInterval(()=>{
          const now=performance.now(),current=process.cpuUsage();
          const cpu=(current.user-previous.user+current.system-previous.system)/(now-last)/10;
          samples++;
          if(cpu>maximum){maximum=cpu;peakAtMs=now-started;}
          if(last-started>=60_000)recurring.push(cpu);
          previous=current;last=now;
        },${interval});
        setTimeout(()=>{
          clearInterval(timer);
          const elapsed=performance.now()-started,cpu=process.cpuUsage(initial);
          parentPort.postMessage({elapsed,average:(cpu.user+cpu.system)/elapsed/10,maximum,peakAtMs,samples,
            recurring:recurring.length?{samples:recurring.length,average:recurring.reduce((sum,cpu)=>sum+cpu,0)/recurring.length,maximum:Math.max(...recurring)}:undefined});
        },${duration});
      });
    \`,{eval:true,execArgv:[]});
    process.once('message',async()=>{
      const startCount=completed;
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
      process.send({...usage,refreshes:completed-startCount,failed,nodeOptions:process.execArgv.slice(0,process.execArgv.indexOf('--import'))});
    });`);
  // Use the launch settings of the measured checkout, including the defaults on older revisions.
  const runtime=sourceModule(join(checkout,'src'),'dashboard-runtime.ts');
  const nodeOptions=revision&&!lstatSync(runtime,{throwIfNoEntry:false})?[]:
    (await import(pathToFileURL(runtime).href)).dashboardNodeOptions;
  child = fork(join(checkout,'src','dashboard.ts'), ['--state',state,'--port','0'], {
    execArgv:[...nodeOptions,'--import',pathToFileURL(preload).href], cwd:checkout, windowsHide:true, stdio:['ignore','pipe','inherit','ipc'],
    env:{...process.env,LOCALAPPDATA:scratch,CRUCIBLE_CONFIG:join(scratch,'config.json'),CRUCIBLE_MACHINE_LEASES:'0',
      HERDR_FACTORY_DASHBOARD:'off',HF_DASHBOARD_PREVIEW:'0',HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',
      HERDR_CORE_PATH:join(scratch,'no-live-core')},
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
      const response=JSON.parse(payload);
      if(result.status!==200||!response.snapshot||response.problem)throw Error('Dashboard refresh failed (HTTP '+result.status+').');
      polls++;
      await delay(pollInterval,undefined,{signal:cancel.signal});
    }
  })().catch(error=>{if(!cancel.signal.aborted)cancel.abort(error);}) : undefined;
  await delay(warmup,undefined,{signal:cancel.signal});
  const pending = once(child,'message',{signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(duration+15_000)])});
  child.send('measure');
  const [result] = await pending;
  if(cancel.signal.aborted)throw cancel.signal.reason;
  if(result.failed||mode==='client'&&!polls||!profile&&!result.refreshes)throw Error('Dashboard did not refresh reliably during the measurement.');
  cancel.abort();
  await client;
  const measurement={commit,mode,fixture,interval,duration,warmup,pollInterval,polls,...result};
  if(profile){
    console.log(JSON.stringify({...measurement,cpuSampleUs,profilePath,...profileSummary(profilePath,checkout)},null,2));
  }else{
    const averageLimit=mode==='idle'?2:5;
    const pass=result.average<averageLimit&&result.recurring?.average<averageLimit&&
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
    sqlite:/^(all|prepare|iterate|get|run|exec)$/,
    fileWatching:/^(watchArtifacts|artifactChanged|watch|FSWatcher|watchFile)$/,
    serialization:/^(serialize|nativeOwnerTokens|redactCredentials)$/,
    temporal:/^(observeTemporal|inspectTemporalGoalReports)$/,
    tracker:/^(openTracker|captureIssue|nextIssue|readProjectTrackerQueue)$/,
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
