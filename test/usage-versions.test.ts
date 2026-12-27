import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,closeSync,mkdirSync,mkdtempSync,openSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {CommandClock} from '../src/agents/command-time.ts';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {ProviderUsage} from '../src/agents/provider-usage.ts';
import {NativeWorkerJournal} from '../src/agents/native-worker.ts';
import {CostLedger,costLedgerFile} from '../src/checks/cost-budget.ts';
import {costBindingFile,costInvocationId,workerUsage} from '../src/runtime/invocation-cost.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {readPackageVersion} from '../src/platform/release.ts';
import type {GoalView} from '../src/dashboard/dashboard-model.ts';
import {prepareUsage,ticketUsage,usageAnalysis,usageQuery,usageReport,type UsageRow} from '../src/dashboard/dashboard-usage.ts';
import {usageVersions,versionSignal,type VersionedDelivery} from '../src/dashboard/dashboard-usage-versions.ts';

test('commands that run at once count once, and one that goes to the background goes on counting',()=>{
  const clock=new CommandClock();
  clock.start('a',1000);clock.start('b',2000);clock.end('a',3000);clock.end('b',5000);
  assert.equal(clock.ms(9000),4000);
  clock.start('c',10_000);clock.background(['task'],10_500);clock.end('c',10_500);
  assert.equal(clock.ms(12_000),6000,'still running');
  clock.background([],13_000);
  assert.equal(clock.ms(20_000),7000);
  clock.start('d',20_000);clock.stop(21_000);clock.end('d',30_000);
  assert.equal(clock.ms(30_000),8000,'nothing runs once its CLI has ended');
  clock.reset();
  assert.equal(clock.ms(),0);
});

test('Claude, Codex and Copilot time the commands of an agent, and nothing else it does',t=>{
  let now=1_000_000;
  t.mock.method(Date,'now',()=>now);
  const claude=new ProviderUsage('claude'),use=(id:string,name:string)=>claude.claude({type:'assistant',message:{content:[{type:'tool_use',id,name}]}},0);
  const done=(id:string)=>claude.claude({type:'user',message:{content:[{type:'tool_result',tool_use_id:id}]}},0);
  const tasks=(...list:object[])=>claude.claude({type:'system',subtype:'background_tasks_changed',tasks:list},0);
  use('read','Read');now+=1000;done('read');
  use('shell','Bash');now+=2000;done('shell');now+=500;
  // As Claude Code 2.1 tells it: the list comes before the result of the tool that started the task.
  use('long','Bash');tasks({task_id:'x',task_type:'local_bash'},{task_id:'y',task_type:'local_agent'});done('long');now+=4000;tasks({task_id:'y',task_type:'local_agent'});now+=3000;
  assert.equal(claude.commands.ms(),6000);

  const codex=new ProviderUsage('codex'),events=new CodexRoleEvents('thread',()=>{},false,undefined,codex);
  const item=(method:string,type:string,id:string,threadId='thread')=>events.accept({method,params:{threadId,turnId:'turn',item:{type,id}}});
  events.accept({method:'thread/started',params:{thread:{id:'child',parentThreadId:'thread'}}});
  item('item/started','commandExecution','1');now+=1000;item('item/started','commandExecution','1','child');item('item/completed','commandExecution','1');now+=1000;item('item/completed','commandExecution','1','child');
  item('item/started','reasoning','2');now+=5000;item('item/completed','reasoning','2');
  item('item/started','commandExecution','3','stranger');now+=5000;
  assert.equal(codex.commands.ms(),2000,'its own and those of its agents');

  const copilot=new ProviderUsage('copilot'),tool=(type:string,toolCallId:string,toolName:string,timestamp:string)=>copilot.copilotTool({type:'tool.execution_'+type,timestamp,data:{toolCallId,toolName}});
  tool('start','1','powershell','2026-12-01T00:00:00.000Z');tool('complete','1','powershell','2026-12-01T00:00:03.000Z');
  tool('start','2','read_bash','2026-12-01T00:00:04.000Z');tool('complete','2','read_bash','2026-12-01T00:00:06.000Z');
  tool('start','3','view','2026-12-01T00:00:06.000Z');tool('complete','3','view','2026-12-01T00:00:16.000Z');
  assert.equal(copilot.commands.ms(),5000,'by the times of its journal');
});

