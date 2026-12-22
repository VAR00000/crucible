import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {installer} from '../src/install/installer.ts';
import {STATE_IDENTITY_FILE} from '../src/platform/state-home.ts';
import {FactoryStore} from '../src/store.ts';
const scriptModule:string='../scripts/migrate-state.mjs';
type Options=Record<string,unknown>;
const {runStateMigration}=await import(scriptModule) as {runStateMigration(options:Options):Promise<{status:string;state:string;dashboard?:string}>};

function home(t:TestContext,store:boolean){
 const localAppData=mkdtempSync(join(tmpdir(),'hf-migrate-state-'));
 t.after(()=>rmSync(localAppData,{recursive:true,force:true}));
 mkdirSync(join(localAppData,'crucible'));
 if(store)writeFileSync(join(localAppData,'crucible','factory.sqlite'),'');
 return localAppData;
}
const common=(localAppData:string,lines:string[])=>({localAppData,inspect:()=>[],stop:()=>'absent',print:(line:string)=>lines.push(line),
 migrate:async()=>({status:'current',state:join(localAppData,'crucible'),warnings:[]})});

test('migrate-state always leaves a verified dashboard for the selected store, also on a retry that stopped nothing',async t=>{
 const localAppData=home(t,true),lines:string[]=[],asked:unknown[]=[];
 const result=await runStateMigration({...common(localAppData,lines),ensure:async(state:string,options:Options)=>{asked.push([state,options]);return {url:'http://127.0.0.1:8240/'};}});
 assert.deepEqual(asked,[[join(localAppData,'crucible'),{force:true,expectedPort:8240}]]);
 assert.equal(result.dashboard,'http://127.0.0.1:8240/');
 assert.ok(lines.includes('Dashboard http://127.0.0.1:8240/'),lines.join('\n'));
});

test('migrate-state fails explicitly when the dashboard cannot be verified, never printing an undefined address',async t=>{
 for(const ensure of [async()=>undefined,async()=>{throw Error('Dashboard port 8240 is unavailable');}]){
  const localAppData=home(t,true),lines:string[]=[];
  await assert.rejects(runStateMigration({...common(localAppData,lines),ensure}),/dashboard for .*crucible could not be started and verified on port 8240/);
  assert.ok(!lines.some(line=>line.includes('undefined')),lines.join('\n'));
 }
});

test('migrate-state starts no dashboard for a home without a store',async t=>{
 const localAppData=home(t,false),lines:string[]=[];
 const result=await runStateMigration({...common(localAppData,lines),ensure:async()=>{throw Error('not asked');}});
 assert.equal(result.dashboard,undefined);
});

test('a failed Git worktree listing is reported in migration and doctor and retried on the next migration',async t=>{
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-migrate-worktrees-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const localAppData=join(root,'Local'),legacy=join(localAppData,'herdr-factory'),current=join(localAppData,'crucible');
 const repo=join(root,'repo'),worktree=join(legacy,'work');
 mkdirSync(legacy,{recursive:true});mkdirSync(repo);
 writeFileSync(join(legacy,'config.json'),'{"version":1}');
 const execute=childProcess.execFileSync;
 const git=(...args:string[])=>execute('git',args,{cwd:repo,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
 git('init','-q','-b','main');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','initial','--allow-empty');
 git('worktree','add','-qb','assignment',worktree);
 const store=new FactoryStore(join(legacy,'factory.sqlite'));
 try{store.registerProject({id:'demo',repo,target:'main',checks:[]});}
 finally{store.close();}

 const gitError='fatal: fixture listing unavailable';
 let listings=0;
 const stub=t.mock.method(childProcess,'execFileSync',(file:string,args?:string[],...options:unknown[])=>{
  if(file==='git'&&args?.join(' ')==='worktree list --porcelain'&&++listings===1)
   throw Error('Command failed: git worktree list --porcelain\n'+gitError);
  return Reflect.apply(execute,childProcess,[file,args,...options]);
 });
 syncBuiltinESMExports();
 t.after(()=>{stub.mock.restore();syncBuiltinESMExports();});
 const lines:string[]=[],diagnostics:string[]=[];
 const migrate=()=>runStateMigration({localAppData,inspect:()=>[],print:(line:string)=>lines.push(line),
  checks:{runningGoals:async()=>[],processes:()=>[]},ensure:async()=>({url:'http://127.0.0.1:8240/'})});
 const doctor=()=>installer(['doctor','--offline','--install',root],{
  platform:'win32',windowsBuild:19045,env:{LOCALAPPDATA:localAppData,CRUCIBLE_INSTALL_PREFIX:root},
  nativeHelper:()=> 'fixture helper',testLeftovers:async()=>[],
  run:file=>({ok:true,text:file==='reg.exe'?'LongPathsEnabled REG_DWORD 0x1':'local true'}),print:line=>diagnostics.push(line),
 });
 const complete=()=>JSON.parse(readFileSync(join(current,STATE_IDENTITY_FILE),'utf8')).complete;
 const listed=()=>git('worktree','list','--porcelain').replaceAll('\\','/').toLowerCase();
 const registered=(path:string)=>('worktree '+path.replaceAll('\\','/')).toLowerCase();

 assert.equal((await migrate()).status,'migrated');
 assert.equal(listings,1);
 assert.ok(lines.some(line=>line.startsWith('Warning: git worktree list')&&line.includes(gitError)),lines.join('\n'));
 assert.notEqual(complete(),true);
 assert.ok(listed().includes(registered(worktree)));
 assert.equal(await doctor(),0,diagnostics.join('\n'));
 assert.ok(diagnostics.some(line=>line.startsWith('WARN | State migration | git worktree list')&&line.includes(gitError)),diagnostics.join('\n'));
 assert.equal(listings,1,'doctor reports the recorded error without consuming the retry');

 assert.equal((await migrate()).status,'migrated');
 assert.equal(listings,2);
 assert.equal(complete(),true);
 assert.ok(listed().includes(registered(join(current,'work'))));
 assert.ok(!listed().includes(registered(worktree)));
 diagnostics.length=0;
 assert.equal(await doctor(),0,diagnostics.join('\n'));
 assert.ok(!diagnostics.some(line=>line.includes(gitError)));
 assert.equal((await migrate()).status,'current');
 assert.equal(listings,2);
});
