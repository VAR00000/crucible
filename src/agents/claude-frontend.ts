import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {BackendBinding} from './backend-config.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {claudeTranscriptPath} from './claude-worker.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryCacheRoot,codebaseMemoryRuntimeRoot} from '../memory/codebase-memory.ts';

export const CLAUDE_FACTORY_SERVER='herdr_factory';

/** The factory bridge serves only the exact Claude process recorded as the foreground's native child. */
export function assertClaudeParent(owner:{childPid?:number;childIdentity?:string}|undefined,parentPid:number,
 identity:(pid:number)=>string|undefined=processIdentity):void{
 if(!owner?.childPid||!owner.childIdentity)throw Error('The Claude Orchestrator process is not yet bound');
 if(parentPid!==owner.childPid||identity(parentPid)!==owner.childIdentity)
  throw Error('Claude factory bridge requires its bound native parent process');
}

export function claudeForegroundResuming(session:string,repo:string,environment:NodeJS.ProcessEnv=process.env):boolean{
 return existsSync(claudeTranscriptPath(session,repo,environment));
}

const factoryModule=(name:string)=>fileURLToPath(new URL(`./${name}.${import.meta.url.endsWith('.ts')?'ts':'js'}`,import.meta.url));
// Claude runs hook commands through a shell; quoted forward-slash paths are valid for both Git Bash and cmd.
const shellCommand=(args:string[])=>args.map(arg=>'"'+arg.replaceAll('\\','/').replaceAll('"','')+'"').join(' ');

export interface ClaudeForegroundOptions {
 directory:string;bindingPath:string;session:string;resuming:boolean;name:string;
 backend:BackendBinding;command:CliCommand;systemPrompt:string;initialPrompt:string;addDirectories:string[];
 codebaseMemory?:{executable:string};
 /** Extra `--mcp-config` arguments for the investigation route's environment servers (#855). */
 environmentMcpArgs?:string[];
}

/** Builds the per-session plugin, MCP configuration and argument vector without touching user Claude settings. */
export function claudeForegroundLaunch(options:ClaudeForegroundOptions):{executable:string;args:string[]}{
 const plugin=join(options.directory,'claude-plugin');
 mkdirSync(join(plugin,'.claude-plugin'),{recursive:true});mkdirSync(join(plugin,'hooks'),{recursive:true});
 writeFileSync(join(plugin,'.claude-plugin','plugin.json'),JSON.stringify({name:'herdr-factory-ui',version:'0.1.0',description:'Crucible Orchestrator controls'}));
 const bridge=factoryModule('../frontend/native-bridge');
 const hook=(mode:string)=>[{hooks:[{type:'command',command:shellCommand([process.execPath,bridge,mode,options.bindingPath]),timeout:15}]}];
 writeFileSync(join(plugin,'hooks','hooks.json'),JSON.stringify({hooks:{UserPromptSubmit:hook('claude-hook'),Stop:hook('claude-stop')}}));
 const servers:Record<string,unknown>={[CLAUDE_FACTORY_SERVER]:{type:'stdio',command:process.execPath,args:[factoryModule('../claude-mcp'),options.bindingPath]}};
 if(options.codebaseMemory)servers[CODEBASE_MEMORY_SERVER]={type:'stdio',command:options.codebaseMemory.executable,args:[],
  env:{CBM_CACHE_DIR:codebaseMemoryCacheRoot(process.env),CBM_RUNTIME_DIR:codebaseMemoryRuntimeRoot(process.env)}};
 const mcp=join(options.directory,'claude-mcp.json');writeFileSync(mcp,JSON.stringify({mcpServers:servers}));
 const prompt=join(options.directory,'claude-orchestrator-prompt.md');writeFileSync(prompt,options.systemPrompt);
 const bypass=options.command.args.includes('--yolo');
 return {executable:options.command.executable,args:[...options.command.args.filter(arg=>arg!=='--yolo'),
  '--model',options.backend.model,'--effort',options.backend.reasoning,
  ...(options.resuming?['--resume',options.session]:['--session-id',options.session,'--name',options.name]),
  '--append-system-prompt-file',prompt,'--plugin-dir',plugin,'--mcp-config',mcp,...(options.environmentMcpArgs??[]),'--strict-mcp-config',
  // The human attends the foreground: read-only investigation and factory controls run unprompted; anything else asks.
  '--permission-mode',bypass?'bypassPermissions':'default',
  '--allowedTools',`mcp__${CLAUDE_FACTORY_SERVER}`,`mcp__${CODEBASE_MEMORY_SERVER}`,'Read','Glob','Grep',
  ...options.addDirectories.flatMap(directory=>['--add-dir',directory]),
  '--',options.initialPrompt]};
}

/** Maps Claude hook payloads onto the provider-neutral native factory capture and stop handlers. */
export function claudeHookCapture(payload:Record<string,unknown>):{sessionId:string;cwd:string;prompt:string}{
 const sessionId=payload.session_id,cwd=payload.cwd,prompt=payload.prompt;
 if(payload.hook_event_name!=='UserPromptSubmit'||typeof sessionId!=='string'||typeof cwd!=='string'||typeof prompt!=='string')
  throw Error('Invalid Claude UserPromptSubmit payload');
 return {sessionId,cwd,prompt};
}
