import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readChangelog,releaseNotes} from '../src/install/changelog.ts';
import {goalOrchestrator} from '../src/work/goal-orchestrator.ts';
import {FactoryStore} from '../src/store.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const packageVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;

test('the 1.4.0 release notes include phone notifications, check recovery and the downgrade limitation',()=>{
  const [notes]=releaseNotes(readChangelog()??[],'1.4.0').sections;
  assert.ok(notes);
  assert.ok(notes.changes.some(item=>item.includes('Web Push')));
  assert.ok(notes.changes.some(item=>item.includes('Re-check')));
  assert.ok(notes.actions.some(item=>item.text.includes('crucible notify test')));
  assert.ok(notes.actions.some(item=>/Downgrading to an earlier release.*recovery action.*re-run.*delegation failed before admission/i.test(item.text)));
});

test('version reads the active release without a project, SQLite or Temporal',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-version-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env={...process.env,LOCALAPPDATA:root,CRUCIBLE_STATE:join(root,'state'),
    HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',HERDR_FACTORY_DASHBOARD:'off'};
  mkdirSync(env.CRUCIBLE_STATE);
  const release={id:'2026.12.01.2',version:'4.2.3-canary.20261201',channel:'canary',commit:'a'.repeat(40),activatedAt:'2026-12-01T19:40:00.000Z',
    previous:'2026.12.01',changes:['Fix ticket delivery']};
  writeFileSync(join(env.CRUCIBLE_STATE,'releases.json'),JSON.stringify([release]));
  const run=(...command:string[])=>spawnSync(process.execPath,[cli,...command],{cwd:root,env,encoding:'utf8',timeout:10_000});
  for(const command of ['version','--version']){
    const result=run(command);
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout.trim(),'Crucible 4.2.3-canary.20261201 (commit aaaaaaa, activated 2026-12-01 19:40 UTC) · canary channel');
    assert.equal(existsSync(join(env.CRUCIBLE_STATE,'factory.sqlite')),false);
  }
  const details = run('version','--json');
  assert.equal(details.status,0,details.stderr);
  assert.deepEqual(JSON.parse(details.stdout),{version:release.version,channel:release.channel,commit:release.commit,activatedAt:release.activatedAt});
  const status=run('status');
  assert.equal(status.status,0,status.stderr);
  assert.deepEqual(JSON.parse(status.stdout),{release,goals:[]});
});

test('version falls back to the installed package with legacy or missing history',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-version-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state');
  const env={...process.env,LOCALAPPDATA:root,CRUCIBLE_DEFAULT_STATE:state};
  const run=()=>spawnSync(process.execPath,[cli,'--version','--state',state],{cwd:root,env,encoding:'utf8',timeout:10_000});
  const fresh=run();
  assert.equal(fresh.status,0,fresh.stderr);
  const description=/^(.+?)(?: \(commit [a-f0-9]{7}\))? · stable channel$/.exec(fresh.stdout.trim());
  assert.equal(description?.[1],'Crucible '+packageVersion);
  assert.doesNotMatch(fresh.stdout,/activated/);
  assert.equal(existsSync(state),false);

  mkdirSync(state);
  const file=join(state,'releases.json');
  const legacy=JSON.stringify([{id:'2026.12.01',commit:'b'.repeat(40),activatedAt:'2026-12-01T19:40:00.000Z',
    previous:null,changes:[]}]);
  writeFileSync(file,legacy);
  const result=run();
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),`Crucible ${packageVersion} (commit bbbbbbb, activated 2026-12-01 19:40 UTC) · stable channel`);
  assert.equal(readFileSync(file,'utf8'),legacy);
});

test('whatsnew lists every intervening version in text and JSON without starting services',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-whats-new-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state'), env={...process.env,LOCALAPPDATA:root,CRUCIBLE_DEFAULT_STATE:state};
  mkdirSync(state);
  const release={id:'2026.12.02',version:'1.3.0',commit:'c'.repeat(40),channel:'stable',updatedFrom:'1.1.1',
    activatedAt:'2026-12-02T12:00:00Z',previous:null,changes:[]};
  writeFileSync(join(state,'releases.json'),JSON.stringify([release]));
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,'whatsnew',...args],{cwd:root,env,encoding:'utf8',timeout:10_000});
  const json=run('--json');
  assert.equal(json.status,0,json.stderr);
  const notes=JSON.parse(json.stdout);
  assert.deepEqual(notes.sections.map((item:{version:string})=>item.version),['1.2.0','1.2.1','1.3.0']);
  const text=run('--since','v1.2.1');
  assert.equal(text.status,0,text.stderr);
  assert.match(text.stdout,/1\.3\.0[\s\S]*What changed[\s\S]*What to do after updating/);
  assert.doesNotMatch(text.stdout,/1\.2\.0/);

  const canary='1.3.0-canary.20261202.10', prior='1.3.0-canary.20261202.2';
  writeFileSync(join(state,'releases.json'),JSON.stringify([{...release,version:canary,channel:'canary',updatedFrom:prior}]));
  const sequenced=run('--since','v'+prior,'--json');
  assert.equal(sequenced.status,0,sequenced.stderr);
  const {version,since,sections}=JSON.parse(sequenced.stdout);
  assert.equal(version,canary);
  assert.equal(since,prior);
  assert.deepEqual(sections.map((item:{version:string})=>item.version),['1.3.0']);
  assert.equal(existsSync(join(state,'factory.sqlite')),false);
});

