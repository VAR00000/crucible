import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import type {Project} from './project.ts';
import {listInvariants,type Invariant} from './invariant-verdict.ts';
import {LESSONS_FILE,readLessons} from './lessons.ts';
import {canonicalPath} from './path-identity.ts';
import {factoryHome} from './state-home.ts';

/** crucible.json `architecture`: `rules` names the project's house-rules file instead of .factory/architecture.md. */
export interface ArchitectureSettings {rules?:string}
export type ArchitectureRuleSnapshot=readonly (readonly [path:string,sha256:string])[];

export function parseArchitectureSettings(value:unknown):ArchitectureSettings{
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>key!=='rules')
    ||typeof item.rules!=='string'||!item.rules.trim())
    throw Error('architecture must be {"rules":"<path to a house-rules Markdown file>"}');
  return {rules:item.rules};
}

/** The owner's standing architecture preferences that exist: the project's file, then the user's. */
export function architectureRules(project:Pick<Project,'repo'|'architecture'>,env:NodeJS.ProcessEnv=process.env):string[]{
  const configured=project.architecture?.rules;
  const candidates=[configured?(isAbsolute(configured)?configured:resolve(project.repo,configured)):join(project.repo,'.factory','architecture.md'),
    ...(env.LOCALAPPDATA?[join(factoryHome(env.LOCALAPPDATA),'architecture.md')]:[])];
  return candidates.filter(path=>{try{return statSync(path).isFile();}catch{return false;}});
}

const ruleHash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');

export function captureArchitectureRules(project:Pick<Project,'repo'|'architecture'>):ArchitectureRuleSnapshot{
  return architectureRules(project).map(file=>{
    const path=canonicalPath(file);
    return [path,ruleHash(path)];
  });
}

export class ArchitectureRulesChanged extends Error {}

export function assertArchitectureRules(project:Pick<Project,'repo'|'architecture'>,snapshot:ArchitectureRuleSnapshot):void{
  const current=architectureRules(project).map(file=>({file,path:canonicalPath(file)}));
  const changes:string[]=[];
  for(const [path,hash] of snapshot){
    const index=current.findIndex(rule=>rule.path===path);
    if(index<0){changes.push(`removed ${path}`);continue;}
    const {file}=current.splice(index,1)[0]!;
    try{if(ruleHash(path)!==hash)changes.push(`changed ${file}`);}
    catch{changes.push(`could not read ${file}`);}
  }
  for(const {file} of current)changes.push(`added ${file}`);
  if(changes.length)throw new ArchitectureRulesChanged(`Architecture house rules differ from the start snapshot. ${changes.join(', ')}. `+
    'Restore the approved files or ask the owner to review the changes and re-approve a new request.');
}

/** The line the Orchestrator receives so the architecture skill reads the house rules. */
export function architectureRulesLine(project:Pick<Project,'repo'|'architecture'>,env:NodeJS.ProcessEnv=process.env,
  rules:readonly string[]=architectureRules(project,env)):string{
  return rules.length?`Architecture house rules (project first, they outrank your defaults): ${rules.join('; ')}.`:'Architecture house rules: none.';
}

function readMarkdown(file:string):string|undefined{
  try{return statSync(file).isFile()?readFileSync(file,'utf8'):undefined;}catch{return undefined;}
}

function hasDecisionRecords(directory:string):boolean{
  try{return readdirSync(directory).some(name=>/\.md$/i.test(name)&&!!readMarkdown(join(directory,name))?.trim());}
  catch{return false;}
}

const SECTION=/^#{2,3}\s+(?:\d+\.\s*)?Invariants\s*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/m;
/** The whole invariants section of ARCHITECTURE.md text. */
export function invariantsSection(document:string):string|undefined{
  return SECTION.exec(document.replaceAll('\r\n','\n'))?.[1]?.trim()||undefined;
}

/**
 * Every numbered invariant of an ARCHITECTURE.md, ordered by number: the items of its Invariants section, then bold-titled
 * invariants later in the document that continue the numbering, as `N. **Title.** text` items or `**N. Title.** text`
 * paragraphs. Gaps and duplicates keep what exists (the first of a duplicate) and give a one-line warning.
 */
