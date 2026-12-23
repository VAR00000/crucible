import {environmentMcpMissing,environmentMcpReasons} from '../checks/environment-mcp.ts';
import {environmentsLine} from '../checks/environments.ts';
import {deliveryState} from '../project/delivery-start.ts';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {publicationEvidence} from '../project/publication-evidence.ts';
import {publicationReadback} from '../project/publication-readback.ts';
import {GitDelivery} from '../project/git.ts';
import {finalReviewReport} from '../work/final-review.ts';

import {FactoryStore,type Intake} from '../store.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {setTimeout} from 'node:timers/promises';
import {HerdrAdapter} from '../agents/herdr.ts';
import {attachWorkerViews,finishedWorkerMessage,openWorkerView} from '../agents/herdr-view.ts';
import {captureNativeInput,syncNativeInput,nativeStopContinuation,nativePlanningFeedback,explicitNativeControl,explicitNativeOutcomeControl,explicitNativeNewGoal} from '../agents/native-journal.ts';
import {chooseModel,type SessionModels} from '../agents/native-model.ts';
import {nativeHelperHooks} from '../agents/native-helpers.ts';
import {delegateNativeIntake} from '../project/startup.ts';
import {nativeGoalPausedMessage} from '../agents/codex-goal-input.ts';
import {modelSelection,type CopilotRole} from '../agents/copilot-session.ts';
import type {BackendBinding,BackendConfiguration} from '../agents/backend-config.ts';
import {nextIssue,temporalIssueSourceViews} from '../project/issues.ts';
import {applyCasePlanning} from '../checks/case-dispatch.ts';
import {planningRequiresSecurity,securitySignalKinds} from '../checks/review-obligations.ts';
import {validateIntakeReply,isInformationalReply} from '../work/planning.ts';
import {MAX_PLAN_REFUSALS,MAX_STOP_BLOCKS,MISSING_PLAN_RESULT,planShapes,planningCorrection,planningFailure} from '../work/planning-correction.ts';
import {intakeProject,intakeSteeringInstruction,routeSuggestion} from '../work/intake-workflow.ts';
import {planningBudgetLine} from '../runtime/invocation-cost.ts';
import {projectGoalsContext} from '../work/goal-dependencies.ts';
import {ticketView} from '../work/tickets.ts';
import {architectureRulesLine} from '../checks/architecture.ts';
import {readInstructionResource,instructionResourceTool} from '../contracts/engineering-skills.ts';
import {retainedSkillFreshness} from '../superagent/skill-freshness.ts';
import {copilotWorkflowReportInput} from '../agents/copilot-reports.ts';
import {clearGoalRequested,clearablePhase} from '../state/native-goal-clear.ts';
import {GlassboxReviewLedger,openGlassboxReview,recoverGlassboxCompletions,resolveGlassboxComparison,type GlassboxLauncher} from '../checks/glassbox-review.ts';

export interface NativeBinding { state:string; project:string; intake:string; session:string; pid:number; identity:string; token:string; bootstrap:string; nodeExecutable?:string;backend?:BackendBinding;backendConfiguration?:BackendConfiguration;initializing?:boolean;codexServer?:{pid:number;identity:string;endpoint?:string;token?:string};temporalEnvironment?:Record<string,string|null>;environmentMcp?:{attached:string[];unavailable:string[]} }
export interface NativeTool {
  readOnly?:boolean;
  name:string; description:string; parameters:Record<string,unknown>; defer:'never';
  handler:(args:any)=>Promise<{resultType:'success'|'failure';textResultForLlm:string;error?:string}>;
}

const controlSchema={type:'object',properties:{kind:{type:'string',enum:['pause','resume','cancel','amend']},
  outcome:{type:'string'},acceptance:{type:'array',items:{type:'string'}},dependencies:{type:'array',items:{type:'string'}},
  execution:{type:'string',enum:['pause','resume']}},required:['kind']};

const nonBlankText={type:'string',pattern:'\\S'};
const acceptanceSchema={type:'array',minItems:1,items:nonBlankText};
const dependenciesSchema={type:'array',items:{type:'string'}};
const settledBriefFields={
  outcome:{...nonBlankText,description:'The observable result for the goal.'},
  acceptance:{...acceptanceSchema,description:'Observable criteria for a successful goal.'},
  dependencies:{...dependenciesSchema,description:'Prerequisite assignment IDs. Use [] when there are none.'},
};
const settledBriefRequired=Object.keys(settledBriefFields);
const briefExample={outcome:'Export invoices as CSV',acceptance:['Downloaded CSV contains invoice dates and totals'],dependencies:[]};
const inputFormsSchema={type:'array',items:{type:'object',required:['input','accepted','otherwise'],
  properties:{input:nonBlankText,accepted:nonBlankText,otherwise:nonBlankText}},
  description:`${planShapes.inputs} is required only if the ticket parses or validates external input. State the accepted format and treatment of other input.`};

const securitySchema={type:'object',required:['signals','deployment','review','reason'],
  properties:{signals:{type:'array',items:{type:'object',required:['kind','where'],properties:{kind:{enum:[...securitySignalKinds]},where:nonBlankText}}},
    deployment:{enum:['public','private','local']},review:{enum:['required','not-required']},reason:nonBlankText},
  description:'The security-signals pass for the goal: each detected signal and where, the deployment, and whether reviews need a security section, with the reason.'};

export const planSchema={type:'array',minItems:1,
  description:'Optional decomposition into independently verifiable outcomes. Each key and outcome must be unique. Cover every brief criterion. Dependencies must name keys in the same plan and must be acyclic.',
  items:{type:'object',required:['key','outcome','acceptance','dependencies','covers'],properties:{
    key:{...nonBlankText,description:'Unique key within this plan.'},
    outcome:{...nonBlankText,description:'The independently verifiable result for this assignment.'},
    acceptance:{...acceptanceSchema,description:'Observable criteria for this assignment.'},
    dependencies:{type:'array',items:{type:'object',required:['on','reason'],properties:{on:nonBlankText,reason:nonBlankText}},
      description:`${planShapes.dependencies}. Name the concrete prerequisite or shared files. Use [] for independent tickets.`},
    inputs:inputFormsSchema,
    prototype:{type:'boolean',description:'true only for a throwaway prototype ticket: its code stays in the artifact directory and the target gets at most a decision note under docs/prototypes/.'},
    team:{type:'array',maxItems:3,items:{type:'object',required:['slice','files','acceptance'],properties:{slice:nonBlankText,
      files:{type:'array',minItems:1,items:nonBlankText},acceptance:{type:'array',minItems:1,items:nonBlankText}}},
      description:`${planShapes.team}. Optional disjoint slices for the ticket's Developer to delegate and integrate.`},
    covers:{type:'array',minItems:1,items:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
      description:'Zero-based indices into the goal brief acceptance array.'},
  }},
  examples:[[{key:'export',...briefExample,covers:[0]}]],
};

// Preserve the existing MCP argument boundary. The handler validates the
// planning fields once it knows the captured turn and whether work is active.
export const answerArgumentSchema={type:'object',required:['turn','revision','result'],properties:{
  turn:{type:'string'},revision:{type:'integer'},temporalRevision:{type:'integer',minimum:0},
  result:{type:'object',required:['message','notes','ready'],properties:{
    message:{type:'string'},notes:{type:'string'},ready:{type:'boolean'},discussionOnly:{type:'boolean'},
    caseQuestion:{type:'string',description:'Key of the draft ticket whose acceptance needs one owner answer, or outcome for a single ticket.'},
    ownerPending:{type:'boolean',description:'False only when nothing is pending for the owner. True for an open question, a decision, or a draft awaiting confirmation.'},
    action:{anyOf:[controlSchema,{type:'null'}]},
    actions:{type:'array',items:{type:'object',properties:{job:{type:'string'},control:controlSchema},required:['job','control']}},
  }},
}};

