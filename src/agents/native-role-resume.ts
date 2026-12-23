import {existsSync,readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import type {FactoryStore} from '../store.ts';
import type {HerdrAdapter,Invocation} from './herdr.ts';
import {validBackendVersion} from './backend-preflight.ts';
import {nativeWorkerJournalPath} from './native-worker.ts';
import {claudeTranscriptPath} from './claude-worker.ts';
import type {CliBackend} from './backend-config.ts';
import {realIdentity} from '../platform/path-identity.ts';

// Only Windows paths ignore case.
const samePath=(a:string,b:string)=>realIdentity(a)===realIdentity(b);

/** Existing job history supplies assignment/role provenance; provider files alone cannot. */
export async function retainedNativeRoleSession(history:ReturnType<FactoryStore['history']>,role:'developer'|'verifier',cwd:string,
 execution:Pick<HerdrAdapter,'find'|'observe'>,provider:CliBackend):Promise<Invocation['nativeResume']>{
 const index=history.findLastIndex(event=>event.type==='invocation-reserved'&&event.details.role===role),previous=history[index]?.details;
 if(!previous||typeof previous.invocation!=='string'||typeof previous.directory!=='string')return;
 const inherit=async(requested:Invocation['nativeResume'])=>{
  if(!requested)return;
  const retained=await retainedNativeRoleSession(history.slice(0,index),role,cwd,execution,provider);
  if(retained&&(requested.provider!==retained.provider||requested.session!==retained.session||requested.path!==retained.path
   ||requested.invocation!==retained.invocation||requested.directory!==retained.directory))throw Error('Retained native role resume lineage is invalid');
  return retained;
 };
 const file=join(previous.directory,'invocation.json');
 if(!existsSync(file)){
  const locator={id:previous.invocation,directory:previous.directory},found=await execution.find(locator);
  const launched=history.some(event=>['invocation-launched','invocation-reattached'].includes(event.type)&&event.details.invocation===locator.id);
  const recorded=['started','containment','child','result','native-session','native-checkpoint'].some(name=>existsSync(join(locator.directory,name+'.json')));
  if(found||launched||recorded)throw Error('Retained native role invocation manifest is unavailable; predecessor shutdown cannot be verified');
  const backend=previous.backend as Invocation['backend'];
  if((backend?.cli??(previous.nativeCopilot===true?'copilot':undefined))!==provider||typeof previous.cwd!=='string'||!existsSync(previous.cwd)||!samePath(previous.cwd,cwd))return;
  return inherit(previous.nativeResume as Invocation['nativeResume']);
 }
 const spec=JSON.parse(readFileSync(file,'utf8')) as Invocation;
 if(spec.id!==previous.invocation||spec.directory!==previous.directory||spec.agent?.role!==role)throw Error('Retained native role invocation identity is invalid');
 const handle=await execution.find(spec)??{id:spec.id,address:'retained:'+spec.id,directory:spec.directory};
 if((await execution.observe(handle)).state==='running')throw Error('Previous native role invocation remains active; session recovery cannot create another writer');
 if(!existsSync(spec.cwd)||!samePath(spec.cwd,cwd)||(spec.backend?.cli??(spec.nativeCopilot?'copilot':undefined))!==provider)return;
 if(!existsSync(join(spec.directory,'native-checkpoint.json'))||!existsSync(join(spec.directory,'native-session.json')))
  return inherit(spec.nativeResume);
 return readNativeRoleCheckpoint(spec,cwd,provider);
}

/** The caller binds the exact invocation and fences its native writer first. */
export function readNativeRoleCheckpoint(spec:Invocation,cwd:string,provider:CliBackend):Invocation['nativeResume']{
 const checkpointFile=join(spec.directory,'native-checkpoint.json'),nativeFile=join(spec.directory,'native-session.json');
 if(!existsSync(checkpointFile)||!existsSync(nativeFile))return;
 const checkpoint=JSON.parse(readFileSync(checkpointFile,'utf8')),native=JSON.parse(readFileSync(nativeFile,'utf8'));
 if(checkpoint.id!==spec.id||checkpoint.provider!==provider||native.id!==spec.id||native.provider!==provider
  ||typeof checkpoint.session!=='string'||!/^[a-f\d-]{36}$/i.test(checkpoint.session)||native.session!==checkpoint.session
  ||typeof checkpoint.cwd!=='string'||!existsSync(checkpoint.cwd)||!samePath(checkpoint.cwd,cwd)
  ||typeof checkpoint.path!=='string'||!isAbsolute(checkpoint.path))throw Error('Retained native role checkpoint identity is invalid');
 if(!validBackendVersion(native.version)||!existsSync(checkpoint.path))return;
 if(provider==='copilot'&&(!existsSync(nativeWorkerJournalPath(checkpoint.session))||!samePath(checkpoint.path,nativeWorkerJournalPath(checkpoint.session))))throw Error('Retained native role journal location is invalid');
 if(provider==='claude'&&!samePath(checkpoint.path,claudeTranscriptPath(checkpoint.session,checkpoint.cwd)))throw Error('Retained native role transcript location is invalid');
 return {provider,session:checkpoint.session,path:checkpoint.path,invocation:spec.id,directory:spec.directory};
}
