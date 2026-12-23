import {testModel} from '../../src/install/test-model.ts';
// Opt-in native backend metadata qualification. No assignment or model turn is requested.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {FactoryStore} from '../../src/store.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const root=mkdtempSync(resolve('.factory/backend-run-startup-')),repo=join(root,'repo'),state=join(root,'state'),app=join(root,'appdata');
for(const directory of [repo,state,join(app,'herdr-factory')])mkdirSync(directory,{recursive:true});
const execute=promisify(execFile),hash=file=>existsSync(file)?createHash('sha256').update(readFileSync(file)).digest('hex'):'absent';
const userConfig=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml'),before=hash(userConfig),backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
const config=join(app,'herdr-factory/config.json'),projectFile=join(root,'project.json');
writeFileSync(config,JSON.stringify({version:1,default:backend}));
writeFileSync(projectFile,JSON.stringify({id:'p',repo,target:'main',checks:[{name:'baseline',kind:'test',executable:process.execPath,args:['--version']}]}));
const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true,timeout:5000})).stdout.trim();
let store;
try{
 await git('init','-b','main');await git('config','user.name','Factory Proof');await git('config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'Backend startup metadata proof.\n');await git('add','.');await git('commit','-m','baseline');const base=await git('rev-parse','HEAD');
 writeFileSync(join(root,'baseline.json'),JSON.stringify({head:base,providerConfigHash:before}));
 const cli=resolve('src/cli.ts'),env={...process.env,LOCALAPPDATA:app,HERDR_CORE_PATH:process.env.HERDR_CORE_PATH??defaultHerdrCorePath(),HERDR_FACTORY_AUTO_UPDATE:'0'};
 const run=async args=>{
  const result=await execute(process.execPath,[cli,'run',...args,'--once','--state',state],{cwd:repo,env,windowsHide:true,timeout:30000});
  return {stdout:result.stdout,stderr:result.stderr};
 };
 writeFileSync(join(root,'human-run.json'),JSON.stringify(await run([projectFile])));
 store=new FactoryStore(join(state,'factory.sqlite'));const selected=store.selection();
 assert.equal(selected.active,'p');assert.equal(selected.requested,undefined);assert.equal(store.runnerIsAlive(),false);assert.deepEqual(store.list(),[]);
 for(const tuple of Object.values(selected.backend.configuration.roles))assert.deepEqual(tuple,backend);
 assert.ok(selected.backend.commands.codex.executable);
 writeFileSync(config,'invalid global file after the human launch');
 writeFileSync(join(root,'internal-run.json'),JSON.stringify(await run(['--internal-runner'])));
 assert.deepEqual(store.selection(),selected);assert.equal(store.runnerIsAlive(),false);assert.deepEqual(store.list(),[]);
 assert.equal(await git('rev-parse','HEAD'),base);assert.equal(await git('status','--porcelain'),'');assert.equal(hash(userConfig),before);
 const proof={root,backend,selection:selected,inference:false,jobs:0,runnerStopped:true,internalRestartPreservedSelection:true,sourcePreserved:true,userConfigPreserved:true,
  scope:'Actual native metadata preflight and human run --once selection, followed by persisted internal Runner restart. No native TUI, provider-role execution, controls or delivered code qualified.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({root,backend,inference:false,runnerStopped:true}));
}catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error)}));throw error;}
finally{store?.close();}
