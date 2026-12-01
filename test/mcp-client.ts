import type {ChildProcessWithoutNullStreams} from 'node:child_process';

export function client(child:ChildProcessWithoutNullStreams,timeoutMs=10000){
 let sequence=0,partial='',stderr='';
 const pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 child.stderr.on('data',data=>{stderr+=data;});
 child.stdout.setEncoding('utf8');child.stdout.on('data',data=>{
  partial+=data;let end;
  while((end=partial.indexOf('\n'))>=0){
   const line=partial.slice(0,end);partial=partial.slice(end+1);
   let response;try{response=JSON.parse(line);}catch{for(const call of pending.values())call.reject(Error('Non-protocol stdout: '+line));continue;}
   const call=pending.get(response.id);if(!call)continue;pending.delete(response.id);clearTimeout(call.timer);
   if(response.error)call.reject(Error(response.error.message));else call.resolve(response.result);
  }
 });
 child.once('exit',code=>{for(const call of pending.values()){clearTimeout(call.timer);call.reject(Error(`Bridge exited ${code}: ${stderr}`));}pending.clear();});
 const notify=(method:string,params?:unknown)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
 const request=(method:string,params?:unknown)=>new Promise<any>((resolve,reject)=>{
  const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(`MCP ${method} did not respond: ${stderr}`));},timeoutMs);
  pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
 });
 return {request,notify};
}

