import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {attachWorkerJob,inspectWorkerJob} from '../../src/platform/windows-job.ts';

export interface FixtureControllerClaim {version:1;id:string;pid:number;identity:string;controlSha256:string}
export interface PreparedFixtureController extends FixtureControllerClaim {environment:NodeJS.ProcessEnv;claimPath:string}

/** Validate the immutable fixture and prepare a non-secret controller-bound environment without side effects. */
export function prepareFixtureController(root:string,expectedControl:unknown):PreparedFixtureController{
 const directory=realpathSync.native(root),controlPath=join(directory,'control.json'),controlBytes=readFileSync(controlPath);
 assert.deepEqual(JSON.parse(controlBytes.toString('utf8')),expectedControl,'Live fixture control changed before controller claim');
 const id=randomUUID(),pid=process.pid,identity=processIdentity(pid);
 assert.ok(identity,'Live fixture controller creation identity is unavailable');
 const claimPath=join(directory,'controller-claim.json'),controlSha256=createHash('sha256').update(controlBytes).digest('hex');
 const record:FixtureControllerClaim={version:1,id,pid,identity,controlSha256};
 return {...record,claimPath,environment:{...process.env,HERDR_FACTORY_CHECK_OWNER:`${id}|${pid}|${identity}`}};
}

/** Persist the prepared claim once and attach the exact live process to its owned kernel job. */
export function claimFixtureController(controller:PreparedFixtureController):void{
 const {id,pid,identity,claimPath,controlSha256}=controller;
 const record:FixtureControllerClaim={version:1,id,pid,identity,controlSha256};
 writeFileSync(claimPath,JSON.stringify(record,null,2),{flag:'wx'});
 assert.equal(processIdentity(pid),identity,'Live fixture controller identity changed during claim');
 attachWorkerJob(id,pid,identity);
 assert.ok(inspectWorkerJob(id)>0,'Live fixture controller containment was not observed');
}
