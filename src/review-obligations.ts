import {createHash} from 'node:crypto';
import type {InstructionSnapshot} from './engineering-skills.ts';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {acceptanceSection,openTracker,projectTracker,type TrackerConfig} from './tracker.ts';

/** Security signals the Orchestrator looks for while planning (#576). */
export const securitySignalKinds=['untrusted-input','secrets','outbound-network','outside-writes'] as const;
type SecuritySignalKind=typeof securitySignalKinds[number];
const deployments=['public','private','local'] as const;

/**
 * The planning security pass of a goal: what was detected, where it runs and whether its reviews need a security section.
 * `untrusted-input`: untrusted external input reaching a model or shell; `secrets`: secrets and tokens; `outbound-network`:
 * outbound network to arbitrary hosts; `outside-writes`: file writes outside the workspace.
 */
export interface SecurityReview {
  signals:{kind:SecuritySignalKind;where:string}[];
  deployment:typeof deployments[number];
  review:'required'|'not-required';
  reason:string;
}

const text=(value:unknown)=>typeof value==='string'&&!!value.trim();
const shape='security needs {signals:[{kind,where}],deployment,review,reason}: kind is untrusted-input, secrets, outbound-network or outside-writes; deployment public, private or local; review required or not-required with the reason';

export function validSecurity(value:unknown):SecurityReview|undefined{
  if(value===undefined||value===null)return;
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['signals','deployment','review','reason'].includes(key))
    ||!Array.isArray(item.signals)||!deployments.includes(item.deployment as never)||!['required','not-required'].includes(item.review as string)||!text(item.reason))
    throw Error(shape);
  const signals=item.signals.map(signal=>{
    const {kind,where}=(signal??{}) as Record<string,unknown>;
    if(!securitySignalKinds.includes(kind as never)||!text(where)||Object.keys(signal).some(key=>key!=='kind'&&key!=='where'))throw Error(shape);
    return {kind:kind as SecuritySignalKind,where:(where as string).trim()};
  });
  return {signals,deployment:item.deployment as SecurityReview['deployment'],review:item.review as SecurityReview['review'],reason:(item.reason as string).trim()};
}

/** Whether the planner's captured instructions asked for the security pass; earlier captures keep their contract. */
export function planningRequiresSecurity(snapshot:Pick<InstructionSnapshot,'directory'>|undefined):boolean{
  if(!snapshot)return false;
  try{return readFileSync(join(snapshot.directory,'roles','planning-cases.md'),'utf8').includes('`security:{signals');}catch{return false;}
}

export const securitySection='Add top-level "security":{"summary":"one line","signals":[{"kind":"<each recorded kind>","evidence":"what you checked in the candidate and what you found"}]} covering every recorded signal. A violated signal is also a finding under the rejection bar.';

/** The assignment entry each role of a ticket reads; the Verifier's pass needs the security section. */
export function securityAssignment(review:SecurityReview,role:string){
  return {...review,rule:review.review==='required'
    ?role==='verifier'?`Planning requires a security review against these signals. ${securitySection}`
      :'Planning requires a security review against these signals. Handle each signal safely in the change and name in your report how.'
    :'Planning found no security review necessary; keep the change within these signals.'};
}

/** Why a passing verdict does not count while its required security section is missing or incomplete; empty when it counts. */
export function securitySectionFindings(review:unknown,verdict:Record<string,unknown>):string[]{
  const recorded=review as Partial<SecurityReview>|undefined;
  if(recorded?.review!=='required'||verdict.pass!==true)return [];
  const section=verdict.security as {summary?:unknown;signals?:unknown}|undefined;
  const reported=new Set(Array.isArray(section?.signals)?section.signals.flatMap(item=>
    item&&typeof item==='object'&&text((item as {evidence?:unknown}).evidence)?[(item as {kind?:unknown}).kind]:[]):[]);
  const missing=[...new Set((recorded.signals??[]).map(signal=>signal.kind))].filter(kind=>!reported.has(kind));
  if(section&&typeof section==='object'&&text(section.summary)&&!missing.length)return [];
  return [`The independent Verifier passed without the required security section${missing.length?` for ${missing.join(', ')}`:''}.`];
}

/** What the conformance review at a stage boundary (the final review of a planned goal) looks for (#562). */
export const conformanceKinds=['drift','vacuous-check','scaling-risk','uncovered'] as const;
export interface ConformanceFinding {kind:typeof conformanceKinds[number];summary:string;acceptance:string}