test('a custom project state reads the release of its selected installation',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-release-installations-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const ambient=join(root,'crucible'),selected=join(root,'separate'),state=join(root,'project');
  const release={id:'2026.12.01.2',commit:'b'.repeat(40),activatedAt:'2026-12-01T19:40:00.000Z',
    previous:'2026.12.01',changes:[]};
  for(const directory of [ambient,selected,state])mkdirSync(directory);
  writeFileSync(join(ambient,'releases.json'),JSON.stringify([{...release,id:'2026.12.01',commit:'a'.repeat(40)}]));
  writeFileSync(join(selected,'releases.json'),JSON.stringify([release]));
  const result=spawnSync(process.execPath,[cli,'status','--state',state],{
    cwd:root,env:{...process.env,LOCALAPPDATA:root,CRUCIBLE_DEFAULT_STATE:selected},encoding:'utf8',timeout:15_000});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{release,goals:[]});
});

test('CLI can discard drafts and judges dismissal by the state of assigned work',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-retire-intakes-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env={...process.env,LOCALAPPDATA:root,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',HERDR_FACTORY_DASHBOARD:'off'};
  const file=join(root,'factory.sqlite');
  const store=new FactoryStore(file);
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const pending=store.createIntake('p','Request still being processed.');
  const answered=(content:string,ownerPending?:boolean)=>{
    const draft=store.createIntake('p','Discuss CSV.');
    return store.updateIntake(draft.id,draft.revision,{pending:false,messages:[...draft.messages,{role:'assistant',content,ownerPending}]});
  };
  const plan=answered('Which format should I use?');
  const closing=answered('Nothing is pending in this conversation.');
  const readyDraft=answered('The plan is ready when you are.');
  const ready=store.updateIntake(readyDraft.id,readyDraft.revision,{ready:true});
  const admission=answered('The ticket is starting.');
  store.updateIntake(admission.id,admission.revision,{temporalAdmission:{revision:1,namespace:'p',taskQueue:'q',fingerprint:'f',workflowId:'g',startIssued:true}});
  const running=answered('Work is running.');
  const finished=answered('Work has finished.',false);
  const finishedQuestion=answered('Please select CSV or JSON');
  const finishedPlan=answered('The latest plan is ready.',true);
  store.close();
  const database=new DatabaseSync(file);
  try{
    for(const [intake,phase] of [[running,'Working'],[finished,'Cancelled'],[finishedQuestion,'Delivered'],[finishedPlan,'Delivered']] as const){
      database.prepare('INSERT INTO jobs VALUES (?, ?)').run(intake.id,JSON.stringify({id:intake.id,project:'p',phase,dependencies:[]}));
      database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify({...intake,job:intake.id,...(intake===finishedPlan?{ready:true}:{})}),intake.id);
    }
  }finally{database.close();}
  const run=(command:string,id:string)=>spawnSync(process.execPath,[cli,command,id,'--state',root],{cwd:root,env,encoding:'utf8',timeout:10_000});
  for(const [command,id] of [['discard',pending.id],['discard',admission.id],['dismiss',plan.id],['dismiss',running.id]]){
    const result=run(command!,id!);
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/Only .* can be (?:discarded|dismissed)/);
  }
  for(const id of [plan.id,closing.id,ready.id]){
    const result=run('discard',id);
    assert.equal(result.status,0,result.stderr);
  }
  for(const intake of [finished,finishedQuestion,finishedPlan]){
    const result=run('dismiss',intake.id);
    assert.equal(result.status,0,result.stderr);
  }
  const retained=new FactoryStore(file,{readOnly:true});
  try{
    assert.ok(retained.intake(plan.id).dashboardDismissedAt);
    assert.ok(retained.intake(closing.id).dashboardDismissedAt);
    assert.equal(retained.intake(ready.id).ready,false);
    assert.ok(retained.intake(finished.id).dashboardDismissedAt);
    assert.ok(retained.intake(finishedQuestion.id).dashboardDismissedAt);
    assert.ok(retained.intake(finishedPlan.id).dashboardDismissedAt);
    assert.equal(retained.intake(pending.id).dashboardDismissedAt,undefined);
    assert.equal(retained.intake(running.id).dashboardDismissedAt,undefined);
  }finally{retained.close();}
});

