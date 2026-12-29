import {againAnswer,questionKinds} from '../../src/contracts/owner-question.ts';
import {waitAnswers,waitKinds} from '../../src/contracts/owner-wait.ts';
import {planningAnswers,planningKinds} from '../../src/state/planning-question.ts';

/** The open questions of tickets and goals on the dashboard. */
export const openQuestions=view=>[...new Map([...view.needsYou,...view.running].map(goal=>[goal.id,goal])).values()].flatMap(goal=>[
  ...goal.aggregateHold?[{goal,question:goal.aggregateHold}]:[],
  ...(goal.outcomes??[]).flatMap(outcome=>outcome.asks?[{goal,outcome,question:outcome.asks}]:[])]);

/**
 * Whether the owner can give exactly the answers that the shared record lists (#1357). `met` counts the kinds of question that were seen, so a
 * run can say which of them real work raised. `other` is a stop without a kind of its own: a run reports it, and it may need one.
 */
export function questionProblems(view,met={}){
  return openQuestions(view).flatMap(({goal,outcome,question})=>{
    const {kind}=question.cause,problems=[],name=`${goal.id} ${outcome?.key??'as a whole'} asks ${question.id} (${kind})`;
    (met[kind]??=new Set()).add(goal.id+question.id);
    if(!questionKinds.includes(kind))problems.push(`${name}: this kind of question is not on the list`);
    // A pause holds its questions back until the work goes on.
    const need=goal.paused||goal.state==='unknown'?undefined:(goal.needs??(goal.need?[goal.need]:[])).find(item=>item.id===question.id&&!item.answered);
    if(!need||need.kind==='approval')return problems;
    const offered=action=>need.suggestions.filter(item=>item.action===action);
    if(!!againAnswer(question)!==!!offered('recheck').length)problems.push(`${name}: the page ${offered('recheck').length?'offers a Re-check that is refused':'hides its Re-check'}`);
    const listed=(question.ask?.suggestions??[]).map(item=>item.id);
    for(const item of offered('amend'))if(!listed.includes(item.answer))problems.push(`${name}: the page offers "${item.label}", which the question does not list`);
    if(!need.suggestions.some(item=>item.action==='compose'))problems.push(`${name}: the page gives the owner no way to say something of their own`);
    return problems;
  });
}

/** The same for what a request asks before or beside its work: the page offers each way that the record lists, and no other. */
export function planningProblems(view,met={}){
  return [...new Map([...view.drafts,...view.needsYou,...view.running].map(goal=>[goal.id,goal])).values()].filter(goal=>goal.planningQuestion).flatMap(goal=>{
    const asks=goal.planningQuestion,{kind}=asks.cause,problems=[],name=`${goal.id} asks (${kind})`;
    (met[kind]??=new Set()).add(goal.id+(asks.hold??''));
    if(!planningKinds.includes(kind))problems.push(`${name}: this kind of question is not on the list`);
    const need=(goal.needs??(goal.need?[goal.need]:[])).find(item=>item.kind==='question'||goal.state==='question');
    if(!need)return [...problems,...goal.paused?[]:[`${name}: the page does not show it`]];
    const listed=new Set(planningAnswers(asks).map(answer=>answer.way)),shows={start:'start','start-again':'retry','build-as-is':'dispatch-as-is',words:'answer',discard:'discard'};
    for(const [way,action] of Object.entries(shows)){
      const offered=need.suggestions.some(item=>item.action===action);
      // Building it as it is described also needs the repository at hand.
      if(offered!==listed.has(way)&&!(way==='build-as-is'&&!offered))problems.push(`${name}: the page ${offered?'offers':'hides'} "${way}"`);
    }
    return problems;
  });
}

/** The same for everything else that waits (#1357): each card says what it is, and offers each way that the record lists, and no other. */
export function waitProblems(view,met={}){
  return [...new Map([...view.needsYou,...view.running].map(goal=>[goal.id,goal])).values()].flatMap(goal=>(goal.needs??(goal.need?[goal.need]:[])).filter(need=>!need.answered).flatMap(need=>{
    const name=`${goal.id} ${need.outcome??'as a whole'} waits (${need.wait?.kind??need.kind})`;
    if(!need.wait)return goal.planningQuestion||need.kind==='owner-decision'||need.kind==='re-check'||need.kind==='re-planning'?[]:[`${name}: the card does not say what waits`];
    const {kind}=need.wait,shows={recheck:'recheck',retry:'retry','continue-dependants':'continue-dependants',dismiss:'dismiss'};
    (met[kind]??=new Set()).add(goal.id+(need.outcome??''));
    if(!waitKinds.includes(kind))return [`${name}: this kind of wait is not on the list`];
    const listed=waitAnswers(need.wait).map(answer=>answer.way);
    return Object.entries(shows).flatMap(([way,action])=>{
      const offered=need.suggestions.some(item=>item.action===action);
      return offered===listed.includes(way)?[]:[`${name}: the page ${offered?'offers':'hides'} "${way}"`];
    });
  }));
}

/** The kinds that a run did not raise, so its report says what it does not prove. */
export const kindsNotMet=met=>[...questionKinds,...planningKinds,...waitKinds].filter(kind=>!met[kind]);
