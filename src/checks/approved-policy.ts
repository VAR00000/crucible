import {addedRules} from '../contracts/changed-rules.ts';
import {committedInvariants,committedRules,invariantTitle} from './architecture.ts';
import {ownerChangedRules,ownerRulings} from './findings-ledger.ts';
import {ruleText,type RuleChanges} from './rule-changes.ts';
import {isArchitectureRecord,suppliedAssignment,suppliedInvariants,type Invariant} from './invariant-verdict.ts';
import type {GitProject} from '../contracts/invocation.ts';

/** The policy files that no approval lets a ticket change on a delivery branch: the project file, the house rules and coverage baselines. */
export const fixedPolicyFiles=({delivery}:Pick<GitProject,'delivery'>):string[]=>
  (delivery?.policyFiles??[]).filter(file=>file!=='docs/invariants'&&!isArchitectureRecord(file));
/** Said before the work, so that no plan or ticket asks for what the delivery branch refuses. */
export const fixedPolicyRule=(target:string)=>`They stay as they are on ${target}. A change of one of them needs its own ticket that delivers to ${target}.`;

/** Why a plan cannot be built on its delivery branch, or undefined. */
export function plannedPolicyChange(documents:readonly {path:string}[],{files,target}:{files:readonly string[];target:string}):string|undefined{
  const fixed=new Set(files.map(file=>file.toLowerCase())),named=documents.map(({path})=>path.replaceAll('\\','/')).filter(path=>fixed.has(path.toLowerCase()));
  if(named.length)return `\`documents\` holds ${[...new Set(named)].join(', ')}, and this work goes to a delivery branch. `+fixedPolicyRule(target)+
    ' Take it out of this plan, and tell the owner in `message` if the work cannot be done without it.';
}

/** What a ticket may change in the recorded architecture: rules by number, new ones that the owner wrote out, and the documents agreed at intake. */
export interface PolicyApproval {rules:number[];added:string[];documents:string[]}

/** Read from every input that one ticket's Developer got: a correction turn can hold only the correction. */
export function policyApproval(inputs:readonly (string|undefined)[],cwd:string,base:string):PolicyApproval{
  const approval:PolicyApproval={rules:[],added:[],documents:[]},invariants=committedInvariants(cwd,base);
  for(const input of inputs){
    const assignment=suppliedAssignment(input),{commit}=(assignment?.seededDocuments??{}) as {commit?:string};
    approval.rules.push(...suppliedInvariants(assignment).changesDecision,...ownerChangedRules(input,invariants));
    approval.added.push(...ownerRulings(input).flatMap(addedRules));
    if(commit)approval.documents.push(commit);
  }
  return approval;
}

const flat=(text:string)=>text.replace(/[*`"“”]/g,'').replace(/\s+/g,' ').trim().toLowerCase();

/**
 * The changes of one rules document that nobody approved (#1461). Approved is a rule that the ticket may change, as its one counterpart in
 * the candidate, and a new rule whose whole text the owner wrote out. Nothing outside the rules is approved that way, but
 * the headings that a first rule needs.
 */
export function unapprovedChanges(cwd:string,versions:{base:string;candidate:string;/** Where the approval's numbers hold. */ticket:string},file:string,changes:RuleChanges,{rules,added}:PolicyApproval):string[]{
  const before=committedRules(cwd,versions.base).invariants,after=committedRules(cwd,versions.candidate);
  if(after.moduleError)return [after.moduleError];
  const ticket=versions.ticket===versions.base?before:committedRules(cwd,versions.ticket).invariants,own=ticket.filter(item=>rules.includes(item.index));
  const titled=(items:readonly Invariant[],rule:Invariant)=>items.filter(item=>!item.id&&invariantTitle(item).title===invariantTitle(rule).title);
  /**
   * The approved rule in another version: with the same text, else the changed one of the same title, if as many of them
   * changed in both.
   * One with a new title is the rule under the old number, unless it was there already as another rule.
   */
  const counterpart=(rule:Invariant,items:readonly Invariant[]):Invariant|undefined=>{
    if(items===ticket)return rule;
    const same=items.find(item=>ruleText(item)===ruleText(rule));
    if(same||rule.id)return same??items.find(item=>item.id===rule.id);
    const changed=(from:readonly Invariant[],to:readonly Invariant[])=>titled(from,rule).filter(item=>!to.some(known=>ruleText(known)===ruleText(item)));
    const mine=changed(ticket,items),there=changed(items,ticket);
    if(there.length)return there.length===mine.length?there[mine.indexOf(rule)]:undefined;
    return items===before?undefined:items.find(item=>item.index===rule.index&&!item.id&&![ticket,before].some(known=>titled(known,item).length));
  };
  const texts=(items:readonly Invariant[])=>new Set(own.flatMap(rule=>{const found=counterpart(rule,items);return found?[ruleText(found)]:[];}));
  const old=texts(before),now=texts(after.invariants),written=new Set(added.map(flat));
  // The first rules of a file need a heading to stand under, and a new file may start with a title.
  const heading=(line:string,at:number)=>changes.rules.added.length>0&&(!!changes.fresh&&/^#{2,3} Invariants$/.test(line)||changes.fresh==='file'&&at===0&&/^# \S.{0,80}$/.test(line));
  const unnamed=(text:string)=>flat(text.replace(/^\*\*[A-Z][A-Z0-9-]*-\d+\*\* /,''));
  return [...changes.rules.removed.filter(text=>!old.has(text)).map(text=>'removed: '+text),
    ...changes.rules.added.filter(text=>!now.has(text)&&!written.has(flat(text))&&!written.has(unnamed(text))),
    ...changes.lines.removed.map(text=>'removed: '+text),...changes.lines.added.filter((line,at)=>!heading(line,at)),
    ...(changes.moved?['rules or lines stand in another order']:[])];
}