test('status never ensures the dashboard or creates a database',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-status-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const marker=join(root,'launched'),hook=join(root,'hook.mjs');
  writeFileSync(hook,`import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier.endsWith('/dashboard-launch.ts')&&context.parentURL.endsWith('/cli.ts'))
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(\`import {writeFileSync} from 'node:fs'; export const announceDashboard=()=>writeFileSync(\${JSON.stringify(process.env.STATUS_LAUNCH_MARKER)},'launched');\`)};
  return next(specifier,context);
}});`);
  const state=join(root,'state'),run=()=>spawnSync(process.execPath,['--import',pathToFileURL(hook).href,cli,'status','--state',state],
    {cwd:root,env:{...process.env,LOCALAPPDATA:root,STATUS_LAUNCH_MARKER:marker},encoding:'utf8',timeout:10_000});
  const result=run();
  assert.equal(result.status,0,result.stderr);
  assert.equal(existsSync(marker),false);
  assert.equal(existsSync(state),false);
  mkdirSync(state);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const existing=run();
  assert.equal(existing.status,0,existing.stderr);
  assert.equal(existsSync(marker),false);
});

test('read-only commands leave the worker, dashboard and Temporal lifecycle alone',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-read-only-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state'),marker=join(root,'service-started'),hook=join(root,'hook.mjs');
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  writeFileSync(join(root,'crucible.json'),JSON.stringify({id:'fixture',repo:'.',target:'main',bootstrap:true,checks:[]}));
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'fixture',repo:root,target:'main',checks:[]});
  const intake=store.createIntake('fixture','Check status');
  store.close();
  writeFileSync(hook,`import {registerHooks} from 'node:module';
const fs = "import {writeFileSync} from 'node:fs';";
const guard = fs + 'export function service(){writeFileSync(' + JSON.stringify(process.env.SERVICE_MARKER) + ', "unexpected service change");}';
registerHooks({resolve(specifier,context,next){
  const mock = source => ({shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)});
  const real = () => 'export * from '+JSON.stringify(next(specifier,context).url)+';';
  if(specifier.endsWith('/dashboard-launch.ts')&&context.parentURL.endsWith('/cli.ts'))
    return mock(real()+guard+'export {service as announceDashboard,service as ensureDashboard};');
  if(specifier.endsWith('/worker-supervision.ts')&&context.parentURL.endsWith('/cli.ts'))
    return mock(real()+guard+'export {service as recoverMissingWorker};');
  if(specifier.endsWith('/temporal-assignment-status.ts')&&context.parentURL.endsWith('/cli.ts'))
    return mock(real()+ 'export async function inspectTemporalIntake(){return {status:"RUNNING"};}');
  if(specifier.endsWith('/installer-system.ts')&&context.parentURL.endsWith('/installer.ts'))
    return mock(real()+guard+'import {execFileSync} from "node:child_process";'+
      'export function createInstallerSystem(){return {env:process.env,platform:"win32",nodeVersion:process.versions.node,'+
      'windowsBuild:26100,print:console.log,run:(cmd,args)=>({ok:true,text:args.includes("--show-toplevel")?execFileSync(cmd,args,{encoding:"utf8"}).trim():""}),'+
      'linked:()=>({valid:false}),health:async()=>undefined,'+
      'temporal:async()=>({reachable:true,namespace:true}),portBusy:async()=>false,worker:()=>({running:false,canStart:true}),'+
      'catalog:async()=>({present:true,signedIn:true,models:[]}),fixWorker:service,startDashboard:service,stopDashboard:service};}');
  return next(specifier,context);
}});`);
  const env={...process.env,LOCALAPPDATA:root,CRUCIBLE_INSTALL_STATE:state,CRUCIBLE_INSTALL_PREFIX:join(root,'bin'),
    CRUCIBLE_INSTALL_CONFIG:join(root,'config.json'),SERVICE_MARKER:marker,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
  const run=(args:string[])=>spawnSync(process.execPath,['--import',pathToFileURL(hook).href,cli,...args],
    {cwd:root,env,encoding:'utf8',timeout:15_000});
  const watcher=['--name','fixture','--state',state];
  const watch=(...args:string[])=>['watch',...args,...watcher];
  const register=run(watch('register','--events','needs-owner'));
  assert.equal(register.status,0,register.stderr);
  const queue=new WatchQueue(state);
  try{
    queue.observe({time:new Date().toISOString(),complete:true,active:[intake.id],uncertain:[],
      candidates:[{key:'pending',hold:'hold-1',event:{
        kind:'needs-owner',project:'fixture',goal:intake.id,ticket:null,reason:'A reply is due.'}}]});
  }finally{queue.close();}
  const checks=[
    {args:['status','--state',state],code:0},
    {args:['status','--intake',intake.id,'--state',state],code:0},
    {args:['version','--state',state],code:0},
    {args:['--version','--state',state],code:0},
    {args:['config','--state',state],code:0},
    {args:['conversation',intake.id,'--state',state],code:0},
    {args:['doctor','--install',root],code:1,
      output:/^INFO \| Project steering documents \| .*ARCHITECTURE\.md.*CONTEXT\.md.*GLOSSARY\.md.*docs\/adr\/.*\.factory\/lessons\.md/m},
    {args:['watch','list','--state',state],code:0},
    {args:watch('wait','--timeout','0','--no-detector-check'),code:0},
    {args:watch('ack','hold-1'),code:0},
    {args:watch('unregister'),code:0},
  ];
  for(const {args,code,output} of checks){
    const result=run(args);
    assert.equal(result.status,code,args.join(' ')+'\n'+result.stderr);
    if(output)assert.match(result.stdout,output);
    assert.equal(existsSync(marker),false,args.join(' '));
  }
  for(const args of [['config','--state'],['watch','list','--state'],['update','--state']]){
    const result=run(args);
    assert.equal(result.status,1,args.join(' '));
    assert.match(result.stdout+result.stderr,/state.*(requires|argument)/i);
  }
  const help=run(['--help']);
  assert.equal(help.status,0,help.stderr);
  assert.match(help.stdout,/crucible amend --intake <intake-id> <revision> <request-id> <message\.txt>/);
  for(const command of ['setup','doctor','update','uninstall','discard','dismiss','version','watch register','watch list','watch unregister','watch wait','watch ack']){
    assert.ok(help.stdout.includes('crucible '+command),command);
  }
});

