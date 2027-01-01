// Property tests of four promises whose examples can miss a case: each one holds for thousands of random inputs from a fixed seed.
// Set CRUCIBLE_PROPERTY_SEED to replay a reported failure or to try other inputs; every assertion message names its seed and case.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {forAll,type Random} from './properties.ts';
import {CostLedger} from '../src/checks/cost-budget.ts';
import {prepareUsage,usageQuery,usageReport,usageSelection,type UsageRow} from '../src/dashboard/dashboard-usage.ts';
import {admit,GB,HEADROOM_CPU,HEADROOM_WINDOW,MEMORY_MARGIN,nextState,PRESSURE_CPU,schedulerLimits,type Load,type MachineSample,type SchedulerState} from '../src/runtime/parallelism.ts';
import {validatePlan} from '../src/state/plan-validation.ts';
import type {PlannedOutcome} from '../src/store.ts';
import {LoopController} from '../src/work/loop-controller.ts';

const chance=(random:Random,share:number)=>random.next()<share;

test('whatever fails and however often, a ticket reaches the owner within its bounds (WORK-004)',()=>{
  forAll('repair loop',4,4000,(random,label)=>{
    const limit=1+random.int(8),loop=new LoopController(limit);
    // One life of a ticket: its brief, then what the owner answers or changes at each stop.
    for(let life=0;life<3;life++){
      const answered=loop.rung==='owner-answered';
      let rejections=0,repairs=0,reviews=0,merges=0,changes=0,stopped='',failed:string|undefined;
      // A ticket that leans to one kind of failure meets that bound, an even mix the ceiling of all rounds.
      const [review,merge,moves]=[random.next(),random.next(),random.next()];
      while(!stopped){
        assert.ok(rejections+repairs<=limit+3*limit+4,`${label}: still going after ${rejections} rejections and ${repairs} repairs with limit ${limit}`);
        if(chance(random,.4)){
          rejections++;
          const signals={owner:chance(random,.02)?'contradiction' as const:undefined,triage:chance(random,.1)?random.pick(['after-ruling','recurring','undefined-term'] as const):undefined,stalled:chance(random,.1),focus:chance(random,.2)?'class-note' as const:undefined,recheck:chance(random,.1)};
          loop.recordRepair('verifier',true,'c'+random.int(5));
          if(loop.reject(signals)==='owner-hold')stopped='review';
          else assert.ok(rejections<(answered?2:limit),`${label}: rejection ${rejections} of ${limit} went on`);
        }else if(chance(random,.05)){
          if(loop.requestRuling(chance(random,.2))==='owner-hold')stopped='ruling';
        }else{
          repairs++;
          const cause=chance(random,review)?'verifier' as const:chance(random,merge)?'merge' as const:'check' as const;
          if(cause==='verifier')reviews++;
          if(cause==='merge')merges++;
          // A check that fails again although the Developer changed the code.
          const candidate=chance(random,moves)?'c'+random.int(1000):'same';
          if(cause==='check'&&failed!==undefined&&failed!==candidate)changes++;
          failed=cause==='check'?candidate:undefined;
          if(loop.recordRepair(cause,false,candidate))stopped='execution';
          else assert.ok(reviews<=limit&&merges<=limit&&(cause!=='check'||changes<limit)&&repairs<=3*limit+3,
            `${label}: ${reviews} reviews, ${merges} merges, ${changes} changes for checks and ${repairs} repairs passed limit ${limit}`);
        }
      }
      // A held ticket goes on only by what the owner does.
      if(stopped!=='execution')assert.equal(loop.reject({}),'owner-hold',`${label}: a held ticket went on by itself`);
      if(chance(random,.5))loop.answer();else{loop.amend();}
      loop.resetExecutionRepairs();
    }
  });
});

test('an environmental failure is checked again once for each candidate, whatever comes between (WORK-004)',()=>{
  forAll('environmental recheck',5,500,(random,label)=>{
    const loop=new LoopController(5);
    let candidate=0,used=false;
    for(let step=0;step<40;step++){
      if(chance(random,.3)){candidate++;used=false;loop.observeCandidate('c'+candidate);}
      assert.equal(loop.hasEnvironmentalRecheck('c'+candidate),used,label);
      assert.equal(loop.environmentalFailure('c'+candidate),used?'owner-hold':'recheck',label);
      used=true;
    }
  });
});

