import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{execFileSync,type ExecFileException,type ExecFileOptionsWithStringEncoding,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test,type TestContext} from 'node:test';
import {githubCreateArgs,initCommand,initRepository,missingIdentity,parseCheckOption,parseInitArguments} from '../src/init.ts';
import {loadProject,missingChecks} from '../src/project/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const installation=fileURLToPath(new URL('../',import.meta.url));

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

test('init writes the tracker inferred from the origin remote and the default intake workflow',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'remote-tool');
  git(root,'init','-q','-b','main','remote-tool');git(repo,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/remote-tool');
  // #79: no work item is linked to the repository, so the scope stays unset and init says how to set one.
  const tools=fakeTrackerTools(root),items=join(root,'items.json');
  writeFileSync(items,'[]');
  // Only the fake tools: tools.env also carries this process's environment, with the runner's own HOME and Git identity.
  const {GH_EXECUTABLE,AZ_EXECUTABLE,FAKE_TRACKER_LOG}=tools.env;
  const {messages}=await initRepository({directory:repo,env:{...env,GH_EXECUTABLE,AZ_EXECUTABLE,FAKE_TRACKER_LOG,FAKE_AZ_ITEMS_FILE:items}});
  assert.ok(messages.some(line=>/no scope yet.*crucible setup tracker scope/.test(line)),messages.join('\n'));
  const config=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  assert.deepEqual(config.tracker,{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.deepEqual(config.intake,{workflow:'suggest'});
  assert.deepEqual(loadProject(join(repo,'crucible.json')).tracker,config.tracker);
});

test('init JSON dry-run reports commits and permissions before creating anything',async t=>{
  const {root}=scratch(t),repo=join(root,'new-repo'),state=join(root,'state'),lines:string[]=[];
  await initCommand([repo,'--dry-run'],root,undefined,true,state,{print:line=>lines.push(line)});
  assert.deepEqual(JSON.parse(lines[0]!).plan,{
    target:'main',commitFiles:['crucible.json','AGENTS.md'],permissions:{yolo:true},initializeGit:true,
  });
  assert.equal(existsSync(repo),false);
  assert.equal(existsSync(state),false);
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
  assert.equal(agents[0],'For Crucible workers (Developer, Verifier). A chat superagent does not implement; it hands requests to Crucible.');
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

test('init commits approved checks without touching existing history',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'service');mkdirSync(repo);
  git(repo,'init','-q','-b','trunk');
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'service',scripts:{build:'tsc',test:'node --test'},devDependencies:{typescript:'1.0.0'}}));
  writeFileSync(join(repo,'AGENTS.md'),'# Own instructions\n');
  git(repo,'add','-A');git(repo,'commit','-qm','existing work');
  const original=git(repo,'rev-parse','HEAD');
  const result=await initRepository({directory:repo,env,checks:['npm run build=npm run build','npm run test=npm run test'],
    backend:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'}});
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

test('init leaves an empty repository in bootstrap without existing-code findings',t=>{
  const {root,env,git}=scratch(t),repo=join(root,'new-project');
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const result=JSON.parse(execFileSync(process.execPath,[cli,'init',repo,'--json'],{cwd:root,env:{...env,LOCALAPPDATA:root},
    encoding:'utf8',windowsHide:true}));
  assert.deepEqual(result.findings,[]);
  assert.deepEqual(git(repo,'ls-tree','--name-only','HEAD').split('\n').sort(),['AGENTS.md','crucible.json']);
  assert.ok(!existsSync(join(repo,'docs')));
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

test('init creates the repository in an Azure DevOps project and pushes it',async t=>{
  const {root,env,git}=scratch(t),tools=fakeTrackerTools(root),{GH_EXECUTABLE,AZ_EXECUTABLE,FAKE_TRACKER_LOG}=tools.env;
  Object.assign(env,{GH_EXECUTABLE,AZ_EXECUTABLE,FAKE_TRACKER_LOG});
  const make=async(name:string,more:NodeJS.ProcessEnv={},push=true)=>{
    const repo=join(root,name),bare=join(root,name+'.git');
    git(root,'init','-q','--bare','-b','main',bare);
    if(push)git(root,'config','--global',`url.${bare.replaceAll('\\','/')}.insteadOf`,`https://dev.azure.com/acme/Shop/_git/${name}`);
    return {repo,bare,result:await initRepository({directory:repo,env:{...env,...more},azure:{organization:'acme',project:'Shop'}})};
  };
  const {repo,bare,result}=await make('new-tool');
  assert.match(result.messages.join('\n'),/Created the Azure DevOps repository acme\/Shop\/new-tool and pushed main/);
  assert.deepEqual(tools.calls().map(call=>call.args.slice(0,6)),[['repos','create','--name','new-tool','--project','Shop']]);
  assert.equal(git(repo,'config','remote.origin.url'),'https://dev.azure.com/acme/Shop/_git/new-tool');
  assert.equal(git(bare,'rev-parse','main'),git(repo,'rev-parse','HEAD'));
  assert.deepEqual(loadProject(join(repo,'crucible.json')).tracker,{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.match((await make('empty',{FAKE_AZ_REPO_SIZE:'0'})).result.messages.join('\n'),/Pushed main to .*acme\/Shop\/empty, which was still empty/);
  await assert.rejects(make('used',{FAKE_AZ_REPO_SIZE:'120'}),/already has a repository used with commits/);
  // An origin in that project is used as it is, another one never replaced.
  const before=tools.calls().length;
  git(root,'config','--global','--unset-all',`url.${bare.replaceAll('\\','/')}.insteadOf`);
  assert.match((await initRepository({directory:repo,env,force:true,azure:{organization:'acme',project:'shop'}})).messages.join('\n'),/init created no repository/);
  await assert.rejects(initRepository({directory:repo,env,force:true,azure:{organization:'acme',project:'Other'}}),/origin already points at/);
  assert.ok(tools.calls().slice(before).every(call=>call.args[1]!=='create'));
  // Through the real command line, which has to know that the option takes a value.
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url)),planned=join(root,'planned');
  assert.match(execFileSync(process.execPath,[cli,'init',planned,'--azure-devops','acme/Shop','--dry-run','--state',join(root,'cli-state')],
    {cwd:root,env,encoding:'utf8'}),/Create the repository planned in the Azure DevOps project acme\/Shop/);
});

test('init arguments: directory, repeated checks, backend and GitHub options',()=>{
  assert.deepEqual(parseInitArguments(['proj','--check','a=x y','--check','b=z','--backend-cli','claude','--model','m','--reasoning','medium','--github','--public','--force']),
    {directory:'proj',checks:['a=x y','b=z'],backend:{cli:'claude',model:'m',reasoning:'medium'},github:{visibility:'public'},force:true});
  assert.deepEqual(parseInitArguments(['--github','acme/tool']),{directory:'.',github:{repository:'acme/tool'}});
  assert.deepEqual(parseInitArguments(['--azure-devops','acme/My shop/tool']),{directory:'.',azure:{organization:'acme',project:'My shop',repository:'tool'}});
  assert.deepEqual(parseInitArguments(['--azure-devops','https://dev.azure.com/acme/Shop/_git/tool']).azure,{organization:'acme',project:'Shop',repository:'tool'});
  assert.throws(()=>parseInitArguments(['--azure-devops','acme']),/organization\/project/);
  assert.throws(()=>parseInitArguments(['--azure-devops','acme/Shop','--github']),/either --github or --azure-devops/);
  assert.throws(()=>parseInitArguments(['--private']),/only with --github/);
  assert.throws(()=>parseInitArguments(['--model']),/needs a value/);
});

test('init shows inferred checks before writing and commits them only with explicit approval',async t=>{
  const {root,env,git}=scratch(t);
  const previous=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=join(root,'global.json');
  t.after(()=>{if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=previous;});
  for(const mode of ['unattended','yes','json','declined','approved']){
    const repo=join(root,mode),state=join(root,'state-'+mode),config=join(repo,'crucible.json');
    const command='npm run test';
    const output:string[]=[];
    let prompts=0;
    mkdirSync(repo);
    writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
    if(mode==='yes')git(repo,'init','-q','-b','main');
    if(mode!=='unattended'){
      const spawn=childProcess.spawnSync;
      t.mock.method(childProcess,'spawnSync',((command:string,args:string[],options:SpawnSyncOptionsWithStringEncoding)=>{
        return spawn(command,args,{...options,env:{...env,...options.env,HOME:env.HOME,XDG_CONFIG_HOME:env.XDG_CONFIG_HOME}});
      }) as typeof childProcess.spawnSync);
      syncBuiltinESMExports();
      try{
        await initCommand(mode==='yes'?[repo,'--yes']:[repo],root,undefined,mode==='json',state,{
          print:line=>output.push(line),
          ask:async question=>{
            assert.ok(mode==='declined'||mode==='approved','Unattended init must not prompt');
            if(!/commit the inferred checks/i.test(question))return 'no';
            prompts++;
            assert.match(output.join('\n'),/Tests exist, but no check commands are configured.*npm run test/s);
            assert.equal(existsSync(config),false);
            assert.equal(existsSync(join(repo,'AGENTS.md')),false);
            assert.equal(existsSync(join(repo,'.git')),false);
            return mode==='approved'?'yes':'no';
          },
        });
      }finally{t.mock.restoreAll();syncBuiltinESMExports();}
      assert.equal(prompts,mode==='declined'||mode==='approved'?1:0,mode);
    }else{
      const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
      output.push(execFileSync(process.execPath,[cli,'init',repo,'--state',state],{
        cwd:repo,env:{...env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:join(root,'global.json')},encoding:'utf8',windowsHide:true,
      }));
    }
    assert.match(output.join('\n'),/Tests exist, but no check commands are configured.*npm run test/s,mode);
    const saved=JSON.parse(git(repo,'show','HEAD:crucible.json'));
    assert.deepEqual(saved.checks,mode==='approved'?[{name:command,executable:'npm',args:['run','test']}]:[],mode);
    assert.equal(saved.bootstrap,mode==='approved'?undefined:true,mode);
  }
});

async function doctorSetupFindings(root:string,repo:string,env:NodeJS.ProcessEnv,git:(cwd:string,...args:string[])=>string){
  const {installer}=await import('../src/install/installer.ts');
  const state=join(root,'state'),config=join(root,'config.json'),output:string[]=[];
  mkdirSync(state,{recursive:true});
  writeFileSync(config,'{}');
  await installer(['doctor','--offline','--json'],{
    env:{...env,LOCALAPPDATA:root,CRUCIBLE_INSTALL_ROOT:root,CRUCIBLE_INSTALL_STATE:state,
      CRUCIBLE_INSTALL_CONFIG:config,CRUCIBLE_INSTALL_PREFIX:root},
    platform:'win32',windowsBuild:26100,nativeHelper:()=> 'Available.',
    print:line=>output.push(line),
    run:(command,args)=>{
      if(command==='reg.exe')return {ok:true,text:'LongPathsEnabled REG_DWORD 0x1'};
      if(command!=='git')return {ok:false,text:''};
      return {ok:true,text:args.includes('core.longpaths')?'global true':git(repo,...args)};
    },
    testLeftovers:async()=>[],
    catalog:async()=>assert.fail('Doctor must not start an agent'),
    temporal:async()=>assert.fail('Doctor must not start Temporal'),
  });
  const report=JSON.parse(output.join('\n'));
  return report.rows.filter((row:{name:string})=>row.name==='Project setup').map((row:{note:string})=>row.note) as string[];
}

test('init and offline doctor report tests with empty checks and no bootstrap without changing the config',async t=>{
  const {root,env,git}=scratch(t),repo=join(root,'existing'),config=join(repo,'crucible.json');
  git(root,'init','-q','-b','main','existing');
  writeFileSync(config,JSON.stringify({id:'existing',repo:'.',target:'main',checks:[]}));
  writeFileSync(join(repo,'records.test.js'),'// Tests\n');
  git(repo,'add','--all');git(repo,'commit','-qm','Initial code');
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const initReport=()=>JSON.parse(execFileSync(process.execPath,[cli,'init',repo,'--json'],{
    cwd:repo,env:{...env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:join(root,'global.json')},encoding:'utf8',windowsHide:true,
  }));
  const report=initReport();
  assert.equal(report.changed,false);
  assert.equal(report.project.checks,'no configured check commands');
  assert.match(report.findings.find((finding:{kind:string})=>finding.kind==='checks')?.line??'',/Tests exist/);
  assert.equal(existsSync(join(root,'crucible','factory.sqlite')),false);
  assert.deepEqual(await doctorSetupFindings(root,repo,env,git),report.findings.map((finding:{line:string})=>finding.line));
  assert.equal(git(repo,'rev-list','--count','HEAD'),'1');
  assert.equal(git(repo,'status','--porcelain'),'');
  assert.throws(()=>loadProject(config),/Declare at least one command/);

  git(repo,'rm','records.test.js');
  const mutation={executable:'node',args:['mutation.js']};
  const project={id:'existing',repo:'.',target:'main',checks:[],mutation};
  writeFileSync(config,JSON.stringify(project));
  const missing=initReport();
  assert.equal(missing.project.checks,'no configured check commands');
  assert.deepEqual(missing.findings,[{kind:'checks',line:missingChecks}]);
  assert.deepEqual(await doctorSetupFindings(root,repo,env,git),[missingChecks]);
  assert.equal(existsSync(join(root,'crucible','factory.sqlite')),false);

  writeFileSync(config,JSON.stringify({...project,bootstrap:true}));
  assert.equal(initReport().project.checks,'bootstrap: declared by the setup ticket');
});

test('init and offline doctor expose Git listing timeouts and output limits',async t=>{
  const {root,env,git}=scratch(t),repo=join(root,'existing');
  git(root,'init','-q','-b','main','existing');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'existing',repo:'.',target:'main',checks:[],bootstrap:true}));
  writeFileSync(join(repo,'records.test.js'),'// Tests\n');
  const execute=childProcess.execFile;
  for(const failure of [
    {error:Object.assign(Error('Git was killed'),{killed:true,signal:'SIGTERM' as const}),reason:/timed out/},
    {error:Object.assign(Error('stdout maxBuffer length exceeded'),{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}),reason:/output limit/},
  ]){
    const mock=t.mock.method(childProcess,'execFile',((file:string,args:string[],options:ExecFileOptionsWithStringEncoding,
      callback:(error:ExecFileException|null,stdout:string,stderr:string)=>void)=>{
      if(Array.isArray(args)&&args.includes('ls-files')&&options?.cwd===repo){
        queueMicrotask(()=>callback(Object.assign(failure.error,{cmd:'git ls-files'}),'',''));
        return;
      }
      return execute(file,args,options,callback);
    }) as typeof childProcess.execFile);
    syncBuiltinESMExports();
    try{
      const result=await initRepository({directory:repo,env});
      const line=result.findings[0]?.line??'';
      assert.match(line,/could not list repository files: /i);
      assert.match(line,failure.reason);
      assert.deepEqual(await doctorSetupFindings(root,repo,env,git),[line]);
    }finally{mock.mock.restore();syncBuiltinESMExports();}
  }
});

test('init and offline doctor agree on missing inputs in existing Git repositories',async t=>{
  const {root,env,git}=scratch(t);
  const architecture='## Invariants\n\n1. Keep records ordered.\n';
  const cases=[
    {id:'missing',files:{},expected:['architecture','decisions','tracker']},
    {id:'nested',files:{'design/ARCHITECTURE.md':architecture},expected:['architecture','decisions','tracker']},
    {id:'unnumbered',files:{'ARCHITECTURE.md':'## Invariants\n\n- Keep records ordered.\n'},expected:['architecture','decisions','tracker']},
    {id:'tests',files:{'test/records.test.rb':'# Test records\n'},expected:['architecture','decisions','checks','tracker']},
    {id:'test-script',files:{'package.json':'{"packageManager":"pnpm@1","scripts":{"test":"run-tests"}}'},
      expected:['architecture','decisions','checks','tracker']},
    {id:'unreadable',files:{'ARCHITECTURE.md/notes.md':architecture,'docs/adr/001.md/note.md':'# A directory'},
      expected:['architecture','decisions','tracker']},
    {id:'complete',files:{'ARCHITECTURE.md':architecture,'docs/adr/001-order.md':'# Record ordering\n'},expected:[]},
  ];
  for(const entry of cases){
    const repo=join(root,entry.id);
    git(root,'init','-q','-b','main',entry.id);
    writeFileSync(join(repo,'records.rb'),'RECORDS = []\n');
    for(const [name,body] of Object.entries(entry.files)){
      const path=join(repo,name);
      mkdirSync(dirname(path),{recursive:true});
      writeFileSync(path,body!);
    }
    git(repo,'add','--all');
    git(repo,'commit','-qm','Initial code');
    const result=await initRepository({directory:repo,env,
      ...(entry.id==='complete'?{checks:['test=ruby records.rb'],defaults:{
        tracker:{type:'github',repo:'example/records'},parallelism:'auto',review:{firstPassVerifiers:1},codebaseMemory:false,
      }}:{})});
    assert.deepEqual(result.findings.map(item=>item.kind),entry.expected,entry.id);
    if(['nested','unnumbered','unreadable'].includes(entry.id))
      assert.match(result.findings[0]!.line,/found but not readable as invariants.*## LEDGER-001.*links only/);
    for(const {line} of result.findings)assert.equal(result.messages.filter(message=>message===line).length,1);
    const findings=await doctorSetupFindings(root,repo,env,git);
    assert.deepEqual(findings,result.findings.map(item=>item.line),entry.id);
  }
});

test('init offers each finding and saves only the requested Orchestrator draft for owner review',async t=>{
  const {root,env,git}=scratch(t),repo=join(root,'draft-project'),state=join(root,'state');
  git(root,'init','-q','-b','main','draft-project');
  writeFileSync(join(repo,'records.rb'),'RECORDS = []\n');
  git(repo,'add','--all');
  git(repo,'commit','-qm','Initial code');
  await initRepository({directory:repo,env});
  const head=git(repo,'rev-parse','HEAD');
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const plain=execFileSync(process.execPath,[cli,'init',repo,'--state',state],{
    cwd:repo,env:{...env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:join(root,'config.json')},encoding:'utf8',windowsHide:true,
  });
  assert.match(plain,/No architecture invariants recorded/);
  assert.doesNotMatch(plain,/Ask the Orchestrator/);
  const previous=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=join(root,'config.json');
  t.after(()=>{if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=previous;});
  let turns=0;
  const draft='## Invariants\n\n1. Keep records ordered.';
  const hook=registerHooks({resolve(specifier,context,next){
    if(!specifier.endsWith('/src/temporal/console-turn.mjs'))return next(specifier,context);
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`
      export function processConsoleTurn(store,_state,id){
        const intake=store.intake(id);
        const request=intake.messages.at(-1).content;
        if(!request.includes('complete root ARCHITECTURE.md')||!request.includes('"ready":false,"start":false'))
          throw Error('Unexpected setup request');
        return store.updateIntake(id,intake.revision,{pending:false,messages:[...intake.messages,
          {role:'assistant',content:${JSON.stringify(draft)}}]});
      }`)};
  }});
  t.after(()=>hook.deregister());
  const output:string[]=[];
  const ask=async()=> ++turns===1?'yes':'no';
  for(const [args,json] of [[[repo,'--yes'],false],[[repo],true]] as const){
    await initCommand([...args],root,undefined,json,state,{ask:async()=>assert.fail('Unexpected prompt'),print:line=>output.push(line)});
    assert.equal(existsSync(join(state,'project-setup-drafts')),false);
  }
  assert.deepEqual(JSON.parse(output.at(-1)!).findings.map((item:{kind:string})=>item.kind),['architecture','decisions','tracker']);

  await initCommand([repo],root,undefined,false,state,{ask,print:line=>output.push(line)});
  assert.equal(turns,3);
  const dir=join(state,'project-setup-drafts'),saved=readdirSync(dir);
  assert.equal(saved.length,1,output.join('\n'));
  assert.equal(readFileSync(join(dir,saved[0]!),'utf8'),draft+'\n');
  assert.match(output.join('\n'),/Review it, then apply and commit the parts you approve/);
  assert.equal(git(repo,'rev-parse','HEAD'),head);
  assert.equal(git(repo,'status','--porcelain'),'');
  assert.equal(JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8')).tracker,undefined);
});

test('init offers lint and coverage for an existing repository but saves neither without a yes (#758)',async t=>{
  const {root,env,git}=scratch(t);
  const repo=join(root,'go-tool'),state=join(root,'state');
  git(root,'init','-q','-b','main','go-tool');
  writeFileSync(join(repo,'go.mod'),'module example.com/tool\n');
  writeFileSync(join(repo,'main.go'),'package main\n');
  mkdirSync(join(repo,'web'));writeFileSync(join(repo,'web','index.html'),'<h1>Tool</h1>\n');
  git(repo,'add','-A');git(repo,'commit','-qm','code');
  const lines:string[]=[];
  await initCommand([repo,'--dry-run'],root,undefined,true,state,{print:line=>lines.push(line)});
  assert.deepEqual(JSON.parse(lines[0]!).suggestions.map((item:{kind:string;tool:string;installed:boolean})=>[item.kind,item.tool,item.installed]),
    [['lint','go vet',true],['coverage','go test -cover',true],['property tests','rapid',false],['app evidence','capture script',false]]);
  const result=await initRepository({directory:repo,env,yes:true});
  assert.ok(result.messages.some(message=>/^Optional lint and coverage checks: lint with go vet \(go vet \.\/\.\.\.\); coverage with go test -cover \(go test -coverprofile=coverage\.out \.\/\.\.\., report coverage\.out\)\..*crucible setup coverage/.test(message)),result.messages.join('\n'));
  assert.ok(result.messages.some(message=>/^Optional running-app check: .*saves screenshots.*Ask Crucible to set it up/.test(message)),result.messages.join('\n'));
  const config=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  assert.equal(config.coverage,undefined);
  assert.equal(config.appEvidence,undefined);
  assert.ok(!config.checks.some((check:{name:string})=>check.name==='lint'));
});

test('production scenario #864: a new project on an existing GitHub repository registers at init and resolves by ID',async t=>{
  // The owner's steps: a repository already pushed to GitHub, `init --github owner/name --yes`, then `setup status <id>`
  // and a start grant for that ID. Init used to run `gh repo create` (which failed on the existing name) before registering.
  const {root,env,git}=scratch(t),repo=join(root,'catto'),state=join(root,'state'),output:string[]=[];
  git(root,'init','-q','-b','main','catto');
  git(repo,'remote','add','origin','https://github.com/acme/Catto.git');
  writeFileSync(join(repo,'README.md'),'Catto\n');
  git(repo,'add','README.md');git(repo,'commit','-q','-m','Start');
  const spawn=childProcess.spawnSync;
  const mock=t.mock.method(childProcess,'spawnSync',(command:string,args:string[],options:SpawnSyncOptionsWithStringEncoding)=>{
    if(command==='gh')assert.fail('init must not create a repository that origin already names');
    return spawn(command,args,{...options,env:{...options.env,...env}});
  });
  syncBuiltinESMExports();
  try{
    await initCommand([repo,'--github','acme/catto','--yes'],root,undefined,false,state,{print:line=>output.push(line)});
  }finally{mock.mock.restore();syncBuiltinESMExports();}
  assert.match(output.join('\n'),/origin already points at the GitHub repository acme\/Catto; init created no repository/);
  assert.deepEqual(JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8')).tracker,{type:'github',repo:'acme/Catto'});
  const {FactoryStore}=await import('../src/store.ts');
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{assert.deepEqual(store.projects().map(project=>project.id),['catto']);}finally{store.close();}
  t.mock.method(process,'cwd',()=>repo);
  const {readSetupStatus}=await import('../src/install/setup-status.ts');
  const status=await readSetupStatus(state,'catto',{localAppData:root});
  assert.equal(status.repository.status,'done');
  assert.equal(status.notice,undefined);
  const unknown=await readSetupStatus(state,'kitten',{localAppData:root});
  assert.match(unknown.notice??'',/No registered project has the ID kitten.*crucible init registers/);
});

test('init --github refuses an origin that names another repository before writing anything (#864)',async t=>{
  const {root,env,git}=scratch(t),repo=join(root,'tool');
  git(root,'init','-q','-b','main','tool');
  git(repo,'remote','add','origin','https://github.com/acme/tool.git');
  await assert.rejects(initRepository({directory:repo,env,github:{repository:'acme/other'}}),
    /origin already points at https:\/\/github\.com\/acme\/tool\.git\. Omit --github/);
  assert.equal(existsSync(join(repo,'crucible.json')),false);
  const plan=await initRepository({directory:repo,env,github:{},dryRun:true});
  assert.equal(plan.plan?.github,undefined,'a matching origin plans no repository creation');
});