const answerResult=answerArgumentSchema.properties.result;
const answerDiscoverySchema={...answerArgumentSchema,properties:{...answerArgumentSchema.properties,
  result:{...answerResult,properties:{...answerResult.properties,
    brief:{type:'object',
      description:'Required when ready is true. While discussing, a draft may be incomplete. Prefer result.plan for new plans. The legacy brief.plan is still accepted. If both are supplied they must match.',
      properties:{
        outcome:{type:'string',description:settledBriefFields.outcome.description},
        acceptance:{type:'array',items:{type:'string'},description:settledBriefFields.acceptance.description},
        dependencies:settledBriefFields.dependencies,
        inputs:inputFormsSchema,
        security:securitySchema,
        plan:planSchema,
      },
      examples:[briefExample],
    },
    plan:planSchema,
  },if:{properties:{ready:{const:true}}},then:{required:['brief'],properties:{
    brief:{type:'object',required:settledBriefRequired,properties:settledBriefFields},
  }}},
}};

const evidenceIdentity={type:'string',minLength:1,maxLength:128};
const evidenceLookupSchema={type:'object',additionalProperties:false,properties:{
  intake:evidenceIdentity,outcome:evidenceIdentity,path:{type:'string',minLength:1,maxLength:256},
  diagnosis:{type:'string',minLength:3,maxLength:96},
  errorSignature:evidenceIdentity,revision:{type:'object',additionalProperties:false,
    required:['candidate','base','policyHash'],properties:{candidate:evidenceIdentity,base:evidenceIdentity,policyHash:evidenceIdentity}},
}};

const tools=[
  instructionResourceTool,
  {name:'model',description:'Inspect models or change model and reasoning on human request. Scope session changes this conversation. With global backend configuration, role tuples come from the startup config file and cannot be edited here; reset restores the startup tuple. In legacy mode, orchestrator, developer and verifier save project defaults for subsequent launches. Existing workers continue. Supply the captured turn for changes; incompatible settings are rejected.',inputSchema:{type:'object',properties:{turn:{type:'string'},scope:{type:'string',enum:['session','orchestrator','developer','verifier']},model:{type:'string'},reasoning:{type:'string'},list:{type:'boolean'},reset:{type:'boolean'}}}},
  {name:'context',description:'Read current delegation, job states, retained decisions, artifact directory and captured human turn. A Temporal execution status is runtime evidence; verified delivery needs matching delivery evidence. Call before decisions. Use evidence_for with a Temporal outcome key or current job ID for its retained checks, author transcripts and independent verification, including requested PR evidence. For compact evidence from a settled outcome in this project, supply evidence_for:{intake,outcome,revision?,path?,errorSignature?,diagnosis?}. Revision contains candidate, base and policyHash. Omit outcome to search recent completed goals by revision, repository-relative Git path, structured error signature or a literal diagnosis phrase. For requested PRs, publication:{source,base,groups?} reads the complete branch diff using exact commit IDs; groups list behavior, paths, validation and risks. Check omitted paths before publishing. publication_readback:{id,source,base,sourceRef,baseRef} reads actual provider mergeability and current remote refs; pending, stale or conflicts are unfinished. Historical messages use history_offset/history_limit (up to six). Pass skill_freshness:true to read the deterministic Matt Pocock skill report, source identities and age of the last successful check.',inputSchema:{type:'object',properties:{skill_freshness:{type:'boolean'},history_offset:{type:'integer',minimum:0},history_limit:{type:'integer',minimum:1,maximum:6},evidence_for:{anyOf:[{type:'string'},evidenceLookupSchema]},publication_readback:{type:'object',properties:{id:{type:'integer',minimum:1},source:{type:'string'},base:{type:'string'},sourceRef:{type:'string'},baseRef:{type:'string'}},required:['id','source','base','sourceRef','baseRef']},publication:{type:'object',properties:{source:{type:'string'},base:{type:'string'},groups:{type:'array',items:{type:'object',properties:{behavior:{type:'string'},paths:{type:'array',items:{type:'string'}},validation:{type:'array',items:{type:'string'}},risks:{type:'array',items:{type:'string'}}},required:['behavior','paths','validation','risks']}}},required:['source','base']}}}},
  {name:'read_sources',description:'Retrieve issue links from the current captured human planning turn when factory-context reports pending source reads. Use the retained snapshots as evidence and refresh context before answering.',inputSchema:{type:'object',properties:{turn:{type:'string'},revision:{type:'integer'}},required:['turn','revision'],additionalProperties:false}},
  {name:'delegate',description:'Return the existing assignment, or start a settled goal from the captured human conversation. No confirmation keyword is required. Respect discussion-only requests.',inputSchema:{type:'object',properties:{}}},
  {name:'answer',description:'Finish the captured human turn and retain its final answer, complete notes and brief or scoped actions. This closes the turn: use ordinary assistant text for progress and call answer only after requested operations are verified or blocked. The factory applies actions safely. For an explicit pause or resume of a Temporal intake, supply temporalRevision from factory-context. For an explicitly named outcome, echo its exact key in action.outcome and use outcomeControl.status for the revision. For a captured amendment, put only the kind and key in the action. The correction comes from the human message. A pause acknowledgement can precede the safe boundary. Use ready false while asking questions. A ready true complete brief starts automatically. Set discussionOnly true only when the human asks to discuss or plan without execution, false when they ask to proceed; the choice persists. Active goals always use ready false.',inputSchema:answerDiscoverySchema},
  {name:'new_goal',description:'Start a separate intake when the captured human message asks for additional or separate work in context. Interpret natural language. Supply the current intake ID, turn and revision from factory-context. If the human is confirming an earlier request, also supply requestMessage, its zero-based index in this intake history. Use confirmation only if intent was unclear and use the saved request instead of asking for it again. Status questions, discussion, changes to existing priority and amendments stay in the current intake. Settle the new brief before delegation.',inputSchema:{type:'object',additionalProperties:false,properties:{intake:{type:'string'},turn:{type:'string'},revision:{type:'integer',minimum:0},requestMessage:{type:'integer',minimum:0}}}},
  {name:'clear_goal',description:'Clear the current goal only on a captured human clear request, retaining history and any newer follow-up. Use fresh context turn/revision. Active owned work is paused first; refresh and retry until stopped. Success returns a blank current intake; a queued pause is not a completed clear. Earlier jobs and pauses remain intact.',inputSchema:{type:'object',properties:{turn:{type:'string'},revision:{type:'integer'}},required:['turn','revision']}},
  {name:'open_workers',description:'Only when the human asks: show this goal’s running Developer or Verifier in its own native CLI split pane. Attach the actual execution terminal; never start a duplicate session. Steer assignments through the Orchestrator.',inputSchema:{type:'object',properties:{}}},
  {name:'review',description:'Open the installed Glassbox local review UI when the human asks in natural language to review or compare code. Infer mode, refs and target from that request; use branch for a branch diff, commit for one commit, revisions for two explicit refs, and working for staged/unstaged/nonignored untracked changes. Set target to project when the human explicitly names the project checkout; this bypasses automatic job selection and cannot be combined with jobId. Otherwise resolve a named Factory Developer job from this conversation and read its actual worktree. This action captures an immutable in-progress snapshot without pausing or changing source, index, branch, instructions, or controls. Return the Glassbox local URL and retained comparison/snapshot identity.',inputSchema:{type:'object',properties:{mode:{type:'string',enum:['branch','commit','revisions','working']},target:{type:'string',enum:['project']},jobId:{type:'string'},base:{type:'string'},head:{type:'string'},commit:{type:'string'}},required:['mode']}},
  {name:'review_feedback',description:'Process comments only from an explicitly completed Glassbox review. Inspect current code and reconcile every comment as relevant, already satisfied, or superseded; old line numbers are snapshot anchors, never an instruction to patch blindly. Give a concrete reason per comment. Route relevant in-scope code fixes into the existing Developer job and independent Verifier, or create an ordinary scoped Factory assignment when no job exists. Never revive paused/cancelled work or exceed the reviewed comments.',inputSchema:{type:'object',properties:{reviewId:{type:'string'},revision:{type:'integer',minimum:1},jobId:{type:'string'},dispositions:{type:'array',items:{type:'object',properties:{commentId:{type:'string'},status:{type:'string',enum:['relevant','satisfied','superseded']},reason:{type:'string'}},required:['commentId','status','reason']}}},required:['reviewId','revision','dispositions']}},
];
export const nativeFactoryToolNames=tools.map(tool=>'factory-'+tool.name);

