import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
// @ts-expect-error The oracle is a plain module shared with the Temporal scenarios.
import {OwnerAttention,glanceProblems,knownAttentionGaps} from './temporal/owner-attention-oracle.mjs';

/*
 * The owner-attention oracle on recorded shapes: each rule fires on the state it describes and stays quiet on the normal state next to it.
 * The day-in-the-life walk runs it after every dashboard poll.
 */

const goal=(id:string,fields:Record<string,unknown>={})=>({id,title:'Use JSON',state:'running',step:'Developer working',needsYou:false,...fields});
const need=(fields:Record<string,unknown>={})=>({kind:'re-check',summary:'Final review could not run.',suggestions:[{label:'Re-check',action:'recheck',primary:true}],...fields});
const view=(fields:Record<string,unknown>={})=>({running:[],needsYou:[],drafts:[],history:[],banners:[],...fields});

test('glance: a running goal, a held goal under Needs you and a delivered goal read cleanly',()=>{
  assert.deepEqual(glanceProblems(view({running:[goal('a')],needsYou:[goal('b',{state:'waiting',needsYou:true,needs:[need()]})],
    history:[goal('c',{state:'delivered',step:'Delivered'})]})),[]);
});

test('glance: an open question listed under Needs you beside its running row, and a delivered goal with a need beside its history row, are the layout',()=>{
  assert.deepEqual(glanceProblems(view({running:[goal('a')],needsYou:[goal('a',{state:'question',needsYou:true,needs:[need()]}),goal('b',{state:'delivered',step:'Delivered',needsYou:true,needs:[need()]})],
    history:[goal('b',{state:'delivered',step:'Delivered'})]})),[]);
});

test('glance: a hold the owner must answer that is not under Needs you is reported',()=>{
  assert.match(glanceProblems(view({running:[goal('a',{needs:[need()]})]})).join('\n'),/hold hidden from Needs you: a/);
  // An external wait resumes by itself and an answered need waits on nobody.
  assert.deepEqual(glanceProblems(view({running:[goal('a',{needs:[need({kind:'external-wait'}),need({answered:true})]})]})),[]);
});

test('glance: a row with no status text, two disagreeing rows, and an ended goal still running are reported',()=>{
  const problems=glanceProblems(view({running:[goal('a',{step:' '}),goal('b')],history:[goal('b',{state:'delivered',step:'Delivered'}),goal('c',{state:'stopped',step:'Stopped'})],
    needsYou:[]}));
  assert.match(problems.join('\n'),/no status text at a glance: a/);
  assert.match(problems.join('\n'),/two statuses for one goal: b shows running under running and delivered under history/);
  assert.match(problems.join('\n'),/ended goal still listed as running and history: b/);
  assert.doesNotMatch(problems.join('\n'),/: c /);
});

/** The parts of the watcher queue the oracle and the notification store read: a wake log both read from their own cursors. */
function queue(){
  const all:{seq:number;id:string;kind:string;reason:string;goal?:string|null}[]=[];
  return {
    push(...events:{id:string;kind:string;reason:string;goal?:string|null}[]){for(const item of events)all.push({...item,seq:all.length+1});},
    superagents:{snapshot:()=>({events:all.map(item=>({event:{id:item.id,goal:item.goal??null}}))})},
    wakeEventsAfter(after:number){
      const events=all.filter(item=>item.seq>after).map(item=>({seq:item.seq,id:item.id,kind:item.kind,time:new Date().toISOString(),reason:item.reason,
        hold:item.kind==='needs-owner'?item.seq:null,standalone:0,ownerWake:1}));
      return {cursor:all.length,events,holds:events.filter(event=>event.hold!==null),
        live:all.filter(item=>item.kind==='needs-owner').map(item=>item.seq),closedWarnings:[]};
    },
  };
}

test('interruptions: a push for a held goal reaches the phone once and is not a finding',async t=>{
  let now=Date.now();
  const attention=new OwnerAttention({now:()=>now});t.after(()=>attention.close());
  const q=queue(),held=view({needsYou:[goal('a',{state:'waiting',needsYou:true,needs:[need()]})]});
  q.push({id:'e1',kind:'needs-owner',reason:'Re-check needed',goal:'a'});
  await attention.observe(q,held,'hold');
  now+=60_000;
  await attention.observe(q,held,'still held');
  assert.deepEqual(attention.take(),[]);
  assert.equal(attention.report().pushes,1);
});

test('interruptions: a push about a goal that is not under Needs you, or the same hold again, is a finding',async t=>{
  const attention=new OwnerAttention();t.after(()=>attention.close());
  const q=queue();
  q.push({id:'e1',kind:'needs-owner',reason:'Re-check needed',goal:'a'});
  await attention.observe(q,view({running:[goal('a')]}),'nothing to do');
  const held=view({needsYou:[goal('b',{state:'waiting',needsYou:true,needs:[need()]})]});
  q.push({id:'e2',kind:'needs-owner',reason:'Re-check needed',goal:'b'});
  await attention.observe(q,held,'first');
  q.push({id:'e3',kind:'needs-owner',reason:'Re-check needed',goal:'b'});
  await attention.observe(q,held,'again');
  const problems=attention.take().join('\n');
  assert.match(problems,/nothing to do: interruption with nothing to do: the phone was woken for a /);
  assert.match(problems,/again: repeated interruption: the phone was woken again for b /);
});

test('interruptions: a passing warning, two pushes for one thing and one push per ended goal are flagged under their rules',async t=>{
  let now=Date.now();
  const attention=new OwnerAttention({now:()=>now});t.after(()=>attention.close());
  const q=queue(),down='No Factory worker is running for this state. Start it with crucible worker.';
  q.push({id:'b1',kind:'banner',reason:'The Factory worker is down.'});
  await attention.observe(q,view({banners:[down]}),'boot');
  now+=20_000;
  q.push({id:'x1',kind:'escalation',reason:'Pick-up deadline missed.',goal:'a'},{id:'x2',kind:'escalation',reason:'Pick-up deadline missed.'},
    {id:'g1',kind:'goal-ended',reason:'Goal delivered.',goal:'a'},{id:'g2',kind:'goal-ended',reason:'Goal delivered.',goal:'b'});
  await attention.observe(q,view(),'morning');
  const lines=[...attention.take(),...attention.report().known].join('\n');
  assert.match(lines,/boot: interruption for a passing warning: "The Factory worker is down\." was pushed and cleared by itself 20 s later/);
  assert.match(lines,/morning: 2 pushes for one thing: escalation "Pick-up deadline missed\." on a/);
  assert.match(lines,/morning: 2 separate pushes for one piece of news \(Goal delivered\. Goal delivered\.\)/);
  // Two goals each missing their pick-up are two things.
  q.push({id:'y1',kind:'escalation',reason:'Pick-up deadline missed.',goal:'c'},{id:'y2',kind:'escalation',reason:'Pick-up deadline missed.',goal:'d'});
  await attention.observe(q,view(),'evening');
  assert.doesNotMatch([...attention.take(),...attention.report().known].join('\n'),/evening/);
  // Each known gap names the ticket that tracks it, and those lines are diagnostics, not findings.
  for(const [rule,ticket] of Object.entries(knownAttentionGaps))assert.match(String(ticket),/^#\d+$/,rule);
});
