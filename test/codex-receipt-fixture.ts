import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Model-free compatibility records using the shape retained from the 0.166.0 native child proof.
// The newer version label exercises version-tolerant parsing, not new native qualification.
export function receiptFixture(parents:Record<string,string>,ownerTurn:()=>string,ownerText:()=>string){
 const root=mkdtempSync(join(tmpdir(),'hf-native-receipts-')),uncollected=new Set<string>();
 const depth=(id:string):number=>id==='root'?0:1+depth(parents[id]!);
 const path=(id:string):string=>id==='root'?'/root':path(parents[id]!)+'/'+id;
 const turn=(id:string)=>id==='root'?ownerTurn():id+'-'+ownerTurn();
 const text=(id:string)=>id==='root'?ownerText():'Result from '+id;
 const end=(id:string)=>Date.UTC(2026,0,1,12)+(100-depth(id))*1000;
 return {root,uncollected,read(id:string){
  const rows:any[]=[{type:'session_meta',payload:{id,cli_version:'0.167.0',model_provider:'openai',...(id==='root'?{}:{parent_thread_id:parents[id],agent_path:path(id)})}},
   {type:'turn_context',payload:{turn_id:turn(id)},timestamp:new Date(end(id)-1000).toISOString()}];
  for(const child of Object.keys(parents).filter(child=>parents[child]===id&&!uncollected.has(child)))rows.push({type:'response_item',timestamp:new Date(end(child)+10).toISOString(),metadata:{client_authored:false},payload:{
   type:'agent_message',author:path(child),recipient:path(id),content:[{type:'input_text',text:`Message Type: FINAL_ANSWER\nTask name: ${path(id)}\nSender: ${path(child)}\nPayload:\n${text(child)}`}],
   internal_chat_message_metadata_passthrough:{turn_id:turn(id),content_item_metadata:[{provenance:{type:'tool',namespace:'collaboration'}}]}}});
  rows.push({type:'response_item',timestamp:new Date(end(id)).toISOString(),metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:turn(id),message_id:'message-'+id,role:'assistant'}}},
   payload:{type:'message',id:'message-'+id,role:'assistant',phase:'final_answer',content:[{type:'output_text',text:text(id)}]}});
  const file=join(root,encodeURIComponent(id)+'.jsonl');writeFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  return {thread:{id,path:file,parentThreadId:parents[id]??null,status:{type:'idle'},turns:[{id:turn(id),status:'completed',items:[],itemsView:'full'}]}};
 }};
}