test('a run keeps the version that started it, and says mixed when another one goes on with it',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-version-')),ledger=new CostLedger(join(state,'report.sqlite')),previous=process.env.CRUCIBLE_DEFAULT_STATE;
  process.env.CRUCIBLE_DEFAULT_STATE=state;
  t.after(()=>{
    if(previous===undefined)delete process.env.CRUCIBLE_DEFAULT_STATE;else process.env.CRUCIBLE_DEFAULT_STATE=previous;
    ledger.close();rmSync(state,{recursive:true,force:true});
  });
  const release=(version:string)=>writeFileSync(join(state,'releases.json'),JSON.stringify([{id:version,version,commit:'c',activatedAt:'2026-12-01T00:00:00.000Z',previous:null,changes:[]}]));
  const scope={state,project:'p',goal:'g',repository:'/r',role:'developer' as const,ticket:'a'},sample=[{input:1,output:1,cached:0}];
  const read=()=>ledger.usagePage(state,undefined).rows.map(row=>[row.version,row.commandMs]);
  ledger.admit('source',scope,'codex',{});
  assert.deepEqual(read(),[[readPackageVersion(),undefined]],'a checkout without a release history has the version of its package');
  release('1.5.4-canary.20261226');
  ledger.admit('run',scope,'codex',{},'2026-12-02T08:00:00.000Z');
  ledger.observe('run',sample,{},'2026-12-02T08:01:00.000Z','m','high','codex',undefined,true,1500);
  ledger.readmit('run',{},'2026-12-02T08:02:00.000Z');
  assert.deepEqual(read()[1],['1.5.4-canary.20261226',1500]);
  release('1.5.5');
  ledger.readmit('run',{},'2026-12-02T08:03:00.000Z');
  assert.deepEqual(read()[1],['mixed',1500]);
  // A run that nobody admitted, because no budget applies, gets its row from the worker.
  ledger.observe('unlimited',sample,{},'2026-12-02T09:00:00.000Z','m','high','codex',{scope,provider:'codex',at:'2026-12-02T08:59:00.000Z'},true,700);
  assert.deepEqual(read()[2],['1.5.5',700]);
  // A wait for a usage limit ends the work as well, and so does an update from a Crucible that recorded no version.
  const observe=(id:string,at:string,finished:boolean,ms?:number)=>ledger.observe(id,sample,{},at,'m','high','codex',{scope,provider:'codex',at:'2026-12-02T10:00:00.000Z'},finished,ms);
  observe('waits','2026-12-02T10:01:00.000Z',false,300);ledger.pause('waits','2026-12-02T10:02:00.000Z');
  release('1.5.6');
  ledger.resume('waits','2026-12-02T11:00:00.000Z');
  assert.deepEqual(read()[3],['mixed',300]);
  ledger.record('older',scope,'codex',{},'2026-12-02T10:00:00.000Z',sample);
  ledger.readmit('older',{},'2026-12-02T11:00:00.000Z');
  assert.equal(read()[4]![0],'mixed');
  // Cut off in the middle of a command: how long that one ran is unknown, now and after the run goes on.
  observe('cut','2026-12-02T10:01:00.000Z',false,300);
  ledger.finishInvocation('cut',false,'2026-12-02T12:00:00.000Z');
  assert.deepEqual(read()[5],['1.5.6',undefined]);
  ledger.readmit('cut',{},'2026-12-02T12:01:00.000Z');observe('cut','2026-12-02T12:02:00.000Z',true,50);
  assert.deepEqual(read()[5],['1.5.6',undefined]);
  // Stopped while it waited, no command ran.
  ledger.pause('waits','2026-12-02T11:30:00.000Z');ledger.finishInvocation('waits',false,'2026-12-02T12:00:00.000Z');
  assert.deepEqual(read()[3],['mixed',300]);
});

