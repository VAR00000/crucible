import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {availableParallelism,tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {machineLeasesEnabled} from '../src/machine-lease-settings.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';
import {reapStoppedSuites} from './suite-scratch.ts';
import {testLeaseAdmitted,testLeaseKind,type TestLeaseBinding} from './test-lease.ts';

const pythonFile='test/test_preserved_tests.py';
const isUnit=(file:string)=>file.startsWith('test/')&&!file.startsWith('test/temporal/');
interface SuiteShard {index:number;count:number}
export const shardTimingFile='test/ci-test-durations.json';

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

export function shardFiles(files:string[],{index,count}:SuiteShard,previous:Record<string,number>):string[]{
 if(!files.length)return [];
 const recorded=Object.values(previous).filter(seconds=>Number.isFinite(seconds)&&seconds>=0).sort((a,b)=>a-b);
 const fallback=recorded[Math.floor(recorded.length/2)]??1;
 const weighted=files.toSorted().map(file=>{
  const measured=previous[file];
  const seconds=measured!==undefined&&Number.isFinite(measured)&&measured>=0?Math.max(1,measured):
   file.startsWith('test/')?defaultFileSeconds(file):fallback;
  // Serial files occupy the whole runner. The heavy Temporal files also run one at a time.
  return {file,seconds,weight:seconds*(SERIAL_FILES.has(file)||highSubprocessLoad(file)||file===pythonFile?4:
   file.startsWith('test/temporal/')?4/3:1)};
 });
 const dedicated=weighted.filter(({seconds})=>seconds>=180).sort((a,b)=>b.seconds-a.seconds).slice(0,count-1);
 if(index<=dedicated.length)return [dedicated[index-1]!.file];
 const shared=weighted.filter(file=>!dedicated.includes(file)).sort((a,b)=>b.weight-a.weight);
 // Stable ties keep the name order and favor the lowest shard index.
 const shards=Array.from({length:Math.min(count-dedicated.length,shared.length)},()=>({files:[] as string[],weight:0}));
 for(const {file,weight} of shared){
  const lightest=shards.reduce((best,shard)=>shard.weight<best.weight?shard:best);
  lightest.files.push(file);
  lightest.weight+=weight;
 }
 return shards[index-1-dedicated.length]?.files??[];
}

export function readShardTimings(root:string):Record<string,number>{
 return JSON.parse(readFileSync(join(root,shardTimingFile),'utf8'));
}

/**
 * The Windows verification slot and shared test-scratch reaper run alone.
 * herdr.test.ts also needs an uncontended native process exit for its large journal test.
 * The machine lease tests start nested Windows harnesses and need uncontended process startup.
 * The wake authority test temporarily makes a named Windows wake marker unreadable.
 * The worker supervision test needs uncontended Windows CLI startup for its ownership checks.
 * The activation goal test needs an uncontended Temporal startup before exercising retained workflows.
 * The Docker outage and full recreation tests need uncontended time on the Docker daemon.
 */
export const SERIAL_FILES=new Set(['test/herdr.test.ts','test/machine-leases.test.ts','test/verification-slot.test.ts','test/test-scratch.test.ts',
 'test/superagent-waking.test.ts','test/worker-supervision.test.ts','test/temporal/activation-goals.test.mjs',
 'test/temporal/deploy/persistence.test.mjs','test/temporal/deploy/persistence-recreation.test.mjs']);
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
export async function runFullSuite(root:string,{fast=false,passThrough=[],selectedFiles,shard,suiteLease}: {
 fast?:boolean;passThrough?:string[];selectedFiles?:string[];shard?:SuiteShard;suiteLease?:TestLeaseBinding;
}={}):Promise<number>{
 const timeout=Number(process.env.HERDR_FACTORY_TEST_FILE_TIMEOUT_MS??15*60_000);
 const base=join(tmpdir(),'herdr-factory-tests'),reports=join(base,'reports');
 mkdirSync(reports,{recursive:true});
 const timings=join(reports,'file-seconds.json');
 let previous:Record<string,number>=shard?readShardTimings(root):{};
 if(!shard)try{
  const recorded=JSON.parse(readFileSync(timings,'utf8'));
  if(recorded&&typeof recorded==='object'&&!Array.isArray(recorded)){
   // Carry forward pre-1.4.0 timings until a run has observed the new paths.
   previous=Object.fromEntries(Object.entries(recorded).map(([file,seconds])=>{
    const path=file.replace(/^experiments\/temporal\/test\//,'test/temporal/')
     .replace(/^deploy\/temporal\//,'test/temporal/deploy/');
    return [path,recorded[path]??seconds];
   }));
  }
 }catch{/* No recorded timings. */}
 const inventory=suiteFiles(root,fast);
 if(selectedFiles?.some(file=>file===pythonFile||!inventory.includes(file)))throw Error('Affected selection contains a path outside the test inventory');
 // HERDR_FACTORY_TEST_FILES narrows a suite run, for example to rerun the failing files.
 const pattern=process.env.HERDR_FACTORY_TEST_FILES,filter=pattern&&new RegExp(pattern);
 const selected=inventory.filter(file=>file===pythonFile?!selectedFiles:
  (!selectedFiles||selectedFiles.includes(file))&&(!filter||filter.test(file)));
 const files=shard?shardFiles(selected,shard,previous):selected;
 const label=selectedFiles?'affected':fast?'fast':'full';
 const stem=`${label}-suite${shard?`-shard-${shard.index}-of-${shard.count}`:''}`;
 const perRunReports=machineLeasesEnabled(),latest=join(reports,stem+'-latest');
 const logs=perRunReports?mkdtempSync(join(reports,stem+'-')):latest;
 const report=perRunReports?join(logs,'failures.log'):latest+'.log';
 writeFileSync(report,'');
 if(!perRunReports){rmSync(logs,{recursive:true,force:true});mkdirSync(logs);}
 const rows:{file:string;tests:number;pass:number;fail:number;skip:number;begin:number;ms:number;status:string}[]=[];
 const started=performance.now();
 const running=new Set<ReturnType<typeof spawn>>();let interrupted=false;
 const interrupt=()=>{interrupted=true;for(const child of running)child.kill();};
 const pools=suitePools(files.filter(file=>file!==pythonFile));
 // Longest files first, from the last run's times, so a slow file never starts last.
 const estimate=(file:string)=>previous[file]??(shard?defaultFileSeconds(file):highSubprocessLoad(file)?120:
  isUnit(file)&&!file.startsWith('test/dashboard-browser')?5:60);
 for(const list of [pools.unit,pools.temporal,pools.serial])list.sort((a,b)=>estimate(b)-estimate(a));
 let workflowBundleDirectory:string|undefined,workflowBundle:string|undefined;
 if(pools.temporal.length>1){
  const fixture=pathToFileURL(join(root,'test','temporal','service.mjs')).href;
  const {bundleFactoryWorkflows}=await import(fixture) as {bundleFactoryWorkflows():Promise<{code:string}>};
  const {code}=await bundleFactoryWorkflows();
  workflowBundleDirectory=mkdtempSync(join(base,'workflow-bundle-'));
  workflowBundle=join(workflowBundleDirectory,'workflow.js');
  writeFileSync(workflowBundle,code);
 }
 process.once('SIGINT',interrupt);
 process.once('SIGTERM',interrupt);
 console.log(`${label} suite${shard?` shard ${shard.index}/${shard.count}`:''}: ${files.length} files, ${pools.totalJobs} concurrent files (up to ${pools.unitJobs} unit and ${pools.temporalJobs} Temporal), then ${pools.serial.length} alone (per-file limit ${Math.round(timeout/60_000)} min).`);
 const runFile=async(file:string)=>{
  if(interrupted)return;
  const begin=performance.now();
  const inheritsLease=suiteLease&&testLeaseKind(false,[file]);
  const child=spawn(process.execPath,['test/run-tests.ts',...passThrough,'--test-reporter=tap','--',file],
   {cwd:root,env:{...process.env,HERDR_FACTORY_TEST_WORKFLOW_BUNDLE:workflowBundle,HERDR_FACTORY_TEST_SUITE_LEASE:suiteLease?.id,
    ...(suiteLease?{CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:suiteLease.directory}:{})},windowsHide:true,
    stdio:inheritsLease?['ignore','pipe','pipe','ipc']:['ignore','pipe','pipe']});
  running.add(child);
  let output='';
  child.stdout!.setEncoding('utf8').on('data',data=>{output+=data;});
  child.stderr!.setEncoding('utf8').on('data',data=>{output+=data;});
  let timedOut=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const startTimeout=()=>{timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);};
  if(inheritsLease)child.once('message',message=>{if(message===testLeaseAdmitted)startTimeout();});
  else startTimeout();
  const code=await new Promise<number>(resolve=>child.once('close',value=>resolve(value??1)));
  clearTimeout(timer);running.delete(child);
  if(timedOut||interrupted)await reapStoppedSuites(base).catch(error=>{output+=`\nScratch reap failed: ${error}`;});
  // A stopped file prints no summary; then count its finished top-level results.
  const summary=/^# tests \d+$/m.test(output),lines=(pattern:RegExp)=>output.split(/\r?\n/).filter(line=>pattern.test(line)).length;
  const finished:Record<string,number>={tests:lines(/^(?:not )?ok \d+ /),pass:lines(/^ok \d+ (?!.*# SKIP)/),fail:lines(/^not ok \d+ /),skipped:lines(/^ok \d+ .*# SKIP/)};
  const count=(name:string)=>summary?Number([...output.matchAll(new RegExp(`^# ${name} (\\d+)$`,'gm'))].at(-1)?.[1]??0):finished[name]??0;
  const row={file,tests:count('tests'),pass:count('pass'),fail:count('fail')+count('cancelled'),skip:count('skipped')+count('todo'),
   begin,ms:performance.now()-begin,status:timedOut?'TIMEOUT':interrupted?'INTERRUPTED':code===0?'ok':'FAIL'};
  if(row.status==='ok'&&(row.fail||!row.tests))row.status='FAIL';
  rows.push(row);
  console.log(`${row.status.padEnd(7)} ${file}  ${row.pass}/${row.tests} pass, ${row.fail} fail, ${row.skip} skip, ${(row.ms/1000).toFixed(1)} s`);
  writeFileSync(join(logs,file.replaceAll('/','_')+'.log'),output);
  for(const line of output.split(/\r?\n/).filter(line=>/^\s*ok \d+ .*# SKIP/.test(line)))console.log('  skipped: '+line.replace(/^\s*ok \d+ - /,''));
  if(row.status!=='ok'){
   const failures=output.split(/\r?\n/).filter(line=>/^\s*not ok /.test(line)).join('\n');
   if(failures)console.log(failures);
   writeFileSync(report,`===== ${file} (${row.status}, exit ${code})\n${output}\n`,{flag:'a'});
  }
 };
 const queues=[{files:pools.unit,max:pools.unitJobs,active:0},{files:pools.temporal,max:pools.temporalJobs,active:0}];
 // Keep the files that launch the most native processes apart within the Temporal pool.
 let heavyFileActive=false;
 try{
  await Promise.all(Array.from({length:pools.totalJobs},async()=>{
   while(!interrupted){
    const next=queues.filter(queue=>queue.files.length&&queue.active<queue.max)
     .map(queue=>({queue,index:heavyFileActive?queue.files.findIndex(file=>!highSubprocessLoad(file)):0}))
     .filter(({index})=>index>=0)
     .sort((a,b)=>estimate(b.queue.files[b.index]!)-estimate(a.queue.files[a.index]!))[0];
    if(!next)return;
    const {queue,index}=next;
    const file=queue.files.splice(index,1)[0]!;
    const heavy=highSubprocessLoad(file);
    queue.active++;
    if(heavy)heavyFileActive=true;
    try{await runFile(file);}finally{queue.active--;if(heavy)heavyFileActive=false;}
   }
  }));
  for(const file of pools.serial)await runFile(file);
 }finally{
  if(workflowBundle)rmSync(workflowBundle,{force:true});
  if(workflowBundleDirectory)rmdirSync(workflowBundleDirectory);
 }
 if(files.includes(pythonFile)&&!interrupted){
  // The only Python test covers a Python helper; it needs nothing beyond a Python 3 interpreter.
  const begin=performance.now(),python=spawnSync('python',['-m','unittest','discover','-s','test','-p','test_preserved_tests.py'],{cwd:root,encoding:'utf8',windowsHide:true,timeout});
  const text=`${python.stdout??''}${python.stderr??''}`,tests=Number(text.match(/^Ran (\d+) test/m)?.[1]??0);
  const missing=python.error&&(python.error as NodeJS.ErrnoException).code==='ENOENT';
  const fail=missing?0:python.status===0?0:Math.max(1,Number(text.match(/failures=(\d+)/)?.[1]??0)+Number(text.match(/errors=(\d+)/)?.[1]??0));
  const row={file:pythonFile,tests,pass:tests-fail,fail,skip:missing?1:0,ms:performance.now()-begin,
   begin,status:missing?'skip':python.status===0&&tests?'ok':'FAIL'};
  rows.push(row);
  console.log(`${row.status.padEnd(7)} ${row.file}  ${missing?'skipped: python is not on PATH':`${row.pass}/${row.tests} pass, ${row.fail} fail`}, ${(row.ms/1000).toFixed(1)} s`);
  if(row.status==='FAIL')writeFileSync(report,`===== ${row.file}\n${text}\n`,{flag:'a'});
 }
 rows.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
 const observed=Object.fromEntries(rows.map(row=>[row.file,Math.round(row.ms/1000)]));
 // Keep the assignment stable for other shards reading the same timing snapshot.
 if(perRunReports){
  writeFileSync(join(logs,'file-seconds.json'),JSON.stringify(observed));
  if(!shard)writeSuiteAtomicFile(timings,JSON.stringify({...previous,...observed}));
 }else writeFileSync(shard?latest+'-file-seconds.json':timings,JSON.stringify(shard?observed:{...previous,...observed}));
 process.removeListener('SIGINT',interrupt);
 process.removeListener('SIGTERM',interrupt);
 const sum=(key:'tests'|'pass'|'fail'|'skip')=>rows.reduce((total,row)=>total+row[key],0);
 const failed=rows.filter(row=>row.status!=='ok'&&row.status!=='skip');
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
 if(perRunReports){
  writeSuiteAtomicFile(latest+'.json',JSON.stringify({directory:basename(logs)}));
  console.log(`Test reports: ${logs}`);
 }
 if(failed.length)console.log(`Failing file output: ${report}`);
 return failed.length||interrupted?1:0;
}
