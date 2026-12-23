import {McpServer,fromJsonSchema,type JsonSchemaType} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {answerArgumentSchema,openNativeFactory,type NativeTool} from './frontend/native-tools.ts';
import {assertClaudeParent} from './agents/claude-frontend.ts';
import {restoreTemporalNativeEnvironment} from './platform/native-launch-environment.ts';

// Stdio only: the bound Claude Orchestrator process launches this bridge. Human
// turns are captured by its UserPromptSubmit hook, never by a model tool call.
const factory=openNativeFactory(process.argv[2]!);
const initial=factory.binding();

function bound(){
 if(initial.backend?.cli!=='claude')throw Error('Claude factory bridge backend must be claude');
 const {binding,intake}=factory.context();
 if(binding.backend?.cli!=='claude')throw Error('Claude factory bridge backend changed');
 assertClaudeParent(intake.native?.owner,process.ppid);
 if(binding.initializing)throw Error('The native factory conversation is still initializing');
 return binding;
}

function toolInputSchema(tool:NativeTool){
 const discovery=tool.parameters as JsonSchemaType;
 if(tool.name!=='factory-answer')return fromJsonSchema<Record<string,unknown>>(discovery);
 const {'~standard':argumentSchema}=fromJsonSchema<Record<string,unknown>>(answerArgumentSchema as JsonSchemaType);
 return {'~standard':{...argumentSchema,jsonSchema:{input:()=>discovery,output:()=>discovery}}};
}

try{
 if(initial.temporalEnvironment)restoreTemporalNativeEnvironment(initial.temporalEnvironment);
 const handle=serveStdio(()=>{
  const server=new McpServer({name:'herdr-factory',version:'0.1.0'});
  for(const tool of factory.tools)server.registerTool(tool.name,{
   description:tool.description,inputSchema:toolInputSchema(tool),
   annotations:{readOnlyHint:tool.readOnly===true,destructiveHint:tool.name==='factory-answer',openWorldHint:false},
  },async args=>{
   try{
    if(['sessionId','agentId','actor','_meta'].some(key=>Object.hasOwn(args,key)))
     throw Error('Factory actor identity must come from the native transport, not tool arguments');
    bound();
    const result=await tool.handler(args);
    return {content:[{type:'text' as const,text:result.textResultForLlm}],isError:result.resultType==='failure'};
   }catch(error){return {content:[{type:'text' as const,text:String(error)}],isError:true};}
  });
  return server;
 });
 process.stdin.once('end',()=>{void handle.close().finally(()=>factory.close());});
}catch(error){factory.close();process.stderr.write(String(error)+'\n');process.exitCode=1;}
