import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {WatchQueue} from '../src/watch-queue.ts';

export const limits={pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000};
export function fixture(t:TestContext,root=tmpdir()){
  const state=mkdtempSync(join(root,'crucible-superagent-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  return {state,queue,superagents:queue.superagents};
}

export function cliDouble(state:string,modules:Record<string,string>,token:string|undefined,checkedQueue?:string,env:NodeJS.ProcessEnv={}){
  const preload=join(state,'cli-double.mjs'),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const urls=Object.fromEntries(Object.entries(modules).map(([name,code])=>[name,'data:text/javascript,'+encodeURIComponent(code)]));
  const run=randomUUID();
  // The CLI can use a fixed scratch queue for its ACL probe and still check credentials and grants.
  const queueFixture=checkedQueue?`import {WatchQueue} from ${JSON.stringify(new URL('../src/watch-queue.ts',import.meta.url).href)};
    WatchQueue.prototype.requirePrivateSuperagentQueue=async function(){
      if(this.state!==${JSON.stringify(checkedQueue)})throw Error('The scratch watcher queue changed.');
    };`:'';
  writeFileSync(preload,`import {registerHooks} from 'node:module';
    ${queueFixture}
    const urls=${JSON.stringify(urls)};
    registerHooks({resolve(specifier,context,next){
      // A key "<module under src>|<specifier>" replaces that import in that module only.
      const scoped=Object.keys(urls).find(key=>key.includes('|')&&key.endsWith('|'+specifier)&&
        context.parentURL?.endsWith('/src/'+key.slice(0,key.indexOf('|'))));
      if(scoped)return {url:urls[scoped],shortCircuit:true};
      if(Object.hasOwn(urls,specifier)&&(/\\/src\\/(?:superagent-)?cli\\.ts$/.test(context.parentURL)||
        specifier==='./backend-model-inspection.ts'&&context.parentURL.endsWith('/src/backend-startup.ts')))
        return {url:urls[specifier],shortCircuit:true};
      return next(specifier,context);
    }});`);
  const command=(args:string[],name?:string)=>{
    const delimiter=args.indexOf('--'),end=delimiter<0?args.length:delimiter;
    return {args:['--no-warnings','--import',pathToFileURL(preload).href,cli,...args.slice(0,end),
      '--state',state,...(name?['--as',name]:[]),...args.slice(end)],options:{cwd:state,windowsHide:true,
      env:{...process.env,CLAUDE_CONFIG_DIR:join(state,'claude-config'),...env,LOCALAPPDATA:state,USERPROFILE:state,CRUCIBLE_SUPERAGENT_TOKEN:name?token:undefined,CRUCIBLE_SUPERAGENT_RUN:Object.hasOwn(env,'CRUCIBLE_SUPERAGENT_RUN')?env.CRUCIBLE_SUPERAGENT_RUN:name&&token!==undefined?run:undefined,
        HERDR_FACTORY_DASHBOARD:'off',HERDR_TEMPORAL_ADDRESS:env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:1'}}};
  };
  const runSync=(args:string[],name?:string)=>{
    const {args:argv,options}=command(args,name);
    return spawnSync(process.execPath,argv,{...options,encoding:'utf8',timeout:15_000});
  };
  /** Keeps the test process's event loop free, so a Temporal worker in the test can serve the CLI's workflows. */
  const runAsync=(args:string[],name?:string,timeoutMs=60_000)=>new Promise<CliResult>((resolve,reject)=>{
    const {args:argv,options}=command(args,name);
    const child=spawn(process.execPath,argv,{...options,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk);
    child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
    const timer=setTimeout(()=>child.kill(),timeoutMs);
    child.on('error',reject);
    child.on('close',status=>{clearTimeout(timer);resolve({status,stdout,stderr});});
  });
  return Object.assign(runSync,{async:runAsync});
}

export interface CliResult {status:number|null;stdout:string;stderr:string}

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
