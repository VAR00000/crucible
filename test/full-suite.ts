import {fork,spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {availableParallelism,tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {formatScratchCleanup,pruneTestScratch,scratchRegistries} from '../src/install/test-scratch.ts';
import {describeFlake,writeFlakeReport,type Flake} from './flake-report.ts';
import {temporalFixtureCli} from '../src/platform/temporal-fixture-path.ts';

const pythonFile='test/test_preserved_tests.py';
const isUnit=(file:string)=>file.startsWith('test/')&&!file.startsWith('test/temporal/');
export const isTemporalScenario=(file:string)=>/^test\/temporal\/[^/]+\.test\.mjs$/.test(file);
interface SuiteShard {index:number;count:number}
/** Per-file seconds from hosted CI. The platforms differ too much to share one table. */
export const shardTimingFiles={win32:'test/ci-test-durations.json',linux:'test/ci-test-durations-linux.json'};

export function suiteFiles(root:string,fast=false):string[]{
 const list=(directory:string,pattern:RegExp)=>readdirSync(join(root,directory)).filter(name=>pattern.test(name)).sort().map(name=>`${directory}/${name}`);
 const unit=list('test',/\.test\.ts$/);
 return fast?unit:[...unit,...list('test/temporal',/\.test\.mjs$/),...list('test/temporal/deploy',/\.test\.mjs$/),pythonFile];
}

export function parseSuiteShard(value:string):SuiteShard{
 const match=/^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
 const index=Number(match?.[1]),count=Number(match?.[2]);
 if(!Number.isSafeInteger(index)||!Number.isSafeInteger(count)||index>count)
  throw Error('--shard requires a one-based index and count, for example --shard 2/6');
 return {index,count};
}

/**
 * The files that CRUCIBLE_CI_SHARD_FILES names for this shard, from the lookup in .github/scripts/reuse-passed-ci.mjs: the rest of the
 * shard keeps the result of an earlier run. Undefined means the whole shard.
 */
export function repeatedShardFiles(value:string|undefined,{index}:SuiteShard,platform:NodeJS.Platform=process.platform):string[]|undefined{
 return value?(JSON.parse(value) as Record<string,Record<string,string[]>>)[platform==='win32'?'suite':'linux']?.[index]:undefined;
}

const runsAlone=(file:string)=>SERIAL_FILES.has(file)||file===pythonFile;

/** Files that slow down everything beside them: a real browser, or a long row of Windows programs. A run starts one at a time (#1329). */
export const runsApart=(file:string)=>highSubprocessLoad(file)||file==='test/watch.test.ts'||
 file.startsWith('test/dashboard-browser');

/** Estimated seconds a shard takes: its serial files one by one, after four slots shared by the others, of which Temporal files get three. */
export function shardSeconds(files:string[],seconds:(file:string)=>number):number{
 let alone=0,slots=0,longest=0,apart=0;
 for(const file of files){
  const time=seconds(file);
  if(runsAlone(file)){alone+=time;continue;}
  // The heavy Temporal files also run one at a time.
  slots+=time*(highSubprocessLoad(file)?4:file.startsWith('test/temporal/')?4/3:1);
  longest=Math.max(longest,time);
  if(runsApart(file))apart+=time;
 }
 return alone+Math.max(slots/4,longest,apart);
}

export function shardFiles(files:string[],{index,count}:SuiteShard,previous:Record<string,number>):string[]{
 const recorded=Object.values(previous).filter(seconds=>Number.isFinite(seconds)&&seconds>=0).sort((a,b)=>a-b);
 const fallback=recorded[Math.floor(recorded.length/2)]??1;
 const seconds=(file:string)=>{
  const measured=previous[file];
  return measured!==undefined&&Number.isFinite(measured)&&measured>=0?Math.max(1,measured):
   file.startsWith('test/')?defaultFileSeconds(file):fallback;
 };
 const alone=(file:string)=>shardSeconds([file],seconds);
 const shards=Array.from({length:count},()=>[] as string[]);
 // Longest first, each onto the shard that then ends earliest. Stable ties keep the name order and favor the lowest shard index.
 for(const file of files.toSorted().sort((a,b)=>alone(b)-alone(a))){
  const ends=shards.map(shard=>shardSeconds([...shard,file],seconds)+shardSeconds(shard,seconds)/1e3+shard.length/1e6);
  shards[ends.indexOf(Math.min(...ends))]!.push(file);
 }
 return shards[index-1]!;
}

export function readShardTimings(root:string,platform:NodeJS.Platform=process.platform):Record<string,number>{
 const file=join(root,shardTimingFiles[platform==='linux'?'linux':'win32']);
 return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
}

/**
 * The Windows verification slot and shared test-scratch reaper run alone.
 * herdr.test.ts also needs an uncontended native process exit for its large journal test.
 * The wake authority test temporarily makes a named Windows wake marker unreadable.
 * The worker supervision test needs uncontended Windows CLI startup for its ownership checks.
 * The activation goal test needs an uncontended Temporal startup before exercising retained workflows.
 * The Docker outage and full recreation tests need uncontended time on the Docker daemon.
 * The ticket integration test waits for many short workflow steps, which time out beside the slow scenario files.
 */
// These scenarios stop a server and assert recovery from its retained database, or test fixture lifecycle itself.
const privateDevServerFiles=[
 'amendment-service-restart','codex-reopen-native','paused-source','publication-recovery','recovery-persistence','service',
 'recovery-pause','recovery-pause-child-self-resume','recovery-pause-independent','recovery-pause-nested',
 'recovery-pause-nested-self-cancel','recovery-pause-nested-self-resume',
].map(name=>`test/temporal/${name}.test.mjs`);
export const SERIAL_FILES=new Set(['test/herdr.test.ts','test/verification-slot.test.ts','test/test-scratch.test.ts',
 'test/superagent-waking.test.ts','test/worker-supervision.test.ts','test/temporal/activation-goals.test.mjs',
 'test/temporal/deploy/persistence.test.mjs','test/temporal/deploy/persistence-recreation.test.mjs',
 'test/temporal/deploy/persistence-restart.test.mjs','test/temporal/ticket-integration.test.mjs',
 // It takes 4 minutes alone on Windows, and its three-day test reached its own 10 minute limit beside other heavy files.
 'test/temporal/day-in-the-life.test.mjs',
 // It holds the update marker of this checkout, which refuses every start of a goal.
 'test/temporal/prod-scenarios-13.test.mjs',...privateDevServerFiles]);
const privateDevServers=new Set(privateDevServerFiles);
const highSubprocessLoad=(file:string)=>file==='test/temporal/deploy/persistence-restart.test.mjs'||
 file==='test/temporal/parallel-source-competing-dependencies.test.mjs'||
 /^test\/temporal\/recovery-pause(?:-[^/]+)?\.test\.mjs$/.test(file);
const defaultFileSeconds=(file:string)=>file===pythonFile?1:highSubprocessLoad(file)?90:
 isUnit(file)&&!file.startsWith('test/dashboard-browser')?10:35;

export function suitePools(files:string[],cores=availableParallelism()){
 const jobs=(name:string,fallback:number)=>{const value=Number(process.env[name]);return Number.isSafeInteger(value)&&value>0?value:fallback;};
 const serial=files.filter(file=>SERIAL_FILES.has(file)),rest=files.filter(file=>!SERIAL_FILES.has(file));
 const totalJobs=Math.max(1,Math.min(4,cores));
 return {unit:rest.filter(isUnit),temporal:rest.filter(file=>!isUnit(file)),serial,
  totalJobs,unitJobs:Math.min(totalJobs,jobs('HERDR_FACTORY_TEST_JOBS',totalJobs)),
  temporalJobs:Math.min(totalJobs,jobs('HERDR_FACTORY_TEST_TEMPORAL_JOBS',Math.max(1,totalJobs-1)))};
}

/** Runs every non-live test file, each through run-tests.ts containment, in bounded pools, and prints a per-file summary. */
export async function runFullSuite(root:string,{fast=false,passThrough=[],selectedFiles,focusedFiles,shard,repeatedFiles,
 retryFailed=process.env.GITHUB_ACTIONS==='true'}: {
 fast?:boolean;passThrough?:string[];selectedFiles?:string[];shard?:SuiteShard;repeatedFiles?:string[];
 focusedFiles?:string[];retryFailed?:boolean;
}={}):Promise<number>{
 const timeout=Number(process.env.HERDR_FACTORY_TEST_FILE_TIMEOUT_MS??15*60_000);
 const base=join(tmpdir(),'herdr-factory-tests'),reports=join(base,'reports');
 mkdirSync(reports,{recursive:true});
 const timings=join(reports,'file-seconds.json');
 let previous:Record<string,number>=shard?readShardTimings(root):{};
 if(!shard)try{
  const recorded=JSON.parse(readFileSync(timings,'utf8'));
  if(recorded&&typeof recorded==='object'&&!Array.isArray(recorded)){
   previous=recorded;
  }
 }catch{/* No recorded timings. */}
 const inventory=focusedFiles??suiteFiles(root,fast);
 if(selectedFiles?.some(file=>file===pythonFile||!inventory.includes(file)))throw Error('Affected selection contains a path outside the test inventory');
 // HERDR_FACTORY_TEST_FILES narrows a suite run, for example to rerun the failing files.
 const pattern=process.env.HERDR_FACTORY_TEST_FILES,filter=pattern&&new RegExp(pattern);
 const selected=inventory.filter(file=>file===pythonFile?!selectedFiles:
  (!selectedFiles||selectedFiles.includes(file))&&(!filter||filter.test(file)));
 const whole=focusedFiles??(shard?shardFiles(selected,shard,previous):selected);
 const unknown=repeatedFiles?.filter(file=>!whole.includes(file));
 if(unknown?.length||repeatedFiles&&!repeatedFiles.length)throw Error(`The files to repeat are not in this shard: ${unknown!.join(', ')}`);
 const files=repeatedFiles?whole.filter(file=>repeatedFiles.includes(file)):whole;
 if(repeatedFiles)console.log(`Repeating ${files.length} of the ${whole.length} files of this shard. The others keep the result of the earlier run.`);
 const label=focusedFiles?'focused':selectedFiles?'affected':fast?'fast':'full';
 const stem=`${label}-suite${shard?`-shard-${shard.index}-of-${shard.count}`:''}`;
 const logs=join(reports,stem+'-latest'),report=logs+'.log';
 writeFileSync(report,'');
 rmSync(logs,{recursive:true,force:true});mkdirSync(logs);
 type Row={file:string;tests:number;pass:number;fail:number;skip:number;begin:number;ms:number;status:string};
 const rows:Row[]=[],failedAttempts=new Map<string,Flake>(),flakes:Flake[]=[];
 const started=performance.now();
 const running=new Set<ReturnType<typeof spawn>>();let interrupted=false;
 const interrupt=()=>{interrupted=true;for(const child of running)child.kill();};
 const pools=suitePools(files.filter(file=>file!==pythonFile));
 // Longest files first, from the last run's times, so a slow file never starts last.
 const estimate=(file:string)=>previous[file]??(shard?defaultFileSeconds(file):highSubprocessLoad(file)?120:
  isUnit(file)&&!file.startsWith('test/dashboard-browser')?5:60);
 for(const list of [pools.unit,pools.temporal,pools.serial])list.sort((a,b)=>estimate(b)-estimate(a));
 let workflowBundleDirectory:string|undefined,workflowBundle:string|undefined;
 if(files.filter(isTemporalScenario).length>1){
  const fixture=pathToFileURL(join(root,'test','temporal','service.mjs')).href;
  const {bundleFactoryWorkflows}=await import(fixture) as {bundleFactoryWorkflows():Promise<{code:string}>};
  const {code}=await bundleFactoryWorkflows();
  workflowBundleDirectory=mkdtempSync(join(base,'workflow-bundle-'));
  workflowBundle=join(workflowBundleDirectory,'workflow.js');
  writeFileSync(workflowBundle,code);
 }
 process.once('SIGINT',interrupt);
 process.once('SIGTERM',interrupt);
 const namespaces=new Map(files.filter(file=>isTemporalScenario(file)&&!privateDevServers.has(file))
  .map((file,index)=>[file,`fixture-${index+1}`]));
 let temporalHost:ReturnType<typeof fork>|undefined,temporalHostExit:Promise<number>|undefined;
 let temporalAddress:string|undefined,privateStarts=0;
 console.log(`${label} suite${shard?` shard ${shard.index}/${shard.count}`:''}: ${files.length} files, ${pools.totalJobs} concurrent files (up to ${pools.unitJobs} unit and ${pools.temporalJobs} Temporal), then ${pools.serial.length} alone (per-file limit ${Math.round(timeout/60_000)} min).`);
 const record=(row:Row,output:string,code:number|null,retry:boolean)=>{
  if(retry&&row.status==='skip')row.status='FAIL';
  console.log(`${retry?'Retry ':''}${row.status.padEnd(7)} ${row.file}  ${row.pass}/${row.tests} pass, ${row.fail} fail, ${row.skip} skip, ${(row.ms/1000).toFixed(1)} s`);
  writeFileSync(join(logs,row.file.replace(/[\\/:]/g,'_')+(retry?'.retry':'')+'.log'),output);
  for(const line of output.split(/\r?\n/).filter(line=>/^\s*ok \d+ .*# SKIP/.test(line)))console.log('  skipped: '+line.replace(/^\s*ok \d+ - /,''));
  if(row.status!=='ok'&&row.status!=='skip'){
   const failures=output.split(/\r?\n/).filter(line=>/^\s*not ok /.test(line)).join('\n');
   if(failures)console.log(failures);
   // Failure artifacts are not always downloadable, so hosted CI also logs each failure's diagnostics.
   if(process.env.GITHUB_ACTIONS==='true')console.log(failureDiagnostics(row.file,output));
   writeFileSync(report,`===== ${row.file}${retry?' retry':''} (${row.status}, exit ${code})\n${output}\n`,{flag:'a'});
   // A retry can create a clean fixture while concealing drift observed in the original state.
   if(retryFailed&&!retry&&!/\bERR_FIXTURE_CONSISTENCY\b/.test(output))
    failedAttempts.set(row.file,describeFlake(row.file,output,row.status,row.ms,0));
  }
  if(!retry){rows.push(row);return;}
  const first=rows.findIndex(attempt=>attempt.file===row.file);
  if(row.status==='ok'){
   const evidence=failedAttempts.get(row.file)!;
   flakes.push({...evidence,retryDurationMs:Math.round(row.ms)});
   row.status='FLAKY';
  }
  rows[first]={...row,begin:rows[first]!.begin,ms:rows[first]!.ms};
 };
 const runFile=async(file:string,retry=false)=>{
  if(interrupted)return;
  const begin=performance.now();
  const namespace=namespaces.get(file);
  const child=spawn(process.execPath,['test/run-tests.ts',...passThrough,'--test-reporter=tap','--',file],
   {cwd:root,env:{...process.env,HERDR_FACTORY_TEST_WORKFLOW_BUNDLE:workflowBundle,
    HERDR_FACTORY_TEST_SUITE_CHILD:'1',HERDR_FACTORY_TEST_TEMPORAL_ADDRESS:namespace?temporalAddress:undefined,
    HERDR_FACTORY_TEST_TEMPORAL_NAMESPACE:namespace&&temporalAddress?(retry?namespace+'-retry':namespace):undefined},windowsHide:true,
    stdio:['ignore','pipe','pipe']});
  running.add(child);
  let output='';
  child.stdout!.setEncoding('utf8').on('data',data=>{output+=data;});
  child.stderr!.setEncoding('utf8').on('data',data=>{output+=data;});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);
  const code=await new Promise<number>(resolve=>child.once('close',value=>resolve(value??1)));
  privateStarts += [...output.matchAll(/^(?:# )?Temporal dev server start: /gm)].length;
  clearTimeout(timer);running.delete(child);
  if(timedOut||interrupted)await pruneTestScratch(scratchRegistries(root)).then(result=>{
   if(result.removed.length)output+='\n'+formatScratchCleanup(result);
  }).catch(error=>{output+=`\nScratch reap failed: ${error}`;});
  // A stopped file prints no summary; then count its finished top-level results.
  const summary=/^# tests \d+$/m.test(output),lines=(pattern:RegExp)=>output.split(/\r?\n/).filter(line=>pattern.test(line)).length;
  const finished:Record<string,number>={tests:lines(/^(?:not )?ok \d+ /),pass:lines(/^ok \d+ (?!.*# SKIP)/),fail:lines(/^not ok \d+ /),skipped:lines(/^ok \d+ .*# SKIP/)};
  const count=(name:string)=>summary?Number([...output.matchAll(new RegExp(`^# ${name} (\\d+)$`,'gm'))].at(-1)?.[1]??0):finished[name]??0;
  const row={file,tests:count('tests'),pass:count('pass'),fail:count('fail')+count('cancelled'),skip:count('skipped')+count('todo'),
   begin,ms:performance.now()-begin,status:timedOut?'TIMEOUT':interrupted?'INTERRUPTED':code===0?'ok':'FAIL'};
  if(row.status==='ok'&&(row.fail||!row.tests))row.status='FAIL';
  record(row,output,code,retry);
 };
 const runPython=(retry=false)=>{
  const begin=performance.now(),python=spawnSync('python',['-m','unittest','discover','-s','test','-p','test_preserved_tests.py'],{cwd:root,encoding:'utf8',windowsHide:true,timeout});
  const output=`${python.stdout??''}${python.stderr??''}`,tests=Number(output.match(/^Ran (\d+) test/m)?.[1]??0);
  const missing=python.error&&(python.error as NodeJS.ErrnoException).code==='ENOENT';
  const fail=missing?0:python.status===0?0:Math.max(1,Number(output.match(/failures=(\d+)/)?.[1]??0)+Number(output.match(/errors=(\d+)/)?.[1]??0));
  const status=missing?'skip':python.status===0&&tests?'ok':'FAIL';
  record({file:pythonFile,tests,pass:Math.max(0,tests-fail),fail,skip:missing?1:0,ms:performance.now()-begin,begin,status},
   missing?'skipped: python is not on PATH':output,python.status,retry);
 };
 const queues=[{files:pools.unit,max:pools.unitJobs,active:0},{files:pools.temporal,max:pools.temporalJobs,active:0}];
 // Keep the browser files and those that launch the most native processes apart, over both pools.
 let heavyFileActive=false;
 try{
  // SDK-only files remain runnable without the CLI. A file that needs it still surfaces its fixture launch error.
  if(namespaces.size&&existsSync(temporalFixtureCli(root))){
   const names=[...namespaces.values()];
   temporalHost=fork(join(root,'test','temporal','shard-service.mjs'),
    retryFailed?[...names,...names.map(name=>name+'-retry')]:names,{cwd:root,windowsHide:true,execArgv:[]});
   const host=temporalHost;
   temporalHostExit=new Promise(resolve=>{
    host.once('exit',code=>resolve(code??1));
    host.once('error',()=>resolve(1));
   });
   temporalAddress=await new Promise<string>((resolve,reject)=>{
    host.once('message',message=>resolve((message as {address:string}).address));
    host.once('error',reject);
    void temporalHostExit!.then(code=>reject(Error(`Temporal shard fixture exited before readiness (exit ${code})`)));
   });
  }
  await Promise.all(Array.from({length:pools.totalJobs},async()=>{
   while(!interrupted){
    const next=queues.filter(queue=>queue.files.length&&queue.active<queue.max)
     .map(queue=>({queue,index:heavyFileActive?queue.files.findIndex(file=>!runsApart(file)):0}))
     .filter(({index})=>index>=0)
     .sort((a,b)=>estimate(b.queue.files[b.index]!)-estimate(a.queue.files[a.index]!))[0];
    if(!next)return;
    const {queue,index}=next;
    const file=queue.files.splice(index,1)[0]!;
    const heavy=runsApart(file);
    queue.active++;
    if(heavy)heavyFileActive=true;
    try{await runFile(file);}finally{queue.active--;if(heavy)heavyFileActive=false;}
   }
  }));
  for(const file of pools.serial)await runFile(file);
  if(files.includes(pythonFile)&&!interrupted)runPython();
  for(const file of files){
   if(interrupted)break;
   if(!failedAttempts.has(file))continue;
   if(file===pythonFile)runPython(true);
   else await runFile(file,true);
  }
 }finally{
  if(temporalHost?.connected)temporalHost.disconnect();
  const hostStatus=await temporalHostExit;
  if(workflowBundle)rmSync(workflowBundle,{force:true});
  if(workflowBundleDirectory)rmdirSync(workflowBundleDirectory);
  if(namespaces.size||privateStarts)console.log(`Temporal dev server starts: ${temporalHost?.pid?1:0} shared, ${privateStarts} private`);
  process.removeListener('SIGINT',interrupt);
  process.removeListener('SIGTERM',interrupt);
  if(temporalAddress&&hostStatus!==0)throw Error(`Temporal shard fixture shutdown failed (exit ${hostStatus})`);
 }
 if(retryFailed){
  const destination=process.env.CRUCIBLE_TEST_FLAKE_REPORT;
  writeFlakeReport(flakes,destination??join(logs,'flakes.json'));
  if(flakes.length)console.log(`Flaky file report: ${destination??join(logs,'flakes.json')}`);
 }
 rows.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
 const observed=Object.fromEntries(rows.map(row=>[row.file,Math.round(row.ms/1000)]));
 // Keep the assignment stable for other shards reading the same timing snapshot.
 writeFileSync(shard||focusedFiles?logs+'-file-seconds.json':timings,JSON.stringify(shard||focusedFiles?observed:{...previous,...observed}));
 const sum=(key:'tests'|'pass'|'fail'|'skip')=>rows.reduce((total,row)=>total+row[key],0);
 const failed=rows.filter(row=>!['ok','skip','FLAKY'].includes(row.status));
 console.log(`\n${'Status'.padEnd(11)}${'Tests'.padStart(6)}${'Pass'.padStart(6)}${'Fail'.padStart(6)}${'Skip'.padStart(6)}${'Seconds'.padStart(9)}  File`);
 for(const row of rows)console.log(`${row.status.padEnd(11)}${String(row.tests).padStart(6)}${String(row.pass).padStart(6)}${String(row.fail).padStart(6)}${String(row.skip).padStart(6)}${(row.ms/1000).toFixed(1).padStart(9)}  ${row.file}`);
 const minutes=(ms:number)=>(ms/60_000).toFixed(1);
 for(const pool of ['Unit','Temporal','Serial']){
  const members=rows.filter(({file})=>file!==pythonFile&&
   (SERIAL_FILES.has(file)?'Serial':isUnit(file)?'Unit':'Temporal')===pool);
  if(!members.length)continue;
  const elapsed=Math.max(...members.map(row=>row.begin+row.ms))-Math.min(...members.map(row=>row.begin));
  console.log(`${pool} pool  ${members.length} files, ${minutes(elapsed)} min elapsed, ${minutes(members.reduce((ms,row)=>ms+row.ms,0))} file-min.`);
 }
 console.log(`\nTotal: ${rows.length}/${files.length} files, ${sum('tests')} tests, ${sum('pass')} pass, ${sum('fail')} fail, ${sum('skip')} skip, `
  +`${failed.length} failing files, ${((performance.now()-started)/60_000).toFixed(1)} min.`);
 if(failed.length)console.log(`Failing file output: ${report}`);
 return failed.length||interrupted?1:0;
}

/**
 * Each failing test's TAP diagnostics (error, expected, actual, stack), capped per test and per file. Workflow
 * commands are paused around it, so test output cannot end the group or issue its own commands. A fixture consistency
 * audit fails the file after every test passed, so its report (on stderr, not in TAP) is shown first.
 */
export function failureDiagnostics(file:string,output:string,perTest=40,perFile=200):string{
 const lines=output.split(/\r?\n/),shown:string[]=[];
 const audit=lines.findIndex(line=>/\bERR_FIXTURE_(?:CONSISTENCY|AUDIT_UNFINISHED)\b/.test(line));
 if(audit>=0){
  const end=lines.findIndex((line,n)=>n>audit&&/^\s*(?:not )?ok \d+ |^# Subtest/.test(line));
  shown.push(...lines.slice(audit,Math.min(end<0?lines.length:end,audit+perTest)));
 }
 for(let n=0;n<lines.length&&shown.length<perFile;n++){
  if(!/^\s*not ok \d+ /.test(lines[n]!))continue;
  const block=[lines[n]!];
  for(let m=n+1;m<lines.length&&!/^\s*(?:not )?ok \d+ /.test(lines[m]!)&&block.length<perTest;m++)block.push(lines[m]!);
  shown.push(...block.slice(0,perFile-shown.length));
 }
 const token=randomUUID();
 return [`::group::Failure diagnostics: ${file}`,`::stop-commands::${token}`,...shown,`::${token}::`,'::endgroup::'].join('\n');
}
