import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {core,more,runner,setup,together} from './commands-at-once-fixture.ts';
import {offered} from './offered-commands.ts';

// Two state-changing commands at the same moment must end as if one had run after the other. Every pair is tried, so a new command in this
// list is checked against all the others.

/** What the two tests below do not cover, and why. A new command belongs here or in the lists above, so nobody forgets to decide. */
const elsewhere:Record<string,string[]>={
  'only read, or print what another program shows':['architecture check','architecture copies','architecture knowledge','architecture template','config','contract check','conversation','doctor','env check','env list',
    'remote-run brief','remote-run list','schedule list','setup status','status','superagent brief','superagent list','superagent log','version','watch','watch list','watch wait','whatsnew'],
  'change one row in a transaction of the superagent database: test/superagent-queue*.test.ts':['notify escalate','notify handled','schedule add','schedule pause','schedule remove','schedule resume','superagent answer','superagent claim',
    'superagent complete','superagent connect','superagent defer','superagent heartbeat','superagent install','superagent limits','superagent note','superagent pause','superagent permissions','superagent release','superagent remove',
    'superagent reset-session','superagent resume','superagent scope','watch ack','watch register','watch unregister'],
  'steer a running goal, which needs the Temporal server: test/temporal/':['amend','cancel','continue-dependants','delegate','discard','dismiss','intake','land','narrow','pull-request','recheck','retry','revoke','run','submit',
    'remote-run cancel-request','remote-run failed','remote-run finished','remote-run started'],
  'start, stop or replace programs of the installation':['cleanup','dashboard','init','open','release','tray','uninstall','update','notify test','superagent council','superagent open','superagent refresh-skill','superagent reopen'],
  'asks the tracker over the network first, then saves like the other setup commands':['setup tracker scope'],
};
test('every command is tried at the same moment as others, or it says here why not',()=>{
  const tried=new Set([...Object.keys(core({base:'',one:'',two:''})),...Object.keys(more)]);
  // `pause` and `resume` of the whole installation share their names with those of a goal.
  const named=(command:string)=>[...tried].some(name=>name===command||name.startsWith(command+' '))||['setup','--help','--version'].includes(command);
  const listed=Object.values(elsewhere).flat(),offeredNow=[...offered().keys()];
  assert.deepEqual(offeredNow.filter(command=>!named(command)&&!listed.includes(command)),[],'try these in test/commands-at-once.test.ts, or add them to `elsewhere` with the reason');
  assert.deepEqual(listed.filter(command=>!offeredNow.includes(command)||named(command)),[],'these are gone or tried now');
});

test('every pair of state-changing commands at the same moment ends as one after the other',{timeout:840_000},async t=>{
  const {parent,source,commands}=setup(t),names=Object.keys(commands),failures:string[]=[];
  const pairs=names.flatMap((left,index)=>names.slice(index+1).map(right=>[left,right] as const));
  await Promise.all(Array.from({length:3},async(_,lane)=>{
    const runners=[await runner(t),await runner(t)];
    for(let index=lane;index<pairs.length;index+=3){const failure=await together(parent,source,commands,runners,pairs[index]!);if(failure)failures.push(failure);}
  }));
  assert.equal(failures.length,0,`${failures.length} of ${pairs.length} pairs:\n${failures.join('\n')}`);
});