test('a plan whose tickets wait for each other in a circle is always refused, and any other is accepted (STATE-003)',()=>{
  let circles=0,accepted=0;
  forAll('plan',3,4000,(random,label)=>{
    const count=1+random.int(9),keys=random.shuffle(Array.from({length:count},(_,index)=>'t'+index)),density=random.next()*.5;
    // Mostly along one order, which has no circle, and now and then against it.
    const back=chance(random,.4)?0:random.next();
    const plan:PlannedOutcome[]=keys.map((key,index)=>({key,outcome:'Outcome '+key,acceptance:['It works'],covers:[index],
      dependencies:keys.filter((_,other)=>chance(random,other<index?density:back*density))}));
    const acceptance=keys.map(key=>'Criterion '+key);
    // Taking away every ticket that waits for nothing leaves the circles, and what waits for them.
    let left=plan;
    for(;;){
      const waiting=new Set(left.map(({key})=>key)),next=left.filter(({dependencies})=>dependencies.some(key=>waiting.has(key)));
      if(next.length===left.length)break;
      left=next;
    }
    const shuffled=random.shuffle(plan);
    if(!left.length){
      validatePlan(shuffled,acceptance);accepted++;
      // The same plan without one of its criteria, or with a dependency on nothing, is refused.
      assert.throws(()=>validatePlan(shuffled,[...acceptance,'One more']),new RegExp(`No ticket covers goal criterion ${count}:`),label);
      const lost=structuredClone(shuffled);random.pick(lost).dependencies.push('gone');
      assert.throws(()=>validatePlan(lost,acceptance),/depends on "gone", which is no ticket of this plan/,label);
      return;
    }
    circles++;
    assert.throws(()=>validatePlan(shuffled,acceptance),(error:Error)=>{
      const named=/^Plan refused\. Tickets wait for each other in a circle: (.+?)\./.exec(error.message)?.[1]?.split(' needs ').map(key=>key.slice(1,-1));
      assert.ok(named&&named.length>1&&named[0]===named.at(-1),`${label}: ${error.message}`);
      for(const [index,key] of named.slice(0,-1).entries())
        assert.ok(plan.find(item=>item.key===key)!.dependencies.includes(named[index+1]!),`${label}: ${key} does not need ${named[index+1]}`);
      return true;
    },label);
  });
  assert.ok(circles>300&&accepted>300,`both kinds of plan are tried: ${circles} with a circle, ${accepted} without`);
});

