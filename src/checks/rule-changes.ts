import {rulesOfFile} from './architecture.ts';
import type {Invariant} from './invariant-verdict.ts';

interface Changed {readonly added:readonly string[];readonly removed:readonly string[]}
/**
 * What differs between two versions of a rules document: whole rules, each with its scope and without its number, and the lines outside
 * every rule. A rule is compared as Crucible reads it, so one that is moved out of its section or put into a code fence is a removed rule.
 */
export interface RuleChanges {rules:Changed;lines:Changed;
  /** Rules or lines that both versions have stand in another order. A rule's number is its place, so another rule could get its number. */
  moved?:true;
  /** The version before had no rules there, or no text at all. */
  fresh?:'rules'|'file'}

const flat=(text:string)=>text.replace(/\s+/g,' ').trim();
/** A rule as it is compared. Its number is its place in the list, and a named one starts with its ID. */
export const ruleText=({rule,scope}:Pick<Invariant,'rule'|'scope'>)=>flat(rule+(scope?' scope: '+scope.join(', '):''));
const bare=(text:string)=>flat(text.replace(/[*`]/g,''));

function parts(file:string,text:string){
  const rules=rulesOfFile(file,text),held=rules.map(item=>bare(ruleText(item))),ids=new Set(rules.flatMap(item=>item.id?['## '+item.id]:[]));
  const lines=text.replace(/^\uFEFF/,'').split('\n').map(flat).filter(line=>{
    if(!line||ids.has(line))return false;
    const scope=/^scope:(.*)$/.exec(line)?.[1]?.split(',').map(path=>bare(path).replace(/[.;]$/,'').replace(/\/\*\*$/,'/')).filter(Boolean).join(', ');
    const own=bare(scope===undefined?line.replace(/^(?:\*\*)?\d+[.)]\s+/,''):'scope: '+scope);
    return !own||!held.some(rule=>rule.includes(own));
  });
  return {rules:rules.map(ruleText),lines};
}
function difference(before:readonly string[],after:readonly string[]):Changed{
  const more=(one:readonly string[],other:readonly string[])=>{
    const left=[...other];
    return one.filter(item=>{const at=left.indexOf(item);if(at<0)return true;left.splice(at,1);return false;});
  };
  return {added:more(after,before),removed:more(before,after)};
}

const reordered=(before:readonly string[],after:readonly string[])=>{
  const both=(one:readonly string[],other:readonly string[])=>[...new Set(one)].filter(item=>other.includes(item)).join('\n');
  return both(before,after)!==both(after,before);
};

export function ruleChanges(file:string,before:string,after:string):RuleChanges{
  const old=parts(file,before),now=parts(file,after);
  return {rules:difference(old.rules,now.rules),lines:difference(old.lines,now.lines),
    ...(reordered(old.rules,now.rules)||reordered(old.lines,now.lines)?{moved:true as const}:{}),
    ...(old.rules.length?{}:{fresh:before.trim()?'rules' as const:'file' as const})};
}

/** What is left of the changes once those that other changes made in the same way are taken out. */
export function withoutChanges(changes:RuleChanges,made:readonly RuleChanges[]):RuleChanges{
  const left=(kind:'rules'|'lines'):Changed=>{
    const side=(name:keyof Changed)=>{const known=new Set(made.flatMap(item=>item[kind][name]));return changes[kind][name].filter(text=>!known.has(text));};
    return {added:side('added'),removed:side('removed')};
  };
  const {moved,...rest}=changes;
  return {...rest,rules:left('rules'),lines:left('lines'),...(moved&&!made.some(item=>item.moved)?{moved}:{})};
}
export const changesNothing=({rules,lines,moved}:RuleChanges)=>!moved&&![rules,lines].some(({added,removed})=>added.length||removed.length);