export const conformanceGuidance='\nThis final review closes a stage, so it is also its conformance review. Compare the delivered code with ARCHITECTURE.md, the decision records and .factory/contract.yaml where they exist. Add top-level "conformance":[{"kind":"drift|vacuous-check|scaling-risk|uncovered","summary":"one line","acceptance":"the observable result that fixes it"}] (use [] when you find none): drift is a documented rule, interface or decision the code no longer matches; vacuous-check a configured check or test that cannot fail for the rule it claims; scaling-risk a cost that grows past its budget with expected data or load, or past a growth estimate ARCHITECTURE.md records; uncovered a new behaviour this stage added that no configured check, invariant in scope or eval would catch if it broke (for example a new module outside every invariant scope, or a new model prompt with no eval). These are not findings; the Factory files each as a follow-up ticket. Report a regression or acceptance failure in findings as usual.';

/** How a filed follow-up ticket names what the conformance review found. */
export const conformanceDescriptions:Record<ConformanceFinding['kind'],string>={drift:'drift between the documents and the code',
  'vacuous-check':'a check that cannot fail for the rule it claims','scaling-risk':'a scaling risk',
  uncovered:'new behaviour that no check, invariant or eval would catch if it broke'};

/** The verdict's conformance list, or undefined when it is missing or malformed. */
export function conformanceFindings(value:unknown):ConformanceFinding[]|undefined{
  if(!Array.isArray(value))return;
  const items=value.map(item=>{
    const {kind,summary,acceptance}=(item??{}) as Record<string,unknown>;
    return conformanceKinds.includes(kind as never)&&text(summary)&&text(acceptance)
      ?{kind:kind as ConformanceFinding['kind'],summary:(summary as string).trim().slice(0,500),acceptance:(acceptance as string).trim().slice(0,500)}:undefined;
  });
  return items.every(item=>item!==undefined)?items as ConformanceFinding[]:undefined;
}

/** How the dashboard lists them beside the final review's follow-ups. */
export function conformanceNotes(value:unknown):string[]{
  return (conformanceFindings(value)??[]).map(item=>`Conformance (${item.kind}): ${item.summary}`);
}

export type FiledConformance=ConformanceFinding&({url:string}|{local:true}|{failed:string});
const maximumTickets=5;
const filedName='conformance-tickets.json';

/**
 * Files each conformance finding as a ticket in the project's tracker, once: a retained receipt beside the verdict and a
 * body marker per finding make a repeated read find the same tickets. Without a tracker they stay local follow-ups. Never throws.
 */
export async function fileConformanceTickets(project:{repo:string;tracker?:TrackerConfig},intake:string,directory:string,
  findings:readonly ConformanceFinding[],env:NodeJS.ProcessEnv=process.env):Promise<FiledConformance[]>{
  const file=join(directory,filedName);
  let retained:{claimedAt:string;filed?:FiledConformance[]}|undefined;
  try{retained=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):undefined;}catch{retained=undefined;}
  if(retained?.filed&&retained.filed.every(item=>!('failed' in item)))return retained.filed;
  const claimedAt=retained?.claimedAt??new Date().toISOString();
  const write=(filed?:FiledConformance[])=>{try{writeFileSync(file,JSON.stringify({claimedAt,...(filed?{filed}:{})}));}catch{/* Retried on the next read. */}};
  if(!retained)write();
  let tracker;
  try{tracker=openTracker(projectTracker(project),project.repo,env);}catch{tracker=undefined;}
  const filed:FiledConformance[]=[];
  for(const [index,item] of findings.entries()){
    if(!tracker||index>=maximumTickets){filed.push({...item,local:true});continue;}
    const marker=`_Conformance review ${createHash('sha256').update(JSON.stringify([intake,item.kind,item.summary])).digest('hex').slice(0,16)} (Crucible intake ${intake})._`;
    try{
      const found=await tracker.findByBodyMarker(marker,claimedAt);
      if(!found.ok){filed.push({...item,failed:found.reason});continue;}
      if(found.value){filed.push({...item,url:found.value.url});continue;}
      const created=await tracker.create({title:item.summary.split(/(?<=[.!?])\s/,1)[0]!.slice(0,200),acceptance:[item.acceptance],
        body:[`The conformance review at the end of a stage found ${conformanceDescriptions[item.kind]}.`,item.summary,
        acceptanceSection([item.acceptance]),marker].join('\n\n')});
      filed.push(created.ok?{...item,url:created.value.url}:{...item,failed:created.reason});
    }catch(error){filed.push({...item,failed:String(error)});}
  }
  write(filed);
  return filed;
}
