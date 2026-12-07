import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{execFile,execFileSync,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {cpus,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {test,type TestContext} from 'node:test';
import {githubCreateArgs,initRepository,missingIdentity,parseCheckOption,parseInitArguments} from '../src/init.ts';
import {loadProject} from '../src/project.ts';
import {checkMachineLeaseAccess} from '../src/machine-lease-access.ts';

const installation=fileURLToPath(new URL('../',import.meta.url));

test('init proposes both logical-core defaults and updates only the selected machine setting',async t=>{
  const {root,env}=scratch(t);
  const app=join(root,'app'),home=join(app,'Crucible-Leases'),file=join(home,'machine-limits.json'),repo=join(root,'project');
  delete env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  mkdirSync(app);
  checkMachineLeaseAccess(join(home,'machine-leases.sqlite'),true);
  const perInstall=join(root,'install.json');
  writeFileSync(perInstall,JSON.stringify({version:1,permissions:{yolo:true}}));
  const run=(...options:string[])=>JSON.parse(execFileSync(process.execPath,[join(installation,'src','cli.ts'),'init',repo,'--json',...options],{
    cwd:root,env:{...env,LOCALAPPDATA:app,CRUCIBLE_CONFIG:perInstall},encoding:'utf8',windowsHide:true,
  }));
  const cores=cpus().length;
  const initial=run();
  assert.deepEqual(initial.machineLimits,{localHeavy:Math.max(1,Math.floor(cores/2)),agentTurns:Math.max(2,cores)});
  assert.equal(initial.machineLimitsFile,file);
  assert.equal(existsSync(file),false);
  writeFileSync(file,JSON.stringify({machineLimits:{localHeavy:7,agentTurns:9},other:{enabled:true}}));
  assert.deepEqual(run('--max-local-heavy','3').machineLimits,{localHeavy:3,agentTurns:9});
  run();
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{machineLimits:{localHeavy:3,agentTurns:9},other:{enabled:true}});
  assert.deepEqual(JSON.parse(readFileSync(perInstall,'utf8')),{version:1,permissions:{yolo:true}});
});

function scratch(t:TestContext,identity=true){
  const root=mkdtempSync(join(tmpdir(),'hf-init-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config=join(root,'.gitconfig');
  writeFileSync(config,'[user]\n\tuseConfigOnly = true\n'+(identity?'\tname = Init Test\n\temail = init@example.invalid\n':''));
  const env:NodeJS.ProcessEnv={...process.env,HOME:root,XDG_CONFIG_HOME:root};
  for(const key of Object.keys(env))if(/^GIT_|^EMAIL$/i.test(key))delete env[key];
  const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env,encoding:'utf8',windowsHide:true}).trim();
  return {root,env,git};
}

test('overlapping init commands preserve both account capacity changes',async t=>{
  const {root,env}=scratch(t),app=join(root,'app'),home=join(app,'Crucible-Leases');
  delete env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  const file=join(home,'machine-limits.json'),preload=join(root,'overlap.mjs');
  const firstWrite=join(root,'first-write'),secondAttempt=join(root,'second-attempt');
  mkdirSync(app);
  checkMachineLeaseAccess(join(home,'machine-leases.sqlite'),true);
  writeFileSync(file,JSON.stringify({version:1,machineLimits:{localHeavy:7,agentTurns:9},permissions:{yolo:true}}));
  writeFileSync(preload,`
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    import {DatabaseSync} from 'node:sqlite';
    import {setTimeout as delay} from 'node:timers/promises';
    const [mode,file,first,second]=JSON.parse(process.env.FIXTURE_OVERLAP);
    if(mode==='second'){
      const deadline=Date.now()+10000;
      while(!fs.existsSync(first)){
        if(Date.now()>deadline)throw Error('First init never reached the config write');
        await delay(10);
      }
    }
    const rename=fs.renameSync,exec=DatabaseSync.prototype.exec;
    fs.renameSync=(from,to)=>{
      if(to!==file)return rename(from,to);
      if(mode==='second'){
        rename(from,to);
        fs.writeFileSync(second,'');
        return;
      }
      fs.writeFileSync(first,'');
      const deadline=Date.now()+10000,buffer=new Int32Array(new SharedArrayBuffer(4));
      while(!fs.existsSync(second)){
        if(Date.now()>deadline)throw Error('Second init never attempted its config update');
        Atomics.wait(buffer,0,0,10);
      }
      rename(from,to);
    };
    DatabaseSync.prototype.exec=function(sql){
      if(mode==='second'&&sql.includes('BEGIN IMMEDIATE'))fs.writeFileSync(second,'');
      return exec.call(this,sql);
    };
    syncBuiltinESMExports();
  `);
  const run=(mode:string,option:string,value:string)=>promisify(execFile)(process.execPath,[
    '--import',pathToFileURL(preload).href,join(installation,'src','cli.ts'),'init',join(root,mode),'--json',option,value,
  ],{cwd:root,env:{...env,LOCALAPPDATA:app,
    FIXTURE_OVERLAP:JSON.stringify([mode,file,firstWrite,secondAttempt])},windowsHide:true,timeout:25_000});
  const results=await Promise.allSettled([run('first','--max-local-heavy','3'),run('second','--max-agent-turns','4')]);
  for(const result of results)if(result.status==='rejected')throw result.reason;
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{version:1,machineLimits:{localHeavy:3,agentTurns:4},permissions:{yolo:true}});
});