test('a worker records the command time of all its turns, and one that goes on with the run adds its own',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-command-time-')),projectFile=join(state,'crucible.json'),names=['CRUCIBLE_CONFIG','CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY'] as const;
  const previous=names.map(name=>process.env[name]);
  names.forEach((name,index)=>process.env[name]=[join(state,'global.json'),state][index]);
  writeFileSync(projectFile,'{}');
  const ledger=new CostLedger(costLedgerFile(state)),start=Date.parse('2026-12-02T08:00:00.000Z');
  t.after(()=>{
    names.forEach((name,index)=>{if(previous[index]===undefined)delete process.env[name];else process.env[name]=previous[index];});
    ledger.close();rmSync(state,{recursive:true,force:true});
  });
  const spec:Invocation={id:'fixture',directory:state,cwd:state,executable:process.execPath,args:[],backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}},id=costInvocationId(spec);
  ledger.admit(id,{state,project:'p',goal:'g',repository:'/r',role:'developer',ticket:'a'},'claude',{},new Date(start).toISOString());
  writeFileSync(costBindingFile(spec),JSON.stringify({id,state,projectFile}));
  t.mock.timers.enable({apis:['Date'],now:start});
  const read=()=>ledger.usagePage(state,undefined).rows.map(row=>row.commandMs),shell=(cost:NonNullable<ReturnType<typeof workerUsage>>,tool:string)=>cost.usage.claude({type:'assistant',message:{content:[{type:'tool_use',id:tool,name:'Bash'}]}},0);
  const first=workerUsage(spec)!;
  shell(first,'1');t.mock.timers.tick(2000);
  first.pause();
  assert.deepEqual(read(),[2000]);
  t.mock.timers.tick(60_000);first.followUp();
  shell(first,'2');t.mock.timers.tick(3000);first.finish();
  assert.deepEqual(read(),[5000],'the wait is no command time, and a command ends with its CLI');
  t.mock.timers.tick(60_000);
  ledger.readmit(id,{});
  const second=workerUsage(spec)!;
  shell(second,'3');t.mock.timers.tick(4000);second.finish();
  assert.deepEqual(read(),[9000]);
});

test('the journal of a Copilot worker times its commands',()=>{
  const home=mkdtempSync(join(tmpdir(),'hf-command-journal-')),previous=process.env.COPILOT_HOME,directory=join(home,'session-state','timed');
  mkdirSync(directory,{recursive:true});
  const output=openSync(join(home,'captured.jsonl'),'w');process.env.COPILOT_HOME=home;
  try{
    const usage=new ProviderUsage('copilot'),journal=new NativeWorkerJournal('timed',output,{usage});
    const event=(type:string,data:Record<string,unknown>,second=0)=>{appendFileSync(join(directory,'events.jsonl'),JSON.stringify({type,data,timestamp:`2026-12-01T00:00:0${second}.000Z`})+'\n');journal.capture();};
    event('session.start',{sessionId:'timed'});event('user.message',{content:'Work'});
    event('tool.execution_start',{toolCallId:'1',toolName:'bash'},1);event('tool.execution_complete',{toolCallId:'1'},4);
    assert.equal(usage.commands.ms(),3000);
  }finally{
    closeSync(output);if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
    rmSync(home,{recursive:true,force:true});
  }
});

const ticket=(version:string,elapsed:number,extra:Partial<VersionedDelivery>={}):VersionedDelivery=>({project:'p',size:'M',developer:'one',verifier:'two',effort:'high',version,at:'2026-12-10T00:00:00.000Z',tokens:1000,repairs:0,first:true,
  elapsed,owner:0,agent:elapsed-2,commands:(elapsed-2)/2,tests:1,waiting:1,demand:500,...extra});
const several=(count:number,version:string,elapsed:number,extra:Partial<VersionedDelivery>={})=>Array.from({length:count},(_,index)=>ticket(version,elapsed+index/10,extra));

