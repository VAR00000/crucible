// The Invariants section of a project (#989): what invariants the project has, how each is enforced, what they did on recent
// deliveries and how well they work. Read-only and computed when the page is read: invariants and their history from the
// repository, verdicts and check runs from the dashboard snapshot. Nothing here is stored. No I/O: dashboard-rules-data.ts
// gathers the facts.
import type {CheckRunView,DashboardView,GoalView,OutcomeView,StepView} from './dashboard-model.ts';
import type {Invariant} from '../checks/invariant-verdict.ts';

const DAY=86_400_000;
/** The Health window and the per-rule sums, in days. */
export const RULES_WINDOW_DAYS=30;
/** Delivery columns on the Invariants tab. */
export const RULE_COLUMNS=5;
/** Deliveries listed on the Deliveries tab. */
export const DELIVERY_ROWS=10;
/** "Applied often": an invariant applied at least this many times in the window that never sent work back raises a question. */
export const QUIET_RULE_MINIMUM=5;
/** "Sent back often": an invariant that sent work back at least this many times. */
export const WORTH_A_CHECK_MINIMUM=2;

/** check: every linked check and tagged test passed last time; pending: one of them did not, or has no result; verifier: none is linked. */
export type RuleEnforcement='check'|'pending'|'verifier';
/**
 * How an invariant fared on one delivery. sent-back: a violated verdict or a failed check named after it in some round of a delivery
 * that later passed. not-touched: the delivery changed no path in the invariant's scope. not-recorded: no review of the delivery
 * reported the invariant (it is newer than the delivery, or the delivery had no review).
 */
export type RuleMark='held'|'sent-back'|'changed'|'not-touched'|'not-recorded';
export type CheckKind='check'|'property test'|'Lean proof'|'affected check'|'coverage'|'mutation'|'environment check'|'app evidence'|'hosted CI';

/** A configured check as the page shows it: its tool is the command as configured, never a guess. */
export interface RuleCheckFact {name:string;kind:CheckKind;tier:'fast'|'full';tool:string;
  /** The package script an `npm run x` (pnpm, yarn) or `npm test` wrapper runs, and its line in package.json. */
  scriptName?:string;script?:string;
  coverage?:{minLines?:number};mutation?:{maxSurvivors:number};
  /** The fingerprint of the command as configured now (#1359). */
  command?:string}
/** An invariant file of docs/invariants (or ARCHITECTURE.md for the numbered invariants): its `# Title` and first intro line. */
export interface RuleAreaFact {file:string;title?:string;purpose?:string}
/** One commit that changed the invariants: what it added, edited and removed, by invariant ID (numbered invariants by number). */
export interface RuleChangeFact {at:string;commit:string;subject:string;added:string[];edited:string[];removed:string[]}
export interface RulesFacts {
  project:string;now:number;
  /** The invariants at the target branch's tip, as the Developer receives them. */
  rules:Invariant[];
  areas:RuleAreaFact[];
  /** The `check:` lines of each invariant file, as written. */
  checkLines?:Record<string,string[]>;
  /** Reader warnings about the invariant files (numbering gaps, unreadable files). */
  warnings:string[];
  /** Invariants (by number) whose scope is unreadable or names nothing in the repository: they apply to every change. */
  scopeTypos:number[];
  checks:RuleCheckFact[];
  /** Contract coverage by invariant ID, when the project keeps .factory/contract.yaml. */
  contract?:{id:string;status:'proven'|'pending'|'missing';tag?:string;result?:RuleBinding['result']}[];
  changes:RuleChangeFact[];
  /** package.json scripts per delivered commit, for the Deliveries tab's tool lines. */
  scriptsAt?:Record<string,Record<string,string>>;
  view:Pick<DashboardView,'running'|'needsYou'|'history'>;
}