test('init writes the tracker inferred from the origin remote and the default intake workflow',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'remote-tool');
  git(root,'init','-q','-b','main','remote-tool');git(repo,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/remote-tool');
  await initRepository({directory:repo,env});
  const config=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  assert.deepEqual(config.tracker,{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.deepEqual(config.intake,{workflow:'suggest'});
  assert.deepEqual(loadProject(join(repo,'crucible.json')).tracker,config.tracker);
});

test('init turns a missing directory into a committed bootstrap repository and is idempotent',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'my-tool');
  const first=await initRepository({directory:repo,env});
  assert.equal(first.changed,true);
  assert.equal(first.bootstrap,true);
  assert.equal(git(repo,'symbolic-ref','--short','HEAD'),'main');
  assert.equal(git(repo,'rev-list','--count','HEAD'),'1');
  assert.equal(git(repo,'log','-1','--format=%an <%ae>'),'Init Test <init@example.invalid>');
  assert.deepEqual(git(repo,'ls-tree','--name-only','HEAD').split('\n').sort(),['AGENTS.md','crucible.json']);
  const config=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  assert.deepEqual(config,{id:'my-tool',repo:'.',target:'main',checks:[],bootstrap:true,intake:{workflow:'suggest'}},'No remote: tickets stay local, so no tracker key');
  const project=loadProject(join(repo,'crucible.json'));
  assert.equal(project.bootstrap,true);
  assert.deepEqual(project.checks,[]);
  const agents=readFileSync(join(repo,'AGENTS.md'),'utf8').trim().split('\n');
  assert.ok(agents.length>=5&&agents.length<=10,agents.join('\n'));
  assert.equal(git(repo,'status','--porcelain'),'');

  const head=git(repo,'rev-parse','HEAD');
  const second=await initRepository({directory:repo,env});
  assert.equal(second.changed,false);
  assert.match(second.messages.join('\n'),/already initialized.*--force/i);
  assert.equal(git(repo,'rev-parse','HEAD'),head);

  const forced=await initRepository({directory:repo,env,force:true,id:'renamed',checks:['tests=python -m unittest discover -v']});
  assert.equal(forced.changed,true);
  assert.equal(forced.bootstrap,false);
  assert.equal(git(repo,'rev-list','--count','HEAD'),'2');
  assert.equal(loadProject(join(repo,'crucible.json')).id,'renamed');
  assert.equal(readFileSync(join(repo,'AGENTS.md'),'utf8'),agents.join('\n')+'\n','an existing AGENTS.md is kept');
});

test('init keeps a herdr-factory.json from before the rename and --force rewrites it as crucible.json',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'old-tool');
  git(root,'init','-q','-b','main','old-tool');
  writeFileSync(join(repo,'herdr-factory.json'),JSON.stringify({id:'old-tool',repo:'.',target:'main',checks:[],bootstrap:true}));
  git(repo,'add','-A');git(repo,'commit','-qm','old config');
  const kept=await initRepository({directory:repo,env});
  assert.equal(kept.changed,false);
  assert.equal(kept.file,join(repo,'herdr-factory.json'));
  assert.match(kept.messages.join('\n'),/--force to rewrite it as crucible\.json/);
  await initRepository({directory:repo,env,force:true,checks:['tests=python -m unittest']});
  assert.equal(existsSync(join(repo,'herdr-factory.json')),false);
  assert.deepEqual(git(repo,'ls-tree','--name-only','HEAD').split('\n').sort(),['AGENTS.md','crucible.json']);
  assert.equal(git(repo,'status','--porcelain'),'');
});

