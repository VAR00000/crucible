import {createHash,randomBytes,createECDH} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OwnerNotifications} from '../../src/superagent/owner-notifications.ts';
import {dashboardBanner} from '../../src/superagent/watch-events.ts';

/*
 * The owner-attention oracle: what the owner sees on the dashboard and on their phone, after every day-in-the-life step.
 *
 * The owner follows Crucible on the dashboard and wants two things from it: every goal's status readable at a glance, and as few
 * interruptions as possible. The stuck-state oracle asks whether someone can act; this one asks whether the owner can tell, without
 * digging, what each goal is doing and whether it needs them, and whether a phone notification was worth reading.
 *
 * Glance rules read the dashboard snapshot. Interruption rules read the pushes a subscribed phone receives: the same OwnerNotifications
 * store the dashboard process advances each poll (src/dashboard.ts advanceNotifications), with a recording sender in place of Web Push.
 */

const ended=new Set(['delivered','finished','stopped']);
const states=new Set(['planning','question','queued','starting','running','waiting','blocked','delivered','finished','stopped','draft','unknown']);
const describe=goal=>`${goal.id} (${goal.title}; ${goal.state}: ${goal.step})`;
const openNeeds=goal=>(goal.needs??(goal.need?[goal.need]:[])).filter(need=>!need.answered&&!need.deferred&&need.kind!=='external-wait');

/** Glance rules: one line per goal whose dashboard row hides or muddles what it is doing. */
export function glanceProblems(view){
  const problems=[];
  const sections={needsYou:view.needsYou,running:view.running,drafts:view.drafts,history:view.history};
  const rows=new Map();
  for(const [section,goals] of Object.entries(sections))for(const goal of goals){
    const seen=rows.get(goal.id)??[];
    seen.push({section,goal});rows.set(goal.id,seen);
  }
  for(const [id,seen] of rows){
    const goal=(seen.find(row=>row.section==='needsYou')??seen[0]).goal;
    // A status the owner cannot read: no step text, or a state the dashboard has no word for.
    if(!String(goal.step??'').trim())problems.push(`no status text at a glance: ${describe(goal)}`);
    if(!states.has(goal.state))problems.push(`status word the dashboard does not define: ${describe(goal)}`);
    // Two rows that disagree about the same goal: the owner cannot tell which one is true. The dashboard lists a goal's open question
    // under Needs you as its own "question" row beside the goal's running row, and a delivered goal with a need under Needs you
    // beside its history row (src/dashboard/dashboard-model.ts): those copies are the layout, not a second status.
    const words=new Set(seen.filter(row=>!(row.section==='needsYou'&&seen.length>1&&(row.goal.state==='question'||ended.has(row.goal.state))))
      .map(row=>row.goal.state));
    if(words.size>1)problems.push(`two statuses for one goal: ${id} shows ${seen.map(row=>`${row.goal.state} under ${row.section}`).join(' and ')}`);
    if(seen.filter(row=>row.section==='history').length>1)problems.push(`listed twice in history: ${describe(goal)}`);
    // A goal waiting on the owner's answer that is not under Needs you: the owner would have to open it to find out.
    const open=openNeeds(goal);
    if(open.length&&!seen.some(row=>row.section==='needsYou')&&!goal.needsYou)
      problems.push(`hold hidden from Needs you: ${describe(goal)} waits on "${open[0].summary}"`);
    // An ended goal still asking for attention.
    if(seen.some(row=>ended.has(row.goal.state))&&seen.some(row=>row.section==='running'))
      problems.push(`ended goal still listed as ${seen.map(row=>row.section).join(' and ')}: ${describe(goal)}`);
  }
  return problems;
}

/**
 * Interruption gaps the walk finds today, each with the ticket that tracks its fix. A known gap is reported in the test's
 * diagnostics, not as a finding; remove its entry with the fix, and the rule then fails the walk if the gap comes back.
 */
export const knownAttentionGaps={};
const hashed=id=>createHash('sha256').update(id).digest('hex');

