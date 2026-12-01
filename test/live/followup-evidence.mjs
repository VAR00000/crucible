// A resumed native task can return through read_agent without another lifecycle event.
export function followupEvidence(events,delegates){
  const evidence=[];
  for(const [index,request] of events.entries()){
    if(request.type!=='tool.execution_start'||request.data.toolName!=='write_agent'||request.agentId)continue;
    const lead=delegates.find(item=>item.agent===request.data.arguments?.agent_id&&!item.parent
      &&delegates.some(child=>child.parent===item.agent));
    if(!lead)continue;
    const previous=events.slice(0,index).some(event=>event.type==='subagent.completed'&&event.agentId===lead.agent);
    const sent=events.slice(index+1).find(event=>event.type==='tool.execution_complete'&&!event.agentId
      &&event.data.toolCallId===request.data.toolCallId&&event.data.success===true);
    if(!previous||!sent)continue;
    for(const result of events.slice(index+1).filter(event=>event.type==='assistant.message'&&event.agentId===lead.agent&&event.data.content)){
      const resultIndex=events.indexOf(result);
      const collection=events.slice(resultIndex+1).find(event=>{
        if(event.type!=='tool.execution_complete'||event.agentId||event.data.success!==true)return false;
        const read=events.slice(index+1,events.indexOf(event)).find(start=>start.type==='tool.execution_start'
          &&!start.agentId&&start.data.toolName==='read_agent'&&start.data.toolCallId===event.data.toolCallId
          &&start.data.arguments?.agent_id===lead.agent);
        const content=event.data.result?.content??'',response=content.lastIndexOf('\n[Response]\n');
        return read&&event.data.result?.detailedContent===`<agent ${lead.agent} idle>`&&response>=0
          &&content.slice(response+'\n[Response]\n'.length).trim()===result.data.content.trim();
      });
      if(collection){evidence.push({agent:lead.agent,request:request.id,result:result.id,collection:collection.id});break;}
    }
  }
  return evidence;
}