test('init infers checks for an existing repository and adds one commit without touching its history',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'service');mkdirSync(repo);
  git(repo,'init','-q','-b','trunk');
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'service',scripts:{build:'tsc',test:'node --test'},devDependencies:{typescript:'1.0.0'}}));
  writeFileSync(join(repo,'AGENTS.md'),'# Own instructions\n');
  git(repo,'add','-A');git(repo,'commit','-qm','existing work');
  const original=git(repo,'rev-parse','HEAD');
  const result=await initRepository({directory:repo,env,backend:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'}});
  assert.equal(result.bootstrap,false);
  assert.match(result.messages.join('\n'),/checks do not install dependencies/i);
  const configuration=join(repo,'crucible.json');
  const configReport=()=>JSON.parse(execFileSync(process.execPath,[join(installation,'src','cli.ts'),'config',configuration,'--json'],
    {cwd:repo,env:{...env,LOCALAPPDATA:root},encoding:'utf8',windowsHide:true}));
  assert.match(configReport().warnings.join('\n'),/clean checkout/i);
  const initialized=JSON.parse(execFileSync(process.execPath,[join(installation,'src','cli.ts'),'init',repo,'--json'],
    {cwd:repo,env:{...env,LOCALAPPDATA:root},encoding:'utf8',windowsHide:true}));
  assert.equal(initialized.changed,false);
  assert.deepEqual(initialized.warnings,configReport().warnings);
  const config=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  assert.equal(config.target,'trunk');
  assert.deepEqual(config.checks.map((check:{name:string;executable:string;args:string[]})=>[check.name,check.executable,check.args]),
    [['npm run build','npm',['run','build']],['npm run test','npm',['run','test']]]);
  assert.deepEqual(config.backend,{default:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'}});
  assert.equal(readFileSync(join(repo,'AGENTS.md'),'utf8'),'# Own instructions\n');
  assert.equal(git(repo,'rev-parse','HEAD~1'),original);
  assert.deepEqual(git(repo,'diff','--name-only','HEAD~1','HEAD').split('\n'),['crucible.json']);
  writeFileSync(configuration,JSON.stringify({...config,cleanChecks:false}));
  assert.deepEqual(configReport().warnings,[]);
  writeFileSync(configuration,JSON.stringify({...config,checks:[{name:'build and test',executable:'cmd',args:['/c','npm ci && npm run build && npm test']}]}));
  assert.deepEqual(configReport().warnings,[]);
  writeFileSync(join(repo,'requirements.txt'),'pytest==8.0.0\n');
  assert.match(configReport().warnings[0],/No Python install step/);
  writeFileSync(configuration,JSON.stringify({...config,checks:[{name:'all',executable:'cmd',args:['/c','npm ci && uv run pytest']}]}));
  assert.deepEqual(configReport().warnings,[]);
});

test('explicit checks win and accept quoted command lines',()=>{
  assert.deepEqual(parseCheckOption('tests=python -m unittest discover -v'),
    {name:'tests',executable:'python',args:['-m','unittest','discover','-v']});
  assert.deepEqual(parseCheckOption('lint="C:\\Program Files\\Tool\\lint.exe" --flag "a b" ""'),
    {name:'lint',executable:'C:\\Program Files\\Tool\\lint.exe',args:['--flag','a b','']});
  assert.throws(()=>parseCheckOption('python -m unittest'),/name=command/);
  assert.throws(()=>parseCheckOption('tests='),/name=command/);
});

test('init reports missing steering documents and leaves the owner to start Architecture intake',t=>{
  const {root,env,git}=scratch(t), repo=join(root,'new-project');
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const run=()=>execFileSync(process.execPath,[cli,'init',repo],{cwd:root,env:{...env,LOCALAPPDATA:root},
    encoding:'utf8',windowsHide:true});
  const output=run();
  assert.match(output,/ARCHITECTURE\.md.*CONTEXT\.md.*GLOSSARY\.md.*docs\/adr\/.*\.factory\/lessons\.md/);
  assert.match(output,/Architecture and invariant checks are inactive/);
  assert.match(output,/Architecture intake/);
  assert.deepEqual(git(repo,'ls-tree','--name-only','HEAD').split('\n').sort(),['AGENTS.md','crucible.json']);
  assert.ok(!existsSync(join(repo,'docs')));
  assert.ok(!existsSync(join(repo,'.factory')));

  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Architecture\n\n## Invariants\n\n1. Keep reports reproducible.\n');
  writeFileSync(join(repo,'CONTEXT.md'),'# Context\n');
  writeFileSync(join(repo,'GLOSSARY.md'),'# Glossary\n');
  mkdirSync(join(repo,'docs','adr'),{recursive:true});
  writeFileSync(join(repo,'docs','adr','001.md'),'# Reproducible reports\n');
  mkdirSync(join(repo,'.factory'));
  writeFileSync(join(repo,'.factory','lessons.md'),'- Keep fixture inputs stable.\n');
  assert.doesNotMatch(run(),/Missing steering documents/);

  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Architecture\n\n## Components\n\nReports are generated locally.\n');
  rmSync(join(repo,'docs','adr','001.md'));
  const partial=run();
  assert.match(partial,/invariants in ARCHITECTURE\.md.*docs\/adr\//);
  assert.match(partial,/Invariant checks are inactive/);
  assert.doesNotMatch(partial,/CONTEXT\.md|GLOSSARY\.md|\.factory\/lessons\.md|Architecture and invariant checks/);
});

test('init asks for commands when a non-empty repository has no recognizable checks',async t=>{
  const {root,env}=scratch(t);
  const repo=join(root,'data');mkdirSync(repo);writeFileSync(join(repo,'notes.txt'),'hello\n');
  await assert.rejects(initRepository({directory:repo,env}),/--check/);
  assert.equal(existsSync(join(repo,'crucible.json')),false);
});

test('init without a git identity fails with the two git config commands and writes nothing',async t=>{
  const {root,env}=scratch(t,false);
  const repo=join(root,'anonymous');
  await assert.rejects(initRepository({directory:repo,env}),error=>{
    assert.equal((error as Error).message,missingIdentity);
    return true;
  });
  assert.match(missingIdentity,/git config --global user\.name ".+" .*git config --global user\.email ".+"/);
  assert.equal(existsSync(repo),false);
});

test('init refuses the Factory repository and subdirectories of another repository',async t=>{
  const {root,env,git}=scratch(t);
  await assert.rejects(initRepository({directory:installation,env}),/does not develop itself/);
  const outer=join(root,'outer');mkdirSync(join(outer,'inner'),{recursive:true});git(outer,'init','-q','-b','main');
  await assert.rejects(initRepository({directory:join(outer,'inner'),env}),/inside the Git repository/);
});

test('init rejects an invalid backend before writing anything',async t=>{
  const {root,env}=scratch(t);
  const repo=join(root,'bad-backend');
  await assert.rejects(initRepository({directory:repo,env,backend:{cli:'emacs'}}),/cli must be/);
  assert.equal(existsSync(join(repo,'crucible.json')),false);
});

test('GitHub creation is private by default and names the repository after the project',()=>{
  assert.deepEqual(githubCreateArgs('my-tool',{}),['repo','create','my-tool','--private','--source','.','--remote','origin','--push']);
  assert.deepEqual(githubCreateArgs('my-tool',{repository:'acme/tool',visibility:'public'}),
    ['repo','create','acme/tool','--public','--source','.','--remote','origin','--push']);
});

test('GitHub creation keeps Git subprocesses in the initialized repository',async t=>{
  const {root,env,git}=scratch(t),repo=join(root,'new-tool'),other=join(root,'other');
  git(root,'init','-q','-b','main','other');
  Object.assign(env,{GIT_DIR:join(other,'.git'),GIT_WORK_TREE:other,GIT_TERMINAL_PROMPT:'0',GH_HOST:'github.example.invalid'});
  const spawn=childProcess.spawnSync;
  const mock=t.mock.method(childProcess,'spawnSync',(command:string,args:string[],options:SpawnSyncOptionsWithStringEncoding)=>{
    if(command!=='gh')return spawn(command,args,options);
    assert.equal(options.cwd,repo);
    assert.deepEqual(args,githubCreateArgs('new-tool',{}));
    assert.equal(options.env?.GH_HOST,env.GH_HOST);
    assert.equal(options.env?.GIT_TERMINAL_PROMPT,'0');
    const result=spawn('git',['rev-parse','--show-toplevel'],options);
    assert.equal(result.status,0,result.stderr);
    assert.equal(resolve(result.stdout.trim()),repo);
    return result;
  });
  syncBuiltinESMExports();
  try{
    const result=await initRepository({directory:repo,env,github:{}});
    assert.match(result.messages.join('\n'),/Created the GitHub repository new-tool/);
  }finally{mock.mock.restore();syncBuiltinESMExports();}
});

test('init arguments: directory, repeated checks, backend and GitHub options',()=>{
  assert.deepEqual(parseInitArguments(['proj','--check','a=x y','--check','b=z','--backend-cli','claude','--model','m','--reasoning','medium','--github','--public','--force']),
    {directory:'proj',checks:['a=x y','b=z'],backend:{cli:'claude',model:'m',reasoning:'medium'},github:{visibility:'public'},force:true});
  assert.deepEqual(parseInitArguments(['--github','acme/tool']),{directory:'.',github:{repository:'acme/tool'}});
  assert.throws(()=>parseInitArguments(['--private']),/only with --github/);
  assert.throws(()=>parseInitArguments(['--model']),/needs a value/);
});