/**
 * Interruption rules. Records every push a subscribed phone receives, and which goal and hold each one was for, from the same
 * wake feed the notification store reads. Call `observe(queue,view,label)` after each dashboard poll and `report()` at the end.
 */
export class OwnerAttention {
  constructor({now=Date.now,transientMs=2*60_000}={}){
    this.clock=now;
    this.pushes=[];
    this.wakes=[];
    this.problems=[];
    this.known=[];
    this.cursor=0;
    // goal -> reason of its last pushed hold, while the goal still waits on it.
    this.pending=new Map();
    // warning reason -> when the dashboard first showed it and its wakes, while the dashboard still shows it.
    this.warnings=new Map();
    // A warning that clears sooner than this after it first showed was not worth a push.
    this.transientMs=transientMs;
    // hashed wake ID -> the push that covered it; groups of wakes from one poll that are one piece of news.
    this.pushedBy=new Map();
    this.groups=[];
    // The store creates its credential directory with the owner-only access it checks (an ACL on Windows), so name a new one.
    this.directory=mkdtempSync(join(tmpdir(),'hf-owner-phone-'));
    const directory=join(this.directory,'credentials');
    this.phone=new OwnerNotifications(directory,{now:()=>this.clock(),send:async(_subscription,message,_authorization,about)=>{
      const push={at:this.clock(),title:message.title,body:message.body,url:message.url,label:this.label};
      this.pushes.push(push);
      for(const event of about?.events??[])this.pushedBy.set(event,push);
      return 201;
    }});
    // A browser push endpoint the store accepts; the recording sender above means nothing leaves the machine.
    this.phone.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/day-in-the-life-owner',keys:{auth:randomBytes(16).toString('base64url'),
      p256dh:createECDH('prime256v1').generateKeys().toString('base64url')}},'Owner phone');
  }

  close(){this.phone.close();rmSync(this.directory,{recursive:true,force:true});}

  /** A finding, or a known gap's diagnostic line while its ticket is open. */
  flag(rule,line){
    if(knownAttentionGaps[rule])this.known.push(`${line} (known, ${knownAttentionGaps[rule]})`);
    else this.problems.push(line);
  }

  /** One dashboard poll: the phone's store advances, and each new owner wake is checked against what the dashboard shows. */
  async observe(queue,view,label){
    this.label=label;
    const now=this.clock();
    // A warning that was pushed and cleared by itself within minutes of first showing (a restart's worker or Temporal coming up):
    // the owner was woken for something that needed nothing from them.
    const showing=new Set(view.banners.map(line=>dashboardBanner(line).event.reason));
    for(const [reason,warning] of this.warnings){
      if(showing.has(reason))continue;
      this.warnings.delete(reason);
      const push=warning.events.map(event=>this.pushedBy.get(event)).find(Boolean);
      if(push&&now-warning.at<this.transientMs)
        this.flag('transient-warning',`${push.label}: interruption for a passing warning: "${reason}" was pushed and cleared by itself ${Math.round((now-warning.at)/1000)} s after it showed`);
    }
    // Read-only: the oracle must not settle superagent deadlines the scenario's own polls decide.
    const goalOf=new Map(queue.superagents.snapshot(now,[],false,true).events.map(item=>[item.event.id,item.event.goal]));
    const batch=queue.wakeEventsAfter(this.cursor);
    this.cursor=batch.cursor;
    // A hold that closed before this poll never reaches the phone: the store drops it (src/superagent/owner-notifications.ts observe).
    const holds=batch.events.flatMap(event=>event.hold?[event.hold]:[]);
    const live=new Set(holds.length?queue.wakeEventsAfter(batch.cursor,holds).live:[]);
    const byId=new Map([...view.history,...view.drafts,...view.running,...view.needsYou].map(goal=>[goal.id,goal]));
    const polled=[];
    for(const event of batch.events){
      // What the notification store enqueues for a phone: owner wakes whose hold is still open (src/superagent/owner-notifications.ts observe).
      if(event.hold===0||!event.ownerWake||event.hold&&(event.kind==='needs-owner'||event.kind==='stalled')&&!live.has(event.hold))continue;
      const goalId=goalOf.get(event.id),goal=goalId&&byId.get(goalId);
      this.wakes.push({label,kind:event.kind,goal:goalId,reason:event.reason});
      polled.push({kind:event.kind,reason:event.reason,goal:goalId??null,event:hashed(event.id)});
      if(event.kind==='banner'){
        const warning=this.warnings.get(event.reason)??{at:now,events:[]};
        warning.events.push(hashed(event.id));
        this.warnings.set(event.reason,warning);
      }
      if(event.kind!=='needs-owner'&&event.kind!=='stalled')continue;
      if(!goal)continue;
      // A push about a goal the dashboard does not show as needing the owner: they open it and find nothing to do.
      if(!goal.needsYou&&!view.needsYou.some(item=>item.id===goal.id))
        this.flag('nothing-to-do',`${label}: interruption with nothing to do: the phone was woken for ${describe(goal)} ("${event.reason}"), which is not under Needs you`);
      // The same hold pushed again while the owner had not acted on it yet.
      if(this.pending.get(goal.id)===event.reason)
        this.flag('repeated-hold',`${label}: repeated interruption: the phone was woken again for ${describe(goal)} ("${event.reason}") before the owner answered`);
      this.pending.set(goal.id,event.reason);
    }
    // One thing, one push: the same words twice in one poll about the same goal, or once about a goal and once about none (as an
    // escalation and its goal-less copy read), are one problem. Holds stay one push each: each needs its own answer.
    const news=polled.filter(item=>item.kind!=='goal-ended'&&item.kind!=='idle'&&item.kind!=='needs-owner'&&item.kind!=='stalled');
    news.forEach((item,index)=>{
      const same=news.slice(index+1).filter(other=>other.kind===item.kind&&other.reason===item.reason&&(other.goal===item.goal||!other.goal||!item.goal));
      if(same.length&&!news.slice(0,index).some(other=>other.kind===item.kind&&other.reason===item.reason))
        this.groups.push({rule:'same-push-twice',items:[item,...same],line:`${label}: pushes for one thing: ${item.kind} "${item.reason}"${item.goal?' on '+item.goal:''}`});
    });
    // Goals that end together, and the idle notice that follows the last of them, are one piece of news, not one push each.
    const endings=polled.filter(item=>item.kind==='goal-ended'||item.kind==='idle');
    if(endings.length>1)this.groups.push({rule:'push-per-goal-ended',items:endings,line:`${label}: separate pushes for one piece of news (${endings.map(item=>item.reason).join(' ')})`});
    // A goal that left Needs you settled its pushed hold; a later hold with the same words is a new one.
    for(const id of this.pending.keys())if(!view.needsYou.some(goal=>goal.id===id)&&!byId.get(id)?.needsYou)this.pending.delete(id);
    this.phone.observe(queue,id=>byId.get(id)?.title);
    await this.phone.deliver();
    // A group whose wakes went out in more than one push. Wakes still queued (a device cooldown) are judged when they go out.
    this.groups=this.groups.filter(group=>{
      const pushes=new Set(group.items.map(item=>this.pushedBy.get(item.event)).filter(Boolean));
      if(pushes.size<2)return true;
      this.flag(group.rule,`${group.line}: ${pushes.size} pushes`);
      return false;
    });
    // Every push names what it is about and opens the goal when it is about one (#955).
    for(const push of this.pushes.slice(this.checked??0)){
      if(!push.title||push.title==='Crucible')this.flag('generic-push',`${push.label}: a push that names nothing: "${push.body}"`);
    }
    this.checked=this.pushes.length;
  }

  /** Takes the findings gathered since the last call. */
  take(){const problems=this.problems;this.problems=[];return problems;}

  /** What reached the owner, for the test's diagnostics: pushes sent, wakes by kind, and the known gaps seen. */
  report(){
    const kinds={};
    for(const wake of this.wakes)kinds[wake.kind]=(kinds[wake.kind]??0)+1;
    return {pushes:this.pushes.length,wakes:kinds,known:this.known,texts:this.pushes.map(push=>`${push.title}: ${push.body} -> ${push.url}`)};
  }
}
