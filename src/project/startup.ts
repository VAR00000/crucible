import {caseQuestion,missingCaseTicket} from '../checks/case-dispatch.ts';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GitDelivery} from './git.ts';
import type {Project,CheckCommand} from './project.ts';
import {loadProject,missingChecks,projectFileCandidates,validCrossBaseInputs} from './project.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {DatabaseSync} from 'node:sqlite';
import {liveCoreTerminal} from '../agents/chat.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {bundledNpmCli} from '../platform/npm-cli.ts';

const installation=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url));

const pathKey=(path:string)=>process.platform==='win32'?realpathSync.native(path).toLowerCase():realpathSync.native(path);
const projectId=(key:string)=>'repo-'+createHash('sha256').update(key).digest('hex').slice(0,16);
// Older automatic Node projects recorded this reason instead of an inferred-check fingerprint.
const legacyNodeCheckReason='Node project commands are detected from package.json; advanced language metrics are unavailable without a configured collector';
const checkFingerprint=(checks:CheckCommand[])=>createHash('sha256').update(JSON.stringify(checks)).digest('hex');

// Files that `node --test` runs by default, outside node_modules.
const nodeTestFile=/^(?!(?:.*\/)?node_modules\/)(?:.*\/)?(?:test\/.*\.[cm]?js|[^/]*[.\-_]test\.[cm]?js|test-[^/]*\.[cm]?js|test\.[cm]?js)$/;
const usesNodeTest=/\bfrom\s*['"]node:test['"]|\brequire\(\s*['"]node:test['"]\s*\)|\bimport\(\s*['"]node:test['"]\s*\)/;

/** Node's built-in runner, when the repository's default test files use it. */
function nodeTestRunner(repo:string,files:string[],portable:boolean):CheckCommand|undefined{
  const usesRunner=files.filter(file=>nodeTestFile.test(file)).slice(0,50).some(file=>{
    try{return usesNodeTest.test(readFileSync(join(repo,file),'utf8'));}catch{return false;}
  });
  return usesRunner?command('node --test',portable?'node':process.execPath,['--test']):undefined;
}

function nodeCheckPolicy(repo:string,files:string[],portable=false):Pick<Project,'checks'|'inferredChecks'>{
  const manifest=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  if(manifest.packageManager&&!/^npm@/.test(manifest.packageManager)||!manifest.packageManager&&['pnpm-lock.yaml','yarn.lock','bun.lock','bun.lockb'].some(file=>existsSync(join(repo,file))))
    throw Error('Configure explicit project commands for the pinned package manager');
  if(typeof manifest.scripts?.test!=='string'||!manifest.scripts.test.trim()){
    const runner=nodeTestRunner(repo,files,portable);
    if(runner)return {checks:[runner]};
    throw Error('Node startup requires a test script or explicit project checks');
  }
  const checks=nodeChecks(manifest,portable);
  return {checks,inferredChecks:{source:'npm-scripts',fingerprint:checkFingerprint(checks)}};
}

function hasInferredNodeChecks(project:Project):boolean{
  if(project.checkSource==='configured')return false;
  if(project.inferredChecks)return project.inferredChecks.source==='npm-scripts'&&project.inferredChecks.fingerprint===checkFingerprint(project.checks);
  const legacy=project as Project&{quality?:unknown;qualityPolicy?:{reason?:string}};
  if(legacy.quality||legacy.qualityPolicy?.reason!==legacyNodeCheckReason)return false;
  // Migrate only the exact shape emitted by older automatic Node setup. Local
  // project files, custom commands, budgets and integration requirements win.
  const allowed=new Set(['name','kind','executable','args','runOnContribution']);
  const names=project.checks.map(check=>check.args[2]);
  return names.length>0&&['test','test:delivery'].includes(names.at(-1)??'')
    &&JSON.stringify(names)===JSON.stringify(['check','typecheck','build',names.at(-1)].filter(name=>names.includes(name)))
    &&project.checks.every(check=>Object.keys(check).every(key=>allowed.has(key))&&check.kind==='test'
      &&/^node(?:\.exe)?$/i.test(basename(check.executable))&&check.args.length===3&&basename(check.args[0]!)==='npm-cli.js'
      &&check.args[1]==='run'&&check.name==='npm run '+check.args[2]
      &&(check.runOnContribution===undefined||check.runOnContribution===false));
}

