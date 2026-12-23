import {McpServer,fromJsonSchema,type JsonSchemaType} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {answerArgumentSchema,openNativeFactory,type NativeBinding,type NativeTool} from './frontend/native-tools.ts';
import {processIdentity} from './platform/process-identity.ts';
import {openCodexModelConnection} from './frontend/codex-model-connection.ts';
import {callCodexFactoryTool} from './frontend/codex-tool-call.ts';
import {restoreTemporalNativeEnvironment} from './platform/native-launch-environment.ts';

// Only the owned Codex process may supply native actor metadata on this stdio
// channel. No network listener or model tool can manufacture human capture.
const modelConnection=openCodexModelConnection(()=>boundParent('model'));
const factory=openNativeFactory(process.argv[2]!,()=>modelConnection.models);
const initial=factory.binding();
function validateParent(binding:NativeBinding){
 if(initial.backend?.cli!=='codex')throw Error('Codex factory bridge backend must be codex');
 const parent=binding.codexServer;
 if(binding.backend?.cli!=='codex'||!parent||parent.pid!==initial.codexServer?.pid||parent.identity!==initial.codexServer?.identity
  ||process.ppid!==parent.pid||processIdentity(parent.pid)!==parent.identity)
  throw Error('Codex factory bridge requires its bound native parent process');
 if(parent.endpoint!==initial.codexServer?.endpoint||parent.token!==initial.codexServer?.token)
  throw Error('Codex factory server binding has changed');
}
function boundParent(purpose?:'model'){
 if(initial.backend?.cli!=='codex')throw Error('Codex factory bridge backend must be codex');
 const {binding}=factory.context(purpose);validateParent(binding);
 if(binding.initializing)throw Error('The native factory conversation is still initializing');
 return binding;
}

function toolInputSchema(tool:NativeTool){
 const discovery=tool.parameters as JsonSchemaType;
 if(tool.name!=='factory-answer')return fromJsonSchema<Record<string,unknown>>(discovery);
 const {'~standard':argumentSchema}=fromJsonSchema<Record<string,unknown>>(answerArgumentSchema as JsonSchemaType);
 // The published plan is guidance for an unsettled goal. Keep the existing
 // envelope checks here and let Factory validate based on current goal state.
 return {'~standard':{...argumentSchema,jsonSchema:{input:()=>discovery,output:()=>discovery}}};
}

try{
 if(initial.initializing){
  validateParent(initial);const native=factory.store.intake(initial.intake).native;
  if(native?.backend?.cli!=='codex'||native.owner?.token!==initial.token||processIdentity(initial.pid)!==initial.identity)
   throw Error('The native frontend ownership has changed');
 }else boundParent();
 if(initial.temporalEnvironment)restoreTemporalNativeEnvironment(initial.temporalEnvironment);
 const handle=serveStdio(()=>{
  const server=new McpServer({name:'herdr-factory',version:'0.1.0'});
  for(const tool of factory.tools)server.registerTool(tool.name,{
   description:tool.description,inputSchema:toolInputSchema(tool),
   annotations:{readOnlyHint:tool.readOnly===true,destructiveHint:tool.name==='factory-answer',openWorldHint:false},
  },async(args,context)=>{
   try{
    context.mcpReq.signal.throwIfAborted();
    const result=await callCodexFactoryTool(tool,args,context.mcpReq._meta,boundParent,()=>modelConnection.observer,context.mcpReq.signal);
    return {content:[{type:'text' as const,text:result.textResultForLlm}],isError:result.resultType==='failure'};
   }catch(error){return {content:[{type:'text' as const,text:String(error)}],isError:true};}
  });
  return server;
 });
 process.stdin.once('end',()=>{modelConnection.close();void handle.close().finally(()=>factory.close());});
}catch(error){modelConnection.close();factory.close();process.stderr.write(String(error)+'\n');process.exitCode=1;}
