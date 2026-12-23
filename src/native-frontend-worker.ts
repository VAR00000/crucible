import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {FactoryStore} from './store.ts';
import {nativeCodexChat} from './frontend/codex-frontend.ts';
import {nativeChat} from './frontend/native-frontend.ts';
import {fileURLToPath} from 'node:url';
import type {BackendConfiguration,BackendSelection} from './agents/backend-config.ts';
import type {CliCommand} from './platform/cli-runtime.ts';

// A dedicated lifetime is essential: exiting closes the owned kernel job before
// another frontend can pass the persisted PID/creation-identity ownership fence.
const request=JSON.parse(readFileSync(process.argv[2]!,'utf8')) as {
 state:string;project:string;command?:CliCommand;configuration?:BackendConfiguration;startup?:BackendSelection;startupRevision?:number;intake?:string;cli?:string;
};
const store=new FactoryStore(join(request.state,'factory.sqlite'));let exitCode=0;
try{
 const startup=request.startup??{configuration:request.configuration,commands:{codex:request.command}};
 const backend=startup.configuration?.roles.orchestrator,project=store.project(request.project);
 if(backend?.cli==='codex'){
  const command=startup.commands.codex;if(!command||!startup.configuration)throw Error('A qualified Codex startup selection is required');
  await nativeCodexChat(store,project,request.state,command,startup.configuration,request.intake,startup,request.startupRevision);
 }else await nativeChat(store,project,request.state,request.cli??fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./cli.ts':'./cli.js',import.meta.url)),request.intake,startup,request.startupRevision);
 exitCode=Number(process.exitCode??0);
}
catch(error){writeFileSync(process.argv[2]+'.error.json',JSON.stringify({error:String(error)}));process.stderr.write(String(error)+'\n');exitCode=1;}
finally{store.close();}
process.exit(exitCode);
