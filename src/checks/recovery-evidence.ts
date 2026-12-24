import {createHash} from 'node:crypto';
import {openSync,closeSync,readSync,statSync,realpathSync,readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Job} from '../store.ts';
import type {Invocation} from '../agents/herdr.ts';

export interface RecoveryReaderBinding{manifest:string;sha256:string;commandPrefix:string;kind?:'temporal'}
export interface TemporalEvidenceLookup {
 intake?:string; outcome?:string; revision?:{candidate:string;base:string;policyHash:string};
 path?:string; errorSignature?:string; diagnosis?:string;
}
interface TemporalEvidenceScope { state:string; intake:string; project:string; routeAttempt:string; address:string }
interface Resource{id:string;path:string;realpath:string;bytes:number;sha256:string}
interface Manifest{version:1;job:string;generation:number;base:string;candidate?:string;briefRevision:number;files:Resource[]}
export interface EvidenceRequest{id:string;offset?:number;limit?:number;find?:string}
const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
function descriptorHash(fd:number){const buffer=Buffer.alloc(65536),digest=createHash('sha256');let count,offset=0;while((count=readSync(fd,buffer,0,buffer.length,offset))>0){digest.update(buffer.subarray(0,count));offset+=count;}return digest.digest('hex');}
function fileHash(path:string){const fd=openSync(path,'r');try{return descriptorHash(fd);}finally{closeSync(fd);}}
function resource(id:string,path:string):Resource{const before=statSync(path),sha256=fileHash(path),after=statSync(path);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw Error('Retained evidence changed while binding');return {id,path:resolve(path),realpath:realpathSync.native(path),bytes:before.size,sha256};}
function retained(directory:string,name:string,content:string){const path=join(directory,hash(content)+'-'+name);try{writeFileSync(path,content,{flag:'wx',flush:true});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;if(readFileSync(path,'utf8')!==content)throw Error('Retained recovery resource changed');}return path;}
// Agents run the reader through PowerShell on Windows and a POSIX shell elsewhere.
const windows=process.platform==='win32';
const quote=(value:string)=>"'"+value.replaceAll("'",windows?"''":"'\\''")+"'";
export function recoveryReaderBinding(manifest:string,sha256:string,kind?:'temporal'):RecoveryReaderBinding{
 const cli=fileURLToPath(new URL('../recovery-evidence-cli.'+(import.meta.url.endsWith('.ts')?'ts':'js'),import.meta.url));
 return {manifest,sha256,...(kind?{kind}:{}),commandPrefix:(windows?'& ':'')+[process.execPath,cli,manifest,sha256,...(kind?['--temporal']:[])].map(quote).join(' ')};
}
export function temporalEvidenceLookup(value:unknown):TemporalEvidenceLookup{
 const query=value as TemporalEvidenceLookup;
 const identity=(item:unknown)=>typeof item==='string'&&/^[\w.-]{1,128}$/.test(item);
 if(!query||typeof query!=='object'||Object.keys(query).some(key=>!['intake','outcome','revision','path','errorSignature','diagnosis'].includes(key))||
  (query.intake!==undefined&&(typeof query.intake!=='string'||!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(query.intake)))||
  (query.outcome!==undefined&&(!query.intake||typeof query.outcome!=='string'||!query.outcome.trim()||query.outcome.length>128))||
  (!query.outcome&&query.path===undefined&&query.errorSignature===undefined&&query.revision===undefined&&query.diagnosis===undefined)||
  (query.revision!==undefined&&(!query.revision||typeof query.revision!=='object'||Object.keys(query.revision).length!==3||
   ![query.revision.candidate,query.revision.base,query.revision.policyHash].every(identity)))||
  (query.path!==undefined&&(typeof query.path!=='string'||Buffer.byteLength(query.path)>256||/[\\:\p{Cc}\p{Cf}]/u.test(query.path)||
   query.path.split('/').some(part=>!part||part==='.'||part==='..')))||
  (query.errorSignature!==undefined&&(typeof query.errorSignature!=='string'||
   !/^(?:failure:[\w.-]{1,64}|(?:author|check)-exit:-?\d{1,10}|verification:(?:rejected|unavailable)|aggregate:rejected)$/.test(query.errorSignature)))||
  (query.diagnosis!==undefined&&(typeof query.diagnosis!=='string'||query.diagnosis.trim().length<3||
   Buffer.byteLength(query.diagnosis)>96||/[\p{Cc}\p{Cf}]/u.test(query.diagnosis)))){
  throw Error('Evidence lookup needs an exact goal and outcome or a revision, repository path, error signature or diagnosis');
 }
 return query;
}
export function retainTemporalEvidenceReader(directory:string,scope:TemporalEvidenceScope):RecoveryReaderBinding{
 const content=JSON.stringify({version:2,...scope});
 return recoveryReaderBinding(retained(directory,'temporal-evidence.json',content),hash(content),'temporal');
}
export function temporalEvidenceScope(binding:RecoveryReaderBinding):TemporalEvidenceScope{
 const content=readFileSync(binding.manifest);
 if(hash(content)!==binding.sha256)throw Error('Temporal evidence manifest changed');
 const scope=JSON.parse(content.toString('utf8')) as TemporalEvidenceScope&{version:number};
 if(scope.version!==2||![scope.state,scope.intake,scope.project,scope.routeAttempt,scope.address].every(item=>typeof item==='string'&&item)){
  throw Error('Invalid Temporal evidence manifest');
 }
 return scope;
}
export function supplyTemporalEvidenceReader(invocation:Invocation,binding?:RecoveryReaderBinding):Invocation{
 if(!binding||invocation.mvpEvidenceReader)return invocation;
 return {...invocation,mvpEvidenceReader:binding,stdin:(invocation.stdin??'')+
  '\n\nFor historical evidence from this project, append one single-quoted base64 JSON request to the read-only command below. '+
  'Use {intake,outcome} for an exact result, including a verified prerequisite in a running goal. '+
  'Omit outcome to search recent completed goals by revision, path, errorSignature or diagnosis. '+
  'Revision supplies candidate, base and policyHash. '+
  'Use a repository-relative Git path or a structured signature such as check-exit:1 or verification:rejected. '+
  'Inspect current evidence independently. A previous result cannot waive a current check or grant execution authority.\n'+binding.commandPrefix};
}
export function evidenceRequest(value:unknown):EvidenceRequest{
 const request=value as EvidenceRequest;
 if(!request||typeof request!=='object'||Object.keys(request).some(key=>!['id','offset','limit','find'].includes(key))
  ||typeof request.id!=='string'||!request.id||request.id.length>128
  ||request.offset!==undefined&&(!Number.isSafeInteger(request.offset)||request.offset<0)
  ||request.limit!==undefined&&(!Number.isSafeInteger(request.limit)||request.limit<1||request.limit>16384)
  ||request.find!==undefined&&(typeof request.find!=='string'||!request.find||Buffer.byteLength(request.find)>256))throw Error('Evidence request needs an assigned ID, nonnegative byte offset and limit 1..16384; search text is at most 256 bytes');
 return request;
}
export function evidenceReadCommand(binding:RecoveryReaderBinding,request:EvidenceRequest){evidenceRequest(request);return binding.commandPrefix+' '+quote(Buffer.from(JSON.stringify(request)).toString('base64'));}
export function isEvidenceReadCommand(binding:RecoveryReaderBinding|undefined,command:unknown){
 if(!binding||typeof command!=='string'||!command.startsWith(binding.commandPrefix+' '))return false;
 const suffix=command.slice(binding.commandPrefix.length+1);if(!/^'[A-Za-z0-9+/=]{1,4096}'$/.test(suffix))return false;
 try{
  const request=JSON.parse(Buffer.from(suffix.slice(1,-1),'base64').toString('utf8'));
  if(binding.kind==='temporal')temporalEvidenceLookup(request);else evidenceRequest(request);
  return true;
 }catch{return false;}
}
export function recoveryEvidence(job:Job,task:Record<string,unknown>){
 if(!job.instructions)throw Error('Recovery handoff requires captured instruction authority');
 const directory=join(dirname(dirname(job.instructions.directory)),'recovery',job.id);mkdirSync(directory,{recursive:true});
 const assignment=retained(directory,'assignment.json',JSON.stringify(task,null,2)),files=[resource('assignment',assignment)];
 const directories=[...new Set([...(job.feedbackEvidence??[]),...(job.development??[]).map(item=>item.directory),...(job.evidence??[]).map(item=>item.directory),...(job.result?[job.result.directory]:[])])];
 for(const directory of directories)for(const name of ['stdout.log','stderr.log']){const path=join(directory,name);if(existsSync(path)&&statSync(path).isFile())files.push(resource('evidence-'+(files.length-1),path));}
 const candidateReview=task.role==='verifier'&&job.phase==='Verifying'&&job.effect!=='result'&&job.candidate!==undefined;
 const author=candidateReview?(job.development??[]).findLast(item=>item.candidate===job.candidate&&(item.briefRevision??1)===(job.briefRevision??1)):undefined;
 const authorLog=author&&files.find(file=>file.path===resolve(author.directory,'stdout.log'));
 if(author)files.push(resource('current-author-report',retained(directory,'author-report.json',JSON.stringify(author,null,2))));
 const manifest:Manifest={version:1,job:job.id,generation:job.generation,base:job.workspace!.base,candidate:job.candidate,briefRevision:job.briefRevision??1,files};
 const content=JSON.stringify(manifest),path=retained(directory,'manifest.json',content),binding=recoveryReaderBinding(path,hash(content));
 const current=authorLog??files.findLast(file=>file.path.endsWith('stdout.log'))??files[0]!;
 const roleLog=candidateReview?authorLog:current;
 return {binding,directory,description:{...binding,resources:files.slice(0,7).map(file=>({id:file.id,path:file.path,bytes:file.bytes,sha256:file.sha256})),
  tail:evidenceReadCommand(binding,{id:current.id,offset:Math.max(0,current.bytes-8192),limit:8192}),
   findRoleResults:roleLog?evidenceReadCommand(binding,{id:roleLog.id,find:'assistant.message'}):undefined,
   currentAuthorReport:author?{candidate:author.candidate,briefRevision:author.briefRevision??1,invocation:author.invocation,
    read:evidenceReadCommand(binding,{id:'current-author-report'})}:undefined,
  totalResources:files.length,manifestRead:evidenceReadCommand(binding,{id:'manifest'}),
  usage:'Read/search by assigned ID using commandPrefix plus one quoted base64 JSON request {id,offset?,limit?,find?}. Responses give actual byte bounds and nextOffset; never guess line ranges or view whole oversized logs. manifest lists every resource; assignment retains complete history. These are historical references, not new execution authority.'}};
}
export function readRecoveryEvidence(binding:RecoveryReaderBinding,value:unknown){
 const request=evidenceRequest(value),content=readFileSync(binding.manifest);if(hash(content)!==binding.sha256)throw Error('Recovery manifest changed');
 const manifest=JSON.parse(content.toString('utf8')) as Manifest;if(manifest.version!==1||!Array.isArray(manifest.files))throw Error('Invalid recovery manifest');
 const file=request.id==='manifest'?{id:'manifest',path:binding.manifest,realpath:realpathSync.native(binding.manifest),bytes:content.length,sha256:binding.sha256}:manifest.files.find(file=>file.id===request.id);
 if(!file||realpathSync.native(file.path)!==file.realpath||statSync(file.path).size!==file.bytes||fileHash(file.path)!==file.sha256)throw Error('Assigned retained evidence is unavailable or changed');
 const limit=request.limit??8192,requestedOffset=request.offset??0,offset=Math.min(requestedOffset,file.bytes),fd=openSync(file.path,'r');
 try{
  if(descriptorHash(fd)!==file.sha256)throw Error('Opened retained evidence differs from its assigned bytes');
  if(request.find!==undefined){const needle=Buffer.from(request.find),buffer=Buffer.alloc(65536),matches:number[]=[];let position=offset,carry=Buffer.alloc(0);
   while(position<file.bytes&&matches.length<20){const count=readSync(fd,buffer,0,Math.min(buffer.length,file.bytes-position),position);if(!count)break;
    const block=Buffer.concat([carry,buffer.subarray(0,count)]),origin=position-carry.length;let index=0;
    while(matches.length<20&&(index=block.indexOf(needle,index))>=0){matches.push(origin+index);index+=Math.max(1,needle.length);}
    carry=block.subarray(Math.max(0,block.length-needle.length+1));position+=count;
   }
   const nextOffset=matches.length===20?matches.at(-1)!+needle.length:file.bytes;
   return {kind:'search' as const,id:file.id,sha256:file.sha256,totalBytes:file.bytes,offset,matches,nextOffset,
    readFirstMatch:matches.length?evidenceReadCommand(binding,{id:file.id,offset:matches[0],limit}):undefined,continueSearch:nextOffset<file.bytes?evidenceReadCommand(binding,{...request,offset:nextOffset}):undefined};
  }
  const buffer=Buffer.alloc(Math.min(limit,file.bytes-offset)),count=readSync(fd,buffer,0,buffer.length,offset);
  return {kind:'slice' as const,id:file.id,sha256:file.sha256,totalBytes:file.bytes,requestedOffset,offset,bytes:count,nextOffset:offset+count,eof:offset+count===file.bytes,content:buffer.subarray(0,count).toString('utf8'),base64:buffer.subarray(0,count).toString('base64'),nextCommand:offset+count<file.bytes?evidenceReadCommand(binding,{id:file.id,offset:offset+count,limit}):undefined};
 }finally{try{if(descriptorHash(fd)!==file.sha256)throw Error('Retained evidence changed during the bounded read');}finally{closeSync(fd);}}
}