export interface RuleCell {delivery:string;mark:RuleMark;evidence?:string}
export interface RuleBinding {
  name:string;kind?:CheckKind;tier?:RuleCheckFact['tier'];tool?:string;script?:string;
  tag?:string;result?:'passed'|'failed'|'not-run'|'unavailable';
  /** Its last run on a delivered ticket (`on`). Work still open, or never delivered, says nothing about the code that is there. */
  lastRun?:{at?:string;result:'passed'|'failed';runMs?:number;on:string};
}
export interface RuleRow {
  id:string;name:string;index:number;area:string;text:string;title:string;scope?:string[];scopeTypo?:true;
  enforcement:RuleEnforcement;
  bindings:RuleBinding[];
  /** What the invariant's own `check:` lines name. Nothing reads or runs them, so they have no result. */
  notes:string[];
  /** First binding for older dashboard clients. */
  check?:RuleBinding;
  cells:RuleCell[];
  /** Deliveries in the window that the invariant applied to, and how many of them it sent back. */
  applied:number;sentBack:number;
  changes:RuleChange[];
}
export interface RuleArea {file:string;name:string;purpose?:string;prefixes:string[];rules:RuleRow[]}
export interface DeliveryCheckRow {name:string;kind:CheckKind;tier:'fast'|'full';tool:string;script?:string;
  result:'passed'|'fixed'|'flaky'|'failed'|'not run';round?:number;runMs?:number}
export interface RuleDelivery {
  key:string;goal:string;ticket:string;label:string;title:string;deliveredAt:string;rounds:number;
  rules:{id:string;name:string;mark:RuleMark;evidence?:string}[];
  checks:DeliveryCheckRow[];
  coverage:{lines:number|null;minimum?:number;format?:string}|'not configured'|'not recorded';
  mutation:{survivors:number;maxSurvivors?:number}|'not configured'|'not recorded';
  /** The worst result of the project's property tests, which are checks of their own (#1173). */
  property:DeliveryCheckRow['result']|'not configured';
}
export interface RuleChange {at:string;rule:string;what:string;why:string;commit?:string;ticket?:string}
export interface CheckStat {name:string;kind:CheckKind;tier:'fast'|'full';tool:string;script?:string;proves?:string;
  /** The title of the invariant it is linked to. */
  invariant?:string;
  /** Its newest recorded result, also from before the window or on work still open. */
  last?:'passed'|'failed';
  /** Each time it ran in the window, a repeat on the same code included: how often it ended as failed, and how often a failure did not repeat. */
  tried:{times:number;failed:number;unsteady:number};
  runs:number;failures:number;flaky:number;typicalMs?:number}
export interface RulesView {
  project:string;asOf:string;windowDays:number;
  summary:{rules:number;areas:number;check:number;pending:number;verifier:number;sentBack:number;worth:number};
  warnings:string[];
  columns:{key:string;label:string;deliveredAt:string}[];
  areas:RuleArea[];
  deliveries:RuleDelivery[];
  health:{
    deliveries:number;sentBack:number;
    weeks:{from:string;to:string;sentBack:number}[];
    caughtBy:{checks:number;verifier:number};
    bars:{id:string;name:string;applied:number;sentBack:number;scopeTypo?:true}[];
    worth:{id:string;name:string;applied:number;sentBack:number}[];
    quiet:{id:string;name:string;applied:number}[];
    untested:{id:string;name:string}[];
    checks:CheckStat[];
    coverage:{week:string;lines:number;minimum?:number}[];
    mutation:{day:string;survivors:number;maxSurvivors?:number}[];
  };
  changes:RuleChange[];
}

