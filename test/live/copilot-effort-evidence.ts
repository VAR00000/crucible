import assert from 'node:assert/strict';

export interface CopilotMetadataEvent {type:string;agentId?:string;data?:Record<string,unknown>}

/** Idle acknowledgement is metadata; every executed assistant/tool/child turn remains prohibited. */
export function assertNoCopilotModelWork(events:CopilotMetadataEvent[]):void{
 for(const event of events){
  if(event.type==='assistant.idle'){
   assert.ok(!event.agentId&&Object.keys(event.data??{}).length===0,'Invalid native idle metadata');continue;
  }
  assert.ok(!/^assistant\./.test(event.type)&&!['subagent.started','user.message'].includes(event.type)
   &&!/usage|tool\.execution/.test(event.type),'Metadata qualification contains execution: '+event.type);
 }
}