test('a slower version is found among tickets of one kind only, and too few say nothing',()=>{
  const slower=usageVersions([...several(8,'1.5.4',20,{commands:15}),...several(8,'1.5.3',10)],8);
  assert.deepEqual(slower.rows.map(row=>[row.version,row.count,row.few,row.change?.version,row.change?.clear]),[['1.5.4',8,false,'1.5.3','slower'],['1.5.3',8,false,undefined,undefined]]);
  assert.match(versionSignal(slower)!.evidence,/^Comparable tickets took 2\.0× as long as on 1\.5\.3, 8 against 8 tickets\. Most of the extra time is commands that the agents ran\.$/);
  assert.match(versionSignal(usageVersions([...several(8,'1.5.4',20,{demand:800}),...several(8,'1.5.3',10)],8))!.evidence,/their acceptance is 1\.6× as long\.$/);
  assert.equal(usageVersions([...several(8,'1.5.4',10),...several(8,'1.5.3',20)],8).rows[0]!.change?.clear,'faster');

  const few=usageVersions([...several(7,'1.5.4',90),...several(8,'1.5.3',10)],8);
  assert.deepEqual([few.rows[0]!.few,few.rows[0]!.change?.enough,few.rows[0]!.change?.time,few.rows[0]!.change?.clear,versionSignal(few)],[true,false,null,undefined,undefined]);
  // A week of bigger tickets, another model or more effort is no slower Crucible.
  for(const other of [{size:'XL'},{developer:'three'},{verifier:'three'},{effort:'max'},{project:'q'}])
    assert.equal(usageVersions([...several(8,'1.5.4',90,other),...several(8,'1.5.3',10)],8).rows[0]!.change,null,JSON.stringify(other));
  const mix=usageVersions([...several(8,'1.5.4',10),...several(20,'1.5.4',90,{size:'XL'}),...several(20,'1.5.3',10),...several(8,'1.5.3',90,{size:'XL'})],8);
  assert.ok(mix.rows[0]!.time!>mix.rows[1]!.time!,'the typical ticket took longer');
  assert.equal(mix.rows[0]!.change!.clear,undefined,'but no kind of ticket did');
  // Of many tickets of one kind the newest are compared.
  const many=usageVersions([...several(8,'1.5.4',10,{elapsed:10}),...several(150,'1.5.3',90,{at:'2026-12-01T00:00:00.000Z'}),...several(100,'1.5.3',10,{elapsed:10})],8).rows;
  assert.deepEqual([many[1]!.count,many[0]!.change!.earlier,many[0]!.change!.clear],[250,100,undefined]);
  // Sizes nobody estimated are no kind of their own.
  assert.equal(usageVersions([...several(8,'1.5.4',90,{size:'Unknown'}),...several(8,'1.5.3',10,{size:'Unknown'})],8).rows[0]!.change,null);
});

test('the wait for the owner is no working time, a small or uncertain change is not called one, and versions sort by number',()=>{
  const owner=usageVersions([...several(8,'1.5.4',70,{owner:60}),...several(8,'1.5.3',10)],8);
  assert.equal(owner.rows[0]!.time!.toFixed(2),'10.35');
  assert.equal(owner.rows[0]!.change!.clear,undefined);
  assert.equal(usageVersions([...several(8,'1.5.4',12),...several(8,'1.5.3',10)],8).rows[0]!.change!.clear,undefined,'less than a quarter');
  const wild=(version:string,times:number[])=>times.map(time=>ticket(version,time));
  assert.equal(usageVersions([...wild('1.5.4',[5,60,8,45,9,70,12,30]),...wild('1.5.3',[4,40,7,50,8,20,10,15])],8).rows[0]!.change!.clear,undefined,'chance does this');
  // 1.5.9 had too few to compare with, so the nearest version that has enough is taken.
  const versions=usageVersions([...several(8,'1.5.10',10),...several(2,'1.5.9',10),...several(8,'1.5.8',10),ticket('Mixed',10),ticket('Unknown',10)],8);
  assert.deepEqual([versions.rows.map(row=>row.version),versions.rows[0]!.change!.version,versions.mixed,versions.unknown],[['1.5.10','1.5.9','1.5.8'],'1.5.8',1,1]);
});