/** Refresh only the inferred broad test command using the base's delivery script. */
export async function affectedChecksForCandidate(project:Project, cwd:string, base:string, candidate:string, git:GitDelivery):Promise<Project>{
  const inferred=project.targetSource==='checkout'&&hasInferredNodeChecks(project);
  const broad=project.checks.at(-1);
  if(!inferred)return project;
  if(broad?.name!=='npm run test'||broad.args.at(-1)!=='test')return project;
  const deliveryScript=async(revision:string):Promise<unknown>=>
    JSON.parse(await git.command(cwd,'show',revision+':package.json')).scripts?.['test:delivery'];
  let affected:unknown,candidateScript:unknown;
  try{[affected,candidateScript]=await Promise.all([deliveryScript(base),deliveryScript(candidate)]);}
  catch{return project;}
  if(typeof affected!=='string'||!affected.trim()||candidateScript!==affected)return project;
  const {crossBaseInputs:_broadInputs,verificationClass:_broadClass,...replacement}=broad;
  const checks=[...project.checks.slice(0,-1),{...replacement,name:'npm run test:delivery',args:[...broad.args.slice(0,-1),'test:delivery']}];
  return {...project,checks,inferredChecks:{source:'npm-scripts',fingerprint:checkFingerprint(checks)}};
}

export function refreshInferredNodeChecks(project:Project,store:FactoryStore):Project{
  if(project.targetSource!=='checkout'||!existsSync(join(project.repo,'package.json'))||!hasInferredNodeChecks(project))return project;
  if(projectFileCandidates(project.repo).some(file=>existsSync(file)))return project;
  // Temporal assignments retain their captured project. Legacy Runner jobs
  // read it live, so their existing or paused contracts must settle first.
  if(store.list(project.id).some(job=>!['Delivered','Completed','Contributed','Cancelled'].includes(job.phase)))return project;
  return {...project,...nodeCheckPolicy(project.repo,[])};
}

const projectFiles=projectFileCandidates;

function nodeChecks(manifest: { scripts: Record<string,string>; herdrFactoryCrossBaseInputs?: Record<string,unknown>; herdrFactoryShortChecks?: unknown },portable:boolean): Project['checks'] {
  const hasScript=(name:string)=>typeof manifest.scripts[name]==='string'&&manifest.scripts[name].trim();
  const names=['check','typecheck','build',hasScript('test:delivery')?'test:delivery':'test'].filter(hasScript);
  const shortChecks=manifest.herdrFactoryShortChecks;
  if(shortChecks!==undefined&&(!Array.isArray(shortChecks)||shortChecks.some(name=>!names.includes(name))))
    throw Error('herdrFactoryShortChecks must list detected npm check scripts');
  const npm=portable?undefined:[process.env.npm_execpath,bundledNpmCli()].find(path=>path&&path.endsWith('npm-cli.js')&&existsSync(path));
  if(!npm&&!portable)throw Error('Cannot locate npm CLI; configure explicit project commands');
  return names.map(name=>{
    const crossBaseInputs=manifest.herdrFactoryCrossBaseInputs?.[name];
    if(crossBaseInputs!==undefined&&!validCrossBaseInputs(crossBaseInputs))
      throw Error('Invalid herdrFactoryCrossBaseInputs declaration for npm run '+name);
    return {name:'npm run '+name,kind:'test',executable:npm?process.execPath:'npm',
      args:npm?[npm,'run',name]:['run',name],
      runOnContribution:false,...(crossBaseInputs?{crossBaseInputs}:{}),
      ...(shortChecks?.includes(name)?{verificationClass:'short' as const}:{})};
  });
}

