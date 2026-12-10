import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../src/process-identity.ts';
import {workerJobMembership} from '../src/windows-job.ts';
import {processGroupMembers} from './posix-containment.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';

// The controller attaches this waiting process to its Job Object before release.
if(process.channel){
 process.on('message',message=>{if(message==='cancel')process.exit(1);});
 process.channel.unref();
}
const [gate,...args]=process.argv.slice(2);
if(!gate)throw Error('Test containment gate missing');
const deadline=Date.now()+30000;
while(!existsSync(gate)){
 if(Date.now()>deadline)throw Error('Test containment gate was not released');
 await delay(20);
}
const owner=readFileSync(gate,'utf8'),parts=owner.length<=512?owner.split('|'):[],[id,pid,identity]=parts;
const tupleValid=parts.length===3&&/^[a-zA-Z0-9-]{1,64}$/.test(id??'')&&/^\d{1,16}$/.test(pid??'')&&/^\d{1,32}$/.test(identity??'');
const ownerPid=Number(pid),observedIdentity=processIdentity(process.pid),pidMatches=tupleValid&&ownerPid===process.pid,identityMatches=tupleValid&&observedIdentity===identity;
let membership='not-checked-invalid-binding';
if(tupleValid&&Number.isSafeInteger(ownerPid)&&ownerPid>0){
 // On Linux the controller started this worker as the leader of its own process group.
 try{membership=process.platform==='win32'?workerJobMembership(id!,ownerPid,identity!)
  :processGroupMembers(ownerPid).includes(ownerPid)?'owned':'unowned';}
 catch(error){membership=`error:${String(error).replace(/[^a-zA-Z0-9 _.:/-]/g,'?').slice(0,96)}`;}
}
const gateHandshake=process.env.HERDR_FACTORY_TEST_GATE_HANDSHAKE;
if(gateHandshake)writeSuiteAtomicFile(`${gateHandshake}.observed`,JSON.stringify({owner:owner.slice(0,512),ownerLength:owner.length,ownerId:id??null,ownerPid:Number.isSafeInteger(ownerPid)?ownerPid:null,
 processPid:process.pid,processIdentity:observedIdentity??null,pidMatches,identityMatches,membership}));
if(!tupleValid||!pidMatches||!identityMatches||membership!=='owned'){
 const observation={ownerId:(id??'').slice(0,64),ownerPid:Number.isSafeInteger(ownerPid)?ownerPid:String(pid).slice(0,32),processPid:process.pid,
  pidMatches,ownerIdentity:(identity??'').slice(0,32),processIdentity:observedIdentity??null,identityMatches,membership};
 throw Error(`Test check owner is outside its containment (${JSON.stringify(observation).slice(0,512)})`);
}
process.env.HERDR_FACTORY_CHECK_OWNER=owner;
process.env.HERDR_FACTORY_TEST_HARNESS='1';
const audit=process.env.HERDR_FACTORY_TEST_SUITE_CHILD==='1'
 ?['--import',new URL('./suite-consistency-hook.ts',import.meta.url).href]:[];
const child=spawn(process.execPath,[...audit,'--test','--test-concurrency=2',...args],{windowsHide:true,stdio:'inherit'});
child.on('error',error=>{console.error(error);process.exitCode=1;});
child.on('close',code=>{process.exitCode=code??1;});