const minute=60_000,start=Date.parse('2026-12-10T08:00:00.000Z'),iso=(time:number)=>new Date(time).toISOString();
/** A delivered goal with one Developer run of 20 minutes, 15 of them in commands. */
const delivery=(id:string,from:number,extra:Partial<UsageRow>={},length=20)=>({
  row:{day:iso(from).slice(0,10),project:'p',goal:id,ticket:'a',role:'developer',model:'one',provider:'claude',effort:'high',activity:'Implementation',invocation:id,round:0,startedAt:iso(from),finishedAt:iso(from+length*minute),
    workedMs:undefined,resumedAt:undefined,version:undefined,commandMs:15*minute,interrupted:undefined,parallel:undefined,unpriced:false,tokens:200,usd:1,input:100,cached:60,writes:20,output:20,reads:undefined,usageStatus:'complete',
    costStatus:'complete',running:false,...extra} as UsageRow,
  goal:{id,project:'p',title:'Goal '+id,outcomes:[{key:'a',title:'Ticket',state:'delivered',step:'Delivered',rounds:0,plannedSize:'M',demand:{criteria:3,acceptance:450,ticketText:90},repairs:[],dispatchedAt:iso(from),deliveredAt:iso(from+(length+5)*minute),
    reviews:[],pipeline:[]}]} as unknown as GoalView});
const prepare=(list:ReturnType<typeof delivery>[],releases:{version?:string;activatedAt:string}[]=[],rows:UsageRow[]=[])=>
  prepareUsage([...list.map(entry=>entry.row),...rows],{running:[],needsYou:[],history:list.map(entry=>entry.goal)},start+86_400_000,()=>'Delivered',releases);
const settings={historyDays:0,comparisonDays:60,minimumSamples:8,outlierMultiple:2,verificationShare:.55};

test('a delivery has the version of all its runs, recovered from the release history where it was not recorded',()=>{
  const hour=60*minute,releases=[{activatedAt:iso(start-hour)},{version:'1.5.3',activatedAt:iso(start+hour)},{version:'1.5.4-canary.20261210',activatedAt:iso(start+3*hour)}];
  const list=[delivery('before',start-2*hour),delivery('unnamed',start),delivery('old',start+2*hour),delivery('canary',start+4*hour),delivery('kept',start+4*hour,{version:'1.5.2'}),delivery('update',start+4*hour,{version:'1.5.3'}),
    delivery('continued',start+4*hour,{version:'mixed'}),delivery('hosted',start+4*hour,{commandMs:undefined})];
  const prepared=prepare(list,releases,[{...list[5]!.row,invocation:'second',version:'1.5.4'}]);
  assert.deepEqual(Object.fromEntries(prepared.history.map(found=>[found.goal,found.version])),
    {before:'Unknown',unnamed:'Unknown',old:'1.5.3',canary:'1.5.4',kept:'1.5.2',update:'Mixed',continued:'Mixed',hosted:'1.5.4'});
  const of=(goal:string)=>prepared.history.find(found=>found.goal===goal)!;
  assert.deepEqual([of('old').commands,of('old').agent,of('old').demand],[15,20,450]);
  assert.equal(of('hosted').commands,null,'nobody timed them, which is not zero');
  assert.equal(ticketUsage(prepared,'old','a').time!.commands,15);
  // Two models of one run share its time, so that the records add up.
  const shared=delivery('shared',start),other={...shared.row,model:'two',tokens:600},both=prepare([shared],[],[other]);
  assert.deepEqual(both.rows.map(row=>row.commandMs),[3.75*minute,11.25*minute]);
  assert.equal(both.history[0]!.commands,15);
  const over=delivery('over',start+2*hour,{resumedAt:iso(start+4*hour)});
  assert.equal(prepare([over],releases).history[0]!.version,'Mixed','it went on after an update');
});