test('a busy machine holds new work, never blocks an idle one, and always lets work start again (RUNTIME-003)',()=>{
  const kinds=[['ticket','tickets'],['agent','agents'],['local','local']] as const;
  let held=0,grew=0;
  forAll('machine',3,1500,(random,label)=>{
    const cores=1+random.int(64),totalMemory=(2+random.int(126))*GB,load:Load={tickets:0,agents:0,local:0};
    const caps=chance(random,.5)?undefined:{maxParallelTickets:1+random.int(6),maxAgentsPerTicket:1+random.int(4),maxLocalJobs:1+random.int(6)};
    let at=random.int(1e9),state:SchedulerState|undefined;
    const samples:MachineSample[]=[],share=random.next();
    let heldFrom=0;
    const step=(cpu:number,freeMemory:number)=>{
      at+=1000+random.int(40_000);
      const sample:MachineSample={cores,totalMemory,freeMemory,cpu,at};
      samples.push(sample);
      const before=state?.mode;
      state=nextState(state,sample);
      if(before!=='hold'&&state.mode==='hold')heldFrom=samples.length;
      if(before==='hold'&&state.mode==='grow'){
        grew++;
        assert.ok(cpu<=PRESSURE_CPU&&freeMemory>=MEMORY_MARGIN,`${label}: released under pressure`);
        // Work starts again only after a long enough stretch within the hold that was calm on average, each moment counted by its length.
        let spare=0,calm=false;
        for(let index=samples.length-1;index>heldFrom&&!calm;index--){
          spare+=(HEADROOM_CPU-samples[index]!.cpu)*(samples[index]!.at-samples[index-1]!.at);
          calm=spare>0&&at-samples[index-1]!.at>=HEADROOM_WINDOW;
        }
        assert.ok(calm,`${label}: released without a calm stretch`);
      }
      return schedulerLimits(caps,sample,load,state);
    };
    const start=(limits:ReturnType<typeof step>)=>{
      for(const [kind,running] of random.shuffle(kinds)){
        const before=load[running],{admitted,reason}=admit(kind,limits,load);
        assert.equal(admitted,before<limits[running],`${label}: a ${kind} is measured by its own bound`);
        if(!before)assert.ok(admitted,`${label}: nothing runs, and still no ${kind} may start: ${reason}`);
        if(limits.mode==='hold'&&before)assert.ok(!admitted,`${label}: a ${kind} joined ${before} running ones while the machine is held`);
        if(!admitted)assert.match(reason!,/^queued: machine limit \(/,label);
        if(admitted)load[running]++;
      }
    };
    for(let index=0;index<40;index++){
      const busy=chance(random,share),limits=step(busy?.86+random.next()*.14:random.next()*.85,random.next()*totalMemory);
      if(limits.mode==='hold')held++;
      start(limits);
      for(const [,running] of kinds)if(load[running]&&chance(random,.3))load[running]--;
    }
    // However it got here: once the machine is calm, everything below its bound starts again in little more than the headroom window.
    if(totalMemory<8*GB)return;
    const calm=at+HEADROOM_WINDOW+80_000;
    let limits=step(random.next()*(HEADROOM_CPU-.01),totalMemory*.9);
    while(at<calm)limits=step(random.next()*(HEADROOM_CPU-.01),totalMemory*.9);
    assert.equal(limits.mode,'grow',`${label}: still held after a calm stretch`);
    start(limits);
  });
  assert.ok(held>1000&&grew>300,`the machine was held in ${held} samples and released ${grew} times`);
});

test('every use counts exactly once, whatever the period, the filter or the number of times it was written (CHECKS-009)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-usage-properties-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const DAY=86_400_000,first=Date.parse('2026-11-20T00:00:00.000Z'),days=25,dayOf=(index:number)=>new Date(first+index*DAY).toISOString().slice(0,10);
  const settings={historyDays:0,comparisonDays:60,minimumSamples:8,outlierMultiple:2,verificationShare:.55};
  forAll('usage',9,60,(random,label)=>{
    const ledger=new CostLedger(join(root,label.replace(/\D+/g,'-')+'.sqlite'));
    try{
      const used=new Map<string,number>(),byRole=new Map<string,number>();
      for(let run=0;run<1+random.int(12);run++){
        const role=random.pick(['developer','verifier','orchestrator'] as const),project=random.pick(['p','q']);
        const scope={state:root,project,goal:'g'+random.int(3),repository:'/r',role,...(role==='orchestrator'?{}:{ticket:random.pick(['a','b'])})};
        let day=random.int(days-3),id='run'+run;
        const time=(minute:number)=>new Date(first+day*DAY+minute*60_000).toISOString();
        ledger.admit(id,scope,'codex',{},time(1));
        for(let stretch=0;;stretch++){
          const samples=Array.from({length:1+random.int(4)},()=>({input:random.int(1000),output:random.int(100),cached:0,model:random.pick(['one','two'])}));
          // The worker reports what the run used so far, again and again; the last report stands.
          for(let seen=1;seen<=samples.length;seen++)for(let again=0;again<=random.int(2);again++)
            ledger.observe(id,samples.slice(0,seen),{},time(2+seen),'one','high','codex',undefined,seen===samples.length&&chance(random,.5));
          const tokens=samples.reduce((total,{input,output})=>total+input+output,0);
          used.set(dayOf(day),(used.get(dayOf(day))??0)+tokens);byRole.set(role,(byRole.get(role)??0)+tokens);
          if(stretch>1||chance(random,.6))break;
          // It goes on after midnight: that use belongs to the next day.
          ledger.finish(id,time(24*60));day++;
          id=ledger.readmit('run'+run,{},time(1)).id;
        }
        ledger.finishInvocation('run'+run,true,time(60));
      }
      const rows:UsageRow[]=[];
      for(let after:number|undefined=0;after!==undefined;){
        const page=ledger.usagePage(root,undefined,after,1+random.int(4));
        rows.push(...page.rows);after=page.next;
      }
      const prepared=prepareUsage(rows,{running:[],needsYou:[],history:[]},first+days*DAY,()=>'');
      const within=(from:number,to:number,filters={})=>usageSelection(prepared,[dayOf(from),dayOf(to)],filters).total.tokens??0;
      const expected=(from:number,to:number)=>Array.from({length:to-from+1},(_,index)=>used.get(dayOf(from+index))??0).reduce((a,b)=>a+b,0);
      const whole=expected(0,days-1);
      assert.equal(within(0,days-1),whole,`${label}: the whole time`);
      for(let index=0;index<days;index++)assert.equal(within(index,index),expected(index,index),`${label}: ${dayOf(index)}`);
      const cut=random.int(days-1);
      assert.equal(within(0,cut)+within(cut+1,days-1),whole,`${label}: two periods side by side`);
      for(const [role,tokens] of byRole)assert.equal(within(0,days-1,{role}),tokens,`${label}: ${role}`);
      for(const group of ['project','goal','ticket','role','model','invocation'] as const)
        assert.equal([...new Set(prepared.rows.map(row=>String(row[group]??'Unknown')))].reduce((total,value)=>total+within(0,days-1,{[group]:value}),0),whole,`${label}: parts by ${group}`);
      const report=usageReport(prepared,usageQuery(new URLSearchParams({period:'All time'}),prepared.now),settings);
      assert.equal(report.total.tokens??0,whole,`${label}: the page shows the same total`);
    }finally{ledger.close();}
  });
});
