import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {FactoryStore} from '../src/store.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {readLiveProcessIdentity} from '../src/platform/windows-job.ts';

export const limits={pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000};
export function fixture(t:TestContext,root=tmpdir(),busyMs=0){
  const state=mkdtempSync(join(root,'crucible-superagent-'));
  const queue=new WatchQueue(state,{busyMs});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  return {state,queue,superagents:queue.superagents};
}

/** Registers a project, so a listening scope can name it. */
export function registerProject(state:string,id:string){
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id,repo:join(state,id),target:'main',checks:[]});}finally{store.close();}
}

export function cliDouble(state:string,modules:Record<string,string>,token:string|undefined,checkedQueue?:string,env:NodeJS.ProcessEnv={}){
  const run=randomUUID();
  // Each double has its own preload, so a second double for the same state does not replace the first one's imports.
  const preload=join(state,`cli-double-${run}.mjs`),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const urls=Object.fromEntries(Object.entries(modules).map(([name,code])=>[name,'data:text/javascript,'+encodeURIComponent(code)]));
  // The CLI can use a fixed scratch queue for its ACL probe and still check credentials and grants.
  const queueFixture=checkedQueue?`import {WatchQueue} from ${JSON.stringify(new URL('../src/superagent/watch-queue.ts',import.meta.url).href)};
    WatchQueue.prototype.requirePrivateSuperagentQueue=async function(){
      if(this.state!==${JSON.stringify(checkedQueue)})throw Error('The scratch watcher queue changed.');
    };`:'';
  writeFileSync(preload,`import {registerHooks} from 'node:module';
    ${queueFixture}
    const urls=${JSON.stringify(urls)};
    registerHooks({resolve(specifier,context,next){
      // A key "<module under src>|<specifier>" replaces that import in that module only.
      // Keys name files; the folder an import takes to reach one does not matter.
      const base=path=>path.slice(path.lastIndexOf('/')+1);
      const names=key=>key===specifier||specifier.startsWith('.')&&key.startsWith('.')&&base(key)===base(specifier);
      const scoped=Object.keys(urls).find(key=>{const [module,imported]=key.split('|');
        return imported&&names(imported)&&(module.includes('/')?context.parentURL?.endsWith('/src/'+module):context.parentURL?.includes('/src/')&&base(context.parentURL)===module);});
      if(scoped)return {url:urls[scoped],shortCircuit:true};
      const whole=Object.keys(urls).find(key=>!key.includes('|')&&names(key));
      if(whole&&(/\\/src\\/(?:cli|superagent\\/superagent-cli)\\.ts$/.test(context.parentURL)||
        base(whole)==='backend-model-inspection.ts'&&context.parentURL.endsWith('/src/agents/backend-startup.ts')))
        return {url:urls[whole],shortCircuit:true};
      return next(specifier,context);
    }});`);
  const command=(args:string[],name?:string):FixtureCommand=>{
    const delimiter=args.indexOf('--'),end=delimiter<0?args.length:delimiter;
    return {args:['--no-warnings','--import',pathToFileURL(preload).href,cli,...args.slice(0,end),
      '--state',state,...(name?['--as',name]:[]),...args.slice(end)],cwd:state,
      env:{...process.env,CLAUDE_CONFIG_DIR:join(state,'claude-config'),HERDR_APP_PATH:join(state,'no-herdr-app'),...env,LOCALAPPDATA:state,USERPROFILE:state,CODEX_HOME:join(state,'.codex'),CRUCIBLE_SUPERAGENT_TOKEN:name?token:undefined,CRUCIBLE_SUPERAGENT_RUN:Object.hasOwn(env,'CRUCIBLE_SUPERAGENT_RUN')?env.CRUCIBLE_SUPERAGENT_RUN:name&&token!==undefined?run:undefined,
        HERDR_FACTORY_DASHBOARD:'off',HERDR_TEMPORAL_ADDRESS:env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:1'}};
  };
  /** Keeps the test process's event loop free, so a Temporal worker in the test can serve the CLI's workflows. */
  const runAsync=(args:string[],name?:string,timeoutMs=60_000)=>new Promise<FixtureResult>((resolve,reject)=>{
    const {args:argv,cwd,env}=command(args,name);
    const child=spawn(process.execPath,argv,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk);
    child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
    const timer=setTimeout(()=>child.kill(),timeoutMs);
    child.on('error',reject);
    child.on('close',status=>{clearTimeout(timer);resolve({status,stdout,stderr});});
  });
  return Object.assign((args:string[],name?:string)=>{
    const {args:argv,cwd,env}=command(args,name);
    // A CLI call that opens a project's route takes more than 15 s on a loaded Windows runner (#968); the limit only catches a hang.
    return spawnSync(process.execPath,argv,{cwd,env,encoding:'utf8',windowsHide:true,timeout:60_000});
  },{command,async:runAsync});
}

export interface FixtureCommand {args:string[];cwd:string;env:NodeJS.ProcessEnv;input?:string}
export interface FixtureResult {status:number|null;stdout:string;stderr:string}

/** Each chat CLI's npm package layout, which its Node launcher runs, and its native executable name. */
const chatPackages={claude:['@anthropic-ai','claude-code','cli.cjs'],codex:['@openai','codex','bin','codex.cjs'],copilot:['@github','copilot','npm-loader.cjs']};

/**
 * Runs Node commands one after another under one stand-in chat CLI process (Claude Code by default, or Codex or Copilot
 * CLI): Node running a script from the CLI's npm package under node_modules. With `native`, the stand-in is a copy of Node
 * named claude, codex or copilot(.exe), like the native install. Every command is a live descendant of that one process,
 * like a chat's shell tools. The stand-in itself runs detached from the test, started with `options`.
 */
export function insideClaudeCode(root:string,commands:FixtureCommand[],{native=false,cli='claude',options=[]}:{native?:boolean;cli?:keyof typeof chatPackages;options?:string[]}={}):FixtureResult[] {
  const directory=mkdtempSync(join(root,`${cli}-chat-`)),plan=join(directory,'plan.json'),results=join(directory,'results.json');
  const script=join(directory,'node_modules',...chatPackages[cli]);
  mkdirSync(join(script,'..'),{recursive:true});
  writeFileSync(script,`const {spawnSync}=require('node:child_process'),{readFileSync,writeFileSync}=require('node:fs');
const [node,plan,results]=process.argv.slice(2);
const out=JSON.parse(readFileSync(plan,'utf8')).map(({args,cwd,env,input})=>{
  const result=spawnSync(node,args,{cwd,env,input,encoding:'utf8',windowsHide:true,timeout:15000});
  return {status:result.status,stdout:result.stdout??'',stderr:(result.stderr??'')+(result.error?String(result.error):'')};
});
writeFileSync(results+'.partial',JSON.stringify(out));
require('node:fs').renameSync(results+'.partial',results);`);
  writeFileSync(plan,JSON.stringify(commands.map(({args,cwd,env,input})=>({args,cwd,input,
    env:Object.fromEntries(Object.entries(env).filter((entry):entry is [string,string]=>entry[1]!==undefined))}))));
  let executable=process.execPath;
  if(native){
    executable=join(directory,process.platform==='win32'?cli+'.exe':cli);
    copyFileSync(process.execPath,executable);
    chmodSync(executable,0o755);
  }
  // A short-lived launcher starts the stand-in detached and exits, so the stand-in has no Claude Code process above it
  // even when the suite itself runs inside a Claude Code session.
  // The script path goes through the environment, so the launcher itself never looks like Claude Code.
  const errors=join(directory,'stand-in.err');
  const launched=spawnSync(process.execPath,['-e',`const {spawn}=require('node:child_process'),{openSync}=require('node:fs');
const child=spawn(process.argv[1],[process.env.CRUCIBLE_STAND_IN_SCRIPT,...process.argv.slice(3)],
  {detached:true,stdio:['ignore','ignore',openSync(process.argv[2],'w')],windowsHide:true,env:{...process.env,CRUCIBLE_STAND_IN_SCRIPT:undefined}});
child.unref();
process.stdout.write(String(child.pid));`,executable,errors,process.execPath,plan,results,...options],
  {encoding:'utf8',windowsHide:true,timeout:15_000,env:{...process.env,CRUCIBLE_STAND_IN_SCRIPT:script}});
  assert.equal(launched.status,0,launched.stderr+String(launched.error??''));
  const pid=Number(launched.stdout),deadline=Date.now()+120_000;
  const alive=()=>readLiveProcessIdentity(pid)!==undefined;
  // Wait for the stand-in to exit as well, so its directory can be removed on Windows.
  while(!existsSync(results)||alive()){
    assert.ok(Date.now()<deadline,'The stand-in chat CLI process did not finish. '+(existsSync(errors)?readFileSync(errors,'utf8'):''));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
  }
  assert.ok(existsSync(results),readFileSync(errors,'utf8'));
  return JSON.parse(readFileSync(results,'utf8'));
}


export function fixtureGit(state:string){
  const repo=join(state,'repo');
  mkdirSync(repo);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
  };
  git('init','-b','main');
  git('commit','--allow-empty','-m','Initial');
  return {repo,git};
}

export const start=Date.UTC(2026,0,15,12);
export function hold(queue:WatchQueue,time=start,key='hold',goal='t1',project='sample') {
  queue.observe({time:new Date(time).toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{
    key,stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'},
  }]});
  return queue.superagents.snapshot(time).events.find(item=>item.event.goal===goal)!.event.id;
}
export function install(queue:WatchQueue,name:string,opts:{project?:string}={}) {
  return queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,...opts},start);
}

export const fixtureRepository=(state:string)=>fixtureGit(state).repo;
