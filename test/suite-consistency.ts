import {closeSync,lstatSync,openSync,readdirSync,readFileSync,readSync,realpathSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {openReadOnlyDatabase} from '../src/platform/sqlite-read-only.ts';

export const auditFailure='ERR_FIXTURE_CONSISTENCY';
/** The audit ran out of time before it found anything, so unlike a finding it leaves the file its retry. */
export const auditUnfinished='ERR_FIXTURE_AUDIT_UNFINISHED';

const stores=[
  {path:/(?:^|[\\/])watcher[\\/]queue\.sqlite$/i,kind:'watcher'},
  {path:/\.(?:sqlite|db)$|(?:^|[\\/])sessions\.json\.lock$/i,kind:'sqlite'},
] as const;
const exemptions=new Map<string,string>();
const busyTimeout=250;
// Activation reads these sealed snapshots without creating WAL sidecars.
const releaseBackup=/(?:^|[\\/])(?:factory|queue)-before-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{8}\.sqlite$/;

export function exemptFixtureConsistency(state:string,reason:string){
  if(!reason.trim())throw Error('Explain why the fixture deliberately leaves inconsistent state.');
  exemptions.set(realpathSync.native(state),reason);
}

export function fixtureConsistencyExemptions(){
  return [...exemptions];
}

function stateStore(path:string){
  const kind=stores.find(store=>store.path.test(path))?.kind;
  if(kind)return {path,kind,state:kind==='watcher'?dirname(dirname(path)):dirname(path)};
}

type StateStore=NonNullable<ReturnType<typeof stateStore>>;
/** Chromium keeps its own databases locked in the profile that Playwright creates in the shared folder; none is a Crucible store. */
const browserProfile=/^playwright_\w+_profile-/;
/** Another test file of the run may remove its scratch while this one audits the shared folder. It audits its own stores first (#1165). */
const isGone=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';
const entries=(folder:string)=>{
  try{return readdirSync(folder,{withFileTypes:true});}
  catch(error){if(isGone(error))return [];throw error;}
};
function* directoryStores(root:string):Generator<StateStore>{
  for(const entry of entries(root)){
    const path=join(root,entry.name);
    if(entry.isDirectory()&&entry.name!=='node_modules'&&!browserProfile.test(entry.name))yield* directoryStores(path);
    if(entry.isFile()){
      const store=stateStore(path);
      if(store)yield store;
    }
  }
}

export function* fixtureStores(path:string,excluded:ReadonlyMap<string,string>=exemptions):Generator<StateStore>{
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat?.isDirectory()&&!stat?.isFile())return;
  const resolved=realpathSync.native(path),single=stat.isFile()?stateStore(resolved):undefined;
  for(const store of stat.isDirectory()?directoryStores(resolved):single?[single]:[]){
    if(!excluded.has(store.state))yield store;
  }
}

function hasFactorySchema(database:string,copiedState:boolean){
  const header=Buffer.alloc(16);
  const file=openSync(database,'r');
  try{readSync(file,header);}finally{closeSync(file);}
  if(header.toString()!=='SQLite format 3\0')return false;
  using probe=openReadOnlyDatabase(database,copiedState,busyTimeout);
  return !!probe.prepare("SELECT 1 FROM sqlite_schema WHERE name='intakes' AND type='table'").get();
}

function isSqliteLocked(error:unknown){
  if(!(error instanceof Error)||!('errcode' in error)||typeof error.errcode!=='number')return false;
  const primaryCode=error.errcode&0xff;
  return primaryCode===5||primaryCode===6; // SQLITE_BUSY / SQLITE_LOCKED, including extended codes.
}

/** A read-only connection could not recover or index a WAL: SQLITE_READONLY_* on Windows, SQLITE_CANTOPEN when it cannot create the -shm. */
function isSqliteReadOnly(error:unknown){
  if(!(error instanceof Error)||!('errcode' in error)||typeof error.errcode!=='number')return false;
  const primaryCode=error.errcode&0xff;
  return primaryCode===8||primaryCode===14;
}

async function auditSuiteDirectories(paths:string[],excluded:ReadonlyMap<string,string>){
  const address=process.env.HERDR_FACTORY_TEST_TEMPORAL_ADDRESS,namespace=process.env.HERDR_FACTORY_TEST_TEMPORAL_NAMESPACE;
  const problems=new Set<string>(),checkedWatchers=new Set<string>();
  // Told at once: an audit that runs out of time later must not lose what it found.
  const found=(problem:string)=>{
    if(problems.has(problem))return;
    writeSync(2,(problems.size?'':auditFailure+'\n')+problem+'\n');
    problems.add(problem);
  };
  const audit=async(state:string,database:string,kind:StateStore['kind'],copiedState:boolean)=>{
    if(kind==='watcher'&&checkedWatchers.has(state)||kind==='sqlite'&&!hasFactorySchema(database,copiedState))return;
    // The preload must leave execution modules available for tests to mock before their first import.
    const {auditStateConsistency}=await import('../src/install/consistency-audit.ts');
    const {FactoryStore}=await import('../src/store.ts');
    const store=kind==='sqlite'?new FactoryStore(database,{readOnly:true,copiedState,readTimeout:busyTimeout}):undefined;
    try{
      const {findings,watcherReadError}=await auditStateConsistency(state,store,{offline:!address||!namespace,address,namespace});
      checkedWatchers.add(state);
      for(const finding of findings)found(finding.line);
      if(watcherReadError){
        const {path,error}=watcherReadError;
        const reason=error instanceof Error?error.message:String(error);
        found(isSqliteLocked(error)?`audit skipped: ${path} locked`:`audit failed: ${path} unreadable: ${reason}`);
      }
    }finally{store?.close();}
  };
  for(const path of paths)for(const {state,path:database,kind} of fixtureStores(path,excluded)){
    const copiedState=releaseBackup.test(database);
    try{
      try{await audit(state,database,kind,copiedState);}
      catch(error){
        // A database whose writer was killed keeps a WAL that a read-only connection must not recover: on Windows that
        // fails with SQLITE_READONLY (#968). Its writer is gone at cleanup, so read it as an offline copy, which reads the
        // WAL into private memory and writes nothing.
        if(copiedState||!isSqliteReadOnly(error))throw error;
        await audit(state,database,kind,true);
      }
    }catch(error){if(!isGone(error))found(isSqliteLocked(error)?`audit skipped: ${database} locked`:String(error));}
  }
  if(problems.size)process.exitCode=1;
}

if(import.meta.main){
  const {paths,exemptions}=JSON.parse(readFileSync(0,'utf8'));
  await auditSuiteDirectories(paths,new Map(exemptions));
}
