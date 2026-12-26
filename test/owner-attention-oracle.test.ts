import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
function queue(time:()=>number=Date.now){
  const all:{seq:number;id:string;kind:string;reason:string;goal?:string|null}[]=[];
  // Warnings the latest observation still shows: the notification store drops a queued warning push once it clears.
  const showing=new Set<string>();
  return {
    showing,
    push(...events:{id:string;kind:string;reason:string;goal?:string|null}[]){for(const item of events)all.push({...item,seq:all.length+1});},
    superagents:{snapshot:()=>({events:all.map(item=>({event:{id:item.id,goal:item.goal??null}}))})},
    wakeEventsAfter(after:number){
      const events=all.filter(item=>item.seq>after).map(item=>({seq:item.seq,id:item.id,kind:item.kind,time:new Date(time()).toISOString(),reason:item.reason,
        hold:item.kind==='needs-owner'?item.seq:null,standalone:0,ownerWake:1,goal:item.goal??null,ticket:null,
        state:item.kind==='goal-ended'?'delivered':null}));
      return {cursor:all.length,events,holds:events.filter(event=>event.hold!==null),
        live:all.filter(item=>item.kind==='needs-owner').map(item=>item.seq),closedWarnings:[],showingWarnings:[...showing]};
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

test('interruptions: a warning that clears within two minutes, an escalation and its goal-less copy, and goals ending together reach the phone as one push or none',async t=>{
  let now=Date.now();
  const attention=new OwnerAttention({now:()=>now});t.after(()=>attention.close());
  const q=queue(()=>now),down='No Crucible worker is running for this state. Start it with crucible worker.';
  q.push({id:'b1',kind:'banner',reason:'The Crucible worker is down.'});q.showing.add('b1');
  await attention.observe(q,view({banners:[down]}),'boot');
  now+=50_000;q.showing.clear();
  await attention.observe(q,view(),'worker up');
  assert.equal(attention.report().pushes,0,'a warning that cleared by itself before it was due is never pushed (#952)');
  now+=60_000;
  q.push({id:'x1',kind:'escalation',reason:'Pick-up deadline missed.',goal:'a'},{id:'x2',kind:'escalation',reason:'Pick-up deadline missed.'});
  await attention.observe(q,view({running:[goal('a')]}),'morning');
  now+=60_000;
  q.push({id:'g1',kind:'goal-ended',reason:'Goal delivered.',goal:'a'},{id:'g2',kind:'goal-ended',reason:'Goal delivered.',goal:'b'},
    {id:'i1',kind:'idle',reason:'No active goals remain.'});
  const evening=view({history:[goal('a',{state:'delivered',step:'Delivered'}),goal('b',{title:'Add CSV',state:'delivered',step:'Delivered'})]});
  await attention.observe(q,evening,'evening');
  // Endings wait a minute for the goals that end with them.
  now+=60_000;
  await attention.observe(q,evening,'evening');
  assert.deepEqual(attention.take(),[]);
  assert.deepEqual(attention.report().texts,['Escalation: Use JSON: Pick-up deadline missed. -> /#detail=a',
    '2 goals ended: 2 goals delivered: Use JSON, Add CSV. Nothing is running. -> /']);
});

test('interruptions: a passing warning pushed anyway, one thing in two pushes, and goals ending in separate pushes are findings',async t=>{
  let now=Date.now();
  // A longer window than the store's two-minute wait makes a pushed warning that cleared soon after count as passing.
  const attention=new OwnerAttention({now:()=>now,transientMs:5*60_000});t.after(()=>attention.close());
  const q=queue(()=>now),down='No Crucible worker is running for this state. Start it with crucible worker.';
  q.push({id:'b1',kind:'banner',reason:'The Crucible worker is down.'});q.showing.add('b1');
  await attention.observe(q,view({banners:[down]}),'boot');
  now+=125_000;
  await attention.observe(q,view({banners:[down]}),'still down');
  now+=20_000;q.showing.clear();
  await attention.observe(q,view(),'up');
  assert.match(attention.take().join('\n'),/still down: interruption for a passing warning: "The Crucible worker is down\." was pushed and cleared by itself 145 s after it showed/);
  // The store sends one push for each group; the oracle judges by what each wake went out in.
  q.push({id:'x1',kind:'escalation',reason:'Pick-up deadline missed.',goal:'a'},{id:'x2',kind:'escalation',reason:'Pick-up deadline missed.'},
    {id:'g1',kind:'goal-ended',reason:'Goal delivered.',goal:'a'},{id:'g2',kind:'goal-ended',reason:'Goal delivered.',goal:'b'});
  const split=(id:string)=>attention.pushedBy.set(createHash('sha256').update(id).digest('hex'),{label:'split'});
  const send=attention.phone.deliver.bind(attention.phone);
  attention.phone.deliver=async()=>{const result=await send();split('x2');split('g2');return result;};
  now+=60_000;
  await attention.observe(q,view({running:[goal('a')]}),'morning');
  // The endings wait a minute for the goals that end with them.
  now+=60_000;
  await attention.observe(q,view({running:[goal('a')]}),'morning');
  const lines=attention.take().join('\n');
  assert.match(lines,/morning: pushes for one thing: escalation "Pick-up deadline missed\." on a: 2 pushes/);
  assert.match(lines,/morning: separate pushes for one piece of news \(Goal delivered\. Goal delivered\.\): 2 pushes/);
  // Two goals each missing their pick-up are two things.
  attention.phone.deliver=send;
  q.push({id:'y1',kind:'escalation',reason:'Pick-up deadline missed.',goal:'c'},{id:'y2',kind:'escalation',reason:'Pick-up deadline missed.',goal:'d'});
  await attention.observe(q,view(),'evening');
  assert.doesNotMatch(attention.take().join('\n'),/evening/);
  for(const [rule,ticket] of Object.entries(knownAttentionGaps))assert.match(String(ticket),/^#\d+$/,rule);
});
