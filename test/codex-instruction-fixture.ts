import {testModel} from '../src/install/test-model.ts';
import './require-harness.ts';
import {mkdtempSync,writeFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {captureInstructions,nativeAgentPrompt} from '../src/contracts/engineering-skills.ts';
import {codexInstructionBoundary} from '../src/agents/codex-instructions.ts';

export function codexInstructionFixture(suffix=''){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-guidance-'+suffix));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const session=randomUUID(),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()};
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const,snapshot=captureInstructions(root);
 const intake=store.createNativeIntake('p',{session,owner,backend,suppliedInstructions:snapshot}),file=join(root,'rollout.jsonl'),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,bootstrap:'fixture'}));
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.167.0'}})+'\n');
 store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,codexSession:{id:session,path:file}}});
 const factory=openNativeFactory(binding),prompt=nativeAgentPrompt(snapshot),append=(...rows:unknown[])=>appendFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 const context=(text=prompt,time=1793999456.7799728)=>({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text}],
  internal_chat_message_metadata_passthrough:{turn_id:'auto-compact-0',create_time:time,content_item_kinds:['generic.developer_instructions'],
   content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}});
 const turn=(id='turn')=>({type:'turn_context',payload:{turn_id:id}});
 let messages=0;
 const response=(id='turn')=>({type:'response_item',payload:{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Observed progress.'}]},
  metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:id,message_id:'message-'+(++messages),role:'assistant'}}}});
 const boundary=codexInstructionBoundary(file),source={session,path:file,start:0,identity:boundary.identity};
 const event=(id='turn')=>({method:'turn/started',params:{threadId:session,turn:{id}}});
 return {root,store,factory,intake,snapshot,session,owner,file,prompt,source,append,context,turn,response,event,close(){factory.close();store.close();}};
}
