import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {globalSettings,describeBackendConfiguration} from '../src/agents/backend-config.ts';
import type {AppEvidenceSetting} from '../src/checks/app-evidence.ts';
import type {CostPolicy} from '../src/checks/cost-budget.ts';
import type {CiCheckFields} from '../src/contracts/ci.ts';
import type {ArchitectureSettings,CheckBudget,CoverageSpec} from '../src/contracts/invocation.ts';
import type {HoldSettings} from '../src/contracts/owner-hold.ts';
import type {CheckCommand,EnvironmentProfile,Permissions,Project,StallSettings,TriageSettings} from '../src/contracts/project-types.ts';
import type {BackendBinding,ParallelismCaps,TrackerConfig} from '../src/contracts/record-types.ts';
import type {UsageReportSettings} from '../src/checks/usage-report.ts';
import type {CodebaseMemoryLimits} from '../src/memory/codebase-memory-limits.ts';
import type {InvocationTimeouts} from '../src/platform/timeouts.ts';
import {projectSettings} from '../src/project/project.ts';
import {authorityTableEnd,authorityTableStart} from '../src/superagent/superagent-authority.ts';

// Invariant 13: the superagent learns what Crucible can do only from its skills, so they name every command, option and setting.
const root=join(import.meta.dirname,'..'),skills=join(root,'skills','superagent'),references=join(skills,'crucible-superagent','references');
const read=(...path:string[])=>readFileSync(join(root,...path),'utf8');
const settings=readFileSync(join(references,'settings.md'),'utf8');
const lines=readdirSync(skills,{recursive:true,encoding:'utf8'}).filter(file=>file.endsWith('.md')).flatMap(file=>{
  const text=readFileSync(join(skills,file),'utf8'),start=text.indexOf(authorityTableStart);
  return (start<0?text:text.slice(0,start)+text.slice(text.indexOf(authorityTableEnd))).split(/\r?\n/);
});
const has=(line:string,option:string)=>new RegExp(`--${option}(?![\\w-])`).test(line);

/** What `crucible --help` offers: each command with its options. */
function offered(){
  const commands=new Map<string,Set<string>>();
  for(const line of execFileSync(process.execPath,[join(root,'src','cli.ts'),'--help'],{encoding:'utf8'}).split(/\r?\n/)){
    const command=/^\s*crucible ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/.exec(line)?.[1];
    if(!command)continue;
    const options=commands.get(command)??new Set();
    for(const [,option] of line.matchAll(/--([a-z][a-z-]*)/g))options.add(option!);
    commands.set(command,options);
  }
  assert.ok(commands.size>80&&commands.get('intake')?.has('issue'),'crucible --help lists the commands');
  return commands;
}

test('the superagent skills name every command and every option (invariant 13)',()=>{
  const shared=['as','state','json','yolo','no-yolo'];
  const everywhere=/^These work on many commands:.*$/m.exec(readFileSync(join(references,'less-common-commands.md'),'utf8'))?.[0]??'';
  assert.deepEqual(shared.filter(option=>!has(everywhere,option)),[],'less-common-commands.md explains the options many commands share');
  const commands=offered();
  const missing=[...commands].flatMap(([command,options])=>{
    // `crucible setup status` is about that command, not about `crucible setup`.
    const longer=[...commands.keys()].filter(other=>other.startsWith(command+' ')).map(other=>other.slice(command.length));
    const named=new RegExp(`crucible ${command}(?!${['[\\w-]',...longer].join('|')})`);
    const about=lines.filter(line=>named.test(line));
    return about.length?[...options].filter(option=>!shared.includes(option)&&!about.some(line=>has(line,option))).map(option=>`crucible ${command} --${option}`):
      [`crucible ${command}`];
  });
  assert.deepEqual(missing,[],'name these in the superagent skill that uses them, or in references/less-common-commands.md: what for and when');
});