async function withUpstream(project:Project,git:GitDelivery):Promise<Project>{
  const config=(key:string)=>git.command(project.repo,'config','--get',key).catch(error=>{if(error.code===1)return '';throw error;});
  const [remote,ref]=await Promise.all([config(`branch.${project.target}.remote`),config(`branch.${project.target}.merge`)]);
  const {upstream:_previous,...current}=project;
  return remote&&ref.startsWith('refs/heads/')?{...current,upstream:{remote,branch:ref.slice(11)}}:current;
}

async function savedRepositoryKey(repo:string,git:GitDelivery):Promise<string|undefined>{
  if(!existsSync(repo))return undefined;
  try{return pathKey(await git.command(repo,'rev-parse','--path-format=absolute','--git-common-dir'));}
  catch{return undefined;}
}

function checkoutProject(project:Project,legacyId:string):boolean{
  return project.targetSource==='checkout'||(project.id===legacyId&&project.target==='delivery');
}

async function resolveRepositoryProject(repo:string,key:string,git:GitDelivery,store:FactoryStore){
  for(const filename of projectFiles(repo)){
    if(!existsSync(filename))continue;
    const project=loadProject(filename,undefined,dirname(store.filename));
    const common=await git.command(project.repo,'rev-parse','--path-format=absolute','--git-common-dir');
    if(pathKey(common)===key)return {kind:'file' as const,project};
  }
  const matching:Project[]=[];
  for(const project of store.projects()){
    if(await savedRepositoryKey(project.repo,git)===key)matching.push(project);
  }
  const legacyId=projectId(key),selection=store.selection();
  const preferred=(projects:Project[])=>projects.find(project=>project.id===(selection.requested??selection.active))??projects.at(-1);
  const configured=preferred(matching.filter(project=>!checkoutProject(project,legacyId)));
  if(configured)return {kind:'configured' as const,project:configured};

  const target=await git.command(repo,'symbolic-ref','--quiet','--short','HEAD').catch(()=>undefined);
  const project=preferred(matching.filter(item=>item.target===target));
  return {kind:'checkout' as const,target,project,template:preferred(matching)};
}

export async function repositoryOrchestrator(cwd:string,store:FactoryStore):Promise<Intake|undefined>{
  const git=new GitDelivery(),key=await savedRepositoryKey(cwd,git);
  if(!key)return;
  const repo=resolve(await git.command(cwd,'rev-parse','--show-toplevel'));
  const {kind,project}=await resolveRepositoryProject(repo,key,git,store);
  if(!project)return;
  if(kind==='file'){
    const saved=store.projects().find(item=>item.id===project.id&&item.target===project.target);
    if(!saved||await savedRepositoryKey(saved.repo,git)!==key)return;
  }
  let live:Intake|undefined;
  for(const intake of store.nativeFrontends(project.id)){
    const owner=intake.native?.owner;
    if(!owner?.terminal||owner.retiring||(await liveCoreTerminal(owner.terminal))?.address!==owner.terminal)continue;
    if(live)throw Error('More than one live Orchestrator matches this project');
    live=intake;
  }
  return live;
}

function readState<T>(filename:string,query:string,table?:string):T[]{
  const database=new DatabaseSync(filename,{readOnly:true});
  try{
    if(table&&!database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))return [];
    return database.prepare(query).all().map(row=>JSON.parse(String(row.document)) as T);
  }
  finally{database.close();}
}

