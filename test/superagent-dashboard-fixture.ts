import type {SuperagentRegistration} from '../src/superagent/superagent-queue.ts';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {superagentPermissions} from '../src/superagent/superagent-queue.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';

export function superagentDashboardSnapshot(view:DashboardView,now:number) {
  const time=new Date(now).toISOString(),goal=view.needsYou[0]!,outcome=goal.outcomes[0]!;
  const event={id:'event-answer',time,kind:'needs-owner' as const,project:goal.project,goal:goal.id,ticket:'#42',reason:'A ticket needs an owner decision.'};
  const answer={id:1,time,superagent:'lookout',event:event.id,action:'answer',decision:'Use JSON for the response.',reason:'The API reads JSON.',result:'handled',goal:goal.id,outcome:outcome.key};
  outcome.superagentAnswer=answer;
  goal.superagentAnswer=answer;
  view.superagent={
    detectorHeartbeat:time,
    // 'now' is the moment the fixture is served; a test sets an older time to see a stale answer (#928).
    reachCheckedAt:'now',
    registrations:([
      {name:'lookout',method:'superagent',project:goal.project,events:['needs-owner'],paused:false,lastEvent:event.id,lastWake:time,lastWakeResult:'timed-out',
        superagent:{name:'lookout',tool:'codex',createdBy:'owner',createdAt:time,permissions:['watch','answer'],listening:true,lastHeartbeat:time,
          pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000,
          waking:{limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000},session:'11111111-1111-4111-8111-111111111111',
            pausedReason:'The superagent exceeded its maximum run duration and was stopped.',cooldownUntil:null}}},
      {name:'backup',method:'wait',events:['needs-owner'],paused:false,lastEvent:null,lastWake:null,lastWakeResult:null,
        superagent:{name:'backup',tool:'claude',createdBy:'owner',createdAt:time,permissions:['watch'],listening:false,lastHeartbeat:null,
          pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000}},
      // Automatic waking covers holds without a listening session (#677).
      {name:'sentinel',method:'superagent',events:['needs-owner'],paused:false,lastEvent:null,lastWake:null,lastWakeResult:null,
        superagent:{name:'sentinel',tool:'claude',createdBy:'owner',createdAt:time,permissions:['watch'],listening:false,lastHeartbeat:null,
          pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000,
          waking:{limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000},session:null,pausedReason:null,cooldownUntil:null}}},
    ] as Omit<SuperagentRegistration,'reach'>[]).map(entry=>({...entry,reach:superagentReach(entry)})),
    schedules:[{name:'Daily check',registration:'lookout',cron:'0 9 * * *',paused:false,nextRun:time,lastRun:time}],
    events:[{event:{...event,id:'event-unhandled'},status:'unhandled',escalatedAt:time,escalation:'Pick-up deadline missed.',registrations:['lookout']},
      {event:{...event,id:'event-escalation',kind:'escalation',relatedEvent:'event-claim',superagent:'lookout',
        reason:'The superagent exceeded its maximum run duration and was stopped.'},status:'pending',registrations:['owner-watch']},
      {event:{...event,id:'event-claim'},status:'claimed',claim:{name:'lookout',since:time,until:time},registrations:['lookout']},
      {event,status:'handled',registrations:['lookout']}],log:[answer],permissions:superagentPermissions,
  };
  return view;
}
