import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {type TestContext} from 'node:test';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {type GoalFacts,type OutcomeFacts,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData} from '../src/dashboard/dashboard-data.ts';
import {performAction} from '../src/dashboard/dashboard-actions.ts';

// What dashboard.test.ts and its continuation files share.

export const NOW = Date.parse('2026-11-27T12:00:00Z');
export const at = (minutes:number) => new Date(NOW-minutes*60_000).toISOString();
export const ticket = (id:string,title='Add --version option to the CLI') =>
  ({label:'#'+id,url:'https://github.com/o/r/issues/'+id,title});
export const event = (stage:string,minutes:number,directory='a/developer',extra:Partial<TimedEvent>={}):TimedEvent =>
  ({stage,directory,at:at(minutes),...extra});
export const outcome = (extra:Partial<OutcomeFacts>={}):OutcomeFacts =>
  ({key:'outcome',title:'Add --version option to the CLI',dependencies:[],events:[],repairs:[],...extra});
export const goal = (extra:Partial<GoalFacts>={}):GoalFacts => ({id:'g1',project:'p',projectName:'testbed',title:'Add --version option to the CLI',
  target:'main',pending:false,noWork:false,turns:[{at:at(30),end:at(29)}],tickets:[ticket('8')],ticketsAt:at(28),
  admitted:true,status:'RUNNING',startedAt:at(28),outcomes:[outcome()],...extra});
export const context = {at:new Date(NOW).toISOString(),state:'S',build:'b',temporalUi:'http://localhost:8233/',projects:[{id:'p',name:'testbed'}],
  health:{temporal:'up' as const,worker:'up' as const}};