export async function repositoryState(cwd:string,fallback:string):Promise<string>{
  const git=new GitDelivery();let repo:string,common:string;
  try{repo=resolve(await git.command(cwd,'rev-parse','--show-toplevel'));common=await git.command(repo,'rev-parse','--path-format=absolute','--git-common-dir');}
  catch{return fallback;}
  const ownership=join(common,'herdr-factory-owner.sqlite'),pointer=join(common,'herdr-factory-state.json');
  const owner=existsSync(ownership)?readState<{state:string}>(ownership,'SELECT document FROM ownership WHERE id=1','ownership')[0]:undefined;
  const remembered=existsSync(pointer)?JSON.parse(readFileSync(pointer,'utf8')).state:undefined;
  const candidates=[...(owner?.state?[dirname(owner.state)]:[]),...(typeof remembered==='string'?[remembered]:[]),join(repo,'.factory','state'),join(repo,'.factory'),join(installation,'.factory','state'),fallback];
  // A state recorded at %LOCALAPPDATA%\herdr-factory is found through the junction a migration leaves; use where it lives now.
  const location=(state:string)=>lstatSync(state).isSymbolicLink()?realpathSync.native(state):resolve(state);
  for(const state of [...new Set(candidates)]){
    const filename=join(state,'factory.sqlite');if(!existsSync(filename))continue;
    const projects=readState<Project>(filename,'SELECT document FROM projects');
    for(const project of projects){
      if(await savedRepositoryKey(project.repo,git)===pathKey(common))return location(state);
    }
  }
  // After a rename the registered folder is gone, but this repository's own record still names the state that has its project (#1045).
  const file=projectFiles(repo).find(path=>existsSync(path));
  let id:unknown;
  try{id=file&&JSON.parse(readFileSync(file,'utf8'))?.id;}catch{/* A damaged project file is reported where it is read. */}
  for(const state of [owner?.state&&dirname(owner.state),remembered])if(id&&typeof state==='string'){
    const filename=join(state,'factory.sqlite');
    if(existsSync(filename)&&readState<Project>(filename,'SELECT document FROM projects').some(project=>project.id===id&&!existsSync(project.repo)))return location(state);
  }
  return fallback;
}

export async function rememberState(repo:string,state:string):Promise<void>{
  const common=await new GitDelivery().command(repo,'rev-parse','--path-format=absolute','--git-common-dir');
  writeFileSync(join(common,'herdr-factory-state.json'),JSON.stringify({state:resolve(state)}));
}

export async function prepareProject(cwd:string,store:FactoryStore):Promise<Project>{
  assertNotFactoryRepository(cwd,undefined,false,dirname(store.filename));
  const git=new GitDelivery(),repo=resolve(await git.command(cwd,'rev-parse','--show-toplevel'));
  const common=await git.command(repo,'rev-parse','--path-format=absolute','--git-common-dir');
  const key=pathKey(common),selection=await resolveRepositoryProject(repo,key,git,store);
  if(selection.kind==='file'){
    await prepareTarget(selection.project,git);return withUpstream(selection.project,git);
  }
  if(selection.kind==='configured'){
    await git.target(selection.project);return withUpstream(selection.project,git);
  }
  const {target,project:saved,template}=selection;
  if(!target)throw Error('Detached HEAD: select a branch or supply an explicit factory target.');
  await git.target({repo,target});
  if(saved)return withUpstream(refreshInferredNodeChecks({...saved,repo,targetSource:'checkout'},store),git);
  const id=projectId(key+'\0'+target);
  // New branch identity preserves older jobs and their fixed integration target.
  if(template)return withUpstream(refreshInferredNodeChecks({...template,id,repo,target,targetSource:'checkout'},store),git);
  const files=(await git.command(repo,'ls-tree','-r','--name-only','-z','HEAD')).split('\0').filter(Boolean);
  return withUpstream({id,repo,target,targetSource:'checkout',...inferChecks(repo,files)},git);
}

const inferenceFailure='Cannot infer test commands for this repository; declare them under `checks` in crucible.json.';
const command=(name:string,executable:string,args:string[]):CheckCommand=>({name,kind:'test',executable,args,runOnContribution:false});

