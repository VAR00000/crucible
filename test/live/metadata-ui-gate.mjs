// Linux port of metadata-ui-gate.cs: the test UI-launch hold. It reads manifest.json beside it.
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,openSync,writeSync,closeSync,renameSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const fail=message=>{throw new Error(message);};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same identity src/platform/linux-process-identity.ts reports: a boot_id prefix plus the start time in ticks. */
function identity(pid){
 let prefix;
 try{
  const id=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim().replaceAll('-','');
  if(/^[0-9a-f]{32}$/i.test(id))prefix=BigInt('0x'+id.slice(0,12))*10n**15n;
 }catch{/* Older kernels. */}
 if(prefix===undefined){
  const btime=/^btime (\d+)$/m.exec(readFileSync('/proc/stat','utf8'))?.[1]??fail('Could not establish process identity');
  prefix=BigInt(btime)*100n;
 }
 const stat=readFileSync(`/proc/${pid}/stat`,'utf8'),started=stat.slice(stat.lastIndexOf(')')+2).split(' ')[19];
 return String(prefix+BigInt(started));
}

async function main(args){
 const config=JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)),'manifest.json'),'utf8'));
 const modelId=config.testModel.modelId,testEffort=config.testModel.reasoningEffort,executable=config.native.executable;
 if(createHash('sha256').update(readFileSync(executable)).digest('hex')!==config.sha256)fail('Captured native executable changed');
 if(args.some(argument=>argument.startsWith('--remote'))){
  const option=name=>{
   const positions=args.flatMap((argument,index)=>argument===name?[index]:[]);
   if(positions.length!==1||positions[0]+1>=args.length)fail('Missing or duplicate native UI option');
   return args[positions[0]+1];
  };
  if(option('--model')!==modelId)fail('Native UI test model must match the fixture');
  let endpoint;try{endpoint=new URL(option('--remote'));}catch{fail('Native UI test endpoint must be local');}
  if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!(Number(endpoint.port)>0))fail('Native UI test endpoint must be local');
  const efforts=[];
  for(let index=0;index<args.length;index++){
   if(['--remote','--model','--remote-auth-token-env'].includes(args[index])){
    if(++index>=args.length)fail('Missing native UI option value');
   }else if(args[index]==='--no-alt-screen'){}
   else if(args[index]==='resume'){
    if(++index!==args.length-1||!uuid.test(args[index]))fail('Invalid native UI resume');
   }else if(args[index]==='-c'){
    if(++index>=args.length)fail('Missing native UI configuration');
    const at=args[index].indexOf('=');
    if(at<0||args[index].slice(0,at)!=='model_reasoning_effort')fail('Unexpected native UI configuration');
    const effort=JSON.parse(args[index].slice(at+1));
    if(typeof effort!=='string')fail('Missing native UI effort');
    efforts.push(effort);
   }else fail('Unexpected native UI option');
  }
  if(efforts.length!==1||efforts[0]!=='high'&&efforts[0]!==testEffort)fail('Unexpected native UI effort');
  if(efforts[0]==='high'){
   const resume=args.indexOf('resume');
   if(resume<0||resume+2!==args.length||!uuid.test(args[resume+1]))fail('Missing native UI session');
   const session=args[resume+1].toLowerCase();
   const receipt={pid:process.pid,identity:identity(process.pid),session,metadataOnly:true};
   const receiptPath=join(config.receipts,session+'.json'),temporary=receiptPath+'.pending-'+process.pid;
   const file=openSync(temporary,'wx');
   try{writeSync(file,JSON.stringify(receipt));}finally{closeSync(file);}
   renameSync(temporary,receiptPath);
   // No native TUI, readiness banner or model request can pass this gate.
   await new Promise(()=>setInterval(()=>{},1<<30));
   return 0;
  }
 }else{
  let position=0;
  while(position<args.length&&args[position]==='-c'){
   if(++position>=args.length)fail('Missing metadata configuration');
   const pair=args[position++],at=pair.indexOf('=');
   if(at<0)fail('Invalid metadata configuration');
   const value=JSON.parse(pair.slice(at+1));
   switch(pair.slice(0,at)){
    case 'agents.default_subagent_model':if(value!==modelId)fail('Native child model must match the fixture');break;
    case 'agents.default_subagent_reasoning_effort':if(value!==testEffort)fail('Native child effort must be Low');break;
    case 'model_catalog_json':if(typeof value!=='string'||!isAbsolute(value)||!existsSync(value))fail('Missing captured native catalog');break;
    case 'mcp_servers.herdr_factory.command':case 'mcp_servers.herdr_factory.args':break;
    default:fail('Unexpected metadata configuration');
   }
  }
  const command=args.slice(position);
  const same=(expected,length=expected.length)=>command.length>=length&&expected.every((item,index)=>command[index]===item);
  const version=command.length===1&&command[0]==='--version';
  const stdio=command.length===1&&command[0]==='app-server'||command.length===3&&same(['app-server','--listen','stdio://']);
  const socket=command.length===7&&same(['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256'],6)
   &&/^[0-9a-fA-F]{64}$/.test(command[6]);
  if(!version&&!stdio&&!socket)fail('Only captured metadata entry points may launch without a native UI');
 }
 const child=spawn(executable,[...config.native.args,...args],{stdio:'inherit'});
 return await new Promise((resolve,reject)=>{
  child.once('error',()=>reject(new Error('Native process unavailable')));
  child.once('close',(code,signal)=>resolve(code??(signal?128:1)));
 });
}

try{process.exitCode=await main(process.argv.slice(2));}
catch(error){
 process.stderr.write('Metadata UI test launcher rejected: '+(error instanceof Error?error.message:String(error))+'\n');
 process.exitCode=78;
}
