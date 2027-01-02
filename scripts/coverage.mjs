#!/usr/bin/env node
// Measures which src/ code the tests exercise and keeps it from dropping.
//
//   npm run coverage [-- <run-tests arguments>]   run tests with coverage, then report into coverage/
//   node scripts/coverage.mjs --out <file> [<run-tests arguments>]   run tests, write one compacted file (a CI shard)
//   node scripts/coverage.mjs compact <raw> <out>   fold raw V8 files into one src/-only file
//   node scripts/coverage.mjs report <dir> [--ratchet]   report compacted files; --ratchet compares to the baseline
//
// Every Node process the tests start inherits NODE_V8_COVERAGE and writes its own
// raw file, mostly about node_modules. A full suite writes tens of gigabytes, so
// the run folds them into src/-only coverage as it goes and CI merges the shards.
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {appendFileSync,existsSync,mkdirSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {mergeProcessCovs} from '@bcoe/v8-coverage';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const defaultBaseline=join(root,'coverage-baseline.json');
// A drop of more than this many percentage points below the baseline fails the ratchet.
const tolerance=0.5;
const metrics=['lines','branches'];

const sourcePrefix=pathToFileURL(join(root,'src')+'/').href;
const windows=process.platform==='win32';
const inSource=url=>typeof url==='string'&&(windows?url.toLowerCase().startsWith(sourcePrefix.toLowerCase()):url.startsWith(sourcePrefix));

/** Folds raw V8 coverage files, deleting each one, into one process coverage that names src/ scripts only. */
export class Compactor{
  merged={result:[]};
  files=0;
  folded=new Set();
  /** Folds the finished files in rawDirectory. Without final, files written in the last seconds wait for the next pass. */
  fold(rawDirectory,{final=false}={}){
    if(!existsSync(rawDirectory))return;
    const now=Date.now();
    for(const name of readdirSync(rawDirectory)){
      if(!name.endsWith('.json')||this.folded.has(name))continue;
      const file=join(rawDirectory,name);
      try{
        const age=now-statSync(file).mtimeMs;
        if(!final&&age<settleMs)continue;
        let data;
        try{data=JSON.parse(readFileSync(file,'utf8'));}
        catch{
          // A process killed while writing leaves a truncated file; a file still being written parses on a later pass.
          if(final||age>abandonMs)removeQuietly(file);
          continue;
        }
        // One spelling per file: c8 matches paths case-sensitively, and Windows paths may differ in case.
        const result=(Array.isArray(data?.result)?data.result:[]).filter(script=>inSource(script?.url))
          .map(script=>windows?{...script,url:sourcePrefix+script.url.slice(sourcePrefix.length)}:script);
        if(result.length)this.merged=mergeProcessCovs([this.merged,{result}]);
        this.files++;
        this.folded.add(name);
        removeQuietly(file);
      }catch(error){
        // A scanner holding the file open on Windows must not stop the test run.
        console.warn(`coverage: skipped ${name} for now: ${error instanceof Error?error.message:error}`);
      }
    }
  }
  write(outFile){
    mkdirSync(dirname(outFile),{recursive:true});
    writeFileSync(outFile,JSON.stringify(this.merged));
    console.log(`coverage: compacted ${this.files} raw files into ${this.merged.result.length} src/ scripts in ${outFile}`);
  }
}
const settleMs=5_000,abandonMs=120_000,foldEveryMs=20_000;
function removeQuietly(path,options={}){
  try{rmSync(path,{force:true,maxRetries:5,...options});}
  catch(error){console.warn(`coverage: could not remove ${path}: ${error instanceof Error?error.message:error}`);}
}

/** Folds every raw file in rawDirectory into outFile. */
export function compact(rawDirectory,outFile){
  const compactor=new Compactor();
  compactor.fold(rawDirectory,{final:true});
  compactor.write(outFile);
}

function c8Report(dataDirectory,reportsDirectory){
  const c8=join(root,'node_modules','c8','bin','c8.js');
  const result=spawnSync(process.execPath,[c8,'report','--temp-directory',dataDirectory,'--reports-dir',reportsDirectory,
    '--src',root,'--all','--include','src/**','--exclude','**/*.d.ts','--exclude','**/*.d.mts',
    '--reporter','text-summary','--reporter','json-summary','--reporter','lcov'],
  {cwd:root,stdio:'inherit',windowsHide:true});
  if(result.status!==0)throw Error(`c8 report failed with ${result.error?.message??`exit code ${result.status}`}`);
  return JSON.parse(readFileSync(join(reportsDirectory,'coverage-summary.json'),'utf8')).total;
}

/** Returns the failures of a total against the committed baseline. */
export function ratchetFailures(total,baseline,allowed=tolerance){
  return metrics.flatMap(metric=>{
    const actual=total[metric]?.pct,expected=baseline[metric];
    if(typeof actual!=='number'||typeof expected!=='number')return [`${metric}: no ${typeof expected!=='number'?'baseline':'measurement'}`];
    return actual<expected-allowed?[`${metric} coverage ${actual}% is more than ${allowed} points below the baseline ${expected}%`]:[];
  });
}

/** Reports merged coverage files; with ratchet, returns 1 when coverage fell below the baseline. */
export function report(dataDirectory,{ratchet=false,reportsDirectory=join(root,'coverage'),baselineFile=defaultBaseline}={}){
  const total=c8Report(resolve(dataDirectory),reportsDirectory);
  const measured=Object.fromEntries(metrics.map(metric=>[metric,total[metric].pct]));
  const line=`Coverage of src/: lines ${measured.lines}%, branches ${measured.branches}%`;
  console.log(line);
  if(process.env.GITHUB_ACTIONS==='true')console.log(`::notice title=coverage::${line}`);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,`### ${line}\n`);
  if(!ratchet)return 0;
  if(!existsSync(baselineFile)){
    // Bootstrap: CI workflow changes first run on the public main branch, so the first baseline comes from there.
    const missing=`No coverage baseline yet. Commit ${JSON.stringify(measured)} as coverage-baseline.json to start the ratchet.`;
    console.log(process.env.GITHUB_ACTIONS==='true'?`::warning title=coverage::${missing}`:`coverage: ${missing}`);
    return 0;
  }
  const baseline=JSON.parse(readFileSync(baselineFile,'utf8'));
  const failures=ratchetFailures(total,baseline);
  for(const failure of failures)console.error(`coverage: ${failure}`);
  if(failures.length)return 1;
  const raised=metrics.filter(metric=>measured[metric]>baseline[metric]+tolerance);
  if(raised.length)console.log(`coverage: ${raised.join(' and ')} rose above the baseline; raise coverage-baseline.json in a deliberate commit.`);
  return 0;
}

