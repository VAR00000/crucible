import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join,relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {evaluateMvpHook,type HookProvider,type MvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {prepareMvpHooks} from '../src/guard/mvp-native-hooks.ts';
import {runMvpHookFixture} from './mvp-hook-process-fixture.ts';

process.env.CRUCIBLE_READ_GUARD='enforce';

const root=mkdtempSync(join(tmpdir(),'hf-read-scope-'));
const workspace=join(root,'Assigned Worktree'),sibling=join(root,'Assigned Worktree Neighbor');
const snapshot=captureInstructions(join(root,'state'));
const source=join(workspace,'source','sample.ts'),dependency=join(workspace,'node_modules','local','index.js');
const other=join(sibling,'sample.ts'),safeDir=join(workspace,'source'),mixedDir=join(workspace,'mixed');
const put=(path:string)=>writeFileSync(path,'fixture');
for(const directory of [safeDir,mixedDir,sibling,join(workspace,'node_modules','local')])mkdirSync(directory,{recursive:true});
for(const file of [source,dependency,other,join(mixedDir,'local.ts')])put(file);
symlinkSync(sibling,join(mixedDir,'junction-out'),'junction');
symlinkSync(safeDir,join(workspace,'junction-in'),'junction');
let fileLinks=false;
try{
 symlinkSync(source,join(workspace,'symlink-in.ts'),'file');
 symlinkSync(other,join(mixedDir,'symlink-out.ts'),'file');
 symlinkSync(join(safeDir,'missing.ts'),join(mixedDir,'dangling.ts'),'file');
 fileLinks=true;
}catch(error){
 if((error as NodeJS.ErrnoException).code!=='EPERM')throw error;
}
// Only Windows has 8.3 short names; elsewhere every path is its own alias.
const aliases=process.platform==='win32'?execFileSync('cmd.exe',['/d','/c','dir /x'],{cwd:root,encoding:'utf8',windowsHide:true}).split(/\r?\n/):[];
const short=(path:string)=>{
 const line=aliases.find(line=>line.endsWith(' '+basename(path)));
 const alias=line?.slice(0,-basename(path).length).trim().match(/\s(\S+~\d+)$/)?.[1];
 return alias?join(root,alias):path;
};
const shortWorkspace=short(workspace),shortSibling=short(sibling);
const aliasParent=join(root,'aliases'),workspaceAlias=join(aliasParent,'worktree-alias');
const aliasNeighbor=join(aliasParent,basename(workspace),'source');
mkdirSync(aliasNeighbor,{recursive:true});
put(join(aliasNeighbor,'sample.ts'));
symlinkSync(workspace,workspaceAlias,'junction');

const providers=['codex','claude','copilot'] as const;
function payload(provider:HookProvider,tool:string,args:Record<string,unknown>,cwd=workspace){
 return provider==='copilot'?{cwd,toolName:tool,toolArgs:JSON.stringify(args)}
  :{cwd,hook_event_name:'PreToolUse',tool_name:tool,tool_input:args,tool_use_id:'read-fixture'};
}
const readers={
 codex:['read_file','grep_files','list_dir','glob'],
 claude:['Read','Grep','Glob'],
 copilot:['view','grep','glob','search'],
} as const;
function native(provider:HookProvider,tool:string,path:string){
 if(tool==='Read'||tool==='read_file')return payload(provider,tool,{file_path:path});
 if(tool==='view'||tool==='list_dir')return payload(provider,tool,{path});
 return payload(provider,tool,{path,pattern:tool.toLowerCase()==='glob'?'*.ts':'fixture'});
}
const base=(mode:'review'|'change'):MvpHookPolicy=>({version:1,invocation:'read-fixture',cwd:workspace,snapshot,
 mode,allowedPaths:null,...(mode==='review'?{codeOnlyReview:true}:{})});

test('native reads admit installed resources and the three predecessor files',()=>{
 const policy=base('review');
 for(const resource of ['src/temporal/worker-startup.mjs','prompts/roles/verifier.md',
  'skills/worker/code-review/SKILL.md','skills/superagent/crucible-superagent/SKILL.md',
  'skills/third-party/matt-pocock/writing-for-agents/SKILL.md','experiments/temporal/run-worker.mjs',
  'experiments/temporal/worker-startup.mjs','experiments/temporal/publication-worker.mjs']){
  const path=fileURLToPath(new URL('../'+resource,import.meta.url));
  assert.equal(evaluateMvpHook(policy,'codex',native('codex','read_file',path)).allowed,true,resource);
 }
 const legacyDirectory=fileURLToPath(new URL('../experiments/temporal',import.meta.url));
 assert.equal(evaluateMvpHook(policy,'codex',native('codex','list_dir',legacyDirectory)).allowed,false);
});

test('Git object and history reads use the assigned branch and reserved base',()=>{
 const repo=join(root,'git-project'),assigned=join(root,'git-assigned'),sibling=join(root,'git-sibling');
 mkdirSync(repo);
 const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
 const commit=(cwd:string,content:string)=>{
  writeFileSync(join(cwd,'source.txt'),content);
  git(cwd,'add','source.txt');
  git(cwd,'-c','user.name=Fixture','-c','user.email=test@example.com','commit','-m',content);
  return git(cwd,'rev-parse','HEAD');
 };
 git(repo,'init','-b','main');
 const common=commit(repo,'common');
 const reserved=commit(repo,'reserved');
 git(repo,'worktree','add','-b','factory/assigned',assigned,common);
 git(repo,'worktree','add','-b','factory/sibling',sibling,reserved);
 const own=commit(assigned,'assigned'),other=commit(sibling,'sibling');
 git(sibling,'-c','user.name=Fixture','-c','user.email=test@example.com','tag','-a','other-tag',common,'-m','Sibling-only annotation');
 const tag=git(sibling,'rev-parse','refs/tags/other-tag');
 const scope={...base('review'),cwd:assigned,git:{branch:'factory/assigned',base:reserved}};
 const check=(command:string,policy=scope)=>evaluateMvpHook(policy,'copilot',payload('copilot','powershell',{command},policy.cwd));
 for(const command of [
  `git show --no-ext-diff --no-textconv ${other}`,
  `git show --no-ext-diff --no-textconv ${tag}`,
  `git log ${other.slice(0,12)}`,
  `git log ${other}~1`,
  `git log HEAD..${other}`,
  `git diff --no-ext-diff --no-textconv ${other}...HEAD -- source.txt`,
  `git blame ${other} -- source.txt`,
  `git rev-parse ${other}`,
  `git -C '${sibling}' log`,
  `git --git-dir='${join(repo,'.git')}' show ${other}`,
  `git --work-tree='${sibling}' log`,
 ]) assert.equal(check(command).allowed,false,command);
 for(const command of [
  `git show --no-ext-diff --no-textconv ${own}`,
  `git log ${reserved}`,
  `git log ${own.slice(0,12)}~1`,
  `git log ${reserved}..HEAD`,
  `git diff --no-ext-diff --no-textconv ${reserved}...HEAD -- source.txt`,
  `git blame ${common} -- source.txt`,
  'git rev-parse --short HEAD',
  'git log refs/heads/factory/assigned',
  `git -C '${assigned}' log`,
 ]) assert.equal(check(command).allowed,true,command);
 const intake={...scope,cwd:repo,git:{branch:'main',base:reserved}};
 assert.equal(check(`git log ${reserved}`,intake).allowed,true);
 assert.equal(check(`git log ${own}`,intake).allowed,false);
 const gitObjects=join(repo,'.git','objects');
 const object=join(gitObjects,tag.slice(0,2),tag.slice(2));
 const direct=evaluateMvpHook(intake,'copilot',payload('copilot','view',{path:object},repo));
 assert.equal(direct.allowed,false);
 assert.match(direct.reason!,/Git metadata/);
 writeFileSync(join(repo,'.ignore'),'!.git/\n');
 assert.equal(check('rg fixture .',intake).allowed,false,'ignore files can expose Git metadata in a default search');
 assert.equal(check('rg --no-ignore fixture .',intake).allowed,true,'ripgrep hides Git metadata when ignore files cannot override it');
 assert.equal(check('rg --hidden --no-ignore fixture .',intake).allowed,false);
 const outside=join(repo,'.git','objects','info','alternates');
 mkdirSync(join(root,'foreign-objects'));
 writeFileSync(outside,join(root,'foreign-objects').replaceAll('\\','/')+'\n');
 assert.equal(check('git log HEAD').allowed,false,'outside object alternates');
 unlinkSync(outside);
 const previous=process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
 try{
  process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES=join(root,'foreign-objects');
  assert.equal(check('git log HEAD').allowed,false,'alternate object environment');
 }finally{
  if(previous===undefined)delete process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  else process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES=previous;
 }
 git(assigned,'switch','--detach',other);
 for(const command of ['git log','git show --no-ext-diff --no-textconv','git blame -- source.txt'])
  assert.equal(check(command).allowed,false,command);
 const unbound={...scope,git:undefined} as MvpHookPolicy;
 assert.equal(evaluateMvpHook(unbound,'copilot',payload('copilot','powershell',{command:'git log HEAD'},assigned)).allowed,false);
 assert.equal(check(`git log ${own}`).allowed,true,'the assigned ref stays bound when HEAD moves');
});

for(const provider of providers){
 test(provider+' refuses linked files in native and shell reads, including recursive results',()=>{
  const tree=join(workspace,'hard-links-'+provider),nested=join(tree,'nested');
  mkdirSync(nested,{recursive:true});
  const path=join(nested,'shared.ts');
  linkSync(other,path);
  const shell=provider==='copilot'?'powershell':'Bash';
  for(const input of [
   native(provider,readers[provider][0]!,path),
   ...readers[provider].slice(1).map(tool=>native(provider,tool,tree)),
   payload(provider,shell,{command:`cat '${path}'`}),
   payload(provider,shell,{command:`rg fixture '${tree}'`}),
   payload(provider,shell,{command:`Get-ChildItem -Recurse '${tree}'`}),
  ]){
   const decision=evaluateMvpHook(base('review'),provider,input);
   assert.equal(decision.allowed,false);
   assert.match(decision.reason!,/linked file/);
  }
 });

 test(provider+' uses the same refusal for an outside target before and after it exists',()=>{
  const path=join(sibling,'existence-'+provider+'.ts');
  const shell=provider==='copilot'?'powershell':'Bash';
  const inputs=[native(provider,readers[provider][0]!,path),payload(provider,shell,{command:`Test-Path -LiteralPath '${path}'`})];
  const inspect=()=>inputs.map(input=>evaluateMvpHook(base('review'),provider,input));
  const missing=inspect();
  put(path);
  try{
   const existing=inspect();
   assert.ok([...missing,...existing].every(decision=>!decision.allowed));
   assert.deepEqual(existing,missing);
  }finally{unlinkSync(path);}
 });

 for(const [name,path,allowed,skip] of [
  ['absolute',source,true],
  ['relative','source/sample.ts',true],
  ['parent within','source/../source/sample.ts',true],
  ['absolute sibling',other,false],
  ['relative sibling',relative(workspace,other),false],
  ['dependency',dependency,true],
  ['different case',source.toLowerCase(),process.platform==='win32'],// Linux paths are case-sensitive: another case names another, unverifiable path.
  ['junction in',join(workspace,'junction-in','sample.ts'),true],
  ['junction out',join(mixedDir,'junction-out','sample.ts'),false],
  ['parent traversal through a junction','mixed/junction-out/../../source/sample.ts',false],
  ['symlink in',join(workspace,'symlink-in.ts'),true,!fileLinks],
  ['symlink out',join(mixedDir,'symlink-out.ts'),false,!fileLinks],
  ['dangling link',join(mixedDir,'dangling.ts'),false,!fileLinks],
  ['8.3 in',join(shortWorkspace,'source','sample.ts'),true,!shortWorkspace||shortWorkspace===workspace],
  ['8.3 out',join(shortSibling,'sample.ts'),false,!shortSibling||shortSibling===sibling],
  ['UNC','\\\\fixture.invalid\\share\\sample.ts',false],
  ['UNC with slashes','//fixture.invalid/share/sample.ts',false],
  ['alternate data stream',source+':stream',false],
  ['drive relative',workspace.slice(0,2)+'source/sample.ts',false],
  ['device path','\\\\?\\'+source,false],
  ['pipe device','\\\\.\\pipe\\fixture',false],
  ['DOS device','source/NUL.txt',false],
 ] as const){
  test(provider+' native read '+name,{skip},()=>{
   for(const mode of ['review','change'] as const){
    const tool=readers[provider][0]!;
    const result=evaluateMvpHook(base(mode),provider,native(provider,tool,path));
    assert.equal(result.allowed,allowed,mode+' '+(result.reason??''));
    if(!allowed){
     assert.ok(result.reason?.includes(JSON.stringify(path)),result.reason??'missing read denial');
     assert.match(result.reason!,/read (target|scope)/i);
    }
   }
  });
 }

 test(provider+' contains native directory and pattern reads',()=>{
  for(const tool of readers[provider].slice(1)){
   assert.equal(evaluateMvpHook(base('review'),provider,native(provider,tool,safeDir)).allowed,true,tool);
   assert.equal(evaluateMvpHook(base('review'),provider,native(provider,tool,sibling)).allowed,false,tool);
  }
  const glob=provider==='claude'?'Glob':'glob',grep=provider==='claude'?'Grep':provider==='codex'?'grep_files':'grep';
  for(const args of [{path:safeDir,pattern:'../../*/*.ts'},{path:safeDir,pattern:'{*,..}/**'},{path:safeDir,pattern:other},
   {path:safeDir,pattern:'*.ts',cwd:sibling}]){
   assert.equal(evaluateMvpHook(base('change'),provider,payload(provider,glob,args)).allowed,false,JSON.stringify(args));
  }
  assert.equal(evaluateMvpHook(base('review'),provider,payload(provider,grep,{path:mixedDir,pattern:'fixture'})).allowed,false);
  assert.equal(evaluateMvpHook(base('review'),provider,payload(provider,glob,{path:mixedDir,pattern:'**/*.ts'})).allowed,false);
  assert.equal(evaluateMvpHook(base('review'),provider,payload(provider,glob,{path:safeDir,pattern:'**/*.ts'})).allowed,true);
  assert.equal(evaluateMvpHook(base('change'),provider,payload(provider,readers[provider][0]!,{},sibling)).allowed,false);
 });

 test(provider+' checks parent traversal against both spellings of a linked worktree',()=>{
  const policy={...base('review'),cwd:workspaceAlias},tool=readers[provider][0]!;
  const args=(path:string)=>tool==='view'?{path}:{file_path:path};
  const parentPath='../'+basename(workspace)+'/source/sample.ts';
  assert.equal(evaluateMvpHook(policy,provider,payload(provider,tool,args('source/sample.ts'),workspaceAlias)).allowed,true);
  for(const cwd of [workspace,workspaceAlias]){
   for(const input of [payload(provider,tool,args(parentPath),cwd),
    payload(provider,provider==='copilot'?'powershell':'Bash',{command:"cat '"+parentPath+"'"},cwd)])
    assert.equal(evaluateMvpHook(policy,provider,input).allowed,false);
  }
 });

 test(provider+' contains every shell operand and refuses unproven commands',()=>{
  const tool=provider==='copilot'?'powershell':'Bash';
  const shell=(command:string,allowed:boolean,extra={})=>{
   for(const mode of ['change','review'] as const){
    const result=evaluateMvpHook(base(mode),provider,payload(provider,tool,{command,...extra}));
    assert.equal(result.allowed,allowed,mode+' '+command+' '+(result.reason??''));
    if(!allowed)assert.ok(result.reason);
   }
  };
  shell('Get-Content -LiteralPath source/sample.ts',true);
  shell('Get-Content -LiteralPath source/sample.ts,node_modules/local/index.js -TotalCount 1',true);
  shell('cat source/sample.ts node_modules/local/index.js',true);
  shell('head -n 1 source/sample.ts',true);
  shell("rg -n 'fixture' source/sample.ts node_modules/local/index.js",true);
  shell("rg --files -g '*.ts' source",true);
  shell('cat sample.ts',provider==='codex',{workdir:safeDir});
  shell('cat sample.ts',false,{workdir:sibling});
  shell('cat sample.ts',false,{cwd:safeDir,unknownPath:other});
  shell('cat source/sample.ts',false,{cmd:'cat '+other});
  shell("cat source/sample.ts '"+other+"'",false);
  shell("Get-Content -LiteralPath source/sample.ts,'"+other+"'",false);
  shell("Select-String -Pattern fixture -Path '"+other+"'",false);
  shell('Get-Content -LiteralPath source/sample.ts:stream',false);
  shell('rg fixture mixed/junction-out',false);
  shell("rg --files -g '../*' source",false);
  shell('cat source/*.ts',false);
  shell('Get-ChildItem -Name ../*',false);
  shell('Get-ChildItem -Recurse mixed',false);
  put(join(workspace,'\u2013Recurse'));
  shell('Get-ChildItem \u2013Recurse',false);
  shell('rg --files mixed',false);
  shell('grep -n fixture source/sample.ts ../other.txt',false);
  shell('grep -f ../patterns.txt source/sample.ts',false);
  shell('cat source/sample.ts | head -n 1',true);
  shell('head -n 1',false);
  shell('node inspect.js | head -n 1',false);
  shell('node inspect.js',false);
  shell('git --no-pager diff --no-ext-diff --no-textconv HEAD -- ../other.txt',false);
  shell("git -C '"+sibling+"' status --short",false);
  shell('git ls-files --exclude-from=../patterns.txt',false);
  shell('git blame --contents ../contents.txt source/sample.ts',false);
 });

 test(provider+' generated hook allows owned reads and records each sibling refusal',()=>{
  const directory=join(root,'invocations',provider);
  const invocation:Invocation={id:provider,directory,cwd:workspace,executable:process.execPath,args:['--add-dir',sibling],instructions:snapshot,
   agent:{role:'verifier',name:'Fixture'},mvpMode:'review',
   ...(provider==='copilot'?{nativeCopilot:true}:{backend:provider==='codex'?{cli:provider,model:testModel.modelId,reasoning:'low'}
    :{cli:provider,model:'claude-haiku-5-5',reasoning:'low'}})};
  const guard=prepareMvpHooks(invocation)!;
  const transcript=join(directory,'stdout.log');
  put(transcript);
  const run=(path:string)=>{
   const input=JSON.stringify(native(provider,readers[provider][0]!,path));
   const copilot=JSON.parse(readFileSync(join(guard.plugin,'hooks','hooks.json'),'utf8')).hooks.preToolUse[0];
   const command=provider==='codex'?guard.command:guard.claudeHooks.hooks.PreToolUse[0]!.hooks[0]!.command;
   const child=provider==='copilot'?runMvpHookFixture(copilot.exec,copilot.args,{input})
    :process.platform==='win32'?runMvpHookFixture('cmd.exe',['/d','/s','/c',provider==='claude'?'"'+command+'"':command],{input,windowsVerbatimArguments:true})
    :runMvpHookFixture('sh',['-c',command],{input});
   return child.stdout.trim();
  };
  for(const file of [source,transcript,join(snapshot.directory,'roles','verifier.md'),join(snapshot.directory,'skills','code-review','SKILL.md'),
   fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url)),process.execPath])
   assert.equal(run(file),'',file);
  for(let i=0;i<2;i++){
   const response=JSON.parse(run(other)),decision=provider==='copilot'?response:response.hookSpecificOutput;
   assert.equal(decision.permissionDecision,'deny');assert.ok(decision.permissionDecisionReason.includes(JSON.stringify(other)));
  }
  const events=readFileSync(join(directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.length,2);
  for(const event of events){
   assert.equal(event.type,'tool.read_denied');
   assert.equal(event.invocation,invocation.id);
   assert.equal(event.provider,provider);
   assert.equal(event.path,other);
  }
 });
}