export function openNativeFactory(filename:string,sessionModels:()=>SessionModels|undefined=()=>undefined,glassboxLauncher?:GlassboxLauncher){
const binding=()=>JSON.parse(readFileSync(filename,'utf8')) as NativeBinding;
const initial=binding(),store=new FactoryStore(join(initial.state,'factory.sqlite'));
async function temporalStatus(intake: string, outcome?: string) {
  const { temporalConversationStatus } = await import('../work/temporal-assignment-status.ts');
  return temporalConversationStatus(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',outcome);
}
function boundContext(){
  const b=binding(),intake=store.intake(b.intake);
  if(b.session!==intake.native?.session)throw Error('The native conversation session has changed');
  const backend=b.backend?.cli??'copilot';
  if(backend!==(initial.backend?.cli??'copilot')||backend!==(intake.native?.backend?.cli??'copilot'))throw Error('The native backend binding has changed');
  const owner=intake.native?.owner;
  if(b.token!==initial.token||owner?.token!==b.token||(processIdentity(b.pid)!==b.identity
    && !(owner.childPid!==undefined&&processIdentity(owner.childPid)===owner.childIdentity)))throw Error('The native frontend ownership has changed');
  return {binding:b,intake};
}
function capture(data:{sessionId:string;cwd:string;prompt:string;agentId?:string},event?:string,admit?:(intake:Intake)=>void){
  if(data.agentId)return;
  const {binding:b,intake}=boundContext();
  if(typeof data.prompt!=='string'||!data.prompt.trim())throw Error('A native user prompt is required');
  const report=copilotWorkflowReportInput(store,intake,data.sessionId,data.prompt.trim());
  if(report.blocked)return {decision:'block',reason:report.blocked};
  if(data.sessionId!==b.session&&!/^[a-f\d-]{36}$/i.test(data.sessionId))throw Error('Invalid native session identity');
  if(!report.known&&data.sessionId!==b.session){
    const created=store.newNativeGoal(intake.id,intake.revision,{
      sessionPrompt:{session:data.sessionId,prompt:data.prompt.trim()},
    });
    writeFileSync(filename,JSON.stringify({...b,intake:created.id,session:data.sessionId}));
    admit?.(created);
    return;
  }
  admit?.(intake);
  if(!report.known)captureNativeInput(store,intake.id,data.prompt,event,b.bootstrap);
}
function context(purpose?:'model'){
  const {binding:b,intake}=boundContext();let inputReadFailure:unknown;
  try{syncNativeInput(store,intake.id,b.bootstrap);}catch(error){
    if(b.backend?.cli!=='codex')throw error;
    inputReadFailure=error;
  }
  const current=boundContext();
  if(purpose==='model'&&inputReadFailure)throw inputReadFailure;
  if(purpose==='model'&&current.intake.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover');
  if(purpose==='model'&&current.intake.native?.codexGoalPaused)throw Error(nativeGoalPausedMessage);
  return {...current,inputReadFailure};
}
function pendingIssue(intake: ReturnType<FactoryStore['intake']>) {
  const input=intake.native?.input;
  if(!input||input.completed||input.kind==='bootstrap')return;
  return nextIssue(input.recorded?intake:{...intake,messages:[...intake.messages,{role:'user',content:input.prompt}]});
}
function nativeCorrection(refusals:readonly string[]){
  return planningCorrection(refusals)+'\nRefresh factory-context and call factory-answer again for the same captured turn and current revision.';
}
function refusePlan(intake:ReturnType<FactoryStore['intake']>,reason:string,returned?:true){
  const native=intake.native!,input=native.input!;
  const refusals=[...input.planningCorrection?.refusals??[],reason];
  const exhausted=refusals.length>=MAX_PLAN_REFUSALS;
  const failure=exhausted?planningFailure(refusals):undefined;
  store.updateIntake(intake.id,intake.revision,{
    ...(failure?{pending:false,ready:false,lastError:failure,
      ...(!input.recorded?{messages:[...intake.messages,{role:'user' as const,content:input.prompt}]}:{})}:{}),
    native:{...native,input:{...input,planningCorrection:{refusals,returned},...(failure?{completed:true,recorded:true}:{})}},
  });
  return failure??nativeCorrection(refusals);
}
function validatePlanningAnswer(intake:ReturnType<FactoryStore['intake']>,result:Record<string,unknown>){
  try{return validateIntakeReply(result,false,{security:planningRequiresSecurity(intake.native?.suppliedInstructions)});}
  catch(error){throw Error(refusePlan(intake,error instanceof Error?error.message:String(error),true));}
}
function continuePlanning(intake:ReturnType<FactoryStore['intake']>){
  const native=intake.native!,input=native.input!;
  if(input.kind!=='message'||intake.job||intake.temporalAdmission||
    store.temporalRouteForIntake(intake.id)&&pendingIssue(intake))return nativeStopContinuation;
  const prior=input.planningCorrection;
  if(prior?.returned){
    // The rejected tool call already counted this provider turn.
    store.updateIntake(intake.id,intake.revision,{native:{...native,input:{...input,planningCorrection:{refusals:prior.refusals}}}});
    return nativePlanningFeedback+nativeCorrection(prior.refusals);
  }
  const result=refusePlan(intake,MISSING_PLAN_RESULT);
  return nativePlanningFeedback+(prior?.refusals.length===MAX_PLAN_REFUSALS-1?result+'\nReport this closed turn’s failure to the human.':result);
}
async function call(name:string,args:any){
  const observed=context(),{binding:b,intake}=observed;
  if(name!=='context'&&observed.inputReadFailure)throw observed.inputReadFailure;
  if(intake.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover; its factory actions are fenced');
  if(name==='read_instructions'){
    const snapshot=intake.native?.suppliedInstructions;
    if(!snapshot)throw Error('Captured instructions are unavailable');
    return readInstructionResource(snapshot,args.path);
  }
  if(name==='model'){
    const api=sessionModels();if(!api)throw Error('Model controls require the connected native CLI session');
    const current=await api.getCurrent(),preferences=store.project(intake.project).modelPreferences;
    const configured=initial.backendConfiguration;
    if(b.backend?.cli==='codex'&&!configured)throw Error('Codex model controls require the global startup backend configuration');
    const roles=Object.fromEntries((['orchestrator','developer','verifier'] as const).map(role=>{
      const tuple=configured?.roles[role];
      return [role,tuple?{cli:tuple.cli,modelId:tuple.model,reasoningEffort:tuple.reasoning}:modelSelection(role,preferences)];
    }));
    if(args.model===undefined&&args.reasoning===undefined&&!args.reset)return {current,roles,...(args.list?{available:(await api.list({})).list.map(model=>({id:model.id,name:model.name,reasoning:model.capabilities?.supports?.reasoning_effort,policy:model.policy?.state}))}:{} )};
    const assertTurn=()=>{const latest=context().intake,input=latest.native?.input;
      if(latest.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover');
      if(!input||input.id!==args.turn||input.kind==='bootstrap'||input.completed)throw Error('A current captured human request is required to change model settings');};
    assertTurn();
    const scope=args.scope??'session';
    if(!['session','orchestrator','developer','verifier'].includes(scope))throw Error('Unknown model-setting scope');
    if(configured&&scope!=='session')throw Error('Role defaults are controlled by the global backend config file; edit it and restart the factory');
    if(args.reset&&(args.model!==undefined||args.reasoning!==undefined))throw Error('Choose a setting or reset it, not both');
    if(args.reset&&scope!=='session'){
      store.setModelPreference(intake.project,scope as CopilotRole,undefined);
      return {scope,selected:modelSelection(scope as CopilotRole),applies:'subsequent launches'};
    }
    const selection=args.reset?roles.orchestrator:undefined;
    const choice=chooseModel((await api.list({})).list,scope==='session'?current:roles[scope]!,selection?{model:selection.modelId,reasoning:selection.reasoningEffort}:args);assertTurn();
    if(scope!=='session'){
      store.setModelPreference(intake.project,scope as CopilotRole,choice);
      return {scope,selected:choice,applies:'subsequent launches',message:'Role preference saved. Existing invocations keep their current model.'};
    }
    await api.switchTo(choice);
    const applied=await api.getCurrent();
    if(applied.modelId!==choice.modelId||(choice.reasoningEffort!==undefined&&applied.reasoningEffort!==choice.reasoningEffort))
      throw Error(`The native CLI did not apply the requested setting; current model is ${applied.modelId}, reasoning ${applied.reasoningEffort??'default'}`);
    return {scope:'session',current:applied,message:'Model settings updated for this conversation.'};
  }
  if(name==='read_sources'){
    const input=intake.native?.input;
    if(!input||input.id!==args.turn||intake.revision!==args.revision)throw Error('Refresh context before reading sources');
    if(!store.temporalRouteForIntake(intake.id)||intake.temporalAdmission||intake.job||!pendingIssue(intake)){
      throw Error('The current Temporal planning turn has no pending source reads');
    }
    const retained=input.recorded?intake:store.updateIntake(intake.id,intake.revision,{
      messages:[...intake.messages,{role:'user',content:input.prompt}],
      native:{...intake.native!,input:{...input,recorded:true}},
    });
    const {processTemporalNativeSources}=await import('../work/temporal-delegation.ts');
    await processTemporalNativeSources(store,b.state,retained.id,AbortSignal.timeout(90_000));
    const latest=boundContext().intake;
    if(latest.id!==retained.id||latest.native?.input?.id!==input.id)throw Error('A newer human turn arrived; refresh factory context');
    return {sources:temporalIssueSourceViews(latest.sources),revision:latest.revision};
  }
  if(name==='context'){
    if(args.skill_freshness===true)return retainedSkillFreshness(b.state);
    if(args.evidence_for!==undefined&&typeof args.evidence_for!=='string'){
      const {inspectHistoricalTemporalEvidence}=await import('../work/temporal-assignment-status.ts');
      const evidence=await inspectHistoricalTemporalEvidence(store,intake.id,
        process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',args.evidence_for);
      if(boundContext().intake.id!==intake.id)throw Error('The native conversation changed during evidence lookup');
      return evidence;
    }
    const database=join(b.state,'factory.sqlite');await recoverGlassboxCompletions(database);
    const currentJobs=store.conversationJobs(intake),assignments=store.conversationAssignments(intake),reviewLedger=new GlassboxReviewLedger(database);
    for(const item of reviewLedger.all().filter(review=>review.intake===intake.id))for(const revision of item.revisions.filter(entry=>entry.status==='queued')){
      const applied=store.list(intake.project).some(job=>job.phase==='Delivered'&&job.glassboxFeedbackRefs?.some(ref=>ref.review===item.id&&ref.revision===revision.revision));
      if(applied)reviewLedger.updateRevision(item.id,revision.revision,{status:'applied'});
    }
    const glassboxReviews=reviewLedger.all().filter(item=>item.intake===intake.id).map(item=>({
      id:item.id,reviewId:item.glassboxId,url:item.url,repo:item.repo,job:item.job,mode:item.mode,base:item.base,head:item.head,snapshotId:item.snapshotId,status:item.status,error:item.error,
      revisions:item.revisions.map(revision=>{const linked=intake.glassboxFollowups?.find(entry=>entry.review===item.id&&entry.revision===revision.revision)?.job??revision.job;
       const linkedJob=linked?store.get(linked):undefined;return {...revision,...(linked?{job:linked}:{}),
        ...(linkedJob?{delivery:linkedJob.phase,deliveredCommit:linkedJob.deliveredCommit}:{} )};})}));reviewLedger.close();
    let temporalEvidence;
    if(args.evidence_for!==undefined){
      if(intake.temporalAdmission){
        const {inspectTemporalIntake}=await import('../work/temporal-assignment-status.ts');
        temporalEvidence=await inspectTemporalIntake(store,intake.id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',args.evidence_for);
      }else if(!assignments.some(job=>job.id===args.evidence_for))throw Error('Evidence requires a current conversation job ID');
    }
    const jobs=currentJobs.map(job=>({id:job.id,phase:job.phase,effect:job.effect??'change',result:job.result,outcome:job.outcome,acceptance:job.acceptance,
      dependencies:job.dependencies,generation:job.generation,candidate:job.candidate,deliveredCommit:job.deliveredCommit,
      waiting:job.waiting,waitingFor:job.waitingFor,control:job.control,feedback:job.feedback?.slice(-6),lastError:job.lastError,
      workspace:job.workspace,instructions:job.instructions,
      evidence:args.evidence_for===job.id?{checks:job.evidence??[],development:job.development??[],verification:job.verification}:undefined,
      invocation:job.invocation?{kind:job.invocation.kind,terminal:job.invocation.handle?.address,directory:job.invocation.spec.directory}:undefined}));
    const offset=Number.isSafeInteger(args.history_offset)?Math.max(0,args.history_offset):0;
    const loaded=intake.native?.loadedInstructions;
    const loadedInstructions=loaded?.owner===intake.native?.owner?.token&&loaded?.session===intake.native?.session?loaded:undefined;
    const scoped=intake.temporalAdmission?.workflowType==='goalWorkflow'&&intake.native?.input?.kind==='control'
      ?explicitNativeOutcomeControl(intake.native.input.prompt):undefined;
    const [temporal,outcomeStatus]=await Promise.all([
      intake.temporalAdmission||(intake.pending&&intake.temporalTurn)?temporalStatus(intake.id):undefined,
      scoped?temporalStatus(intake.id,scoped.outcome):undefined,
    ]);
    const retainedControl=intake.native?.temporalControl;
    const pendingTemporalControl=retainedControl&&retainedControl.input===intake.native?.input?.id
      ?{status:'UNCONFIRMED',kind:retainedControl.kind,updateId:retainedControl.input,
        expectedRevision:retainedControl.expectedRevision,outcome:retainedControl.outcome}:undefined;
    const canReadSources=!intake.temporalAdmission&&!intake.job;
    const sourceRoute=(canReadSources||intake.sources?.length)?store.temporalRouteForIntake(intake.id):undefined;
    const project=intakeProject(store,intake),input=intake.native?.input;
    const workflow=routeSuggestion(intake,project,input&&!input.recorded&&input.kind!=='bootstrap'?input.prompt:undefined).line;
    return {status:temporal??store.goalStatus(intake.id),...(temporalEvidence?{temporalEvidence}:{}),delegated:!!(intake.job||intake.temporalAdmission),jobs,
      ...(pendingTemporalControl?{pendingTemporalControl}:{}),
      ...(scoped?{outcomeControl:{...scoped,status:outcomeStatus}}:{}),
      sourceReadsPending:canReadSources&&!!sourceRoute&&!!pendingIssue(intake),turn:intake.native?.input?.id,glassboxReviews,
      ...(intake.lastError&&!intake.pending?{lastError:intake.lastError}:{}),
      architectureRules:architectureRulesLine(project),
      ...(project.environments?.length?{environments:environmentsLine(project.environments,environmentMcpReasons(project.environments,environmentMcpMissing(project.environments,b.environmentMcp?.attached)))}:{}),
      intakeWorkflow:[workflow,intakeSteeringInstruction(intake,project,store)].filter(Boolean).join(' '),
      ...(()=>{const costBudget=planningBudgetLine(store,intake);return costBudget?{costBudget}:{};})(),
      ...(()=>{const projectGoals=intake.temporalAdmission||intake.job?undefined:projectGoalsContext(store,b.state,intake);return projectGoals?.length?{projectGoals}:{};})(),
      ...(store.tickets(intake.id).length?{tickets:store.tickets(intake.id).map(ticketView)}:{}),
      ...(observed.inputReadFailure?{inputReadError:String(observed.inputReadFailure)}:{}),
      ...(args.publication!==undefined?{publication:await publicationEvidence(new GitDelivery(),store.project(intake.project).repo,join(b.state,'native',intake.id,'artifacts'),args.publication)}:{}),
      ...(args.publication_readback!==undefined?{publicationReadback:await publicationReadback(new GitDelivery(),store.project(intake.project),args.publication_readback)}:{}),
      contributors:assignments.filter(job=>job.assignment).map(job=>({id:job.id,assignment:job.assignment,contributions:job.contributions,
        outcome:job.outcome,acceptance:job.acceptance,effect:job.effect??'change',phase:job.phase,pausedBy:job.pausedBy,
        candidate:job.candidate,result:job.result,workspace:job.workspace,control:job.control,feedback:job.feedback,
        invocation:job.invocation?{kind:job.invocation.kind,terminal:job.invocation.handle?.address,directory:job.invocation.spec.directory}:undefined,
        evidence:args.evidence_for===job.id?{checks:job.evidence??[],development:job.development??[],verification:job.verification}:undefined})),
      artifactDirectory:join(b.state,'native',intake.id,'artifacts'),
      background:intake.invocation||intake.coordination?{
        kind:intake.invocation?.issue?'source':intake.coordination?'coordination':'conversation',
        invocation:intake.invocation?.spec.id,terminal:intake.invocation?.handle?.address,
        reason:intake.coordination?.reason,job:intake.coordination?.job,url:intake.invocation?.issue?.url,
      }:undefined,
      intake:{id:intake.id,project:intake.project,revision:intake.revision,ready:intake.ready,pending:intake.pending,
        job:intake.job,jobs:intake.jobs,notes:intake.notes,brief:intake.brief,plan:intake.plan,caseHold:intake.caseHold,caseAnswers:intake.caseAnswers,
        sources:sourceRoute?temporalIssueSourceViews(intake.sources):intake.sources,instructions:intake.instructions,
        native:{session:intake.native?.session,backend:intake.native?.backend,input:intake.native?.input,receipt:intake.native?.receipt,delegations:intake.native?.delegations??[],skills:intake.native?.skills??[],suppliedInstructions:intake.native?.suppliedInstructions,loadedInstructions,discussionOnly:intake.native?.discussionOnly??false,codexGoalPaused:intake.native?.codexGoalPaused??false},historyCount:intake.messages.length,
        messages:args.history_limit?intake.messages.slice(offset,offset+Math.min(6,Math.max(1,args.history_limit))):undefined},
      project,selection:store.selection(),snapshotAt:new Date().toISOString()};
  }
  if(name==='delegate'){
    if(intake.native?.codexGoalPaused)throw Error('The captured native goal is paused; preserve it until the human resumes');
    const admission=intake.temporalAdmission;
    if(admission){
      const state=deliveryState(intake);
      if((state.kind==='starting'||state.kind==='never-started')&&!admission.cancelStartRequested&&intake.ready&&!intake.pending){
        const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
        const status=await delegateSelectedTemporalIntake(store,b.state,intake.id,intake.revision);
        return {delegated:true,status};
      }
      return {delegated:true,status:await temporalStatus(intake.id)};
    }
    if(intake.job)return {jobs:intake.jobs??[intake.job],status:store.goalStatus(intake.id)};
    if(!intake.native?.input||intake.native.input.kind==='bootstrap')throw Error('A captured human goal is required');
    if(intake.native.response)return {queued:true,turn:intake.native.response.input,
      message:'The saved answer is awaiting runner dispatch. No second intake or authorization is needed; factory-context reports the resulting assignment.'};
    if(intake.native.discussionOnly)throw Error('This goal is discussion-only; retain the human request to proceed before starting');
    const prepared=intake.native.input.recorded?intake:store.updateIntake(intake.id,intake.revision,{messages:[...intake.messages,{role:'user',content:intake.native.input.prompt}],native:{...intake.native,input:{...intake.native.input,recorded:true}}});
    if(store.temporalRouteForIntake(prepared.id)){
      if(pendingIssue(prepared))throw Error('Read the retained issue sources before delegating');
      const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
      const status=await delegateSelectedTemporalIntake(store,b.state,prepared.id,prepared.revision);
      const current=boundContext().intake,input=current.native?.input;
      if(current.id===prepared.id&&input&&input.id===prepared.native?.input?.id&&!input.completed){
        store.updateIntake(current.id,current.revision,{native:{...current.native!,input:{...input,completed:true}}});
      }
      return {delegated:true,status};
    }
    const job=await delegateNativeIntake(store,prepared),current=store.intake(intake.id);
    store.updateIntake(current.id,current.revision,{native:{...current.native!,input:{...current.native!.input!,completed:true}}});
    return {jobs:store.intake(intake.id).jobs??[job.id],message:'Implementation delegated. The factory owns delivery.'};
  }
  if(name==='answer'){
    const input=intake.native?.input;
    if(!input||args.turn!==input.id||args.revision!==intake.revision)throw Error('The context changed; refresh factory context before answering');
    if(input.kind==='bootstrap')return {message:'Bootstrap is read-only. Await the human goal.'};
    if(!args.result||typeof args.result!=='object')throw Error('A complete native answer is required');
    const superseded=store.conversationAssignments(intake).some(job=>(input.intentRevisions[job.id]??0)!==(job.controlRevision??0));
    if(superseded&&(input.completed||!isInformationalReply(args.result)))throw Error('A newer control supersedes this answer; preserve the newer control and refresh context');
    if(input.completed){
      if(intake.caseHold) return {message:intake.caseHold.question,ready:false,delegated:false,revision:intake.revision};
      const result=args.result;
      if(result.ready!==false||result.action!=null||Object.keys(result).some(key=>!['message','notes','ready','action','ownerPending'].includes(key))
        ||typeof result.message!=='string'||!result.message.trim()||typeof result.notes!=='string'||!result.notes.trim())
        throw Error('This human turn is complete. Only final message and notes can be refreshed; new actions require a new human turn.');
      const ownerPending=typeof result.ownerPending==='boolean'?result.ownerPending:undefined;
      const current=intake.notes===result.notes&&intake.messages.at(-1)?.content===result.message&&intake.messages.at(-1)?.ownerPending===ownerPending?intake:
        store.updateIntake(intake.id,intake.revision,{notes:result.notes,messages:[...intake.messages,{role:'assistant',content:result.message,
          ...(ownerPending!==undefined?{ownerPending}:{})}]});
      return {message:'Final notes retained; execution controls unchanged.',revision:current.revision};
    }
    if(intake.temporalAdmission){
      const result=args.result;
      const {message,notes,ownerPending}=validateIntakeReply(result,true);
      let acknowledgement: unknown;
      let current=intake;
      if(result.action){
        const scoped=intake.temporalAdmission.workflowType==='goalWorkflow'?explicitNativeOutcomeControl(input.prompt):undefined;
        const kind=scoped?.kind??explicitNativeControl(input.prompt);
        const keys=Object.keys(result.action);
        if(input.kind!=='control'||!kind||kind!==result.action.kind||scoped?.outcome!==result.action.outcome||
            keys.length!==(scoped?2:1)||keys.some(key=>key!=='kind'&&key!=='outcome')||
            Object.keys(result).some(key=>!['message','notes','ready','action','ownerPending'].includes(key))){
          throw Error('Temporal control requires the matching captured human pause, resume, cancel or amend command');
        }
        const expectedRevision=args.temporalRevision;
        if(kind!=='cancel'&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)){
          throw Error('Temporal control needs the observed control revision');
        }
        const outcome=scoped?.outcome;
        const instruction=scoped?.kind==='amend'?scoped.instruction:undefined;
        const requested={input:input.id,kind,expectedRevision:kind==='cancel'?undefined:expectedRevision,outcome,instruction};
        const previous=intake.native?.temporalControl;
        if(previous?.input===input.id&&JSON.stringify(previous)!==JSON.stringify(requested)){
          throw Error('Retry the same retained Temporal control request');
        }
        if(previous?.input!==input.id){
          current=store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,temporalControl:requested}});
        }
        const {requestTemporalControl}=await import('../work/temporal-assignment-status.ts');
        const assertCurrent=()=>{
          if(context().intake.revision!==current.revision)throw Error('A newer context superseded the Temporal control');
        };
        assertCurrent();
        const control=kind==='cancel'?{kind,outcome}:kind==='amend'
          ?{kind,outcome,expectedRevision,updateId:input.id,instruction:instruction!}
          :{kind,expectedRevision,updateId:input.id,outcome};
        acknowledgement=await requestTemporalControl(store,intake.id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',
          control,assertCurrent);
      }else{
        if(intake.native?.temporalControl?.input===input.id)throw Error('Reconcile the retained Temporal control before finishing this answer');
        if(!isInformationalReply(result))throw Error('Temporal conversation replies must be informational or a captured explicit control');
      }
      const latest=boundContext().intake;
      if(latest.revision!==current.revision)throw Error('A newer human turn arrived; refresh the retained Temporal status');
      const completed=store.updateIntake(latest.id,latest.revision,{pending:false,ready:false,notes,
        messages:[...latest.messages,...(!input.recorded?[{role:'user' as const,content:input.prompt}]:[]),{role:'assistant',content:message,
          ...(ownerPending!==undefined?{ownerPending}:{})}],
        native:{...latest.native!,input:{...input,recorded:true,completed:true},temporalControl:undefined}});
      return {message:'Answer retained.',revision:completed.revision,...(acknowledgement?{acknowledgement}:{})};
    }
    const project=intakeProject(store,intake);
    if(intake.invocation&&!intake.job)throw Error('A source retrieval is still running; refresh context before settling the initial brief');
    if(store.temporalRouteForIntake(intake.id)){
      if(pendingIssue(intake))throw Error('Read the retained issue sources before settling the answer');
      if(intake.job||intake.jobs?.length||intake.native?.response)throw Error('Retained legacy work needs reconciliation before Temporal delegation');
      const result=args.result;
      if(result.action!=null||result.actions?.length)throw Error('An unassigned intake cannot apply execution controls');
      const {message,notes,ready,brief,plan,ownerPending,caseHold,caseAnswers}=applyCasePlanning(project,intake,validatePlanningAnswer(intake,result));
      const discussionOnly=typeof result.discussionOnly==='boolean'?result.discussionOnly:intake.native?.discussionOnly;
      const settled=store.updateIntake(intake.id,intake.revision,{pending:false,ready,notes,brief,plan,caseHold,caseAnswers,lastError:undefined,retryAfter:undefined,
        messages:[...intake.messages,...(!input.recorded?[{role:'user' as const,content:input.prompt}]:[]),{role:'assistant',content:message,
          ...(ownerPending!==undefined?{ownerPending}:{})}],
        native:{...intake.native!,discussionOnly,receipt:undefined,input:{...input,recorded:true,completed:true}}});
      if(!settled.ready||discussionOnly||settled.native?.codexGoalPaused){
        return {message:caseHold?.question??'Answer retained.',ready,delegated:false,revision:settled.revision};
      }
      const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
      const status=await delegateSelectedTemporalIntake(store,b.state,settled.id,settled.revision);
      return {message:'Answer retained.',ready,delegated:true,status,revision:store.intake(settled.id).revision};
    }
    const result=intake.job?{notes:intake.notes,ready:false,...args.result}:args.result;
    let caseAnswers=intake.caseAnswers;
    if(intake.job)validateIntakeReply(result,true);
    else {
      const planned=applyCasePlanning(project,intake,validatePlanningAnswer(intake,result));
      caseAnswers=planned.caseAnswers;
      if(planned.caseHold){
        const held=store.updateIntake(intake.id,intake.revision,{pending:false,ready:false,start:false,
          notes:planned.notes,brief:planned.brief,plan:planned.plan,caseHold:planned.caseHold,caseAnswers:planned.caseAnswers,
          messages:[...intake.messages,...(!input.recorded?[{role:'user' as const,content:input.prompt}]:[]),
            {role:'assistant',content:planned.message,ownerPending:planned.ownerPending}],
          native:{...intake.native!,input:{...input,recorded:true,completed:true}}});
        return {message:planned.message,ready:false,delegated:false,revision:held.revision};
      }
    }
    if(intake.job)store.jobConversationActions(intake,result);
    store.updateIntake(intake.id,intake.revision,{pending:true,caseHold:undefined,caseAnswers,snapshotAt:new Date().toISOString(),intentRevisions:input.intentRevisions,
      ...(!input.recorded?{messages:[...intake.messages,{role:'user' as const,content:input.prompt}]}:{}),
      native:{...intake.native!,input:{...input,recorded:true},response:{input:input.id,result},receipt:undefined}});
    const deadline=Date.now()+1000;
    while(Date.now()<deadline){
      const current=store.intake(intake.id),receipt=current.native?.receipt;
      if(receipt?.input===input.id){if(receipt.error)throw Error(receipt.error);return {message:'Answer retained.',ready:current.ready,delegated:!!current.job,jobs:current.jobs??[],revision:current.revision};}
      if(current.native?.input?.id!==input.id)throw Error('A newer human turn superseded the answer');
      await setTimeout(100);
    }
    return {message:'Answer saved. Runner processing is pending; inspect factory context for the resulting job state.',queued:true,turn:input.id};
  }
  if(name==='clear_goal'){
    if(args.turn!==intake.native?.input?.id||args.revision!==intake.revision)throw Error('Refresh current context before clearing the goal');
    if(!intake.job&&!intake.brief&&intake.cleared)return {cleared:true,intake:intake.id,message:'No current goal; history is retained.'};
    if(!clearGoalRequested(intake))throw Error('A captured human request to clear the current goal is required');
    let temporal:{workflowId:string;runId:string}|undefined;
    if(intake.temporalAdmission){
      const status=await temporalStatus(intake.id);
      const control=status&&'control' in status?status.control as {phase?:string;pausedByUser?:boolean;controlRevision?:number}:undefined;
      const stopped=status&&(['COMPLETED','FAILED','CANCELLED','TERMINATED','TIMED_OUT'].includes(status.status)
        ||(status.status==='RUNNING'&&control?.phase==='Paused'&&control.pausedByUser===true));
      if(!stopped||!status.runId){
        if(status?.status==='RUNNING'&&!control?.pausedByUser&&Number.isSafeInteger(control?.controlRevision)){
          const {requestTemporalControl}=await import('../work/temporal-assignment-status.ts');
          await requestTemporalControl(store,intake.id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',
            {kind:'pause',expectedRevision:control!.controlRevision!,updateId:intake.native!.input!.id+'-clear'},()=>{
              if(context().intake.revision!==intake.revision)throw Error('A newer context superseded the clear request');
            });
        }
        return {cleared:false,message:'The retained Temporal run still needs an observed stop before clearing. Refresh context and retry.'};
      }
      temporal={workflowId:status.workflowId,runId:status.runId};
    }
    const jobs=store.conversationAssignments(intake);
    if(jobs.some(job=>!clearablePhase(job.phase)||job.invocation||job.control)){
      if(!jobs.some(job=>job.control))store.requestConversationControl(intake.id,{kind:'pause'});
      return {cleared:false,queued:true,message:'Owned work is being paused. The current goal remains until its workers stop; refresh context and retry.'};
    }
    const created=store.clearNativeGoal(intake.id,intake.revision,temporal);
    writeFileSync(filename,JSON.stringify({...b,intake:created.id}));
    return {cleared:true,intake:created.id,message:'Current goal cleared; history and any newer human follow-up are retained.'};
  }
  if(name==='new_goal'){
    const input=intake.native?.input,jobs=store.conversationJobs(intake);
    const captured=input&&(input.human||['hook','journal','retained'].includes(input.source??''));
    const bound=Object.keys(args).length>0;
    const current={intake:intake.id,turn:input?.id,revision:intake.revision};
    const stale=bound?(['intake','turn','revision'] as const).filter(key=>args[key]!==current[key]):[];
    if(stale.length)throw Error(`Stale new-goal ${stale.join(', ')}. Read factory-context and use its current captured intake, turn and revision; do not repeat the stale call.`);
    if(!captured)throw Error('No captured human request is available. Read factory-context; machine notifications cannot authorize a new goal.');
    if(input.kind==='bootstrap')throw Error('Startup input cannot authorize a new goal. Read factory-context and retain the existing work.');
    if(input.completed)throw Error('This captured human turn is already completed. Read factory-context for its retained assignment and any pending work; do not reuse a completed turn for a new goal.');
    if(input.newGoalConsumed)throw Error('This captured request already started a separate intake. Read factory-context and settle that intake instead of repeating new_goal.');
    if(bound&&input.kind==='delegate')throw Error('This captured input delegates the settled brief. Use factory-delegate for that brief instead of new_goal.');
    if(bound&&input.kind!=='message')throw Error('This captured input is an execution control. Apply its retained control to existing work instead of opening a new goal.');
    // Retain compatibility for existing callers using an explicit command with no tool arguments.
    const separate=bound||input.newGoal||((jobs.length>0||intake.temporalAdmission)&&explicitNativeNewGoal(input.prompt));
    let finished=jobs.length>0&&jobs.every(job=>['Delivered','Completed','Cancelled'].includes(job.phase));
    if(!separate&&intake.temporalAdmission){
      const status=await temporalStatus(intake.id);
      const receipts=status&&'outcomeReceipts' in status?status.outcomeReceipts:undefined;
      const remaining=receipts?.filter(outcome=>outcome.status!=='Cancelled'||outcome.workflowId)??[];
      finished=status?.status==='CANCELLED'||(status?.status==='COMPLETED'&&
        !!receipts?.length&&remaining.every(outcome=>outcome.status!=='Blocked')&&
        (remaining.length<=1||remaining.every(outcome=>outcome.status==='Superseded')||
          ('aggregate' in status&&!!status.aggregate&&finalReviewReport(status.aggregate).aggregate!==false)));
    }
    if(!separate&&!finished)
      throw Error('Active assignments need an explicit separate-goal request. If this captured message requests separate work, read factory-context and supply its intake, turn and revision; otherwise answer or amend the existing work.');
    const created=store.newNativeGoal(intake.id,intake.revision,{requestMessage:args.requestMessage});
    writeFileSync(filename,JSON.stringify({...b,intake:created.id}));
    return {intake:created.id,message:'New intake started; existing work is retained. Settle the goal to start automatically, or retain an explicit discussion-only request.'};
  }
  if(name==='open_workers'){
    const sources=store.temporalForegroundGoals(intake).filter(item=>item.id===intake.id||store.temporalRouteForIntake(item.id));
    if(intake.temporalAdmission&&!sources.some(item=>item.id===intake.id))sources.push(intake);
    const terminals=[];
    const finished:string[]=[];
    const unavailable=[];
    if(sources.length){
      const parent=intake.native?.owner?.terminal;
      if(!parent)throw Error('A current native parent terminal is required');
      const {inspectTemporalWorkerViews}=await import('../work/temporal-assignment-status.ts');
      const readbacks=await Promise.allSettled(sources.map(source=>inspectTemporalWorkerViews(
        store,source.id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233')));
      const views=[];
      for(const [index,readback] of readbacks.entries()){
        if(readback.status==='fulfilled')views.push(...readback.value);
        else{
          const source=sources[index]!;
          unavailable.push({intake:source.id,runId:source.temporalAdmission?.runId,error:String(readback.reason)});
        }
      }
      const adapter=new HerdrAdapter();
      const eligible=()=>{
        try{
          const latest=boundContext().intake;
          return latest.id===intake.id&&latest.native?.owner?.terminal===parent&&!latest.native.owner.retiring;
        }catch{return false;}
      };
      const attached=await attachWorkerViews(views,adapter,parent,eligible);
      terminals.push(...attached.terminals);
      finished.push(...attached.finished);
    }
    if(!intake.temporalAdmission)for(const job of store.conversationAssignments(intake))terminals.push({job:job.id,terminal:await openWorkerView(store,b.state,job.id,intake.native?.owner?.space,false,b.nodeExecutable??'node.exe')});
    return {terminals,...(unavailable.length?{unavailable}:{}),
      ...(finished.length&&!terminals.length?{message:finishedWorkerMessage(intake.id)}:{})};
  }
  if(name==='review'){
    const available=store.conversationJobs(intake),requested=args.jobId;
    if(args.target!==undefined&&args.target!=='project')throw Error('A review target must be project when explicitly supplied');
    if(args.target==='project'&&requested)throw Error('A project-checkout review cannot also select a Factory job');
    let job=requested?available.find(item=>item.id===requested):undefined;
    if(requested&&!job)throw Error('A review job must belong to the current Orchestrator conversation');
    if(!job&&args.target!=='project'){const active=available.filter(item=>item.workspace&&!['Cancelled','Paused'].includes(item.phase));if(active.length===1)job=active[0];
      else if(active.length>1)return {status:'ambiguous',message:'More than one active Factory workspace is available. Name the job or comparison target before opening a review.',
        choices:active.map(item=>({job:item.id,outcome:item.outcome,phase:item.phase,workspace:item.workspace!.path}))};}
    const repo=job?.workspace?.path??store.project(intake.project).repo;
    if(job&&!job.workspace)throw Error('The selected Factory Developer workspace is not available yet');
    const request=args.mode==='branch'?{mode:'branch' as const,head:args.head,base:args.base,projectBase:job?.workspace?.base}
      :args.mode==='commit'?{mode:'commit' as const,commit:args.commit}
      :args.mode==='revisions'?{mode:'revisions' as const,base:args.base,head:args.head}
      :args.mode==='working'?{mode:'working' as const}:undefined;
    if(!request)throw Error('Choose a comparison mode from the captured human request');
    const comparison=await resolveGlassboxComparison(repo,request),opened=await openGlassboxReview({database:join(b.state,'factory.sqlite'),state:b.state,
      intake:intake.id,session:b.session,project:intake.project,repo,...(job?{job:job.id}:{}),comparison},glassboxLauncher);
    if('empty' in opened)return {status:'empty',comparison:opened};
    const ledger=new GlassboxReviewLedger(join(b.state,'factory.sqlite'));
    try{const record=ledger.all().find(item=>item.glassboxId===opened.reviewId);return {status:'open',url:opened.url,reviewId:opened.reviewId,
      mode:comparison.mode,base:comparison.base,head:comparison.head,snapshotId:record?.snapshotId,job:job?.id,
      inProgress:!!job&&['Working','Verifying','Integrating'].includes(job.phase),reused:opened.reused??false};}
    finally{ledger.close();}
  }
  if(name==='review_feedback'){
    const ledger=new GlassboxReviewLedger(join(b.state,'factory.sqlite'));
    try{
      const record=ledger.all().find(item=>item.intake===intake.id&&item.glassboxId===args.reviewId);
      if(!record)throw Error('The completed Glassbox review is not retained for this Orchestrator conversation');
      const revision=record.revisions.find(item=>item.revision===args.revision);
      if(!revision)throw Error('Unknown Glassbox feedback revision');
      if(revision.status!=='received')return {status:revision.status,reviewId:record.glassboxId,revision:revision.revision,duplicate:true};
      if(!Array.isArray(args.dispositions))throw Error('Every submitted comment needs a current-code disposition');
      const dispositions=args.dispositions as {commentId:string;status:'relevant'|'satisfied'|'superseded';reason:string}[];
      if(dispositions.some(item=>!item||typeof item.commentId!=='string'||!['relevant','satisfied','superseded'].includes(item.status)
        ||typeof item.reason!=='string'||!item.reason.trim())||new Set(dispositions.map(item=>item.commentId)).size!==dispositions.length
        ||dispositions.length!==revision.comments.length||revision.comments.some(comment=>!dispositions.some(item=>item.commentId===comment.id)))
        throw Error('Dispositions must classify every submitted comment exactly once with a concrete current-code reason');
      const relevant=revision.comments.filter(comment=>dispositions.find(item=>item.commentId===comment.id)!.status==='relevant');
      const resolved=dispositions.map(item=>({comment:item.commentId,status:item.status,reason:item.reason.trim()}));
      if(!relevant.length){ledger.updateRevision(record.id,revision.revision,{status:'applied',dispositions:resolved});
        return {status:'applied',reviewId:record.glassboxId,revision:revision.revision,comments:revision.comments.length};}
      const feedback=relevant.map(comment=>`Glassbox ${record.glassboxId} revision ${revision.revision}: ${comment.path}${comment.anchor.line?`:${comment.anchor.line}`:''} [${comment.category}] — ${comment.comment}. Snapshot ${comment.snapshotId}; reviewed HEAD ${comment.staleness.reviewedHead}; current HEAD ${comment.staleness.currentHead??'unavailable'}; working tree changed ${comment.staleness.workingTreeChanged===undefined?'unknown':comment.staleness.workingTreeChanged}. Re-open this path in the current worktree and reconcile the annotation before changing code.`);
      const targetId=record.job??args.jobId;
      let status:'queued'|'received'='queued',jobId:string|undefined,reason:string|undefined;
      if(targetId){
        const result=store.queueGlassboxFeedback(intake.id,targetId,record.id,revision.revision,feedback);
        jobId=result.job.id;if(!result.queued){status='received';reason=result.reason;}
      }else{
        const acceptance=relevant.map(comment=>`Reconcile and address ${comment.path}${comment.anchor.line?` near reviewed line ${comment.anchor.line}`:''}: ${comment.comment}`);
        const followup=store.createGlassboxFollowup(intake.project,intake.id,record.id,revision.revision,acceptance,
          JSON.stringify({reviewId:record.glassboxId,reviewUrl:record.url,mode:record.mode,base:record.base,head:record.head,snapshotId:record.snapshotId,
            comments:relevant,dispositions:resolved}),feedback);
        if(followup.held){status='received';reason=followup.reason;}else jobId=followup.job.id;
      }
      if(status==='queued')ledger.updateRevision(record.id,revision.revision,{status,job:jobId,dispositions:resolved});
      return {status,reviewId:record.glassboxId,revision:revision.revision,job:jobId,comments:relevant.length,...(reason?{message:reason}:{})};
    }finally{ledger.close();}
  }
  throw Error('Unknown factory tool: '+name);
}
/** Spends one end-of-turn hold on the open input. After MAX_STOP_BLOCKS it gives up: the turn may end and the input stays
 * open. The owner is in that chat and sees the turn end, so the give-up is only noted in claude-stop-hook.log. */
function holdTurn(id:string):boolean{
  const intake=store.intake(id),input=intake.native!.input!,spent=input.stopBlocks??0;
  if(spent<MAX_STOP_BLOCKS){
    store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,input:{...input,stopBlocks:spent+1}}});
    return true;
  }
  if(input.stopGaveUp)return false;
  store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,input:{...input,stopGaveUp:true}}});
  try{appendFileSync(join(dirname(filename),'claude-stop-hook.log'),
    `${new Date().toISOString()} The model ended its turn ${spent} times without answering the owner's input; the turn is no longer held.\n`);}catch{/* Best effort. */}
  return false;
}
function stop(reason:string,agentId?:string){
  if(agentId)return;
  const {intake}=context(),ended=store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,active:false}});
  if(ended.native?.owner?.retiring)return;
  if(reason==='end_turn'&&ended.native?.input&&!ended.native.input.completed&&!ended.native.response&&holdTurn(ended.id))
    return {decision:'block',reason:continuePlanning(store.intake(ended.id))};
}
const commands:NativeTool[]=tools.map(tool=>({name:'factory-'+tool.name,description:tool.description,parameters:tool.inputSchema,defer:'never',
  readOnly:tool.name==='context'||('readOnly' in tool&&tool.readOnly===true),
  handler:async(args:any)=>{
    try{return {resultType:'success',textResultForLlm:JSON.stringify(await call(tool.name,args??{}))};}
    catch(error){return {resultType:'failure',textResultForLlm:String(error),error:String(error)};}
  }}));
const {observeDelegation,...hooks}=nativeHelperHooks(store,context);
return {store,binding,boundContext,context,capture,stop,holdTurn,continuePlanning,tools:commands,hooks,observeDelegation,instructions:(session:string)=>{
  const current=boundContext();
  if(current.binding.session!==session||current.intake.native?.session!==session)throw Error('The native conversation session has changed');
  return current.intake.native.suppliedInstructions;
},close:()=>store.close()};
}