/**
 * Runs the test harness with coverage, folding raw files while it runs: a full
 * suite writes tens of gigabytes of them. With out, writes the compacted file
 * there; otherwise reports into coverage/.
 */
async function run(testArgs,out){
  const coverage=join(root,'coverage'),raw=join(coverage,'raw'),merged=join(coverage,'merged');
  if(out===undefined)rmSync(coverage,{recursive:true,force:true});
  else rmSync(raw,{recursive:true,force:true});
  mkdirSync(raw,{recursive:true});
  // Only code that runs from src/ is counted. Without its stamp, nothing runs from the build.
  rmSync(join(root,'dist','build.json'),{force:true});
  const compactor=new Compactor();
  const tests=spawn(process.execPath,[join(root,'test','run-tests.ts'),...testArgs],
    {cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,NODE_V8_COVERAGE:raw}});
  // The harness stops its workers and services on SIGINT/SIGTERM; pass both on and wait for it.
  const forward=signal=>{tests.kill(signal);};
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,forward);
  const folding=setInterval(()=>compactor.fold(raw),foldEveryMs);
  const [code]=await once(tests,'exit');
  clearInterval(folding);
  for(const signal of ['SIGINT','SIGTERM'])process.off(signal,forward);
  // Coverage that a process outliving the harness writes after this pass is not counted.
  compactor.fold(raw,{final:true});
  compactor.write(out===undefined?join(merged,'coverage.json'):resolve(out));
  removeQuietly(raw,{recursive:true});
  if(out!==undefined)return code??1;
  const reported=report(merged);
  return (code??1)||reported;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,...rest]=process.argv.slice(2);
  if(command==='compact'){
    if(rest.length!==2)throw Error('Usage: node scripts/coverage.mjs compact <raw directory> <output file>');
    compact(rest[0],rest[1]);
  }else if(command==='report'){
    const ratchet=rest.includes('--ratchet'),directories=rest.filter(arg=>arg!=='--ratchet');
    if(directories.length!==1)throw Error('Usage: node scripts/coverage.mjs report <merged directory> [--ratchet]');
    process.exitCode=report(directories[0],{ratchet});
  }else{
    const args=command===undefined?[]:[command,...rest];
    const outAt=args[0]==='--out'?1:-1;
    if(outAt===1&&args[1]===undefined)throw Error('Usage: node scripts/coverage.mjs --out <file> [run-tests arguments]');
    process.exitCode=await run(outAt===1?args.slice(2):args,outAt===1?args[1]:undefined);
  }
}