test('a clearly slower version is a finding whatever the period, and the export has what a later comparison needs',t=>{
  const list=[...Array.from({length:8},(_,index)=>delivery('a'+index,start+index*60*minute,{version:'1.5.3'})),...Array.from({length:8},(_,index)=>delivery('b'+index,start+(10+index)*60*minute,{version:'1.5.4',commandMs:45*minute},50))];
  // The Verifier's run took no time worth a word here; without one nobody knows which models did the work.
  const reviews=list.map(({row})=>({...row,role:'verifier' as const,model:'two',invocation:'review-'+row.goal,finishedAt:row.startedAt,commandMs:0}));
  const prepared=prepare(list,[],reviews),query=(params:Record<string,string>)=>usageQuery(new URLSearchParams(params),prepared.now);
  const {body,count}=usageReport(prepared,query({tab:'Optimization',period:'Today'}),settings);
  const {signals}=body as {signals:{rows:{title:string;evidence:string}[]}};
  assert.equal(signals.rows[0]!.title,'Slower since 1.5.4');
  assert.match(signals.rows[0]!.evidence,/2\.2× as long as on 1\.5\.3, 8 against 8 tickets\. Most of the extra time is commands/);
  assert.equal(count,signals.rows.length);
  const table=(filters:Record<string,string>)=>(usageReport(prepared,query({tab:'Efficiency',period:'Today',...filters}),settings).body as {efficiency:{versions:ReturnType<typeof usageVersions>}}).efficiency.versions;
  assert.deepEqual(table({}).rows.map(row=>[row.version,row.count,row.commands,row.thinking]),[['1.5.4',8,45,5],['1.5.3',8,15,5]]);
  assert.deepEqual(table({project:'q'}).rows,[]);

  const directory=mkdtempSync(join(tmpdir(),'hf-compare-versions-')),script=fileURLToPath(new URL('../scripts/compare-versions.ts',import.meta.url));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const analysis=usageAnalysis(prepared,query({period:'All time'}),settings),save=(name:string,value:unknown)=>{const file=join(directory,name);writeFileSync(file,JSON.stringify(value));return file;};
  assert.equal(analysis.opportunities[0]!.title,'Slower since 1.5.4');
  const whole=spawnSync(process.execPath,[script,save('whole.json',analysis)],{encoding:'utf8'});
  assert.equal(whole.status,3,whole.stderr);
  assert.match(whole.stdout,/\| 1\.5\.4 \| 8 \| 55\.0 min .* \| slower: time 2\.20×, tokens 1\.00×, acceptance 1\.00× against 1\.5\.3 \(8 against 8 tickets\) \|/);
  // Two runs in two files, the older one from before versions, effort, commands and demand were recorded.
  const side=(version:string)=>({deliveries:analysis.deliveries.filter(found=>found.version===version).map(({version:_,...found})=>found),
    records:analysis.records.filter(found=>found.version===version)});
  const old=side('1.5.3'),early={...old,deliveries:old.deliveries.map(({effort:_,commands:_commands,demand:_demand,...found})=>found)};
  const files=['1.5.3='+save('old.json',early),'1.5.4='+save('new.json',side('1.5.4'))],compared=(...more:string[])=>spawnSync(process.execPath,[script,...files,...more],{encoding:'utf8'});
  assert.match(compared().stdout,/\*\*Slower since 1\.5\.4\.\*\*/);
  assert.equal(compared().status,3);
  // With a newer version that has too few tickets, the exit code says nothing about it.
  const later=compared('1.5.5='+save('later.json',{deliveries:side('1.5.4').deliveries.slice(0,2)}));
  assert.deepEqual([later.status,/Slower since 1\.5\.4/.test(later.stdout)],[0,true]);
  assert.match(execFileSync(process.execPath,[script,save('unnamed.json',side('1.5.3'))],{encoding:'utf8'}),/8 without a known version/);
});
