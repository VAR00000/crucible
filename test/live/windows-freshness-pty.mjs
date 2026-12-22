import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {FactoryStore} from '../../src/store.ts';
import {loadProject} from '../../src/project/project.ts';
import {skillFreshnessDirectory} from '../../src/superagent/skill-freshness.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

assert.equal(process.platform,'win32','Herdr PTY lifetime evidence requires native Windows');
const install=fileURLToPath(new URL('../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'hf6pty-')),repo=join(root,'repo'),state=join(root,'state'),app=join(root,'app');
const release=join(root,'release'),started=join(root,'started'),preload=join(root,'preload.mjs'),projectFile=join(root,'project.json');
const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const coreEnv={...process.env,HC_SESSION:'hf-6-pty-'+randomUUID().slice(0,8),XDG_STATE_HOME:join(root,'core-state'),XDG_CONFIG_HOME:join(root,'core-config')};
for(const path of [repo,state,app])mkdirSync(path);
const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'ignore',windowsHide:true});
git('init','-q','-b','main');
writeFileSync(join(repo,'README.md'),'Private model-free console fixture.\n');git('add','README.md');
git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','base');
writeFileSync(projectFile,JSON.stringify({id:'p',repo,target:'main',checks:[{name:'baseline',kind:'test',executable:process.execPath,args:['--version']}]}));
const store=new FactoryStore(join(state,'factory.sqlite'));
try{
  const project=loadProject(projectFile);store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'freshness-pty'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'freshness-pty'),[]);
}finally{store.close();}
writeFileSync(preload,`
import {appendFileSync,existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
if(process.argv.includes('skill-freshness-check'))globalThis.fetch=async(url,options)=>{
  if(!String(url).startsWith('https://api.github.com/repos/mattpocock/skills/'))throw Error('Unexpected fixture request');
  appendFileSync(${JSON.stringify(started)},String(process.pid)+'\\n');
  const deadline=Date.now()+10000;
  while(!existsSync(${JSON.stringify(release)})&&Date.now()<deadline)await delay(50,undefined,{signal:options.signal});
  return new Response(null,{status:503});
};
`);
const loader=join(root,'launch.mjs'),cli=join(install,'src/cli.ts');
coreEnv.NODE_OPTIONS='--import='+pathToFileURL(preload).href;
writeFileSync(loader,`
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';
Object.assign(process.env,${JSON.stringify({LOCALAPPDATA:app,HERDR_CORE_PATH:core,HERDR_FACTORY_AUTO_UPDATE:'0',NODE_OPTIONS:'--import='+pathToFileURL(preload).href})});
const spawn=childProcess.spawn;
childProcess.spawn=(command,args,options)=>{
 if(command===${JSON.stringify(core)}&&args[0]==='run'&&args.includes('factory-maintenance=skill-freshness')){
  const exec=args.indexOf('--')+2;
  args=[...args.slice(0,exec),'--import',${JSON.stringify(pathToFileURL(preload).href)},...args.slice(exec)];
 }
 return spawn(command,args,options);
};
syncBuiltinESMExports();
process.argv=${JSON.stringify([process.execPath,cli,'chat',projectFile,'--plain','--state',state])};
await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
const execute=promisify(execFile),owned=[];
const hc=async (...args)=>JSON.parse((await execute(core,args,{env:coreEnv,timeout:10000,windowsHide:true,maxBuffer:2*1024*1024})).stdout);
const wait=async (probe,timeout=15000)=>{
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await probe();if(result)return result;await delay(80);}
  throw Error('Timed out observing disposable PTY freshness fixture '+root);
};
const launch=async()=>{
  const terminal=(await hc('run','--json','--bg','--no-parent','--cwd',repo,'--label','factory-freshness-probe='+root,'--',process.execPath,loader)).address;
  owned.push(terminal);
  await wait(async()=>JSON.stringify(await hc('read','--json',terminal)).includes('You>'));
  return terminal;
};
const exit=async terminal=>{
  await hc('send','--json',terminal,'/exit');
  return wait(async()=>{
    const status=await hc('get','--json',terminal);
    return status.state==='finished'?status:undefined;
  },4000);
};
try{
  const first=await launch();
  await wait(()=>existsSync(started));
  const helper=Number(readFileSync(started,'utf8').trim()),identity=processIdentity(helper);
  assert.ok(identity);
  assert.equal((await exit(first)).exit_code,0);
  assert.equal(processIdentity(helper),identity,'Original checker stays live after the Herdr PTY closes');
  const replacement=await launch();
  assert.notEqual(first,replacement);
  assert.equal((await exit(replacement)).exit_code,0);
  assert.equal(processIdentity(helper),identity);
  assert.equal(existsSync(release),false);
  writeFileSync(release,'release');
  process.env.LOCALAPPDATA=app;
  const directory=skillFreshnessDirectory(state,install),reportFile=join(directory,'freshness.json');
  const report=await wait(()=>{
    if(!existsSync(reportFile))return;
    const retained=JSON.parse(readFileSync(reportFile,'utf8'));
    if(retained.notifiedAvailability==='unavailable')return retained;
  },28000);
  assert.equal(report.report.status,'unavailable');
  assert.equal(readFileSync(started,'utf8').trim().split(/\r?\n/).length,1,'The replacement coalesces its upstream lookup');
  await wait(()=>processIdentity(helper)!==identity);
  console.log(JSON.stringify({root,terminals:owned,check:'one delayed request, two clean Herdr PTY closes, native notice acknowledged'}));
}finally{
  if(!existsSync(release))writeFileSync(release,'release');
  for(const terminal of owned){
    const detail=await hc('get','--json',terminal);
    assert.equal(detail.labels['factory-freshness-probe'],root);
    if(detail.state==='live')await hc('kill','--json',terminal);
    await hc('rm','--json',terminal);
  }
}
