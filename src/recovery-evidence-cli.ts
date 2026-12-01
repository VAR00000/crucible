// A sandboxed Codex role runs this read-only reader as another Windows user, and Git then refuses the factory's
// repositories as of dubious ownership. Command-scope config (protected, unlike repository config) trusts them here only.
const configCount=Number(process.env.GIT_CONFIG_COUNT??0);
Object.assign(process.env,{GIT_CONFIG_COUNT:String(configCount+1),[`GIT_CONFIG_KEY_${configCount}`]:'safe.directory',[`GIT_CONFIG_VALUE_${configCount}`]:'*'});
import {readRecoveryEvidence,recoveryReaderBinding,temporalEvidenceScope,temporalEvidenceLookup} from './recovery-evidence.ts';
const [manifest,sha256,...args]=process.argv.slice(2);
const temporal=args[0]==='--temporal';
const [encoded]=temporal?args.slice(1):args;
if(!manifest||!sha256||!encoded)throw Error('Retained evidence needs its assigned manifest/hash and encoded bounded request');
const binding=recoveryReaderBinding(manifest,sha256,temporal?'temporal':undefined);
const request=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
if(temporal){
 const scope=temporalEvidenceScope(binding),query=temporalEvidenceLookup(request);
 const {FactoryStore}=await import('./store.ts');
 const {inspectHistoricalTemporalEvidence}=await import('./temporal-assignment-status.ts');
 const store=new FactoryStore(scope.state,{readOnly:true});
 try{
  if(store.intake(scope.intake).project!==scope.project||store.temporalRouteForIntake(scope.intake)?.attempt!==scope.routeAttempt){
   throw Error('The evidence reader no longer matches its retained project route');
  }
  process.stdout.write(JSON.stringify(await inspectHistoricalTemporalEvidence(store,scope.intake,scope.address,query))+'\n');
 }finally{store.close();}
}else process.stdout.write(JSON.stringify(readRecoveryEvidence(binding,request))+'\n');
