import {NAMED_INVARIANT_ID,namedInvariantIndex} from '../checks/architecture.ts';
import {posix} from 'node:path';
import {factoryObligation,factoryObligationFinding} from './factory-obligation.ts';
import {prototypePlaceFinding,validPrototype} from '../project/prototype-delivery.ts';
import {contractFile,parseProjectContract} from '../project/project-contract.ts';
import {securityShape,validSecurity} from '../checks/review-obligations.ts';
import type { AgreedDocument,InputForm,Intake,PlannedOutcome,TeamSlice,TicketSize,TicketSpec } from '../store.ts';
import type {IntakeReply} from '../state/intake-reply.ts';
import {withoutCaseBlocks} from '../contracts/case-blocks.ts';
import {readChoices} from '../contracts/choices.ts';
import {validatePlan} from '../state/plan-validation.ts';

const trackerLink=/https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/issues|(?:dev\.azure\.com\/[^\s/"'<>()]+|[\w-]+\.visualstudio\.com)\/[^\s/"'<>()]+\/_workitems\/edit)\/(\d+)/gi;
/**
 * The planner's words with the tracker links the request itself has: a model copies an address by hand and can mistype the project (portal
 * fault 401). A link to the same number becomes the request's own. When Crucible could not read the request's item, the planner has seen
 * no other, so every link it writes is meant to be that one. Any other link stays: it can name another ticket.
 */
export function ownTrackerLinks(message:string,intake:Pick<Intake,'messages'|'sources'|'requestedIssue'>):string{
  const found=(text:string)=>[...text.matchAll(trackerLink)].map(match=>({url:match[0],number:match[1]!}));
  const own=[...new Map([...(intake.requestedIssue?[intake.requestedIssue.url]:[]),...(intake.sources??[]).map(source=>source.url),
    ...intake.messages.filter(item=>item.role==='user').map(item=>item.content)].flatMap(found).map(item=>[item.url.toLowerCase(),item])).values()];
  const last=intake.sources?.at(-1),unread=own.length===1&&last?.status==='unavailable';
  return message.replace(trackerLink,(url,number:string)=>{
    if(own.some(item=>item.url.toLowerCase()===url.toLowerCase()))return url;
    const same=unread?own:own.filter(item=>item.number===number);
    return same.length===1?same[0]!.url:url;
  });
}
export {validatePlan} from '../state/plan-validation.ts';
export {isGoAhead} from '../state/intake-question.ts';

/**
 * Whether the assistant message recorded for a planning reply still waits for the owner. A go-ahead that starts a plan the
 * reply held for it has answered that question (#38). A reply that starts on its own may leave a real question open. A
 * settled plan that does not start always waits for the go, even when the reply called nothing pending (live run 3).
 */
export function replyOwnerPending({ready,start,starting,goAhead,ownerPending}:
 {ready:boolean;start:boolean;starting:boolean;goAhead:boolean;ownerPending?:boolean}):boolean|undefined{
 return starting?(!start&&goAhead?false:ownerPending):ready?true:ownerPending;
}

/** Whether the owner wrote the last message of this conversation. The first message of a request that a superagent sent is the superagent's. */
export function saidByOwner(intake:Pick<Intake,'messages'|'superagent'>):boolean{
  const index=intake.messages.findLastIndex(item=>item.role==='user'),said=intake.messages[index];
  return !!said&&!said.superagentStart&&!said.superagentDecision&&!(intake.superagent&&index===0);
}

/**
 * Whether a settled plan stays a plan because the owner asked for one without its execution (#1125). A bare go-ahead then
 * answers the scope or route question it was given for and starts nothing. `before` is false once a go-ahead answered the
 * settled plan itself: that one starts it. After a bare "yes" there, the planner says whether it meant the start.
 */
export function keepsPlanOnly({asked,before,start,goAhead}:
 {asked?:true;before?:boolean|'answered';start:boolean;goAhead:boolean}):boolean{
 if(before==='answered')return !start;
 return before!==false&&(!!asked||!!before&&(goAhead||!start));
}

// Both native tools and the runner enforce one reply format before retaining it.
export type {IntakeReply};
/** Only the usage report reads the size, so a missing or unknown one never costs another planning turn. */
const plannedSize=(size:unknown)=>(['XS','S','M','L','XL'] as const).find(option=>option===size);
function sizedPlan(plan:unknown):unknown{
  return Array.isArray(plan)?plan.map(item=>{
    if(!item||typeof item!=='object'||!Object.hasOwn(item,'size')||plannedSize(item.size))return item;
    const {size:_,...rest}=item;
    return rest;
  }):plan;
}
/** The estimate made before work began is the one to compare with, so planning a started ticket again keeps it. */
export function keepPlannedSizes(before:Pick<Intake,'brief'|'plan'|'deliveryStartAt'>,next:Pick<Intake,'brief'|'plan'>):Pick<Intake,'brief'|'plan'>{
  if(!before.deliveryStartAt)return next;
  const kept=<T extends {size?:TicketSize}>(item:T,earlier?:{size?:TicketSize}):T=>earlier?.size?{...item,size:earlier.size}:item;
  return {brief:next.brief&&kept(next.brief,before.brief),plan:next.plan?.map(item=>kept(item,before.plan?.find(old=>old.key===item.key)))};
}
/**
 * Use the recorded validation version when reading a retained reply. Version 3 accepts the current submission shapes.
 */

export function validateIntakeReply(result:Record<string,unknown>,active:boolean,{version=3,security:securityRequired=false}:{version?:1|2|3;security?:boolean}={}):IntakeReply{
  if(typeof result.message!=='string'||!result.message.trim()||typeof result.notes!=='string'||typeof result.ready!=='boolean')
    throw Error('Intake needs a message, retained notes and readiness. Every reply is one JSON object with all three, such as '+
      '{"message":"what starts and what you assumed","notes":"what you understood and decided","ready":false}.');
  const {message,notes,ready}=result;
  const owner={...(typeof result.ownerPending==='boolean'?{ownerPending:result.ownerPending}:{}),...(result.planOnly===true?{planOnly:true as const}:{})};
  const choices=readChoices(result.choices);
  // The human asked for the work to be done, not only discussed: a settled brief then starts without a confirmation keyword.
  const start=ready&&result.start===true;
  if(active){
    if(ready)throw Error('An active conversation cannot redelegate its job');
    return {message,notes,ready,start:false,brief:undefined,plan:undefined,...owner};
  }
  const returnedBrief=result.brief as (NonNullable<Intake['brief']>&{plan?:Intake['plan']})|undefined;
  if(result.plan!==undefined&&returnedBrief?.plan!==undefined&&JSON.stringify(result.plan)!==JSON.stringify(returnedBrief.plan))
    throw Error('Intake returned conflicting plans');
  const plan=sizedPlan(result.plan!==undefined?result.plan:returnedBrief?.plan) as Intake['plan'];
  // Every assignment is a change assignment that may end with an empty diff; a legacy effect is ignored.
  const ticket=validTicket(returnedBrief?.ticket);
  const documents=validDocuments(returnedBrief?.documents),changesDecision=validChangesDecision(returnedBrief?.changesDecision);
  const briefInputs=validInputs(returnedBrief?.inputs),prototype=validPrototype(returnedBrief?.prototype,returnedBrief),security=validSecurity(returnedBrief?.security);
  const size=plannedSize(returnedBrief?.size);
  const brief=returnedBrief?{...(size?{size}:{}),outcome:returnedBrief.outcome,acceptance:returnedBrief.acceptance,dependencies:returnedBrief.dependencies,...(ticket?{ticket}:{}),...(documents?{documents}:{}),...(changesDecision?{changesDecision}:{}),...(prototype?{prototype}:{}),...(briefInputs?{inputs:briefInputs}:{}),...(security?{security}:{})}:undefined;
  const caseQuestion=version===3&&typeof result.caseQuestion==='string'&&!ready?result.caseQuestion:undefined;
  if((ready||caseQuestion)&&(!brief||typeof brief.outcome!=='string'||!brief.outcome.trim()
    ||!Array.isArray(brief.acceptance)||!brief.acceptance.length||brief.acceptance.some(item=>typeof item!=='string'||!item.trim())
    ||!Array.isArray(brief.dependencies)||brief.dependencies.some(item=>typeof item!=='string')))
    throw Error('Settled intake needs an outcome, acceptance and dependencies. Add all three to brief, also when you return a plan: '+
      '"brief":{"outcome":"what the request delivers","acceptance":["one behaviour to observe"],"dependencies":[]}.');
  // A planner told to record the security pass must record it on a settled brief (#576).
  const missing=ready&&securityRequired&&!security?securityShape:'';
  // A plan's tickets carry their own prototype flag; a brief-level one would be ignored and its code delivered.
  if(prototype&&plan!==undefined)throw Error('With a plan, set prototype:true on the prototype ticket, not on the brief');
  // Keys first, so the plan's own shape is judged before the reasons of its dependencies.
  const keyed=Array.isArray(plan)?plan.map(item=>item&&Array.isArray(item.dependencies)?{...item,
    dependencies:(item.dependencies as unknown[]).map(entry=>dependencyKey(entry,version===3)) as string[]}:item):plan;
  // Both in one refusal: after three the owner has to step in (#1098).
  try{validatePlan(keyed,brief?.acceptance??[]);}
  catch(error){throw Error(`${missing} ${(error as Error).message}`.trim());}
  if(missing)throw Error(missing);
  if(keyed!==undefined){
    for(const item of keyed){
      if(Object.hasOwn(item,'gateSetup'))throw Error('Crucible assigns the project check setup ticket.');
      validTicket(item.ticket);validDocuments(item.documents);validChangesDecision(item.changesDecision);validPrototype(item.prototype,item);
      if(version===2)validTeam(item.team);
    }
  }
  // Only newly returned plans are checked; retained plans keep their recorded criteria.
  if(ready||caseQuestion){
    const obligation=[...brief?.acceptance??[],...(keyed??[]).flatMap(item=>item.acceptance)].find(factoryObligation);
    if(obligation!==undefined)throw Error(factoryObligationFinding(obligation));
    const place=[...brief?[brief]:[],...keyed??[]].map(prototypePlaceFinding).find(Boolean);
    if(place)throw Error(place);
    // The notes reach the Developer as the ticket's context, so a change that only they name would be built and then refused (#1252).
    const items=[...brief?[brief]:[],...keyed??[]];
    const unrecorded=items.some(item=>item.changesDecision?.length)?undefined:statedRuleChange([notes,
      ...items.flatMap(item=>[item.outcome,...item.acceptance,(item.ticket&&'body' in item.ticket?item.ticket.body:'')??''])]);
    if(unrecorded!==undefined)throw Error(`The plan says "${unrecorded.trim()}", but no ticket has changesDecision, so the review would refuse that change. `
      +'Set changesDecision to the number or ID of the recorded rule on the ticket that changes it. If no recorded rule changes, say so in other words.');
  }
  if(version===1)return {message,notes,ready,start,brief,plan:keyed,...owner,...(choices?{choices}:{})};
  const planned=plan===undefined?undefined:reasonedDependencies(plan,version);
  if(ready||caseQuestion){
    // Only newly returned work is held to the input rule; a planned goal is checked per ticket, a single brief as itself.
    for(const item of planned??(brief?[{key:'brief',...brief}]:[]))requireInputForms(item);
  }
  if(caseQuestion&&!(planned?.some(item=>item.key===caseQuestion)??caseQuestion==='outcome'))
    throw Error('caseQuestion must name a ticket in the retained draft');
  return {message,notes,ready,start,brief,plan:planned,validation:version,...owner,...(choices?{choices}:{}),...(caseQuestion?{caseQuestion}:{})};
}

const ARTIFACT=/\b(code|files?|modules?|functions?|schemas?|apis?|interfaces?|tables?|migrations?|outputs?|data|metadata|fields?|types?|parsers?|index(?:es)?|models?|formats?|artifacts?|manifests?|fixtures?|exports?|components?|endpoints?|configs?|configuration|templates?|assets?|dimensions?|captions?|alt text|records?|columns?|urls?|csv|json|xml|yaml|html)\b|[\w/\\-]+\.[a-z][\w-]*\b/i;
const IDENTIFIER=/`[\w./\\-]+`|\b[a-z]+[A-Z]\w*\b|\b\w+_\w+\b/;
// Retained version-2 replies keep the rule under which their bytes were written.
const LEGACY_ORDER=/\b(order|ordered|listed|listing|priority|first|after|before|sequence|later|next|earlier)\b/i;
const LEGACY_NEED=/\b(needs?|needed|uses?|reads?|requires?|depends? on|builds? on|extends?|imports?|calls?|edits?|changes?|modif\w*|touch\w*|code|files?|module|function|schema|api|interface|table|migration|output|data|parser|index|model|format)\b/i;

function dependencyKey(entry:unknown,current:boolean):unknown{
  if(!entry||typeof entry!=='object')return entry;
  const {on,key}=entry as {on?:unknown;key?:unknown};
  return (current?on??key:key)??entry;
}

function namesPrerequisite(reason:string,key:string):boolean{
  // A ticket key can look like a technical term on its own, for example "data" or "imageProvider".
  const named=reason.replace(/[\w-]+/g,word=>word.toLowerCase()===key.toLowerCase()?'':word);
  if(ARTIFACT.test(named)||IDENTIFIER.test(named))return true;
  // In a phrase like "the price index", the key is also the name of a concrete artifact.
  return ARTIFACT.test(key)&&[...reason.matchAll(/\b(?:the|a|an) [\w-]+ ([\w-]+)\b/gi)]
    .some(([,artifact])=>artifact?.toLowerCase()===key.toLowerCase());
}
/**
 * Normalise plan dependencies from `{on, reason}`, legacy `{key, reason}`, or a retained key with `dependencyReasons[key]`.
 */
export function reasonedDependencies(plan:PlannedOutcome[],version:2|3=3):PlannedOutcome[]{
  if(!Array.isArray(plan))return plan;
  return plan.map(item=>{
    if(!item||!Array.isArray(item.dependencies))return item;
    const reasons:Record<string,string>=Object.create(null);
    const keys=(item.dependencies as unknown[]).map(entry=>{
      const named=entry&&typeof entry==='object'?entry as {reason?:unknown}:undefined;
      const key=dependencyKey(entry,version===3);
      const reason=named?named.reason:item.dependencyReasons?.[String(key)];
      if(typeof key!=='string'||!key.trim())throw Error('Plan dependencies need {on, reason}');
      if(typeof reason!=='string'||!reason.trim())
        throw Error(`Plan dependency ${item.key} → ${key} needs a reason. Name the code it needs or the files both tickets edit.`);
      if(version===2?LEGACY_ORDER.test(reason)&&!LEGACY_NEED.test(reason):!namesPrerequisite(reason,key))
        throw Error(`Plan dependency ${item.key} → ${key}: "${reason}" names no concrete prerequisite. Listing or priority order is not a dependency. Name what ${item.key} needs from ${key} or the files both tickets edit.`);
      reasons[key]=version===2?reason.trim().slice(0,200):reason.trim();
      return key;
    });
    const resolved={...item,dependencies:keys,...(keys.length?{dependencyReasons:{...reasons}}:{})};
    if(version===2)return resolved;
    const inputs=validInputs(item.inputs),team=validTeam(item.team);
    return {...resolved,...(item.inputs!==undefined?{inputs}:{}),...(item.team!==undefined?{team}:{})};
  });
}

const PARSES=/\b(pars(e|es|ed|ing)|validat(e|es|ed|ing|ion)|deserializ\w*|decod(e|es|ed|ing))\b/i;
// Input from outside the program: a feed, file, upload, request, provider response or command line.
const EXTERNAL=/\b(feed|rss|xml|csv|json|yaml|html|file|files|upload\w*|request body|payload|response|http|api response|stdin|command[- ]line|argv|user input|provider|download\w*|scraped?|export from)\b/i;
/** A ticket that parses or validates external input names each accepted form and what happens to everything else. */
export function requireInputForms(item:{key:string;outcome:string;acceptance:string[];inputs?:InputForm[]}):void{
  const inputs=validInputs(item.inputs);
  if(inputs?.length)return;
  // Only a sentence that parses or validates external input needs its accepted form; an internal invariant does not.
  const external=[item.outcome,...(item.acceptance??[])].some(text=>PARSES.test(text)&&EXTERNAL.test(text));
  if(external)throw Error(`Ticket ${item.key} parses or validates input but names no accepted input form. Add "inputs":[{"input":"what is read","accepted":"the accepted format or grammar in one sentence or an example","otherwise":"what happens to everything else"}].`);
}

/** At most this many agents work on one ticket by default; the lead integrates. */
export const MAX_AGENTS_PER_TICKET=3;
// Windows paths compare by their normalised components, case-insensitively: `src/../feed.py` is `feed.py`.
const normalPath=(path:string)=>posix.normalize(path.replaceAll('\\','/')).replace(/^\.\//,'').replace(/\/$/,'').toLowerCase();
const escapes=(path:string)=>{const normal=normalPath(path);return normal==='..'||normal.startsWith('../')||posix.isAbsolute(normal)||/^[a-z]:/.test(normal);};
const overlaps=(a:string,b:string)=>{const x=normalPath(a),y=normalPath(b);return x===y||x.startsWith(y.endsWith('/')?y:y+'/')||y.startsWith(x.endsWith('/')?x:x+'/');};
/** Team slices: at most three, each with its files and acceptance share; no file or directory belongs to two slices. */
export function validTeam(value:unknown):TeamSlice[]|undefined{
  if(value===undefined||value===null||Array.isArray(value)&&!value.length)return;
  const invalid=()=>Error('team needs [{slice, files, acceptance}] with each slice\'s files and its share of the acceptance');
  if(!Array.isArray(value))throw invalid();
  const slices=value.map((item):TeamSlice=>{
    const {slice,key=slice,files,acceptance}=item??{};
    if(typeof key!=='string'||!key.trim()
      ||!Array.isArray(files)||!files.length||files.some(file=>typeof file!=='string'||!file.trim())
      ||!Array.isArray(acceptance)||!acceptance.length||acceptance.some(line=>typeof line!=='string'||!line.trim()))throw invalid();
    return {key,files,acceptance};
  });
  const outside=slices.flatMap(slice=>slice.files).find(escapes);
  if(outside)throw Error(`Team slice file ${outside} is not inside the repository; name repository-relative paths.`);
  if(slices.length>MAX_AGENTS_PER_TICKET)throw Error(`A ticket's team has at most ${MAX_AGENTS_PER_TICKET} slices; keep small tickets single-agent`);
  for(const [index,slice] of slices.entries())for(const other of slices.slice(index+1))for(const file of slice.files){
    const clash=other.files.find(path=>overlaps(file,path));
    if(clash)throw Error(`Team slices ${slice.key} and ${other.key} overlap: ${file} and ${clash}. Give each slice its own files or keep one Developer.`);
  }
  return slices;
}

export function validInputs(value:unknown):InputForm[]|undefined{
  if(value===undefined||value===null)return;
  const text=(field:unknown)=>{
    const single=Array.isArray(field)&&field.length===1?field[0]:field;
    if(typeof single==='string'&&single.trim())return single;
    throw Error('inputs needs [{input, accepted, otherwise}] with the accepted form and what happens to everything else');
  };
  const forms=Array.isArray(value)?value:[value];
  if(!forms.length)return;
  return forms.map(item=>{
    const {input,accepted,accepts,otherwise,else:other}=item??{};
    return {input:text(input),accepted:text(accepted??accepts),otherwise:text(otherwise??other)};
  });
}

/**
 * The recorded invariants an outcome explicitly changes: numbers in ARCHITECTURE.md, or IDs of named invariants in
 * docs/invariants (such as "LEDGER-001"), stored as the named invariant's verdict number.
 */
export function validChangesDecision(value:unknown):number[]|undefined{
  if(value===undefined||value===null||Array.isArray(value)&&!value.length)return;
  if(!Array.isArray(value)||value.some(item=>typeof item==='string'?!NAMED_INVARIANT_ID.test(item.trim()):!Number.isSafeInteger(item)||item<1))
    throw Error('changesDecision needs the numbers of the recorded invariants the outcome changes, or the IDs of named invariants, for example [2] or ["LEDGER-001"]');
  return [...new Set(value.map(item=>typeof item==='string'?namedInvariantIndex(item.trim()):item as number))];
}

const RECORDED_RULE=String.raw`(?:recorded (?:rule|decision)|invariant|(?!ADR-)[A-Z][A-Z0-9]*-0\d{2})\b`,CHANGED='(?:changed|relaxed|replaced|amended|redefined)';
const RULE_CHANGES=new RegExp(String.raw`\b${RECORDED_RULE}.{0,60}\b(?:is|are|gets|(?:will|must|has) be(?:en)?) ${CHANGED}\b|^[\s*-]*(?:[Cc]hange|[Rr]elax|[Rr]eplace|[Aa]mend|[Rr]edefine)s? (?:the )?(?:recorded )?${RECORDED_RULE}`);
/** The first sentence that says this work changes a recorded rule (#1252). Sentences with a condition or a "not" never count. */
const statedRuleChange=(texts:readonly string[])=>texts.flatMap(text=>text.split(/[.;](?=\s|$)|\n/))
  .find(text=>RULE_CHANGES.test(text)&&!/\b(?:not|never|no|without|unless|if|when)\b|n't\b/i.test(text));

/** Agreed documents: relative paths inside the repository with their complete text. */
export function validDocuments(value:unknown):AgreedDocument[]|undefined{
  if(value===undefined||value===null)return;
  const paths=new Set<string>();
  if(!Array.isArray(value)||!value.length||value.some(item=>{
    if(!item||typeof item!=='object'||Object.keys(item).some(key=>!['path','content'].includes(key)))return true;
    const {path,content}=item as Record<string,unknown>;
    if(typeof path!=='string'||typeof content!=='string'||!content.trim())return true;
    const normal=path.replaceAll('\\','/');
    if(!normal||normal.startsWith('/')||/^[a-z]:/i.test(normal)||normal.split('/').some(part=>!part||part==='.'||part==='..'||part.toLowerCase()==='.git')||paths.has(normal.toLowerCase()))return true;
    paths.add(normal.toLowerCase());
    return false;
  })||value.reduce((size:number,item:AgreedDocument)=>size+item.content.length,0)>512*1024)
    throw Error('documents needs [{path, content}] with distinct relative repository paths and their complete agreed text');
  // An agreed project contract must load as the factory reads it; its open ambiguities gate dispatch.
  for(const item of value as AgreedDocument[])if(item.path.replaceAll('\\','/').toLowerCase()===contractFile)parseProjectContract(item.content);
  return value as AgreedDocument[];
}

/** Optional ticket text for the tracker ({title, body}) or an existing ticket ({ref}: URL, #12 or a work item id). */
function validTicket(value:unknown):TicketSpec|undefined{
  if(value===undefined||value===null)return;
  const ticket=value as Record<string,unknown>;
  if(typeof ticket!=='object'||Array.isArray(ticket)||Object.keys(ticket).some(key=>!['title','body','ref'].includes(key))
    ||Object.values(ticket).some(item=>typeof item!=='string'||!item.trim()))
    throw Error('ticket needs non-empty title/body text or a ref to an existing ticket');
  return ticket as TicketSpec;
}

/** Tells the Developer and the Verifier which planned work never comes, so neither waits for it nor builds it (#1246, #1366). */
export function builtWithoutText(outcomes: string[]): string {
  return outcomes.length ? ['The owner cancelled this work, which belongs to other tickets of the same request:', ...outcomes.map(outcome => '- ' + withoutCaseBlocks(outcome)),
    'Build the ticket on the current target without it. Do not build the cancelled work. Where a criterion names or needs it, meet the rest of that criterion, with the smallest stand-in if the ticket cannot work otherwise, and say so in your report.'].join('\n') : '';
}
