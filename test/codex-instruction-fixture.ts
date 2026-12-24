import './require-harness.ts';
import {mkdtempSync,rmSync,writeFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {codexInstructionBoundary,codexInstructionJournal,type CodexInstructionEvidence,type CodexInstructionSource} from '../src/agents/codex-instructions.ts';

/** A native Codex journal of one session, and what an observer of it published last. */
export function codexInstructionFixture(suffix=''){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-guidance-'+suffix)),file=join(root,'rollout.jsonl'),session=randomUUID();
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.167.0'}})+'\n');
 // The letter outside ASCII lets a test cut the record inside a character.
 const prompt='Captured role instructions: π.',append=(...rows:unknown[])=>appendFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 const context=(text=prompt,time=1793999456.7799728)=>({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text}],
  internal_chat_message_metadata_passthrough:{turn_id:'auto-compact-0',create_time:time,content_item_kinds:['generic.developer_instructions'],
   content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}});
 const turn=(id='turn')=>({type:'turn_context',payload:{turn_id:id}});
 let messages=0;
 const response=(id='turn')=>({type:'response_item',payload:{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Observed progress.'}]},
  metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:id,message_id:'message-'+(++messages),role:'assistant'}}}});
 const boundary=codexInstructionBoundary(file),source={session,path:file,start:0,identity:boundary.identity};
 const event=(id='turn')=>({method:'turn/started',params:{threadId:session,turn:{id}}});
 let evidence:CodexInstructionEvidence|undefined;
 const observe=(from:CodexInstructionSource=source,options:{validate?:()=>unknown;publish?:()=>void}={})=>codexInstructionJournal(from,
  {validate:options.validate??(()=>{}),publish:value=>{options.publish?.();evidence=value;}});
 /** `matches` says that the loaded text is the captured prompt. */
 const loaded=()=>evidence&&{...evidence,matches:evidence.text.trim()===prompt||undefined};
 return {root,session,file,prompt,source,append,context,turn,response,event,observe,loaded,close(){rmSync(root,{recursive:true,force:true});}};
}
