import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore,type Intake} from '../src/store.ts';
import {openTickets,settleTicket,ticketView} from '../src/work/tickets.ts';
import {showTicketProgress,type GoalProgress} from '../src/work/ticket-progress.ts';
import type {Project} from '../src/project/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const minute=60_000,trackers:NonNullable<Project['tracker']>[]=[{type:'github',repo:'acme/widgets'},{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'}];
const question={id:'H1',kind:'decision',reason:'Which format?'};
const at=(...keys:string[])=>keys.map(key=>({key})) as unknown as NonNullable<GoalProgress['progress']>;
const held=(key:string)=>({key,needs:question}) as unknown as NonNullable<GoalProgress['progress']>[number];

function fixture(tracker:NonNullable<Project['tracker']>,settings:Record<string,string>={}){
  const root=mkdtempSync(join(tmpdir(),'hf-ticket-progress-')),repo=join(root,'repo');mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker});
  const tools=fakeTrackerTools(root),github=tracker.type==='github',tool=github?'gh' as const:'az' as const;
  const env:NodeJS.ProcessEnv={...tools.env,...(github?{}:{FAKE_AZ_PROJECT:'Shop'}),...settings};
  const goal=async(refs:string[]=[],requestedIssue?:Intake['requestedIssue'])=>{
    const draft=store.createIntake('p','Two totals');
    const {id}=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Two totals',acceptance:['a','b'],dependencies:[]},...(requestedIssue?{requestedIssue}:{}),
      plan:['a','b'].map((key,index)=>({key,outcome:key,acceptance:[key],covers:[index],dependencies:[],...(refs[index]?{ticket:{ref:refs[index]}}:{})})),
      temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal-'+draft.id,runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    await openTickets(store,id,{env});
    return id;
  };
  const waits=new Map();
  let now=Date.now();
  /** The worker looks once, half a minute later, while each goal says `progress`. */
  const look=(progress:Partial<GoalProgress>|Record<string,Partial<GoalProgress>>={},skip=minute/2)=>{
    now+=skip;
    return showTicketProgress(store,async({id})=>({status:'RUNNING',receipts:[],...(id in progress?(progress as Record<string,GoalProgress>)[id]:progress)}),{waits,env,now});
  };
  /** Started and blocked, as the team reads them on the ticket. */
  const shown=(key:string,id:string)=>{
    const ticket=store.tickets(id).find(item=>item.outcome===key)!.ticket!.id,{state='To Do',tags='',labels=[]}=tools.shown(tool,ticket);
    return github?[labels.includes('in progress'),labels.includes('blocked')]:[state,tags];
  };
  const as=(started:boolean,blocked:boolean)=>github?[started,blocked]:[started?'Doing':'To Do',blocked?'Blocked':''];
  const ref=(key:string,id:string)=>store.tickets(id).find(item=>item.outcome===key)!.ticket!;
  const writes=()=>tools.calls().filter(call=>call.action==='update'||call.action==='acceptance'||call.args.includes('POST')&&/\/labels/.test(call.args[1]??'')||call.args.includes('DELETE')).length;
  return {store,env,goal,look,shown,as,ref,writes,change:tools.change,tool,github};
}

for(const tracker of trackers)test(`a ticket shows that its work has started, is blocked, goes on and was delivered (${tracker.type})`,async()=>{
  const {store,env,goal,look,shown,as,writes}=fixture(tracker);
  try{
    const id=await goal();
    await look({progress:[]});
    assert.deepEqual([shown('a',id),shown('b',id)],[as(false,false),as(false,false)],'a planned ticket has not started');
    await look({progress:at('a')});
    assert.deepEqual([shown('a',id),shown('b',id)],[as(true,false),as(false,false)],'only the ticket at work has started');
    await look({progress:[held('a')]});
    assert.deepEqual(shown('a',id),as(true,true));
    const before=writes();
    await look({progress:[held('a')]});await look({progressUnavailable:true});
    assert.equal(writes(),before,'nothing is written while nothing changes, or while Temporal does not say');
    await look({progress:at('a')});
    assert.deepEqual(shown('a',id),as(true,false),'the answer takes the mark away');
    await look({progress:at('a'),ticketHolds:{b:question as never}});
    assert.deepEqual(shown('b',id),as(false,true),'a ticket can wait for an answer before its work starts');
    await look({progress:[held('a')]});
    await settleTicket(store,id,'a',{outcome:'Delivered',commit:'abc1234'},{env});
    await look({progress:[]});
    const [state,blocked]=shown('a',id);
    assert.deepEqual([state,blocked],tracker.type==='github'?[false,false]:['Done',''],'a closed ticket has no mark left, and stays closed');
    assert.equal(store.tickets(id)[0]!.board,undefined);
  }finally{store.close();}
});

