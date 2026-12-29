import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {day} from './day-in-the-life-fixture.mjs';

// Fixed seeds keep CI deterministic; DAY_IN_THE_LIFE_SEEDS=<count> explores that many new seeds (printed on failure), and a
// comma-separated list of seeds (DAY_IN_THE_LIFE_SEEDS=2807601974,4006628417) replays those.
const requested=String(process.env.DAY_IN_THE_LIFE_SEEDS??''),listed=requested.split(',').map(Number).filter(seed=>Number.isInteger(seed)&&seed>1000);
const explore=Number(requested)||0;
const seeds=listed.length?listed:explore?Array.from({length:explore},()=>Math.floor(Math.random()*2**32)):[20261215];
for(const seed of seeds)test(`day in the life: random walk, seed ${seed}`,{timeout:600_000},async t=>{
  const d=await day(t);
  // In-process Temporal reads reach the scenario's Temporal service and namespace.
  const binding={HERDR_TEMPORAL_ADDRESS:d.s.binding.address,HERDR_TEMPORAL_NAMESPACE:d.s.binding.namespace};
  const previous=Object.fromEntries(Object.keys(binding).map(name=>[name,process.env[name]]));
  Object.assign(process.env,binding);
  t.after(()=>{for(const [name,value] of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;});
  let trail=[];
  try{
    await d.s.owner(['superagent','permissions',d.s.name,'--grant','start,recheck','--project','sample']);
    d.s.queue.superagents.heartbeat({name:d.s.name},d.now());
    d.s.queue.connectSuperagentChat({name:d.s.name},'chat',d.now());
    trail=await d.walk(seed,Number(process.env.DAY_IN_THE_LIFE_STEPS)||16);
    t.diagnostic(`seed ${seed}: ${trail.join(' | ')}`);
    t.diagnostic(`seed ${seed}: owner attention ${JSON.stringify(d.attention.report())}`);
    t.diagnostic(`seed ${seed}: questions raised: ${Object.entries(d.questions).map(([kind,ids])=>ids.size+" "+kind).join(", ")||"none"}`);
  }finally{await d.terminateAll();}
  assert.deepEqual(d.findings,[],`seed ${seed}, steps: ${trail.join(' | ')}`);
});
