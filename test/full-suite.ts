import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {availableParallelism} from 'node:os';
import {reapStoppedSuites} from './suite-scratch.ts';

/**
 * Files that hold a machine-wide resource (the Windows verification slot, the shared test-scratch reaper) or time a
 * native worker's exit (herdr.test.ts: a large journal tail failed beside the pools), or that contend for source
 * slots under fixed per-test limits (parallel-source*), run alone after the pools.
 */
export const SERIAL_FILES=new Set(['test/herdr.test.ts','test/verification-slot.test.ts','test/test-scratch.test.ts',
 'experiments/temporal/test/check-fixture.test.mjs',
 // Slot-competition scenarios with fixed per-test limits ran past them beside another Temporal file.
 'experiments/temporal/test/parallel-source.test.mjs','experiments/temporal/test/parallel-source-goals.test.mjs',
 // These native Git and Temporal scenarios exceeded the file deadline in the pools but completed alone.
 'experiments/temporal/test/publication-recovery.test.mjs','experiments/temporal/test/verifier-transport.test.mjs']);
/** Unit files run in a pool sized to the cores; Temporal-server files, each with its own dev server, in a smaller one. */
export function suitePools(files:string[],cores=availableParallelism()):{unit:string[];temporal:string[];serial:string[];unitJobs:number;temporalJobs:number}{
 const jobs=(name:string,fallback:number)=>{const value=Number(process.env[name]);return Number.isSafeInteger(value)&&value>0?value:fallback;};
 const serial=files.filter(file=>SERIAL_FILES.has(file)),rest=files.filter(file=>!SERIAL_FILES.has(file));
 return {unit:rest.filter(file=>file.startsWith('test/')),temporal:rest.filter(file=>!file.startsWith('test/')),serial,
  unitJobs:jobs('HERDR_FACTORY_TEST_JOBS',Math.max(1,Math.min(4,cores))),temporalJobs:jobs('HERDR_FACTORY_TEST_TEMPORAL_JOBS',Math.max(1,Math.min(2,cores-2)))};
}