/** Guesses check commands for common ecosystems. A convenience only: any repository can declare its own `checks`. */
export function inferChecks(repo:string,files:string[],{portable=false}={}):Pick<Project,'checks'|'inferredChecks'>{
  const root=new Set(files.filter(file=>!file.includes('/')));
  const auxiliary=/^(?:scripts|tools|vendor|test\/fixtures|tests\/fixtures)\//i;
  if(files.includes('package.json')){
    if(files.some(file=>!auxiliary.test(file)&&(file.endsWith('.csproj')||/(^|\/)(?:pyproject\.toml|setup\.py)$/.test(file))))
      throw Error('Mixed primary project manifests need explicit commands; declare them under `checks` in crucible.json.');
    return nodeCheckPolicy(repo,files,portable);
  }
  if(root.has('Cargo.toml'))return {checks:[command('cargo test','cargo',['test'])]};
  if(root.has('go.mod'))return {checks:[command('go test','go',['test','./...'])]};
  const projects=files.filter(file=>file.endsWith('.csproj')).map(file=>({file,xml:readFileSync(join(repo,file),'utf8')}));
  const isTest=(xml:string)=>/<IsTestProject>\s*true\s*<\/IsTestProject>/i.test(xml)||/<PackageReference\b[^>]*\bInclude\s*=\s*["'](?:Microsoft\.NET\.Test\.Sdk|xunit|NUnit|MSTest)/i.test(xml);
  const testProjects=projects.filter(item=>isTest(item.xml));
  if(testProjects.length)return {checks:testProjects.map(({file})=>command('tests: '+file,'dotnet',['test',file,'--nologo']))};
  const tests=files.filter(file=>file.endsWith('.py')&&/(^|\/)(tests?\/|test[^/]*\.py$|[^/]+_test\.py$)/i.test(file));
  if(tests.length){
    const roots=[...new Set(tests.map(file=>file.includes('/')?file.split('/').slice(0,file.split('/').findIndex(part=>/^tests?$/i.test(part))+1).join('/')||file:file))];
    const python=[join(repo,'.venv','Scripts','python.exe'),join(repo,'venv','Scripts','python.exe')].find(existsSync)??'python';
    const pytest=files.some(file=>/(^|\/)(pytest\.ini|conftest\.py)$/.test(file))
      ||files.filter(file=>/(^|\/)(pyproject\.toml|setup\.cfg|tox\.ini|requirements[^/]*\.txt)$/.test(file))
        .some(file=>/^\s*\[(?:tool\.pytest(?:\.|\])|pytest\])|["']pytest(?:[<>=~!;\["']|\s)|^\s*pytest(?:[<>=~!;\[]|\s*$)/m.test(readFileSync(join(repo,file),'utf8')))
      ||tests.some(file=>/\b(?:import pytest|from pytest)\b/.test(readFileSync(join(repo,file),'utf8')));
    const testArgs=pytest?['-m','pytest']:['-m','unittest','discover',...(roots.length===1&&roots[0]&&!roots[0].endsWith('.py')?['-s',roots[0]]:[]),'-v'];
    return {checks:[command('tests',python,testArgs)]};
  }
  for(const makefile of ['Makefile','makefile','GNUmakefile'].filter(name=>root.has(name))){
    if(/^test\s*:/m.test(readFileSync(join(repo,makefile),'utf8')))return {checks:[command('make test','make',['test'])]};
  }
  const runner=nodeTestRunner(repo,files,portable);
  if(runner)return {checks:[runner]};
  throw Error(inferenceFailure);
}

export async function delegateNativeIntake(store:FactoryStore,intake:Intake){
  if(intake.native?.codexGoalPaused)throw Error('The captured native goal is paused; preserve it until the human resumes');
  const original=store.project(intake.project);
  // Only a new automatic assignment follows the checkout. Delegated jobs and
  // explicit integration targets retain their original authority.
  const project=original.targetSource==='checkout'?await prepareProject(original.repo,store):original;
  if(!project.checks.length&&!project.bootstrap)throw Error(missingChecks);
  const missing=missingCaseTicket(project,intake);
  if(missing){
    const hold=intake.caseHold??caseQuestion(missing,intake);
    if(!intake.caseHold)store.updateIntake(intake.id,intake.revision,{ready:false,start:false,caseHold:hold,
      messages:[...intake.messages,{role:'assistant',content:hold.question,ownerPending:true}]});
    throw Error(hold.question);
  }
  store.registerProject(project);
  const job=store.delegateIntake(intake.id,intake.revision,project.id);
  store.requestSelection(project);
  return job;
}

async function prepareTarget(project:Project,git:GitDelivery):Promise<void>{
  const ref='refs/heads/'+project.target;
  if(!(await git.command(project.repo,'for-each-ref','--format=%(refname)',ref)).split('\n').includes(ref))await git.command(project.repo,'branch',project.target,'HEAD');
}
