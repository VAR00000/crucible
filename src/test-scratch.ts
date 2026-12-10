import {lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,parse,relative,resolve,toNamespacedPath} from 'node:path';
import {processIdentity} from './process-identity.ts';
import {describeTestServices,inspectTestRun,testEvidenceWarning,testRunOwner,testRunRoots,
  testScratchRegistries,type TestRun} from './test-leftovers.ts';
import {stopVerifiedTestJob,windowsCleanupCommand} from './windows-job.ts';

const hour=3600_000;
const gigabyte=1_000_000_000;

function configuredNumber(env:NodeJS.ProcessEnv,name:string,fallback:number,multiplier:number):number{
  const raw=env[name];
  if(raw===undefined)return fallback*multiplier;
  const value=Number(raw)*multiplier;
  if(!/^\d+(?:\.\d+)?$/.test(raw)||!Number.isSafeInteger(value))
    throw Error(name+' must be a non-negative number within range.');
  return value;
}

export const scratchMinimumAge=(env=process.env)=>configuredNumber(env,'CRUCIBLE_TEST_SCRATCH_MAX_AGE_HOURS',24,hour);
export const scratchDiskWarning=(env=process.env)=>BigInt(configuredNumber(env,'CRUCIBLE_DISK_WARNING_GB',5,gigabyte));
export const scratchTemp=(env=process.env)=>env.TEMP||env.TMP||tmpdir();
export const scratchRegistries=(workspace:string,env=process.env)=>
  testScratchRegistries(scratchTemp(env),env.LOCALAPPDATA,env.CRUCIBLE_TEST_SCRATCH_WORKTREE==='0'?undefined:workspace);

function scratchLocation(path:string){
  const absolute=resolve(path),volume=parse(absolute).root;
  return {child:relative(volume,absolute),boundary:toNamespacedPath(volume)};
}

async function inspectScratch(path:string,tree=true){
  const {child,boundary}=scratchLocation(path);
  const result=(await windowsCleanupCommand(['inspect-test-scratch',child,tree?'tree':'directory',boundary,''])).trim();
  if(result==='missing')return;
  const match=/^(\d+:\d+:-?\d+) (\d+:\d+:-?\d+) (\d+) (\d+) ([012])$/.exec(result);
  if(!match)throw Error('Invalid test scratch inspection receipt');
  return {identity:match[1]!,volume:match[2]!,bytes:BigInt(match[3]!),newest:Number(match[4]),
    protected:match[5]!=='0',skipEvidence:match[5]==='2'};
}

export async function assertScratchRegistryPath(path:string):Promise<void>{
  if(process.platform!=='win32'){
    // Without the native walker, refuse a registry that is not a plain directory.
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw Error('Test scratch registry is not a plain directory: '+path);
    return;
  }
  await inspectScratch(path,false);
}

export async function verifyTestShutdown(root:string,run:TestRun,stop:boolean):Promise<void>{
  // Linux runs verify shutdown by stopping the worker's process group in the harness.
  if(process.platform!=='win32')return;
  const before=await inspectTestRun(root,run);
  if(before.issues.length)throw Error(before.issues.join('. '));
  if(before.jobs.length&&!stop)throw Error('Test jobs are still active: '+before.jobs.map(job=>job.id).join(', '));
  for(const job of before.jobs)stopVerifiedTestJob(job.id,job.owner,job.anchor,job.members);
  const after=before.jobs.length?await inspectTestRun(root,run):before;
  if(after.issues.length||after.jobs.length||after.services.length)
    throw Error(['Test shutdown could not be verified',...after.issues,...describeTestServices(after.services)].join('. '));
}

interface ScratchCleanup {removed:string[];bytes:bigint}
interface ScratchPruneOptions {now?:number;minimumAgeMs?:number;report?:(message:string)=>void}

export async function pruneTestScratch(registries:string[],{
  now=Date.now(),minimumAgeMs=scratchMinimumAge(),report=(message:string)=>console.warn(message),
}:ScratchPruneOptions={}):Promise<ScratchCleanup>{
  const result:ScratchCleanup={removed:[],bytes:0n};
  if(process.platform!=='win32'&&process.platform!=='linux')return result;
  const cutoff=Math.floor(now-minimumAgeMs);
  for(const base of registries){
    try{
      if(!await inspectScratch(base,false))continue;
      for(const {id,root} of testRunRoots(base,report)){
        // Keep the registered path for the native walk, including any ancestor changed since inspection.
        const registeredRoot=join(base,id);
        try{
          const directory=await inspectScratch(registeredRoot,false);
          if(!directory)continue;
          const run=testRunOwner(root,id);
          if(!run)throw Error('Missing test scratch owner (owner.json)');
          if(processIdentity(run.pid)===run.identity)continue;
          const usage=await inspectScratch(registeredRoot);
          if(!usage)continue;
          if(usage.identity!==directory.identity)throw Error('Test scratch directory changed ownership');
          if(!usage.skipEvidence)await verifyTestShutdown(root,run,!usage.protected);
          if(usage.protected)throw Error('Contains a reparse point, Git metadata or retained state.');
          if(usage.newest>=cutoff)continue;
          const owner=testRunOwner(root,id);
          if(owner?.pid!==run.pid||owner.identity!==run.identity||processIdentity(run.pid)===run.identity)
            throw Error('Test controller ownership changed');
          const {child,boundary}=scratchLocation(registeredRoot);
          const bytes=(await windowsCleanupCommand(['remove-test-scratch',child,usage.identity,boundary,usage.volume,String(cutoff)])).trim();
          if(!/^\d+$/.test(bytes))throw Error('Invalid test scratch removal receipt');
          result.removed.push(root);
          result.bytes+=BigInt(bytes);
        }catch(error){report(testEvidenceWarning(registeredRoot,error));}
      }
    }catch(error){report(testEvidenceWarning(base,error));}
  }
  return result;
}

export async function testScratchBytes(registries:string[],report:(message:string)=>void):Promise<bigint>{
  let bytes=0n;
  if(process.platform!=='win32'&&process.platform!=='linux')return bytes;
  for(const base of registries){
    try{bytes+=(await inspectScratch(base))?.bytes??0n;}
    catch(error){report(base+'. '+(error instanceof Error?error.message:String(error)));}
  }
  return bytes;
}

export const formatDiskBytes=(bytes:bigint)=>bytes<BigInt(gigabyte)
  ? `${bytes.toLocaleString('en-US')} bytes` : `${(Number(bytes)/gigabyte).toFixed(2)} GB`;

export function formatScratchCleanup({removed,bytes}:ScratchCleanup):string{
  const directories=removed.length===1?'directory':'directories';
  return [...removed.map(path=>'Removed '+path),
    `Removed ${removed.length} test scratch ${directories} and freed ${formatDiskBytes(bytes)}.`].join('\n');
}