export async function dependentRerunFixture(t:TestContext,{retainedOnly=false}={}){
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-dependants-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const repo=join(state,'repo'),file=join(repo,'project.json'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  const commit=async (message:string)=>{
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m',message);
    return git.command(repo,'rev-parse','HEAD');
  };
  const base=await commit('Initial');
  const tree=await git.command(repo,'rev-parse','HEAD^{tree}');
  const candidate=await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit-tree',tree,'-p','HEAD','-m','Rejected candidate');
  const project={id:'reports',repo,target:'main',checks:[{name:'check',kind:'test' as const,executable:process.execPath,args:['--version']}],configFile:file};
  writeFileSync(file,JSON.stringify(project));
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const brief={outcome:'Publish reports',acceptance:['Rows are counted.','The panel shows the count.','The export shows the count.','The report schema is present.'],dependencies:[]};
  const plan=[
    {key:'count',outcome:'Count rows',acceptance:['Rows are counted.'],covers:[0],dependencies:[]},
    {key:'panel',outcome:caseOutcome(`Show the count from ${candidate.slice(0,9)} on the panel`,`The panel reads the count from ${candidate}.`),acceptance:[`The panel reads the count from ${candidate}.`],covers:[1],dependencies:['count','schema']},
    {key:'export',outcome:caseOutcome('Add the count to the export','The export matches the panel count.'),acceptance:['The export matches the panel count.'],covers:[2],dependencies:['panel']},
    {key:'schema',outcome:'Provide the report schema',acceptance:['The report schema is present.'],covers:[3],dependencies:[]},
  ];
  const data=new DashboardData(state,context.temporalUi,'fixture',()=>undefined);
  data.observeTemporal=async()=>{};
  const snapshot=(from=data)=>from.refresh(undefined,undefined,{readOnly:true});
  const report=(runId:string)=>data.reports.get(runId)?.value;
  const admission=(runId:string)=>({workflowId:'goal-'+runId,runId,workflowType:'goalWorkflow' as const,namespace:'default',taskQueue:'fixture',revision:0,fingerprint:'fixture'});
  const original=store.createIntake(project.id,'Publish reports',{project,brief});
  const root=join(state,'native',original.id,'artifacts','temporal-0');
  mkdirSync(root,{recursive:true});
  writeFileSync(join(root,'goal.json'),JSON.stringify({intake:{...original,plan},project,directory:root}));
  const ended=new Date(Date.now()-60000).toISOString();
  const startedAt=new Date(Date.now()-120000).toISOString();
  store.updateIntake(original.id,original.revision,{...(retainedOnly?{}:{plan}),temporalAdmission:admission('original')});
  const ref=(id:string)=>({tracker:'github' as const,id,url:`https://github.com/example/reports/issues/${id}`});
  const refs=['31','32','33','34'].map(ref);
  const titles=['Count rows','Show the count on the panel','Add the count to the export','Provide the report schema'];
  plan.forEach((item,index)=>store.claimTicket({intake:original.id,outcome:item.key,title:titles[index]!,ticket:refs[index],
    ...(item.key==='count'?{answerableNotice:'count-run/H2'}:{}),
    settlement:item.key==='schema'?{outcome:'Delivered',closed:true,commit:base,deliveredCommits:[base],at:ended}:{outcome:'Blocked',closed:false,at:ended},
  }));
  data.reports.set('original',{at:ended,value:{runId:'original',status:'COMPLETED',startedAt,closedAt:ended,receipts:[
    {key:'count',status:'Blocked',workflowId:'goal-original/outcome/count',reason:'The check failed.'},
    {key:'panel',status:'Blocked',blockedBy:['count']},
    {key:'export',status:'Blocked',blockedBy:['panel']},
    {key:'schema',status:'Delivered'},
  ],progress:[{key:'count',workflowId:'goal-original/outcome/count',runId:'count-run',revision:0,controlRevision:0,paused:false,
    events:[{stage:'Submitted',sequence:1,revision:0,invocation:'developer',directory:root,candidate}]}]}});
  async function runAgain({legacy=false,source=original,key='count',runId='retry',fromCache=false}={}){
    const launches:string[][]=[];
    if(fromCache)data.retain();
    assert.equal((await performAction(state,{kind:'retry',intake:source.id,outcome:key},
      {report:fromCache?undefined:report,launch:async args=>{launches.push(args);}})).ok,true);
    const [, ,messageFile,,origin,reportFlag,reportFile]=launches[0]!;
    const retryMessage=readFileSync(messageFile!,'utf8');
    const observed=reportFlag==='--retry-report'?JSON.parse(readFileSync(reportFile!,'utf8')):undefined;
    const {retryOrigin}=await import('../src/work/intake-workflow.ts');
    const retryFrom=legacy?undefined:retryOrigin(store,origin!,project,retryMessage,observed);
    const binding=store.tickets(source.id).find(item=>item.outcome===key)!;
    const rerun=store.createIntake(project.id,retryMessage,{project,retryFrom,backend:{commands:{copilot:{executable:process.execPath,args:[]}}},
      brief:{outcome:binding.title,acceptance:['The requested ticket is delivered.'],dependencies:[]}});
    const admitted=store.updateIntake(rerun.id,rerun.revision,{temporalAdmission:admission(runId)});
    store.claimTicket({intake:rerun.id,outcome:'outcome',title:binding.title,ticket:binding.ticket});
    const at=new Date(Date.now()-30000).toISOString();
    data.reports.set(runId,{at,value:{runId,status:'RUNNING',startedAt:at,receipts:[]}});
    return admitted;
  }
  async function deliver(rerun:Awaited<ReturnType<typeof runAgain>>,evidence:'settlement'|'progress'|'receipt'='settlement'){
    const delivered=await commit('Deliver count');
    const runId=rerun.temporalAdmission!.runId!,startedAt=report(runId)?.startedAt,closedAt=new Date().toISOString();
    if(evidence==='settlement')
      store.saveTicket({...store.tickets(rerun.id)[0]!,settlement:{outcome:'Delivered',closed:false,commit:delivered,deliveredCommits:[delivered],at:closedAt}});
    data.reports.set(runId,{at:closedAt,value:{runId,status:'COMPLETED',startedAt,closedAt,receipts:[{key:'outcome',status:'Delivered'}],
      ...(evidence==='progress'?{progress:[{key:'outcome',workflowId:'retry/outcome',runId:'retry-child',revision:0,controlRevision:0,paused:false,
        events:[{stage:'Delivered',sequence:1,revision:0,invocation:'developer',directory:root,candidate:delivered,base}]}]}:{})}});
    return delivered;
  }
  function restart(...missing:string[]){
    const restarted=new DashboardData(state,context.temporalUi,'fixture',()=>undefined);
    restarted.observeTemporal=async()=>{};
    for(const runId of missing)restarted.missing.set(runId,Date.now());
    return restarted;
  }
  return {state,store,git,repo,project,commit,base,data,report,snapshot,admission,brief,plan,refs,ref,original,root,candidate,ended,
    runAgain,deliver,restart};
}
