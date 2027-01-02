import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{spawnSync,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test as nodeTest,type TestContext} from 'node:test';
import {syncBuiltinESMExports} from 'node:module';
import {TEMPORAL_WORKER_PROTOCOL} from '../src/store.ts';

// What activate.test.ts and activate-2.test.ts share.

export const test=nodeTest;
export const linux=process.platform==='linux';
/** Skip reason for behaviour that only Windows has. Off Linux and Windows nothing activates. */
export const windowsOnly=(reason:string)=>process.platform!=='win32'&&reason;
export const script = () => import(new URL('../scripts/activate.mjs',import.meta.url).href);
export const result = (stdout='',status=0) => ({stdout,stderr:'',status});
export const sourceRoot = new URL('../',import.meta.url);
export const activatorFile = 'scripts/activate.mjs';
// Releases up to 1.3.0 kept the worker in experiments/temporal, and those up to 1.5.0 still had forwarding files there.
export const startupFile = 'experiments/temporal/worker-startup.mjs';
export const currentStartupFile = 'src/temporal/worker-startup.mjs';
export const legacyWorkerFile = 'experiments/temporal/run-worker.mjs';
export const workerFile = 'src/temporal/run-worker.mjs';
export const predecessorRoot = (name:string) => new URL('./fixtures/'+name+'/',import.meta.url);

export function copyReleaseFile(source:URL,root:string,file:string,snapshot=file) {
  const destination=join(root,file);
  mkdirSync(dirname(destination),{recursive:true});
  copyFileSync(new URL(snapshot,source),destination);
}

export function releaseFixture(t: TestContext,writeRelease?:(root:string,phase:'previous'|'next')=>void,name='fixture',scripts?:Record<string,string>){
  const base = mkdtempSync(join(tmpdir(),'hf-activate-'));
  const root = join(base,'checkout');
  mkdirSync(root);
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const git = (args:string[]) => spawnSync('git',['-c','core.autocrlf=false',...args],{cwd:root,encoding:'utf8',windowsHide:true});
  const must = (...args:string[]) => {
    const run = git(args);
    assert.equal(run.status,0,run.stderr);
    return run.stdout.trim();
  };
  const commit = (version:string) => {
    writeFileSync(join(root,'package.json'),JSON.stringify({name,type:'module',version,scripts:version==='2.0.0'?scripts:undefined}));
    writeFileSync(join(root,'package-lock.json'),version);
    must('add','.');
    must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m',version);
    return must('rev-parse','HEAD');
  };
  must('init','-b','main');
  // No slash after node_modules: the linked one some tests use is a file to Git on Linux.
  writeFileSync(join(root,'.gitignore'),'.factory/\nnode_modules\ndist/\n');
  mkdirSync(join(root,'src'));
  writeFileSync(join(root,'src','store.ts'),`export const TEMPORAL_WORKER_PROTOCOL=${TEMPORAL_WORKER_PROTOCOL};\n`);
  writeRelease?.(root,'previous');
  const previous = commit('1.0.0');
  must('switch','-c','next');
  writeRelease?.(root,'next');
  const next = commit('2.0.0');
  must('switch','main');
  for(const directory of ['node_modules','dist']){
    mkdirSync(join(root,directory));
    writeFileSync(join(root,directory,'previous'),'working');
  }
  const active = join(base,'active state'),idle = join(base,'idle state');
  const processes = [
    {pid:20,identity:'20',kind:'worker',state:active},
    {pid:21,identity:'21',kind:'worker',state:idle},
    {pid:22,identity:'22',kind:'dashboard',state:active},
    {pid:23,identity:'23',kind:'orchestrator',state:active,name:'Orchestrator demo'},
  ];
  const calls:string[]=[];
  const options = {
    git,defaultState:active,inspect:()=>processes,dashboardListeners:()=>[],running:async()=>[],print:(message:string)=>calls.push(message),
    checkCredentials:()=>{},probePort:async()=>{},
    stop:({pid}:{pid:number})=>{calls.push('stop '+pid);return 'stopped' as const;},
    restartWorker:async ({pid}:{pid:number})=>{calls.push('restart '+pid);},
    npm:(args:string[],cwd:string)=>{
      calls.push(args.join(' '));
      if(args[0]==='ci'){
        assert.notEqual(cwd,root);
        assert.equal(readFileSync(join(cwd,'package-lock.json'),'utf8'),'2.0.0');
        assert.equal(readFileSync(join(root,'node_modules','previous'),'utf8'),'working');
        mkdirSync(join(cwd,'node_modules'));
        writeFileSync(join(cwd,'node_modules','new'),'installed');
      }else{
        assert.equal(cwd,root);
        assert.ok(existsSync(join(root,'node_modules','new')));
        mkdirSync(join(root,'dist'),{recursive:true});
        writeFileSync(join(root,'dist','new'),'built');
      }
    },
    smoke:()=>{calls.push('smoke');assert.ok(existsSync(join(root,'dist','new')));},
    dashboard:async()=>{calls.push('dashboard');return 'http://127.0.0.1:8240/';},
  };
  return {root,previous,next,calls,options,active,idle,processes,must,git:(...args:string[])=>git(args)};
}

export const restartAddress = '127.0.0.1:7311';
export const restartNamespace = 'fresh-restart';

/** Activators of earlier releases import src/ by its flat names; `target` says where each module file is found. */
export function writeFlatNames(directory: string, target: (path: string) => string) {
  for (const folder of readdirSync(new URL('src/', sourceRoot), {withFileTypes: true}).filter(entry => entry.isDirectory() && entry.name !== 'temporal'))
    for (const name of readdirSync(new URL('src/' + folder.name + '/', sourceRoot)))
      writeFileSync(join(directory, 'src', name), 'export * from ' + JSON.stringify(target(folder.name + '/' + name)) + ';');
}

/** A src/ of the flat layout an earlier release had, in front of this tree's modules. */
export function linkFlatSource(directory: string) {
  mkdirSync(join(directory, 'src'));
  const current = (path: string) => new URL('src/' + path, sourceRoot).href;
  for (const name of readdirSync(new URL('src/', sourceRoot)).filter(name => name.endsWith('.ts')))
    writeFileSync(join(directory, 'src', name), 'export * from ' + JSON.stringify(current(name)) + ';');
  writeFlatNames(directory, current);
}

export function mockProcessInventory(t: TestContext, reply: (command: string, timeout?: number) => {
  status: number | null; stdout: string; error?: NodeJS.ErrnoException;
}) {
  const run = childProcess.spawnSync;
  const query = t.mock.method(childProcess, 'spawnSync', (file: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) => {
    const command = args?.at(-1);
    if (command?.includes('Get-CimInstance Win32_Process')) return reply(command, options.timeout);
    return run(file, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { query.mock.restore(); syncBuiltinESMExports(); });
}