/** Runs every non-live test file, each through run-tests.ts containment, in bounded pools, and prints a per-file summary. */
export async function runFullSuite(root:string,{fast=false,passThrough=[] as string[]}={}):Promise<number>{
 const list=(directory:string,pattern:RegExp)=>readdirSync(join(root,directory)).filter(name=>pattern.test(name)).sort().map(name=>`${directory}/${name}`);
 const files=[...list('test',/\.test\.ts$/),
  ...(fast?[]:[...list('experiments/temporal/test',/\.test\.mjs$/),...list('deploy/temporal',/\.test\.mjs$/)])]
  // HERDR_FACTORY_TEST_FILES (a regular expression) narrows a suite run, for example to rerun the failing files.
  .filter(file=>!process.env.HERDR_FACTORY_TEST_FILES||new RegExp(process.env.HERDR_FACTORY_TEST_FILES).test(file));
 const timeout=Number(process.env.HERDR_FACTORY_TEST_FILE_TIMEOUT_MS??15*60_000);
 const base=join(tmpdir(),'herdr-factory-tests'),reports=join(base,'reports');
 mkdirSync(reports,{recursive:true});
 // The previous run's logs are replaced: one log per file, and the failing files' output in one place.
 const report=join(reports,fast?'fast-suite-latest.log':'full-suite-latest.log'),logs=join(reports,fast?'fast-suite-latest':'full-suite-latest');
 writeFileSync(report,'');rmSync(logs,{recursive:true,force:true});mkdirSync(logs);
 const rows:{file:string;tests:number;pass:number;fail:number;skip:number;ms:number;status:string}[]=[];
 const started=performance.now();
 const running=new Set<ReturnType<typeof spawn>>();let interrupted=false;
 const interrupt=()=>{interrupted=true;for(const child of running)child.kill();};
 const pools=suitePools(files),timings=join(reports,'file-seconds.json');
 // Longest files first, from the last run's times, so a slow file never starts last.
 let previous:Record<string,number>={};try{previous=JSON.parse(readFileSync(timings,'utf8'));}catch{/* First run: name order. */}
 for(const list of [pools.unit,pools.temporal])list.sort((a,b)=>(previous[b]??0)-(previous[a]??0));
 process.once('SIGINT',interrupt);
 console.log(`${fast?'Fast':'Full'} suite: ${files.length} files${fast?'':' plus Python'}, ${pools.unitJobs} unit and ${pools.temporalJobs} Temporal files at a time, then ${pools.serial.length} alone (per-file limit ${Math.round(timeout/60_000)} min).`);
 const runFile=async(file:string)=>{
  if(interrupted)return;
  const begin=performance.now();
  const child=spawn(process.execPath,['test/run-tests.ts',...passThrough,'--test-reporter=tap','--',file],
   {cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
  running.add(child);
  let output='';
  child.stdout!.setEncoding('utf8').on('data',data=>{output+=data;});
  child.stderr!.setEncoding('utf8').on('data',data=>{output+=data;});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);
  const code=await new Promise<number>(resolve=>child.once('close',value=>resolve(value??1)));
  clearTimeout(timer);running.delete(child);
  if(timedOut||interrupted)await reapStoppedSuites(base).catch(error=>{output+=`\nScratch reap failed: ${error}`;});
  // A stopped file prints no summary; then count its finished top-level results.
  const summary=/^# tests \d+$/m.test(output),lines=(pattern:RegExp)=>output.split(/\r?\n/).filter(line=>pattern.test(line)).length;
  const finished:Record<string,number>={tests:lines(/^(?:not )?ok \d+ /),pass:lines(/^ok \d+ (?!.*# SKIP)/),fail:lines(/^not ok \d+ /),skipped:lines(/^ok \d+ .*# SKIP/)};
  const count=(name:string)=>summary?Number([...output.matchAll(new RegExp(`^# ${name} (\\d+)$`,'gm'))].at(-1)?.[1]??0):finished[name]??0;
  const row={file,tests:count('tests'),pass:count('pass'),fail:count('fail')+count('cancelled'),skip:count('skipped')+count('todo'),
   ms:performance.now()-begin,status:timedOut?'TIMEOUT':interrupted?'INTERRUPTED':code===0?'ok':'FAIL'};
  if(row.status==='ok'&&(row.fail||!row.tests))row.status='FAIL';
  rows.push(row);
  console.log(`${row.status.padEnd(7)} ${file}  ${row.pass}/${row.tests} pass, ${row.fail} fail, ${row.skip} skip, ${(row.ms/1000).toFixed(1)} s`);
  writeFileSync(join(logs,file.replaceAll('/','_')+'.log'),output);
  for(const line of output.split(/\r?\n/).filter(line=>/^ok \d+ .*# SKIP/.test(line)))console.log('  skipped: '+line.replace(/^ok \d+ - /,''));
  if(row.status!=='ok'){
   const failures=output.split(/\r?\n/).filter(line=>/^\s*not ok /.test(line)).join('\n');
   if(failures)console.log(failures);
   writeFileSync(report,`===== ${file} (${row.status}, exit ${code})\n${output}\n`,{flag:'a'});
  }
 };
 const pool=async(list:string[],size:number)=>{
  const queue=[...list];
  await Promise.all(Array.from({length:Math.min(size,queue.length)},async()=>{for(let file=queue.shift();file;file=queue.shift())await runFile(file);}));
 };
 // The serial files hold a machine-wide resource or time native process exits: they run alone after the pools.
 await Promise.all([pool(pools.unit,pools.unitJobs),pool(pools.temporal,pools.temporalJobs)]);
 await pool(pools.serial,1);
 rows.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
 writeFileSync(timings,JSON.stringify({...previous,...Object.fromEntries(rows.map(row=>[row.file,Math.round(row.ms/1000)]))}));
 if(!fast&&!interrupted){
  // The only Python test covers a Python helper; it needs nothing beyond a Python 3 interpreter.
  const begin=performance.now(),python=spawnSync('python',['-m','unittest','discover','-s','test','-p','test_preserved_tests.py'],{cwd:root,encoding:'utf8',windowsHide:true,timeout});
  const text=`${python.stdout??''}${python.stderr??''}`,tests=Number(text.match(/^Ran (\d+) test/m)?.[1]??0);
  const missing=python.error&&(python.error as NodeJS.ErrnoException).code==='ENOENT';
  const fail=missing?0:python.status===0?0:Math.max(1,Number(text.match(/failures=(\d+)/)?.[1]??0)+Number(text.match(/errors=(\d+)/)?.[1]??0));
  const row={file:'test/test_preserved_tests.py',tests,pass:tests-fail,fail,skip:missing?1:0,ms:performance.now()-begin,
   status:missing?'skip':python.status===0&&tests?'ok':'FAIL'};
  rows.push(row);
  console.log(`${row.status.padEnd(7)} ${row.file}  ${missing?'skipped: python is not on PATH':`${row.pass}/${row.tests} pass, ${row.fail} fail`}, ${(row.ms/1000).toFixed(1)} s`);
  if(row.status==='FAIL')writeFileSync(report,`===== ${row.file}\n${text}\n`,{flag:'a'});
 }
 process.removeListener('SIGINT',interrupt);
 const sum=(key:'tests'|'pass'|'fail'|'skip')=>rows.reduce((total,row)=>total+row[key],0);
 const failed=rows.filter(row=>row.status!=='ok'&&row.status!=='skip');
 console.log(`\n${'Status'.padEnd(11)}${'Tests'.padStart(6)}${'Pass'.padStart(6)}${'Fail'.padStart(6)}${'Skip'.padStart(6)}${'Seconds'.padStart(9)}  File`);
 for(const row of rows)console.log(`${row.status.padEnd(11)}${String(row.tests).padStart(6)}${String(row.pass).padStart(6)}${String(row.fail).padStart(6)}${String(row.skip).padStart(6)}${(row.ms/1000).toFixed(1).padStart(9)}  ${row.file}`);
 console.log(`\nTotal: ${rows.length}/${files.length+(fast?0:1)} files, ${sum('tests')} tests, ${sum('pass')} pass, ${sum('fail')} fail, ${sum('skip')} skip, `
  +`${failed.length} failing files, ${((performance.now()-started)/60_000).toFixed(1)} min.`);
 if(failed.length)console.log(`Failing file output: ${report}`);
 return failed.length||interrupted?1:0;
}