test('status --intake falls back to the recorded goal when Temporal and the worker are unavailable',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-status-offline-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  const file=join(root,'factory.sqlite'),store=new FactoryStore(file);
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(root,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(root,'fixture'),[]);
  const intake=store.createIntake('p','Export reports.');
  const recorded=store.goalStatus(intake.id);
  store.close();
  const database=new DatabaseSync(file);
  try{
    const temporalAdmission={revision:1,namespace:'p',taskQueue:'q',fingerprint:'f',workflowId:'g',
      runId:'retained',address:'127.0.0.1:1',routeAttempt:'fixture'};
    database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify({...intake,temporalAdmission}),intake.id);
  }finally{database.close();}
  const fileOutput=join(root,'status.log'),log=openSync(fileOutput,'w');
  const env={...process.env,LOCALAPPDATA:root,HERDR_FACTORY_DASHBOARD:'off'};
  delete (env as NodeJS.ProcessEnv).HERDR_TEMPORAL_ADDRESS;
  let exit;
  try{
    exit=spawnSync(process.execPath,['--no-warnings',cli,'status','--intake',intake.id,'--state',root],{
      cwd:root,env,stdio:['ignore',log,log],timeout:25_000}).status;
  }finally{closeSync(log);}
  const output=readFileSync(fileOutput,'utf8').trim();
  assert.equal(exit,0,output);
  const [diagnostic,...body]=output.split(/\r?\n/);
  assert.match(diagnostic!,/^Temporal is not reachable at 127\.0\.0\.1:1\b/);
  assert.match(body.pop()!,new RegExp(`^Then start the worker with crucible run --intake ${intake.id} --state `));
  // Status says how the Orchestrator can be asked about the goal (public #63).
  assert.deepEqual(JSON.parse(body.join('\n')),{
    // Temporal is away here, but no dashboard has looked, so status does not claim that all is well.
    troubles:[],troublesNote:'The dashboard has not looked yet, so whether something is wrong is not known. Start it with crucible dashboard.',
    title:'Export reports',engine:'temporal',workflowId:'g',runId:'retained',status:'UNAVAILABLE',goal:recorded,release:null,orchestrator:goalOrchestrator,
  });
});