const ruleId=(rule:Invariant)=>rule.id??String(rule.index);
export const ruleDisplayName=(rule:Pick<Invariant,'id'|'index'>)=>rule.id??'Invariant '+rule.index;
const plain=(text:string)=>text.replace(/\*\*/g,'').replace(/\s+/g,' ').trim();
/** The invariant text without its leading bold ID or title. */
function ruleText(rule:Invariant,lines:readonly string[]=[]):{title:string;text:string;notes:string[]}{
  const bold=/^\*\*([^*]+?)\*\*\s*/.exec(rule.rule.trim());
  // The reader joined the invariant's lines; its file's own `check:` lines, longest first, say exactly what to take out again.
  let rest=' '+plain(bold?rule.rule.trim().slice(bold[0].length):rule.rule)+' ';
  const found:{at:number;note:string}[]=[];
  for(const line of lines.map(plain).toSorted((a,b)=>b.length-a.length)){
    const at=rest.indexOf(` ${line} `);
    // Spaces of the same length keep every other place as it was, so the notes stay in their order.
    if(at>=0){found.push({at,note:line.replace(/^check:\s*/,'')});rest=rest.slice(0,at)+' '.repeat(line.length+1)+rest.slice(at+line.length+1);}
  }
  rest=plain(rest);
  const notes=found.toSorted((a,b)=>a.at-b.at).map(item=>item.note);
  if(rule.id)return {title:rest.split(/(?<=[.!?])\s/)[0]!.replace(/\.$/,''),text:rest,notes};
  const title=bold?.[1]?.replace(/\.$/,'').trim()??rest.split(/(?<=[.!?])\s/)[0]!.replace(/\.$/,'');
  return {title,text:bold?`${title}. ${rest}`.trim():rest,notes};
}
/** A configured check links to an invariant when it is named after the invariant: its ID (or `Invariant N`, or the older `Rule N`, for a numbered invariant), exactly or followed by a space and words. */
export const checkProves=(check:string,rule:Pick<Invariant,'id'|'index'>)=>(rule.id?[rule.id]:['Invariant '+rule.index,'Rule '+rule.index])
  .some(name=>check===name||check.startsWith(name+' '));

const median=(values:number[])=>{
  const sorted=values.toSorted((a,b)=>a-b),upper=Math.floor(sorted.length/2);
  return sorted.length?Math.round((sorted[upper]!+sorted[Math.floor((sorted.length-1)/2)]!)/2):undefined;
};
const titleCase=(text:string)=>text.replace(/[-_]+/g,' ').replace(/^\w/,letter=>letter.toUpperCase());

interface Ticket {goal:GoalView;outcome:OutcomeView}
/** Each ticket of the project once. */
function projectTickets(view:RulesFacts['view'],project:string):Ticket[]{
  const goals=[...view.running??[],...view.needsYou??[],...view.history??[]].filter(goal=>goal.project===project&&!goal.draft);
  const seen=new Set<string>(),tickets:Ticket[]=[];
  for(const goal of goals)for(const outcome of goal.outcomes??[]){
    const key=JSON.stringify([goal.id,outcome.key]);
    if(seen.has(key))continue;
    seen.add(key);
    tickets.push({goal,outcome});
  }
  return tickets;
}
const reviewSteps=(outcome:OutcomeView)=>(outcome.pipeline??[]).filter(step=>step.verdict);
/** Check runs in pipeline order with the review round (1-based) each ran in. */
function runsOf(outcome:OutcomeView):{run:CheckRunView;round:number;step:StepView}[]{
  let round=1;
  const runs:{run:CheckRunView;round:number;step:StepView}[]=[];
  for(const step of outcome.pipeline??[]){
    for(const run of step.checkRuns??[])if(run.repeat!=='on the old version')runs.push({run,round,step});
    // remoteCiSteps emits one step per configured CI name. A finished step without a verdict is not a pass.
    if(step.name.startsWith('CI · ')&&(step.ciPassed||step.state==='failed')){
      runs.push({run:{name:step.name.slice('CI · '.length),phase:'candidate',result:step.ciPassed?'passed':'failed'},round,step});
    }
    if(step.verdict||step.checkRuns?.some(item=>item.result==='failed'))round++;
  }
  return runs;
}

