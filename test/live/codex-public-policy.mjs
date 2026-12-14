// Linux port of codex-public-policy.cs: the guarded public Codex test launcher.
// It reads its manifest from manifest.json beside it and keeps the same checks and exit codes.
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,writeFileSync,renameSync,openSync,writeSync,closeSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const fail=message=>{throw new Error(message);};
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const canonicalDirectory=path=>{const full=resolve(path);return full.length>1?full.replace(/\/+$/,''):full;};
const sameIgnoringCase=(left,right)=>typeof left==='string'&&typeof right==='string'&&left.toLowerCase()===right.toLowerCase();
const json=text=>JSON.parse(text);
const startIdentity=pid=>{
 const stat=readFileSync(`/proc/${pid}/stat`,'utf8'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
 return Number(fields[19]);
};

async function main(argv){
 const config=json(readFileSync(join(dirname(fileURLToPath(import.meta.url)),'manifest.json'),'utf8'));
 const modelId=config.testModel.modelId,testEffort=config.testModel.reasoningEffort;
 const executable=config.executable;
 if(digest(executable)!==config.executableHash)fail('Native executable changed');
 if(digest(config.catalog)!==config.catalogHash)fail('Private model catalog changed');
 for(const source of config.sourceFiles)if(digest(source.path)!==source.sha256)fail('Bound Codebase Memory launch source changed');
 const codebaseMemory=config.codebaseMemory&&typeof config.codebaseMemory==='object'?config.codebaseMemory:undefined;
 let args=[...argv];
 const validateOnly=args[0]==='__validate_only';
 if(validateOnly)args=args.slice(1);
 const policy=config.policyArgs,required=new Map(),seenCodebaseMemoryFields=new Set();
 for(let index=1;index<policy.length;index+=2){
  const at=policy[index].indexOf('=');required.set(policy[index].slice(0,at),policy[index].slice(at+1));
 }
 for(let index=0;index<args.length;index++){
  const argument=args[index];
  if(argument==='--profile'||argument==='-p'||argument.startsWith('--profile=')||argument.startsWith('-p')&&argument.length>2)
   fail('Unqualified native profile override');
  let setting;
  if(argument==='-c'||argument==='--config')setting=++index<args.length?args[index]:fail('Missing configuration value');
  else if(argument.startsWith('--config='))setting=argument.slice(9);
  else if(argument.startsWith('-c')&&argument.length>2)setting=argument.slice(2).replace(/^=+/,'');
  if(setting!==undefined){
   const at=setting.indexOf('=');
   if(at<0)fail('Invalid configuration override');
   const key=setting.slice(0,at).trim(),value=setting.slice(at+1);
   if(!key)fail('Missing configuration key');
   if(required.has(key)){
    if(value.trim()!==required.get(key))fail('Conflicting model policy override');
   }else if(key==='tui.status_line'){
    const items=json(value);
    if(!Array.isArray(items))fail('Invalid native footer policy');
    if(items.length<3||items.some(item=>typeof item!=='string')||items[0]!=='thread-id'||items[1]!=='model'||items[2]!=='reasoning')
     fail('Native footer must retain the required readiness fields');
   }else if(key==='tui.terminal_title'){
    const title=json(value);
    if(!Array.isArray(title)||title.length!==0)fail('Native terminal title override must be an empty array');
   }else if(key==='mcp_servers.herdr_factory.env.HERDR_CORE_PATH'||key==='mcp_servers.herdr_factory.env.HERDR_APP_PATH'){
    const name=key.split('.').at(-1),bound=config.bridgePaths?.[name];
    if(!bound)fail('Unbound Herdr executable path');
    const path=json(value);
    if(typeof path!=='string'||path!==bound.path||digest(bound.path)!==bound.sha256)fail('Herdr executable binding changed');
   }else if(key.startsWith('mcp_servers.herdr_factory_codebase_memory_mcp.')){
    if(!codebaseMemory)fail('Codebase Memory is not bound for this workspace');
    const settingName=key.slice('mcp_servers.herdr_factory_codebase_memory_mcp.'.length);
    const bindingField={command:'executable',args:'args',cwd:'workspace',startup_timeout_sec:'startupTimeout',enabled_tools:'tools',
     'env.CBM_CACHE_DIR':'cache','env.CBM_RUNTIME_DIR':'runtime'}[settingName]??fail('Unqualified Codebase Memory setting');
    seenCodebaseMemoryFields.add(bindingField);
    if(bindingField==='startupTimeout'){
     if(value.trim()!=='60')fail('Codebase Memory timeout changed');
    }else if(bindingField==='args'){
     const list=json(value);
     if(!Array.isArray(list)||list.length!==0)fail('Codebase Memory arguments changed');
    }else if(bindingField==='tools'){
     const list=json(value),expected=codebaseMemory.tools;
     if(!Array.isArray(list)||list.length!==expected.length||list.some((item,at)=>item!==expected[at]))fail('Codebase Memory tool allowlist changed');
    }else{
     const parsed=json(value),actual=typeof parsed==='string'?parsed:null,path=codebaseMemory[bindingField];
     const same=bindingField==='executable'
      ?sameIgnoringCase(actual,path)&&digest(path)===codebaseMemory.executableSha256
      :bindingField==='workspace'
       ?existsSync(path)&&actual!==null&&sameIgnoringCase(canonicalDirectory(actual),canonicalDirectory(path))
       :actual!==null&&sameIgnoringCase(canonicalDirectory(actual),canonicalDirectory(path));
     if(!same)fail('Codebase Memory path differs from the prepared workspace/cache binding');
    }
   }
   // The Verifier disables native delegation with this exact literal.
   else if(setting!=='features.multi_agent=false'&&key!=='mcp_servers.herdr_factory.command'&&key!=='mcp_servers.herdr_factory.args')
    fail('Unqualified native configuration override');
  }
  let model;
  if(argument==='-m'||argument==='--model')model=++index<args.length?args[index]:fail('Missing model value');
  else if(argument.startsWith('--model='))model=argument.slice(8);
  else if(argument.startsWith('-m')&&argument.length>2)model=argument.slice(2).replace(/^=+/,'');
  if(model!==undefined&&model!==modelId)fail('Conflicting root model override');
 }
 if(codebaseMemory&&seenCodebaseMemoryFields.size>0
  &&!['executable','args','workspace','startupTimeout','tools','cache','runtime'].every(field=>seenCodebaseMemoryFields.has(field)))
  fail('The complete workspace-bound Codebase Memory configuration is required');
 if(validateOnly)return 0;
 const configuredGrant=config.remoteGrant,remoteScope=configuredGrant?.path;
 let captureMetadataServer=false,remote=false;
 const usesPrivateWorkspace=()=>sameIgnoringCase(canonicalDirectory(process.cwd()),configuredGrant.workspace)
  &&sameIgnoringCase(process.env.CODEX_HOME,configuredGrant.home);
 if(remoteScope!==undefined&&digest(join(configuredGrant.home,'config.toml'))!==configuredGrant.configHash)
  fail('Metadata remote private configuration changed');
 if(config.metadataOnly){
  remote=args[0]==='--remote';
  if(remote){
   const grantPath=remoteScope;
   if(grantPath===undefined||!existsSync(grantPath+'.arm')){
    // A metadata owner cannot become interactive after its initial launch.
    // The controller must stop it before granting a later owner access.
    await new Promise(()=>setInterval(()=>{},1<<30));
    return 78;
   }
   if(!usesPrivateWorkspace())fail('Metadata remote workspace or private home changed');
   let endpoint;try{endpoint=new URL(args[1]);}catch{endpoint=undefined;}
   if(args.length!==13||!endpoint||endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!(Number(endpoint.port)>0)
    ||endpoint.pathname!=='/'||endpoint.search||endpoint.hash||endpoint.username||endpoint.password
    ||args[2]!=='--remote-auth-token-env'||args[3]!=='HERDR_FACTORY_CODEX_WORKER_TOKEN'
    ||!process.env[args[3]]
    ||args[4]!=='--model'||args[5]!==modelId||args[6]!=='-c'||args[7]!==`model_reasoning_effort="${testEffort}"`
    ||args[8]!=='-c'||!args[9].startsWith('tui.status_line=')
    ||args[10]!=='--no-alt-screen'||args[11]!=='resume'
    ||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args[12]))
    fail('Metadata remote client arguments do not match the guarded Codex continuation');
   const armed=readFileSync(grantPath+'.arm');
   if(json(armed.toString('utf8')).session!==args[12])fail('Metadata remote arm does not name the retained Codex thread');
   const started=Date.now();
   while(!existsSync(grantPath)&&Date.now()-started<30000)await delay(75);
   if(!existsSync(grantPath))fail('Metadata remote client did not receive a continuation grant');
   const issued=readFileSync(grantPath);
   if(!armed.equals(issued))fail('Metadata remote grant does not name the retained Codex thread');
   if(json(issued.toString('utf8')).session!==args[12])fail('Metadata remote grant does not name the retained Codex thread');
   const actual=json(readFileSync(grantPath+'.server','utf8'));
   const capabilityHash=createHash('sha256').update(process.env[args[3]],'utf8').digest('hex');
   let created;try{created=startIdentity(actual.pid);}catch{created=undefined;}
   if(actual.endpoint!==args[1]||actual.capabilityHash!==capabilityHash||created===undefined||created!==actual.created)
    fail('Metadata remote client does not match the owned app-server capability');
   if(!issued.equals(readFileSync(grantPath)))fail('Metadata remote grant changed before admission');
   const claim=openSync(grantPath+'.claimed','wx');
   try{writeSync(claim,issued);}finally{closeSync(claim);}
  }
  const version=args.length===1&&args[0]==='--version';
  const server=args.length===7&&args[0]==='app-server'&&args[1]==='--listen'
   &&args[2]==='ws://127.0.0.1:0'&&args[3]==='--ws-auth'&&args[4]==='capability-token'
   &&args[5]==='--ws-token-sha256'&&/^[0-9a-fA-F]{64}$/.test(args[6]);
  if(!version&&!server&&!remote)fail('Metadata-only launch admits only version and authenticated app-server startup');
  captureMetadataServer=server&&remoteScope!==undefined;
  if(captureMetadataServer&&!usesPrivateWorkspace())fail('Metadata app-server workspace or private home changed');
 }
 const child=spawn(executable,[...config.fixedArgs,...policy,...args],{stdio:['inherit','inherit',captureMetadataServer?'pipe':'inherit']});
 const exited=new Promise((resolveExit,rejectExit)=>{
  child.once('error',()=>rejectExit(new Error('Native process unavailable')));
  child.once('close',(code,signal)=>resolveExit(code??(signal?128:1)));
 });
 if(captureMetadataServer)forwardMetadataServer(child,remoteScope,args[6]);
 return await exited;
}

function forwardMetadataServer(child,grant,capabilityHash){
 let recorded=false;
 createInterface({input:child.stderr,crlfDelay:Infinity}).on('line',line=>{
  if(!recorded){
   const endpoint=/ws:\/\/127\.0\.0\.1:[1-9][0-9]*/.exec(line)?.[0];
   if(endpoint){
    const path=grant+'.server';
    writeFileSync(path+'.tmp',JSON.stringify({endpoint,capabilityHash,pid:child.pid,created:startIdentity(child.pid)}));
    renameSync(path+'.tmp',path);
    recorded=true;
   }
  }
  process.stderr.write(line+'\n');
 });
}

try{process.exitCode=await main(process.argv.slice(2));}
catch(error){
 process.stderr.write('Guarded public Codex test launch rejected: '+(error instanceof Error?error.message:String(error))+'\n');
 process.exitCode=78;
}
