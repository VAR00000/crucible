import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {ownerRoundOf,planningAnswers,planningQuestion} from '../src/state/planning-question.ts';
import type {Intake} from '../src/store.ts';
import {watchObservation} from '../src/superagent/watch-events.ts';
import {planningSamples as samples,shown} from './planning-asks.ts';
import {startFixture} from './superagent-start-fixture.ts';

test('crucible superagent answer takes exactly the answers that are listed, without and with owner authority',t=>{
  const f=startFixture(t),{superagents}=f.queue;
  f.grant();
  ensureTemporalRoute(f.store,loadProject(f.config));
  const active:string[]=[];
  const ask=(write:(says:string)=>Partial<Intake>)=>{
    const draft=f.store.createIntake(f.original.id,'Do it.',{project:loadProject(f.config),backend:null}),patch=write('Which format?');
    const intake=f.store.updateIntake(draft.id,draft.revision,{pending:false,start:false,...patch,...patch.lastError?{planningReadbackFailureRevision:draft.revision+1}:{}}),asks=planningQuestion(intake)!;
    active.push(intake.id);
    f.queue.observe({time:new Date().toISOString(),complete:true,active,uncertain:[],
      candidates:watchObservation(shown(asks,intake)).candidates.map(item=>({...item,event:{...item.event,project:f.original.id}}))});
    return {intake,asks,event:superagents.snapshot().events.find(item=>item.event.goal===intake.id)!.event.id};
  };
  const send=(event:string,value:unknown)=>{
    const file=join(f.state,randomUUID()+'.json');writeFileSync(file,JSON.stringify(value));
    f.run(['superagent','claim',event],f.name);
    return f.run(['superagent','answer',event,file],f.name);
  };
  for(const owner of [false,true]){
    if(owner)assert.equal(f.run(['superagent','permissions',f.name,'--grant','owner','--project',f.original.id]).status,0);
    for(const [name,kind,write] of samples){
      // The delivery before it offers a retained plan. Owner authority matters only where the start is the answer.
      if(kind==='continuation-ready'||owner&&!['plan-settled','start-failed','start-cancelled'].includes(kind))continue;
      const {intake,asks,event}=ask(write),round=ownerRoundOf(asks);
      const allowed=planningAnswers(asks).some(answer=>['words','start-again'].includes(answer.way)&&(answer.by==='answer'||answer.by==='owner-round'||answer.by==='start'&&owner));
      const result=send(event,round?{ownerDecisions:round.questions.map(question=>({question,decision:'Yes.'})),reason:'The owner said so.'}:{decision:'start',reason:'The owner said so.'});
      assert.equal(result.status,allowed?0:1,`${name}, owner authority ${owner}: ${result.stdout}${result.stderr}`);
      if(!allowed)assert.equal(f.store.intake(intake.id).revision,intake.revision,'a refused answer changes nothing');
    }
  }
});