function markOf(rule:Invariant,outcome:OutcomeView,checks:readonly RuleBinding[]):{mark:RuleMark;evidence?:string;by?:'check'|'verifier'}{
  const reviews=reviewSteps(outcome);
  const reports=reviews.flatMap((step,round)=>(step.verdict!.invariants??[]).filter(item=>item.index===rule.index)
    .map(item=>({item,round:round+1,pass:step.verdict!.pass,last:round===reviews.length-1})));
  const final=outcome.invariants?.find(item=>item.index===rule.index)??reports.at(-1)?.item;
  // A failure of a check this ticket marked flaky passed on a plain re-run: nothing was sent back.
  const failedCheck=checks.length?runsOf(outcome).find(({run})=>run.result==='failed'&&
    !outcome.checkTime?.flaky.includes(run.name)&&checks.some(check=>!check.tag&&check.name===run.name)):undefined;
  // An invariant reported changed in a round the Verifier rejected, before a later round, was sent back like a violation.
  const violated=reports.find(({item,pass,last})=>item.status==='violated'||item.status==='changed'&&!pass&&!last);
  if(final?.status==='changed')return {mark:'changed',...(final.evidence?{evidence:final.evidence}:{})};
  if(failedCheck)return {mark:'sent-back',by:'check',evidence:`${failedCheck.run.name} failed in round ${failedCheck.round}.`+
    (violated?.item.evidence?' Verifier: '+violated.item.evidence:'')};
  if(violated)return {mark:'sent-back',by:'verifier',evidence:`Round ${violated.round}: the Verifier found it violated.`+(violated.item.evidence?' '+violated.item.evidence:'')};
  if(final)return {mark:'held',...(final.evidence?{evidence:final.evidence}:{})};
  const out=[...reviews.flatMap(step=>step.verdict!.outOfScope??[]),...outcome.invariantsOutOfScope??[]].some(item=>item.id?item.id===rule.id:item.index===rule.index);
  return {mark:out?'not-touched':'not-recorded'};
}

function checkResult(outcome:OutcomeView,check:RuleCheckFact):Pick<DeliveryCheckRow,'result'|'round'|'runMs'>{
  const runs=runsOf(outcome).filter(({run})=>run.name===check.name&&['passed','failed'].includes(run.result));
  if(!runs.length)return {result:'not run'};
  const last=runs.at(-1)!,failed=runs.find(({run})=>run.result==='failed');
  const runMs=last.run.runMs!==undefined?{runMs:last.run.runMs}:{};
  if(last.run.result==='failed')return {result:'failed',...runMs};
  if(outcome.checkTime?.flaky.includes(check.name))return {result:'flaky',...runMs};
  return failed?{result:'fixed',round:failed.round,...runMs}:{result:'passed',...runMs};
}

/** The script line a package-script wrapper runs: from package.json at the delivered commit, else at the target's tip. */
const scriptLine=(check:RuleCheckFact,scripts:Record<string,string>|undefined)=>{
  const script=check.scriptName?scripts?.[check.scriptName]:undefined;
  return script!==undefined?{script}:check.script?{script:check.script}:{};
};