const row=(text:string,key:string,level?:string)=>text.split(/\r?\n/).find(line=>line.startsWith(`| ${level?level+' | ':''}\`${key}\` |`))??'';
const section=(text:string,heading:string)=>text.split(/^## /m).find(part=>part.startsWith(heading))??'';

test('the setting lists match what the configuration readers accept (invariant 13)',()=>{
  const source=read('src','project','project.ts');
  const reader=source.slice(source.indexOf('export function parseProjectChecks'),source.indexOf('export function parseTriageSettings'));
  // `backend` and `setup` have their own readers; `quality` and `autonomy` are retired and only refused or ignored.
  const accepted=new Set([...reader.matchAll(/\bvalue\.([A-Za-z]+)/g)].map(match=>match[1]!));
  assert.deepEqual([...accepted].filter(key=>!projectSettings.includes(key as never)&&!['quality','autonomy'].includes(key)),[],'add these to projectSettings in src/project/project.ts');
  assert.deepEqual(projectSettings.filter(key=>!accepted.has(key)&&!['backend','setup'].includes(key)),[]);
});

test('the superagent skills and the owner docs name every setting (invariant 13)',()=>{
  const owner=section(read('docs','SETTINGS.md'),'Configuration');
  for(const [level,keys] of [['Project',projectSettings],['Global',globalSettings]] as const){
    const table=section(settings,level);
    assert.deepEqual(keys.filter(key=>!row(table,key)),[],`add these ${level.toLowerCase()} settings to references/settings.md: default, effect and when to change it`);
    assert.deepEqual(keys.filter(key=>!row(owner,key,level)),[],`add these ${level.toLowerCase()} settings to the table in docs/SETTINGS.md`);
  }
});

test('settings.md names every key inside a setting (invariant 13)',()=>{
  // Typed, so a new key fails the type check here until settings.md explains it.
  const inside={
    coverage:{executable:1,args:1,report:1,minLines:1,minBranches:1,baseline:1,timeoutMs:1} satisfies Record<keyof CoverageSpec|'executable'|'args'|'timeoutMs',1>,
    mutation:{executable:1,args:1,maxSurvivors:1,timeoutMs:1},
    appEvidence:{executable:1,args:1,when:1,paths:1,maxImages:1,timeoutMs:1,environment:1} satisfies Record<keyof AppEvidenceSetting,1>,
    environments:{name:1,purpose:1,level:1,signIn:1,tools:1,probe:1} satisfies Record<keyof EnvironmentProfile,1>,
    costBudgets:{goal:1,projectDay:1,roleShares:1} satisfies Record<Exclude<keyof CostPolicy,'machineDay'|'prices'>,1>,
    backend:{cli:1,model:1,reasoning:1} satisfies Record<keyof BackendBinding,1>,
    review:{firstPassVerifiers:1,allowPartialVerifiers:1} satisfies Record<keyof NonNullable<Project['review']>,1>,
    triage:{narrowingRounds:1} satisfies Record<Exclude<keyof TriageSettings,'autoApply'>,1>,
    holds:{ownerTimeoutHours:1} satisfies Record<keyof HoldSettings,1>,
    intake:{workflow:1} satisfies Record<keyof NonNullable<Project['intake']>,1>,
    planning:{requireCaseBlock:1} satisfies Record<keyof NonNullable<Project['planning']>,1>,
    architecture:{rules:1,words:1} satisfies Record<keyof ArchitectureSettings,1>,
    tracker:{type:1,repo:1,organization:1,project:1,workItemType:1,areaPath:1,closedState:1,scope:1} satisfies Record<TrackerConfig extends infer T?T extends T?keyof T:never:never,1>,
    permissions:{yolo:1,network:1,approvalWaitMinutes:1} satisfies Record<keyof Permissions,1>,
    remoteWriters:{enabled:1,runner:1,maxConcurrent:1,repository:1,codexEnvironment:1} satisfies Record<keyof NonNullable<Project['remoteWriters']>,1>,
    // stepDownAfterSeconds belonged to the removed machine leases: still accepted, but it does nothing.
    parallelism:{maxParallelTickets:1,maxAgentsPerTicket:1,maxLocalJobs:1} satisfies Record<Exclude<keyof ParallelismCaps,'stepDownAfterSeconds'>,1>,
    timeouts:{developer:1,verifier:1,check:1} satisfies Record<keyof InvocationTimeouts,1>,
    checkBudget:{fastSeconds:1,fullSeconds:1} satisfies Record<keyof CheckBudget,1>,
    cleanup:{retainDays:1} satisfies Record<keyof NonNullable<Project['cleanup']>,1>,
    stall:{ciMinutes:1,resourceMinutes:1,activityMinutes:1} satisfies Record<keyof StallSettings,1>,
  };
  const check={name:1,executable:1,args:1,kind:1,timeoutMs:1,runOnIntegration:1,runOnContribution:1,crossBaseInputs:1,verificationClass:1,exclusive:1,tier:1,environment:1} satisfies
    Record<Exclude<keyof CheckCommand,'mutation'|'coverage'|'property'|'appEvidence'>,1>;
  const ci={kind:1,name:1,provider:1,branchPrefix:1,workflow:1,timeoutMs:1,remote:1,export:1} satisfies Record<keyof CiCheckFields|'remote'|'export',1>;
  const limits={stallSeconds:1,perGraphSeconds:1,ceilingMinutes:1,attempts:1,hookRefreshSeconds:1,minTrackedFiles:1} satisfies Record<keyof CodebaseMemoryLimits,1>;
  const project=section(settings,'Project'),global=section(settings,'Global'),checks=section(settings,'One check');
  const absent=(where:string,text:string,keys:object)=>Object.keys(keys).filter(key=>!text.includes(`\`${key}\``)).map(key=>`${where}.${key}`);
  assert.deepEqual([
    ...Object.entries(inside).flatMap(([key,keys])=>absent(key,row(project,key),keys)),
    ...absent('checks[]',checks,check),...absent('checks[] (ci)',checks,ci),...absent('checks[] (affected)',checks,{components:1,sharedPaths:1,default:1}),
    ...absent('codebaseMemoryLimits',row(global,'codebaseMemoryLimits'),limits),
    ...absent('usageReport',row(global,'usageReport'),{historyDays:1,comparisonDays:1,minimumSamples:1,outlierMultiple:1,verificationShare:1} satisfies Record<keyof UsageReportSettings,1>),
    ...absent('dashboard',row(global,'dashboard'),{origins:1,tailscaleUsers:1}),
    ...absent('costBudgets',row(global,'costBudgets'),{machineDay:1,prices:1}),
  ],[],'explain these keys in references/settings.md');
});

test('a setting name Crucible does not know is reported, not silently ignored',()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-settings-')),file=join(directory,'crucible.json');
  const warnings=(extra:object)=>{
    writeFileSync(file,JSON.stringify({id:'app',repo:'.',target:'main',checks:[{name:'t',executable:'node',args:[]}],...extra}));
    return describeBackendConfiguration(directory,file).warnings;
  };
  try{
    assert.deepEqual(warnings({maxRepairRound:3,$schema:'x',autonomy:'full',setup:{declined:[]}}),
      ['The project file has settings Crucible does not know, so they do nothing: maxRepairRound. Correct the name or remove them.']);
    assert.deepEqual(warnings({maxRepairRounds:3}),[]);
    // One level down, where the reader drops the key (#1141).
    const check={name:'t',executable:'node',args:[]};
    assert.deepEqual(warnings({checks:[{...check,exclusve:true}],intake:{workflow:'auto',workflw:'skip'},tracker:{type:'github',repository:'a/b'},holds:{ownerTimeout:4}}),
      ['The project file has settings Crucible does not know, so they do nothing: check t: exclusve, intake.workflw, holds.ownerTimeout, tracker.repository. Correct the name or remove them.']);
    const command={executable:'node',args:[]};
    assert.deepEqual(warnings({checks:[{name:'a',kind:'affected',components:[{...command,paths:['src'],timeout:5}],default:[{...command,paths:['test']}]}]}),
      ['The project file has settings Crucible does not know, so they do nothing: check a: components.timeout, check a: default.paths. Correct the name or remove them.']);
    assert.deepEqual(warnings({checks:[{...check,exclusive:true,tier:'full'},{name:'a',kind:'affected',components:[{paths:['src'],executable:'node',args:[]}],sharedPaths:[]}],intake:{workflow:'auto'},tracker:{type:'github',repo:'a/b'}}),[]);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
