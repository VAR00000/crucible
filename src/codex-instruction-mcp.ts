import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {McpServer,fromJsonSchema,type JsonSchemaType} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import type {Invocation} from './agents/herdr.ts';
import {processIdentity} from './platform/process-identity.ts';
import {instructionRoot,readInstructionResource,instructionResourceTool} from './contracts/engineering-skills.ts';

// This role-local facade exposes captured guidance, never factory controls.
try{
 const filename=process.argv[2]!,initial=JSON.parse(readFileSync(filename,'utf8')) as Invocation;
 if(initial.backend?.cli!=='codex'||initial.nativeCopilot||!initial.instructions)throw Error('Captured Codex role instructions are unavailable');
 const validate=()=>{
  const current=JSON.parse(readFileSync(filename,'utf8')) as Invocation;
  const parent=JSON.parse(readFileSync(join(initial.directory,'child.json'),'utf8'));
  if(current.id!==initial.id||current.directory!==initial.directory||current.backend?.cli!=='codex'||current.nativeCopilot
   ||current.instructions?.directory!==initial.instructions!.directory||current.instructions?.revision!==initial.instructions!.revision
   ||parent.id!==initial.id||process.ppid!==parent.childPid||processIdentity(parent.childPid)!==parent.childIdentity)
   throw Error('The captured-instruction parent or assignment changed');
 };
 validate();
 instructionRoot(initial.instructions);
 const handle=serveStdio(()=>{
  const server=new McpServer({name:'herdr-factory-role-instructions',version:'0.1.0'});
  server.registerTool('factory-'+instructionResourceTool.name,{
   description:instructionResourceTool.description,inputSchema:fromJsonSchema<Record<string,unknown>>(instructionResourceTool.inputSchema as JsonSchemaType),
   annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  },async(args,context)=>{
   try{
    context.mcpReq.signal.throwIfAborted();validate();
    const resource=readInstructionResource(initial.instructions!,args.path as string);
    context.mcpReq.signal.throwIfAborted();validate();
    return {content:[{type:'text' as const,text:JSON.stringify(resource)}]};
   }catch(error){return {content:[{type:'text' as const,text:String(error)}],isError:true};}
  });
  return server;
 });
 process.stdin.once('end',()=>{void handle.close();});
}catch(error){process.stderr.write(String(error)+'\n');process.exitCode=1;}
