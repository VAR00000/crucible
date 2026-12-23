import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';
import {missingPrerequisites,type PrerequisiteProbe} from '../src/install/prerequisites.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const claude={cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'} as const;
const configuration={roles:{orchestrator:claude,developer:claude,verifier:claude}} as unknown as BackendConfiguration;
const env={LOCALAPPDATA:'local-app-data'};

function tools(overrides:{core?:boolean;coreRunning?:boolean;docker?:'ok'|'down'|'missing';claude?:'in'|'out'|'missing'}={}):PrerequisiteProbe{
  const {core=true,coreRunning=true,docker='ok',claude='in'}=overrides;
  return {
    exists:()=>core,
    find:cli=>{if(claude==='missing')throw Error(`${cli} CLI is unavailable`);return 'claude.exe';},
    run:(executable,args)=>{
      if(executable===defaultHerdrCorePath(env))return {status:coreRunning?0:1,stdout:''};
      if(executable==='docker')return docker==='missing'?{status:null,stdout:'',error:Object.assign(Error('spawn docker ENOENT'),{code:'ENOENT'})}
        :{status:docker==='ok'?0:1,stdout:''};
      assert.deepEqual(args,['auth','status','--json']);
      return {status:claude==='in'?0:1,stdout:JSON.stringify({loggedIn:claude==='in'})};
    },
  };
}

test('a ready machine has no missing prerequisites',()=>{
  assert.deepEqual(missingPrerequisites(configuration,env,tools()),[]);
});

test('each missing prerequisite is one actionable sentence',()=>{
  assert.deepEqual(missingPrerequisites(configuration,env,tools({coreRunning:false}),'win32'),['Herdr Core is not running; start the Herdr app, then run crucible again.']);
  assert.ok(missingPrerequisites(configuration,env,tools({core:false}))[0]!.startsWith(`Herdr Core is not installed (expected ${defaultHerdrCorePath(env)}); install Herdr`));
  assert.deepEqual(missingPrerequisites(configuration,env,tools({docker:'down'}),'win32'),['Docker is not running; start Docker Desktop (it runs the local Temporal server), then run crucible again.']);
  assert.match(missingPrerequisites(configuration,env,tools({docker:'missing'}),'win32')[0]!,/^Docker is not installed or not on PATH/);
  assert.deepEqual(missingPrerequisites(configuration,env,tools({claude:'missing'})),['The configured claude CLI is not installed or not on PATH; install it, then run crucible again.']);
  assert.deepEqual(missingPrerequisites(configuration,env,tools({claude:'out'})),['The claude CLI is not signed in; run claude auth login, then run crucible again.']);
});

test('an external Temporal address needs no Docker',()=>{
  assert.deepEqual(missingPrerequisites(configuration,{...env,HERDR_TEMPORAL_ADDRESS:'temporal.example:7233'},tools({docker:'missing'})),[]);
});

test('Claude requires a successful status command and an explicit signed-in result',()=>{
  for(const auth of [
    {status:1,stdout:'{"loggedIn":true}'},
    {status:null,stdout:'{"loggedIn":true}',error:Object.assign(Error('timeout'),{code:'ETIMEDOUT'})},
    {status:0,stdout:'{"loggedIn":"true"}'},
    {status:0,stdout:'invalid json'},
  ]){
    const machine=tools(),run=machine.run;
    machine.run=(command,args)=>command==='claude.exe'?auth:run(command,args);
    assert.deepEqual(missingPrerequisites(configuration,env,machine),[
      'Could not verify Claude sign-in. Run claude auth status --json and resolve the error before restarting Crucible.',
    ]);
  }
});

test('on Linux the fixes name Docker Engine and the Herdr Core server, not the desktop apps',()=>{
  const found=[{coreRunning:false,docker:'down' as const},{docker:'missing' as const}]
    .flatMap(state=>missingPrerequisites(configuration,env,tools(state),'linux'));
  assert.deepEqual(found,[
    `Herdr Core is not running; run ${defaultHerdrCorePath(env)} server start, then run crucible again.`,
    'Docker is not running or this user may not use it (it runs the local Temporal server); run sudo systemctl start docker, check your docker group, then run crucible again.',
    'Docker is not installed or not on PATH; install Docker Engine (it runs the local Temporal server), then run crucible again.',
  ]);
});