export function documentInvariants(document:string):{invariants:Invariant[];warning?:string}{
  const text=document.replaceAll('\r\n','\n'),match=SECTION.exec(text);
  const section=match?.[1]?.trim();
  if(!match||!section)return {invariants:[]};
  // A `**N. Title.**` paragraph in the section reads as the item `N. **Title.**`.
  const found:Invariant[]=listInvariants(section.replace(/^\*\*(\d+)\.\s+([^*]+?)\*\*/gm,'$1. **$2**'),{numberedOnly:true});
  if(!found.length)return {invariants:[]};
  const rest=text.slice(match.index+match[0].length),listedMax=Math.max(0,...found.map(item=>item.index));
  let current:Invariant|undefined;
  for(const line of rest.split('\n')){
    const listed=/^\s{0,3}(\d+)[.)]\s+(\*\*[^*]+\*\*.*)$/.exec(line),paragraph=/^\*\*(\d+)\.\s+([^*]+?)\*\*(.*)$/.exec(line);
    const index=Number(listed?.[1]??paragraph?.[1]);
    // Only numbers past the section's own continue it; a later numbered list starting at 1 is something else.
    if((listed||paragraph)&&index>listedMax){
      current={index,rule:listed?listed[2]!.trim():`**${paragraph![2]!.trim()}**${paragraph![3]!}`.trim()};found.push(current);
    }else if(!line.trim()||/^#{1,6}\s/.test(line)||/^\s{0,3}(\d+[.)]|[-*+])\s/.test(line))current=undefined;
    else if(current)current.rule+=' '+line.trim();
  }
  const sorted=[...found].sort((a,b)=>a.index-b.index),invariants:Invariant[]=[],duplicate=new Set<number>();
  for(const item of sorted)if(invariants.at(-1)?.index===item.index)duplicate.add(item.index);else invariants.push(item);
  const have=new Set(invariants.map(item=>item.index)),top=invariants.at(-1)?.index??0;
  const missing=Array.from({length:top},(_,index)=>index+1).filter(index=>!have.has(index));
  const problems=[missing.length?'missing '+missing.join(', '):'',duplicate.size?'duplicate '+[...duplicate].join(', '):''].filter(Boolean);
  return {invariants,...(problems.length?{warning:`ARCHITECTURE.md invariant numbering has gaps or duplicates: ${problems.join('; ')}.`}:{})};
}

/** Per-invariant and whole-list character budgets of the inlined invariants. */
export const INVARIANT_ITEM_CAP=600,INVARIANT_TOTAL_CAP=9000;
/** One invariant within `cap` characters: its bold title always, then whole sentences, then a pointer to the full text. */
function shortened({index,rule}:Invariant,cap:number):Invariant{
  if(rule.length<=cap)return {index,rule};
  const title=/^\*\*[^*]+\*\*/.exec(rule)?.[0]??'';
  const head=rule.slice(0,Math.max(cap,title.length));
  let end=title.length;
  for(const match of head.matchAll(/[.!?](?=\s)/g))if(match.index+1>end)end=match.index+1;
  if(!end)end=Math.max(head.lastIndexOf(' '),0)||head.length;
  return {index,rule:`${rule.slice(0,end).trim()} … (full text: ARCHITECTURE.md, invariant ${index})`};
}
/**
 * Every numbered invariant of the section, as the Developer and Verifier receive it: each keeps its number and bold title;
 * long rule text is cut at a sentence with a pointer to the full text, tighter when the whole list would exceed its budget.
 * No invariant is ever dropped.
 */
export function invariantExcerpt(items:readonly Invariant[]):Invariant[]{
  const size=(list:Invariant[])=>list.reduce((sum,item)=>sum+item.rule.length,0);
  let cap=INVARIANT_ITEM_CAP,result=items.map(item=>shortened(item,cap));
  while(size(result)>INVARIANT_TOTAL_CAP&&cap>0){cap=Math.floor(cap*0.8);result=items.map(item=>shortened(item,cap));}
  return result;
}

/** Paths to the target's recorded architecture and its invariants, for the Developer and Verifier; undefined when the repository has none. */
export function recordedArchitecture(workspace:string|undefined):{document?:string;decisions?:string;invariants?:Invariant[];warnings?:string[]}|undefined{
  if(!workspace)return;
  const document=join(workspace,'ARCHITECTURE.md'),decisions=join(workspace,'docs','adr');
  const text=readMarkdown(document);
  const {invariants,warning}=text===undefined?{invariants:[],warning:undefined}:documentInvariants(text);
  const rules=invariantExcerpt(invariants);
  const recorded={...(text!==undefined?{document}:{}),...(rules.length?{invariants:rules}:{}),...(warning?{warnings:[warning]}:{}),
    ...(hasDecisionRecords(decisions)?{decisions}:{})};
  return Object.keys(recorded).length?recorded:undefined;
}

export function projectSteeringNotice(repo:string):string|undefined{
  const file=(name:string)=>{
    try{return statSync(join(repo,name)).isFile();}catch{return false;}
  };
  const architecture=file('ARCHITECTURE.md');
  let invariants=false;
  if(architecture){
    try{invariants=documentInvariants(readFileSync(join(repo,'ARCHITECTURE.md'),'utf8')).invariants.length>0;}
    catch{/* The invariant text is unavailable. */}
  }
  const missing=[
    ...(!architecture?['ARCHITECTURE.md with invariants']:!invariants?['invariants in ARCHITECTURE.md']:[]),
    ...['CONTEXT.md','GLOSSARY.md'].filter(name=>!file(name)),
    ...(!hasDecisionRecords(join(repo,'docs','adr'))?['docs/adr/']:[]),
    ...(!readLessons(repo)?[LESSONS_FILE]:[]),
  ];
  if(!missing.length)return;
  const checks=!architecture?' Architecture and invariant checks are inactive.':!invariants?' Invariant checks are inactive.':'';
  return `Missing steering documents (${missing.join(', ')}).${checks} Ask the Orchestrator for an Architecture intake to record them.`;
}
