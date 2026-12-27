import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {readInvocationResult,type Invocation} from '../agents/herdr.ts';
import {classifyCaseFindings,verdictFindings} from '../checks/findings-ledger.ts';
import {suppliedAssignment} from '../checks/invariant-verdict.ts';
import {readInvocationInput,readScopedInvocationArtifact} from '../contracts/invocation-input.ts';
import type {DecisionRecord} from '../checks/orchestrator-triage.ts';
import {insidePath,samePath,stateLocation} from '../platform/path-identity.ts';
import {roleResult} from '../checks/role-result.ts';
import {namesCandidate} from '../checks/source-verdict.ts';
import type {Intake} from '../store.ts';
import type {TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {GitDelivery} from '../project/git.ts';
import {ticketEvidencePath} from '../guard/mvp-read-shell.ts';
import type {TicketCriterionEvidence} from '../contracts/ticket-need.ts';

export function ticketLedgerName(identity:string):string {
  return createHash('sha256').update(identity).digest('hex').slice(0,32)+'.json';
}

export function ticketDecisions(state:string,identity:string,{strict=false}={}):DecisionRecord[]|undefined {
  try{
    const ledger=JSON.parse(readFileSync(join(state,'ledgers',ticketLedgerName(identity)),'utf8')) as {version?:number;entries?:unknown[];decisions?:DecisionRecord[]};
    if(strict&&(ledger.version!==1||!Array.isArray(ledger.entries)||ledger.decisions?.some(item=>
      !['rule','split','narrow'].includes(item.kind)||!['active','revoked'].includes(item.status))))
      throw Error('Invalid ticket decisions');
    return ledger.decisions?.filter(item=>item.text);
  }catch(error){if(strict&&(error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

export function decisionsAt(state:string,identity:string,at:string):DecisionRecord[]{
  const time=Date.parse(at);
  return (ticketDecisions(state,identity)??[]).flatMap(decision=>
    Date.parse(decision.at)<=time&&(decision.status==='active'||Date.parse(decision.revokedAt??'')>time)
      ?[{...decision,status:'active'}]:[]);
}

export function retainedTicketReports(state:string):Record<string,{value:TemporalReportSnapshot}>{
  try{
    const saved=JSON.parse(readFileSync(join(state,'dashboard','retained-reports.json'),'utf8'));
    return saved?.reports??(saved&&!saved.turns?saved:{});
  }catch{return {};}
}

interface TicketVerdict {commit:string;met?:boolean[];acceptance:string[];criteria?:TicketCriterionEvidence[];notes?:string[];amended?:number[]}
const candidateMarker='\n\nVerification candidate:\n';
export const amendmentMarker='\n\nAccepted assignment amendments (later corrections supersede conflicting earlier requirements):\n';

/** The Verifier says which criteria an amendment changed, so the others keep their own result (#1244). */
export const amendedCriteriaGuidance='This ticket has accepted amendments. Add `amendedCriteria` to your verdict: the positions, counted from 1, of the acceptance criteria whose own requirement an amendment changed or dropped, or [] when each still holds as written. '+
  'An amendment that only answers a question, reports that something is available again or says how to work changes no criterion. Judge a changed criterion by its amended form.';

export function amendedCriteria(value:unknown,count:number):number[]|undefined{
  return Array.isArray(value)&&value.every(item=>Number.isSafeInteger(item)&&item>=1&&item<=count)?value as number[]:undefined;
}

function verificationScope(input:string|undefined){
  const start=input?.lastIndexOf(candidateMarker)??-1;
  if(input&&start>=0)return JSON.parse(input.slice(start+candidateMarker.length));
}

function retainedOutcomeDirectory(stateFile:string,intake:Intake,outcome:string,directory:string){
  const admission=intake.temporalAdmission;
  if(admission?.workflowType!=='goalWorkflow'||!admission.runId||!Number.isSafeInteger(admission.revision))return;
  const root=join(stateLocation(stateFile),'native',intake.id,'artifacts','temporal-'+admission.revision);
  const parent=dirname(directory),key=join(parent,'outcome-key.txt');
  if(insidePath(root,directory)&&samePath(dirname(parent),root)&&lstatSync(key).isFile()&&readFileSync(key,'utf8')===outcome)
    return parent;
}

export function retainedDeliveryCandidate(stateFile:string,intake:Intake,outcome:string,directory:string|undefined){
  if(typeof directory!=='string')return;
  try{
    if(!retainedOutcomeDirectory(stateFile,intake,outcome,directory))return;
    const invocation=JSON.parse(readScopedInvocationArtifact(directory,join(directory,'invocation.json'),
      'invocation.json','Delivery evidence').toString('utf8')) as Invocation;
    if(invocation.agent?.role!=='verifier'||!samePath(invocation.directory,directory))return;
    const candidate=verificationScope(readInvocationInput(invocation))?.candidate;
    if(typeof candidate==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(candidate))return candidate;
  }catch{return;}
}

export function ticketCriterionEvidence(value:unknown,count:number):TicketCriterionEvidence[]|undefined{
  if(!Array.isArray(value)||!count||value.length!==count)return;
  const criteria:TicketCriterionEvidence[]=[];
  for(const item of value){
    const {path,excerpt}=item?.evidence??{},note=item?.note;
    if(item?.met!==true||!ticketEvidencePath(path)||typeof excerpt!=='string'||excerpt.length>400||!/[\p{L}\p{N}]/u.test(excerpt)||
      excerpt.trim()===path||typeof note!=='string'||!note.trim()||note.length>400)return;
    criteria.push({path,excerpt,note:note.trim()});
  }
  return criteria;
}

export async function ticketCriteriaMatchCommit(repo:string,commit:string,criteria:TicketCriterionEvidence[]):Promise<boolean>{
  const git=new GitDelivery(),blobs=new Map<string,string>();
  for(const {path,excerpt} of criteria){
    if(!blobs.has(path)){
      try{blobs.set(path,await git.command(repo,'--no-replace-objects','--no-lazy-fetch','cat-file','blob',`${commit}:${path}`));}
      catch{return false;}
    }
    if(!blobs.get(path)?.includes(excerpt.trim()))return false;
  }
  return true;
}

function readVerdict(directory:string,commit:string|undefined,decisions:DecisionRecord[]):TicketVerdict|undefined{
  try{
    const read=(name:string)=>readScopedInvocationArtifact(directory,join(directory,name),name,'Ticket verdict').toString('utf8');
    const invocation=JSON.parse(read('invocation.json')) as Invocation;
    if(!invocation.id||invocation.agent?.role!=='verifier'||!samePath(invocation.directory,directory)
      ||!lstatSync(join(directory,'stdout.log')).isFile()||!lstatSync(join(directory,'result.json')).isFile())return;
    const completion=readInvocationResult(invocation);
    if(completion.state!=='completed'||completion.exitCode!==0||completion.failure||completion.failureCode)return;
    const input=readInvocationInput(invocation),start=input?.lastIndexOf(candidateMarker)??-1;
    if(!input||start<0)return;
    const {candidate,narrowedAcceptance}=verificationScope(input);
    if(typeof candidate!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(candidate)||commit&&commit!==candidate)return;
    const assignment=suppliedAssignment(input),acceptance=narrowedAcceptance??assignment?.acceptance;
    if(assignment?.role!=='verifier'||!Array.isArray(acceptance)||!acceptance.every(item=>typeof item==='string'))return;
    if(!assignment.reviewBinding&&input.includes(amendmentMarker)){
      // Older prompts appended corrections outside the acceptance array. Require the exact retained decisions.
      let amendments=input.slice(input.lastIndexOf(amendmentMarker)+amendmentMarker.length,start)
        .split(/\n\nFindings ledger of this ticket[ (:]/,1)[0]!.trim();
      const recorded=decisions.map(decision=>decision.text.trim()).sort((a,b)=>b.length-a.length);
      while(amendments){
        const match=recorded.find(text=>text&&(amendments===text||amendments.startsWith(text+'\n')));
        if(!match)return;
        amendments=amendments.slice(match.length).trimStart();
      }
    }
    const {verdict,notes}=classifyCaseFindings(roleResult(directory),input);
    if(verdict.pass!==true||!namesCandidate(verdict.candidate,candidate)||
      verdictFindings(verdict.findings).length)return;
    const met=Array.isArray(verdict.criteria)&&verdict.criteria.length&&verdict.criteria.every(item=>typeof item?.met==='boolean')
      ?verdict.criteria.map(item=>item.met):undefined;
    const criteria=verdict.candidate===candidate?ticketCriterionEvidence(verdict.criteria,acceptance.length):undefined;
    const amended=amendedCriteria((verdict as {amendedCriteria?:unknown}).amendedCriteria,acceptance.length);
    return {commit:candidate,met,acceptance,...(amended?{amended}:{}),...(criteria?{criteria}:{}),...(notes.length?{notes}:{})};
  }catch{return;}
}

/** Recover the exact verdict named by delivery. Multiple review rounds can approve the same commit. */
export function retainedTicketVerdict(stateFile:string,intake:Intake,outcome:string,decisions:DecisionRecord[],
  {directory,commit}:{directory?:string;commit?:string}):TicketVerdict|undefined{
  if(typeof directory!=='string'||!directory)return;
  try{
    if(retainedOutcomeDirectory(stateFile,intake,outcome,directory))return readVerdict(directory,commit,decisions);
  }catch{return;}
}

export function ticketVerdictInGoal(root:string,outcome:string,decisions:DecisionRecord[],
  {directory,commit}:{directory?:string;commit?:string}):TicketVerdict|undefined{
  if(typeof directory!=='string'||!directory)return;
  const parent=dirname(directory),key=join(parent,'outcome-key.txt');
  try{
    if(insidePath(root,directory)&&samePath(dirname(parent),root)&&lstatSync(key).isFile()&&readFileSync(key,'utf8')===outcome)
      return readVerdict(directory,commit,decisions);
  }catch{return;}
}
