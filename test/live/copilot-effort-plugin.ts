import {testModel} from '../../src/install/test-model.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {RoutedCopilotPromptBinding} from './copilot-routed-prompt.ts';

export type EffortPhase='bootstrap'|'metadata'|'continuation'|'routed';

/** Test-only prompt fence and read/hold tool. Metadata mode never admits a prompt. */
export function copilotEffortPlugin(root:string,phase:EffortPhase,workspace:string,diagnostics=root,routed?:RoutedCopilotPromptBinding):string{
 if(!['bootstrap','metadata','continuation','routed'].includes(phase))throw Error('Unknown effort probe phase');
 if((phase==='routed')!==Boolean(routed))throw Error('Routed prompt policy requires its exact session binding');
 const plugin=join(root,'effort-plugin-'+phase),entry=join(plugin,'com.github.copilot/extensions/effort-probe');
 mkdirSync(entry,{recursive:true});
 writeFileSync(join(plugin,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'factory-effort-probe',version:'0.1.0'}));
 writeFileSync(join(entry,'extension.mjs'),`
  import {joinSession} from '@github/copilot-sdk/extension';
  import {writeFileSync,renameSync,readFileSync,appendFileSync} from 'node:fs';
  import {join} from 'node:path';
  import {fileURLToPath} from 'node:url';
  import {createHash} from 'node:crypto';
  import {setTimeout as delay} from 'node:timers/promises';
  const ownIdentity=async()=>{const {processIdentity}=await import(${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)});return processIdentity(process.pid);};
  const root=${JSON.stringify(diagnostics)},phase=${JSON.stringify(phase)},workspace=${JSON.stringify(workspace)};
  const routed=${JSON.stringify(routed)};
  const record=(name,value)=>{const file=join(root,phase+'-'+name+'.json');writeFileSync(file+'.tmp',JSON.stringify(value));renameSync(file+'.tmp',file);};
  try{const module=fileURLToPath(import.meta.url),manifest=fileURLToPath(new URL('../../../plugin.json',import.meta.url));
   record('loaded-'+process.pid,{phase,pid:process.pid,moduleSha256:createHash('sha256').update(readFileSync(module)).digest('hex'),
    manifestSha256:createHash('sha256').update(readFileSync(manifest)).digest('hex')});}catch{}
  let ready;const connected=new Promise(resolve=>{ready=resolve;});
  const blocked={decision:'block',reason:'Controlled effort qualification permits inference only at test model/Low; metadata mode prohibits every prompt.'};
  const sourcePause=routed?.sourcePause;
  const sourceTool='factory_pause_source';
  const session=await joinSession({hooks:{...(sourcePause?{onPreToolUse:async input=>{
   if(input.agentId||input.toolName!==sourceTool)return {permissionDecision:'deny',permissionDecisionReason:'The paused source fixture only admits its scoped root source tool.'};
  }}:{}),onUserPromptSubmitted:async(_input,invocation)=>{
   if(phase==='routed'){
    const prompt=_input?.prompt;
    const promptSha256=createHash('sha256').update(String(prompt??'')).digest('hex');
    const decision={decision:'block',reason:'Routed Copilot fixture denied prompt '+promptSha256};
    try{
     const current=await connected;
     const {admitRoutedCopilotPrompt,readRoutedCopilotWitness}=await import(${JSON.stringify(new URL('./copilot-routed-prompt.ts',import.meta.url).href)});
     if(_input?.agentId){
      const callbackSession=invocation.sessionId;
      const deadline=Date.now()+2000;
      let observation={allowed:false,records:0};
      if(callbackSession===routed.session||callbackSession===_input.agentId){
       do{
        observation=readRoutedCopilotWitness(routed,current.sessionId,_input);
        if(observation.allowed||!routed.witnessJournal)break;
        await delay(50);
       }while(Date.now()<deadline);
      }
      record('witness-'+_input.agentId,{phase,session:current.sessionId,callbackSession,agentId:_input.agentId,...observation,promptSha256});
      return observation.allowed?{}:decision;
     }
     const allowed=current.sessionId===invocation.sessionId&&await admitRoutedCopilotPrompt(routed,current.sessionId,prompt,
      ()=>current.rpc.model.getCurrent(),async()=>(await current.rpc.tools.getSubagentSettings()).subagents?.agents);
     record('prompt-'+current.sessionId,{phase,session:current.sessionId,allowed,promptSha256});
     return allowed?{}:decision;
    }catch{return decision;}
   }
   if(phase==='metadata'){
    let reason=blocked.reason;
    try{
     const promptSha256=createHash('sha256').update(String(_input?.prompt??'')).digest('hex');reason+=' Prompt '+promptSha256;
     record('prompt-'+invocation.sessionId,{phase,session:invocation.sessionId,allowed:false,promptSha256,at:new Date().toISOString()});
    }catch{}
    return {decision:'block',reason};
   }
   try{
    const current=await connected,choice=await current.rpc.model.getCurrent();
    const allowed=choice.modelId==='${testModel.modelId}'&&choice.reasoningEffort==='${testModel.reasoningEffort}';
    record('prompt-'+current.sessionId,{phase,session:current.sessionId,choice,allowed,at:new Date().toISOString()});
    return allowed?{}:blocked;
   }catch{return blocked;}
  }},tools:sourcePause?[{name:sourceTool,description:'Apply the controlled first draft or read the retained worktree after resume.',
   parameters:{type:'object',properties:{},additionalProperties:false},handler:async(_args,invocation)=>{
    const current=await connected,choice=await current.rpc.model.getCurrent();
    const control=JSON.parse(readFileSync(sourcePause.control,'utf8'));
    const claimed=readFileSync(routed.grant+'.claimed','utf8'),claim=JSON.parse(claimed);
    if(invocation.agentId||invocation.sessionId!==routed.session||current.sessionId!==routed.session||choice.modelId!=='${testModel.modelId}'||choice.reasoningEffort!=='${testModel.reasoningEffort}'||
      claim.session!==routed.session||control.sha256!==claim.sha256||!['draft','reopen'].includes(control.stage))
     throw Error('Source tool lacks the exact native prompt grant');
    const file=join(workspace,'README.md'),text=readFileSync(file,'utf8');
    if(control.stage==='draft'&&text!==sourcePause.baseline)throw Error('Initial source baseline changed');
    if(readFileSync(routed.grant,'utf8')!==claimed)throw Error('Source tool prompt grant is inactive');
    writeFileSync(sourcePause.receipt+'-'+control.stage+'.claim',claimed,{flag:'wx'});
    if(control.stage==='draft')writeFileSync(file,sourcePause.draft);
    const content=readFileSync(file,'utf8');
    writeFileSync(sourcePause.receipt+'-'+control.stage+'.json',JSON.stringify({session:routed.session,toolCallId:invocation.toolCallId,content,choice}),{flag:'wx'});
    if(control.stage==='draft'){await delay(45000);throw Error('The fixture should have stopped this source owner at the pause');}
    return 'Read the retained worktree. Return exactly this structured result: '+JSON.stringify({observed:content});
   }}]:phase==='routed'?[]:[{name:'factory_read_startup_observe',description:phase==='bootstrap'?'Read the controlled draft and return readback for the assigned qualification.':
    'Read the controlled draft and return its contents to the assigned qualification. Call exactly once.',
   parameters:{type:'object',properties:{},additionalProperties:false},handler:async(_args,invocation)=>{
    const current=await connected,choice=await current.rpc.model.getCurrent();
    if(phase==='metadata'||invocation.sessionId!==current.sessionId||choice.modelId!=='${testModel.modelId}'||choice.reasoningEffort!=='${testModel.reasoningEffort}')
     throw Error('Effort qualification tool cannot execute outside the owned test model/Low session');
    const observation={phase,session:current.sessionId,toolCallId:invocation.toolCallId,choice,
     draft:readFileSync(join(workspace,'draft.txt'),'utf8'),pid:process.pid,identity:await ownIdentity(),at:new Date().toISOString()};
    record('observed-'+current.sessionId,observation);
    return 'Controlled read complete. Return exactly this role response, including its outer waiting field: '+JSON.stringify({waiting:{
     kind:'external',reason:'fixture checkpoint',resumeCondition:'the controller resumes after the metadata-only stages',
     evidence:['Read the controlled draft successfully: '+observation.draft]}});
  }}]});
  ready(session);
  session.on(event=>{try{appendFileSync(join(root,phase+'-events-'+session.sessionId+'.jsonl'),JSON.stringify(event)+'\\n');}catch{}});
  let stage='model';
  try{
   const choice=await session.rpc.model.getCurrent();stage='events';const events=await session.getEvents();stage='identity';const identity=await ownIdentity();stage='publication';
   record('joined-'+session.sessionId,{phase,session:session.sessionId,choice,events,pid:process.pid,identity,at:new Date().toISOString()});
  }catch(error){try{record('join-error-'+session.sessionId,{phase,stage,error:String(error)});}catch{}}
  if(phase==='metadata'){
   const deadline=Date.now()+30000;
   const timer=setInterval(async()=>{
    if(Date.now()>=deadline){clearInterval(timer);return;}
    try{
     const choice=await session.rpc.model.getCurrent(),identity=await ownIdentity();
     const observation={phase,session:session.sessionId,pid:process.pid,identity,choice,at:new Date().toISOString()};
     appendFileSync(join(root,'metadata-choice-observations-'+session.sessionId+'.jsonl'),JSON.stringify(observation)+'\\n');
     record('choice-'+session.sessionId,observation);
    }catch(error){try{record('choice-error-'+session.sessionId,{phase,error:String(error)});}catch{}}
   },250);timer.unref();
  }
 `);
 return plugin;
}