for(const tracker of trackers)test(`a stopped ticket stays blocked, a cancelled one is as before, and Run again takes the marks over (${tracker.type})`,async()=>{
  const {store,env,goal,look,shown,as,ref}=fixture(tracker);
  try{
    const first=await goal();
    await look({progress:at('a','b')});
    await settleTicket(store,first,'a',{outcome:'Blocked',reason:'It did not pass'},{env});
    await settleTicket(store,first,'b',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    await look();
    assert.deepEqual([shown('a',first),shown('b',first)],[as(true,true),as(false,false)]);
    const again=await goal([ref('a',first).url]);
    await look({[again]:{progress:at('a')}});
    assert.deepEqual(shown('a',again),as(true,false),'the new run is at work, so nothing is blocked');
    await look({[again]:{progress:at('a')}});
    assert.deepEqual(shown('a',again),as(true,false),'the goal that stopped does not put its mark back');
    await settleTicket(store,again,'a',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    await look();
    assert.deepEqual(shown('a',again),as(false,false),'the state from before the first run comes back');
  }finally{store.close();}
});

for(const tracker of trackers)test(`what a person set or changed on a ticket stays (${tracker.type})`,async()=>{
  const {store,env,goal,look,ref,change,shown,tool,github}=fixture(tracker);
  try{
    const id=await goal(),a=ref('a',id).id,b=ref('b',id).id;
    change(tool,a,github?{labels:['blocked','bug']}:{state:'Done',tags:'Blocked; bug'});
    change(tool,b,github?{labels:['ui']}:{tags:'ui'});
    await look({progress:[held('a'),held('b')]});
    assert.deepEqual(shown('b',id),github?[true,true]:['Doing','ui; Blocked'],'the other tags are kept');
    if(github)change(tool,b,{labels:['in progress','ui']});else change(tool,b,{state:'Review',tags:'ui',rev:9});
    await look({progress:[held('a'),held('b')]});
    assert.deepEqual(shown('b',id),github?[true,false]:['Review','ui'],'a mark that a person took away is not set again');
    await settleTicket(store,id,'a',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    await settleTicket(store,id,'b',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    await look();
    assert.deepEqual(shown('a',id),github?[false,true]:['Done','Blocked; bug'],'their own mark and state are not taken away');
    assert.deepEqual(shown('b',id),github?[false,false]:['Review','ui'],'a state that a person chose is not moved back');
  }finally{store.close();}
});

for(const tracker of trackers)test(`a tracker that does not take a mark is tried again at growing gaps, says why, and never stops the others (${tracker.type})`,async()=>{
  const {store,env,goal,look,shown,as,writes}=fixture(tracker);
  try{
    const id=await goal();
    env.FAKE_TRACKER_FAIL='HTTP 502';
    for(let pass=0;pass<20;pass++)await look({progress:at('a')});
    const view=()=>ticketView(store.tickets(id)[0]!) as {boardError?:string};
    assert.match(view().boardError??'',/502/);
    delete env.FAKE_TRACKER_FAIL;
    const before=writes();
    await look({progress:at('a')});
    assert.equal(writes(),before,'after some failures the next try waits');
    await look({progress:at('a')},60*minute);
    assert.deepEqual(shown('a',id),as(true,false));
    assert.equal(view().boardError,undefined);
  }finally{store.close();}
});

for(const tracker of trackers)test(`a mark whose answer was lost is still Crucible's to take away (${tracker.type})`,async()=>{
  const {store,env,goal,look,shown,as}=fixture(tracker);
  try{
    const id=await goal();
    env.FAKE_TRACKER_LOSE_MARK_ACK='1';
    await look({progress:[held('a')]});await look({progress:[held('a')]},60*minute);
    delete env.FAKE_TRACKER_LOSE_MARK_ACK;
    await look({progress:[held('a')]},60*minute);
    assert.deepEqual(shown('a',id),as(true,true));
    assert.equal(store.tickets(id)[0]!.board?.error,undefined);
    await settleTicket(store,id,'a',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    await look();
    assert.deepEqual(shown('a',id),as(false,false),'it is as it was before');
  }finally{store.close();}
});

for(const tracker of trackers)test(`a ticket that stopped shows it while its goal works on others, and one that only waits for it does not (${tracker.type})`,async()=>{
  const {goal,look,shown,as,store}=fixture(tracker);
  try{
    const id=await goal();
    await look({progress:[],receipts:[{key:'a',status:'Blocked',reason:'It failed'},{key:'b',status:'Blocked',blockedBy:['a']}]});
    assert.deepEqual([shown('a',id),shown('b',id)],[as(true,true),as(false,false)]);
    await look({progress:[{key:'b',workflowId:'goal/ticket-satisfaction/b'}] as never,receipts:[{key:'a',status:'Cancelled'}]});
    assert.deepEqual([shown('a',id),shown('b',id)],[as(false,false),as(false,false)],'a look at the target is not yet work');
  }finally{store.close();}
});

for(const tracker of trackers)test(`the item a request named shows the whole goal: at work with its first ticket, blocked only by a question about all of it (${tracker.type})`,async()=>{
  const {store,goal,look,shown:_shown,change,tool,github}=fixture(tracker);
  try{
    const url=github?'https://github.com/acme/widgets/issues/90':'https://dev.azure.com/acme/Shop/_workitems/edit/90';
    const id=await goal([],{url,id:'90',tracker:tracker.type as 'github'|'azure-devops'});
    assert.ok(store.requestedTicket(id)?.ticket);
    change(tool,'90',{});
    await look({progress:[held('a')]});
    assert.deepEqual(Object.keys(store.requestedTicket(id)!.board??{}),['started']);
    await look({progress:at('a'),aggregateHold:question as never});
    assert.deepEqual(Object.keys(store.requestedTicket(id)!.board??{}),['started','blocked']);
    await look({progress:at('a')});
    assert.deepEqual(Object.keys(store.requestedTicket(id)!.board??{}),['started']);
  }finally{store.close();}
});

for(const [process,type,before,after] of [['Basic','Issue','To Do','Doing'],['Agile','User Story','New','Active'],['Scrum','Product Backlog Item','Approved','Committed'],
  ['CMMI','Requirement','Proposed','Active'],['Agile','User Story','Resolved','Resolved']] as const)
  test(`a work item moves to its own In Progress state, and only from one before it (${process}, ${before})`,async()=>{
    const {store,goal,look,shown}=fixture(trackers[1]!,{FAKE_AZ_TYPES:'Epic,Task,'+type,FAKE_AZ_PROCESS:process,FAKE_AZ_STATE:before});
    try{
      const id=await goal();
      await look({progress:at('a')});
      assert.equal(shown('a',id)[0]==='To Do'?before:shown('a',id)[0],after);
    }finally{store.close();}
  });

test('a delivered work item whose close failed keeps its state until the close arrives',async()=>{
  const {store,env,goal,look,shown}=fixture(trackers[1]!);
  try{
    const id=await goal();
    await look({progress:[held('a')]});
    await settleTicket(store,id,'a',{outcome:'Delivered',commit:'abc1234'},{env:{...env,FAKE_TRACKER_FAIL:'HTTP 502'}});
    await look();
    assert.deepEqual(shown('a',id),['Doing','']);
  }finally{store.close();}
});

test('GitHub says when the account may not set labels',async()=>{
  const {store,goal,look}=fixture(trackers[0]!,{FAKE_GH_LABELS_REFUSED:'1'});
  try{
    const id=await goal();
    await look({progress:at('a')});
    assert.match((ticketView(store.tickets(id)[0]!) as {boardError?:string}).boardError??'',/triage rights/);
  }finally{store.close();}
});

test('saving a ticket from an older copy keeps what its board shows and its CI results',()=>{
  const {store}=fixture(trackers[0]!);
  try{
    const intake=store.createIntake('p','One'),stale={intake:intake.id,outcome:'a',title:'A',ticket:{tracker:'github' as const,id:'1',url:'https://github.com/acme/widgets/issues/1'}};
    store.claimTicket(stale);
    store.recordTicketBoard(intake.id,'a',{started:null,blocked:{to:'blocked'}});
    store.saveTicket({...stale,title:'B'});
    assert.deepEqual([store.tickets(intake.id)[0]!.title,store.tickets(intake.id)[0]!.board],['B',{started:null,blocked:{to:'blocked'}}]);
    store.recordTicketBoard(intake.id,'a');
    store.saveTicket({...stale,board:{started:{to:'in progress'}}});
    assert.equal(store.tickets(intake.id)[0]!.board,undefined,'a mark that was taken away does not come back');
  }finally{store.close();}
});