/** The Invariants section's view for one project. */
export function rulesView(facts:RulesFacts):RulesView{
  const {now}=facts,windowStart=now-RULES_WINDOW_DAYS*DAY;
  const inWindow=(at:string|undefined)=>{const time=Date.parse(at??'');return time>windowStart&&time<=now;};
  const tickets=projectTickets(facts.view,facts.project);
  const delivered=tickets.filter(({outcome})=>outcome.state==='delivered'&&outcome.deliveredAt)
    .sort((a,b)=>Date.parse(b.outcome.deliveredAt!)-Date.parse(a.outcome.deliveredAt!));
  const recent=delivered.filter(({outcome})=>inWindow(outcome.deliveredAt));
  const typos=new Set(facts.scopeTypos);
  const contract=new Map((facts.contract??[]).map(item=>[item.id,item]));
  // Work without a tracker item goes by its title: its key is internal, and the same word for every single-ticket goal.
  const label=(outcome:OutcomeView)=>outcome.ticket?.label??outcome.title;
  // A check's latest result is the last run on the newest delivery that has one. A failure that the ticket marked flaky passed on a plain re-run.
  // `command` is what that run ran: a result of another command says nothing about the check as it is now (#1359).
  type LastRun=NonNullable<RuleBinding['lastRun']>;
  const lastRuns=new Map<string,{shown:LastRun;command?:string}>();
  for(const {outcome} of delivered){
    const own=new Map<string,{shown:LastRun;command?:string}>();
    for(const {run,step} of runsOf(outcome))if(run.result==='passed'||run.result==='failed'&&!outcome.checkTime?.flaky.includes(run.name))
      own.set(run.name,{shown:{at:step.end??step.at,result:run.result,on:label(outcome),...(run.runMs!==undefined?{runMs:run.runMs}:{})},
        ...(run.command?{command:run.command}:{})});
    for(const [name,run] of own)if(!lastRuns.has(name))lastRuns.set(name,run);
  }
  const deliveryKey=({goal,outcome}:Ticket)=>goal.id+'/'+outcome.key;

  // Changes: commits to the invariant files, plus `changed` verdicts and the owner decision behind them.
  const byCommit=new Map(delivered.flatMap(ticket=>ticket.outcome.commit?.sha?[[ticket.outcome.commit.sha,label(ticket.outcome)] as const]:[]));
  const ticketOf=(commit:string)=>[...byCommit].find(([sha])=>sha.startsWith(commit)||commit.startsWith(sha))?.[1];
  const changes:RuleChange[]=[];
  for(const change of facts.changes){
    const ticket=ticketOf(change.commit);
    const add=(rule:string,what:string)=>changes.push({at:change.at,rule,what,why:change.subject,commit:change.commit.slice(0,12),...(ticket?{ticket}:{})});
    for(const rule of change.added)add(rule,'Added.');
    for(const rule of change.edited)add(rule,'Edited.');
    for(const rule of change.removed)add(rule,'Removed.');
  }
  const named=new Map(facts.rules.map(rule=>[rule.index,rule]));
  for(const ticket of delivered)for(const item of ticket.outcome.invariants??[]){
    if(item.status!=='changed')continue;
    const rule=named.get(item.index),decision=ticket.outcome.decisions?.findLast(entry=>entry.status==='active');
    const id=rule?ruleId(rule):String(item.index),at=ticket.outcome.deliveredAt!;
    if(changes.some(change=>change.rule===id&&change.ticket===label(ticket.outcome)))continue;
    changes.push({at,rule:id,what:'Changed by this delivery'+(decision?' with your decision.':'.'),
      why:decision?.title??item.evidence??'The Verifier reported the invariant changed.',ticket:label(ticket.outcome)});
  }
  changes.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));

  const rows:RuleRow[]=facts.rules.map(rule=>{
    const id=ruleId(rule),{title,text,notes}=ruleText(rule,facts.checkLines?.[rule.source??'ARCHITECTURE.md']);
    const covered=rule.id?contract.get(rule.id):undefined;
    const bindings:RuleBinding[]=facts.checks.filter(check=>checkProves(check.name,rule)).map(check=>{
      const newest=lastRuns.get(check.name),changed=!!newest?.command&&!!check.command&&newest.command!==check.command;
      const lastRun=changed?undefined:newest?.shown;
      const receipt=!changed&&covered&&!covered.tag&&covered.status==='proven'&&check.name===covered.id;
      return {name:check.name,kind:check.kind,tier:check.tier,tool:check.tool,...scriptLine(check,undefined),
        ...(lastRun?{lastRun}:receipt?{result:'passed' as const}:{})};
    });
    if(covered?.tag)bindings.push({name:'Tests tagged '+covered.tag,tag:covered.tag,
      result:covered.result??(covered.status==='proven'?'passed':undefined)});
    const enforcement:RuleEnforcement=!bindings.length?'verifier':
      bindings.every(item=>(item.lastRun?.result??item.result)==='passed')?'check':'pending';
    const marks=delivered.map(ticket=>({ticket,...markOf(rule,ticket.outcome,bindings)}));
    const windowed=marks.filter(({ticket})=>inWindow(ticket.outcome.deliveredAt));
    return {id,name:ruleDisplayName(rule),index:rule.index,area:rule.source??'ARCHITECTURE.md',title,text,
      ...(rule.scope?{scope:rule.scope}:{}),...(typos.has(rule.index)?{scopeTypo:true as const}:{}),
      enforcement,bindings,notes,...(bindings[0]?{check:bindings[0]}:{}),
      cells:marks.slice(0,RULE_COLUMNS).map(({ticket,mark,evidence})=>({delivery:deliveryKey(ticket),mark,...(evidence?{evidence}:{})})),
      applied:windowed.filter(({mark})=>mark==='held'||mark==='sent-back'||mark==='changed').length,
      sentBack:windowed.filter(({mark})=>mark==='sent-back').length,
      changes:changes.filter(change=>change.rule===id)};
  });
  const byRule=new Map(rows.map(row=>[row.index,row]));

  const areas:RuleArea[]=[];
  for(const row of rows){
    let area=areas.find(item=>item.file===row.area);
    if(!area){
      const fact=facts.areas.find(item=>item.file===row.area);
      const stem=row.area.replace(/^.*\//,'').replace(/\.md$/i,'');
      area={file:row.area,name:row.area==='ARCHITECTURE.md'?'Project-wide':fact?.title??titleCase(stem),
        purpose:row.area==='ARCHITECTURE.md'?'Numbered invariants in ARCHITECTURE.md; each applies to every change unless it names a scope.':fact?.purpose,
        prefixes:[],rules:[]};
      areas.push(area);
    }
    const prefix=/^(.*)-\d+$/.exec(row.id)?.[1];
    if(prefix&&!area.prefixes.includes(prefix))area.prefixes.push(prefix);
    area.rules.push(row);
  }
  // Named areas first, in file order; the project-wide numbered invariants last.
  areas.sort((a,b)=>Number(a.file==='ARCHITECTURE.md')-Number(b.file==='ARCHITECTURE.md')||a.file.localeCompare(b.file));

  const deliveries:RuleDelivery[]=delivered.slice(0,DELIVERY_ROWS).map(ticket=>{
    const {outcome,goal}=ticket,commit=outcome.commit?.sha;
    const scripts=commit?facts.scriptsAt?.[commit]:undefined;
    const ruleMarks=facts.rules.map(rule=>{
      const row=byRule.get(rule.index)!,cell=markOf(rule,outcome,row.bindings);
      return {id:row.id,name:row.name,mark:cell.mark,...(cell.evidence?{evidence:cell.evidence}:{})};
    }).filter(item=>item.mark!=='not-touched'&&item.mark!=='not-recorded');
    const runs=runsOf(outcome);
    const measured=(key:'coverage'|'mutation')=>runs.filter(({run})=>run.measured?.[key]!==undefined).at(-1)?.run.measured;
    const coverageCheck=facts.checks.find(check=>check.kind==='coverage'),mutationCheck=facts.checks.find(check=>check.kind==='mutation');
    const coverage=measured('coverage')?.coverage,mutation=measured('mutation')?.mutation;
    const checks=facts.checks.map(check=>({name:check.name,kind:check.kind,tier:check.tier,tool:check.tool,...scriptLine(check,scripts),...checkResult(outcome,check)}));
    const propertyResults=checks.filter(check=>check.kind==='property test').map(check=>check.result);
    return {key:deliveryKey(ticket),goal:goal.id,ticket:outcome.key,label:label(outcome),title:outcome.title,deliveredAt:outcome.deliveredAt!,
      // A change sent back before its first review took a round too.
      rounds:Math.max((outcome.rounds??0)+1,outcome.reviewRounds??reviewSteps(outcome).length),rules:ruleMarks,
      checks,property:(['failed','flaky','fixed','passed','not run'] as const).find(result=>propertyResults.includes(result))??'not configured',
      coverage:coverage?{lines:coverage.lines,...(coverage.minimum!==undefined?{minimum:coverage.minimum}:coverageCheck?.coverage?.minLines!==undefined?{minimum:coverageCheck.coverage.minLines}:{}),
        ...(coverage.format?{format:coverage.format}:{})}:outcome.coverage==='not configured'||!coverageCheck?'not configured':'not recorded',
      mutation:mutation?{survivors:mutation.survivors,...(mutationCheck?.mutation?{maxSurvivors:mutationCheck.mutation.maxSurvivors}:{})}
        :outcome.mutation==='not configured'||!mutationCheck?'not configured':'not recorded'};
  });

  // Health: the window's sums, per week and per invariant.
  const sentBackEvents=recent.flatMap(ticket=>facts.rules.flatMap(rule=>{
    const cell=markOf(rule,ticket.outcome,byRule.get(rule.index)!.bindings);
    return cell.mark==='sent-back'?[{at:ticket.outcome.deliveredAt!,by:cell.by!}]:[];
  }));
  const weeks=Array.from({length:Math.ceil(RULES_WINDOW_DAYS/7)},(_,index)=>{
    const to=now-index*7*DAY,from=Math.max(windowStart,to-7*DAY);
    return {from:new Date(from).toISOString(),to:new Date(to).toISOString(),
      sentBack:sentBackEvents.filter(event=>{const time=Date.parse(event.at);return time>from&&time<=to;}).length};
  }).reverse();
  const quiet=rows.filter(row=>row.applied>=QUIET_RULE_MINIMUM&&row.sentBack===0&&!row.scopeTypo);
  const checkStats:CheckStat[]=facts.checks.map(check=>{
    const runs=tickets.flatMap(({outcome})=>runsOf(outcome).filter(({run,step})=>run.name===check.name&&
      (run.result==='passed'||run.result==='failed')&&inWindow(step.end??step.at??outcome.deliveredAt??outcome.since))
      .map(item=>({...item,flaky:outcome.checkTime?.flaky.includes(check.name)===true})));
    // The repeats of one step on the same code are one try, which the last of them decides.
    const tries=tickets.flatMap(({outcome})=>(outcome.pipeline??[]).flatMap(step=>[...new Set(step.checkRuns?.map(run=>run.phase))].flatMap(phase=>{
      const results=(step.checkRuns??[]).filter(run=>run.name===check.name&&run.phase===phase&&run.repeat!=='on the old version'&&(run.result==='passed'||run.result==='failed')).map(run=>run.result as 'passed'|'failed');
      const at=step.end??step.at??outcome.deliveredAt??outcome.since,result=results.at(-1);
      return result?[{at,time:Date.parse(at??'')||0,result,failed:results.includes('failed')}]:[];
    })));
    const last=tries.reduce<(typeof tries)[number]|undefined>((newest,item)=>newest&&newest.time>item.time?newest:item,undefined);
    const recentTries=tries.filter(({at})=>inWindow(at));
    const ci=check.kind==='hosted CI'?recent.filter(({outcome})=>checkResult(outcome,check).result!=='not run'):[];
    const proves=facts.rules.find(rule=>checkProves(check.name,rule));
    const times=runs.flatMap(({run})=>run.runMs!==undefined?[run.runMs]:[]);
    const typicalMs=median(times);
    return {name:check.name,kind:check.kind,tier:check.tier,tool:check.tool,...scriptLine(check,undefined),...(proves?{proves:ruleDisplayName(proves),invariant:byRule.get(proves.index)!.title}:{}),...(last?{last:last.result}:{}),
      tried:{times:recentTries.length,failed:recentTries.filter(({result})=>result==='failed').length,unsteady:recentTries.filter(({result,failed})=>failed&&result==='passed').length},
      runs:check.kind==='hosted CI'?ci.length:runs.length,
      failures:check.kind==='hosted CI'?ci.filter(({outcome})=>checkResult(outcome,check).result==='failed').length:runs.filter(({run,flaky})=>run.result==='failed'&&!flaky).length,
      flaky:recent.filter(({outcome})=>outcome.checkTime?.flaky.includes(check.name)).length,
      ...(typicalMs!==undefined?{typicalMs}:{})};
  });
  const measurements=(key:'coverage'|'mutation')=>tickets.flatMap(({outcome})=>runsOf(outcome).flatMap(({run,step})=>{
    const value=run.measured?.[key],at=step.end??step.at??outcome.deliveredAt;
    return value!==undefined&&at&&inWindow(at)?[{at,value}]:[];
  })).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  const coverageMinimum=facts.checks.find(check=>check.kind==='coverage')?.coverage?.minLines;
  const coverageWeeks=new Map<string,number>();
  for(const {at,value} of measurements('coverage')){
    const week=weeks.find(item=>Date.parse(at)>Date.parse(item.from)&&Date.parse(at)<=Date.parse(item.to));
    const lines=(value as {lines:number|null}).lines;
    if(week&&lines!==null)coverageWeeks.set(week.from,lines);
  }
  const mutationDays=new Map<string,number>();
  for(const {at,value} of measurements('mutation'))mutationDays.set(at.slice(0,10),(value as {survivors:number}).survivors);
  const maxSurvivors=facts.checks.find(check=>check.kind==='mutation')?.mutation?.maxSurvivors;
  const worth=rows.filter(row=>row.sentBack>=WORTH_A_CHECK_MINIMUM);
  const orphanChecks=facts.checks.filter(check=>/^(?:(?:Invariant|Rule) \d+|[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+)(?: |$)/.test(check.name)&&
    !facts.rules.some(rule=>checkProves(check.name,rule)));
  const count=(kind:RuleEnforcement)=>rows.filter(row=>row.enforcement===kind).length;
  return {project:facts.project,asOf:new Date(now).toISOString(),windowDays:RULES_WINDOW_DAYS,
    summary:{rules:rows.length,areas:areas.length,check:count('check'),pending:count('pending'),verifier:count('verifier'),
      sentBack:sentBackEvents.length,worth:worth.length},
    warnings:[...facts.warnings,...orphanChecks.map(check=>`No matching invariant for check name: ${check.name}.`),...[...contract.keys()].filter(id=>!facts.rules.some(rule=>rule.id===id))
      .map(id=>`Contract entry ${id} has no matching named architecture invariant.`)],
    columns:delivered.slice(0,RULE_COLUMNS).map(ticket=>({key:deliveryKey(ticket),label:label(ticket.outcome),deliveredAt:ticket.outcome.deliveredAt!})),
    areas,deliveries,
    health:{deliveries:recent.length,sentBack:sentBackEvents.length,weeks,
      caughtBy:{checks:sentBackEvents.filter(event=>event.by==='check').length,verifier:sentBackEvents.filter(event=>event.by==='verifier').length},
      bars:rows.filter(row=>row.applied>0).sort((a,b)=>b.sentBack-a.sentBack||b.applied-a.applied||a.id.localeCompare(b.id))
        .map(row=>({id:row.id,name:row.name,applied:row.applied,sentBack:row.sentBack,...(row.scopeTypo?{scopeTypo:true as const}:{})})),
      worth:worth.map(row=>({id:row.id,name:row.name,applied:row.applied,sentBack:row.sentBack})),
      quiet:quiet.map(row=>({id:row.id,name:row.name,applied:row.applied})),
      untested:rows.filter(row=>row.applied===0).map(row=>({id:row.id,name:row.name})),
      checks:checkStats,
      coverage:[...coverageWeeks].map(([week,lines])=>({week,lines,...(coverageMinimum!==undefined?{minimum:coverageMinimum}:{})})),
      mutation:[...mutationDays].map(([day,survivors])=>({day,survivors,...(maxSurvivors!==undefined?{maxSurvivors}:{})}))},
    changes};
}
