import type {FactoryStore,Intake} from '../store.ts';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../platform/process-identity.ts';
import {inspectWorkerJob} from '../platform/windows-job.ts';
import {syncNativeInput} from './native-journal.ts';
import {syncCodexInput} from './codex-input-recovery.ts';

function ownedFrontend(state:string,intake:Intake){
  const native=intake.native!,owner=native.owner!;
  if(!Number.isSafeInteger(owner.pid)||owner.pid<=0||typeof owner.identity!=='string'||!/^\d+$/.test(owner.identity)
   ||typeof owner.token!=='string'||!owner.token.trim())throw Error('Native frontend process ownership identity is invalid');
  if(!owner.job)throw Error('Native frontend containment is unavailable; replacement cannot start safely');
  const origin=owner.origin??native.codexJournal?.intake??intake.id;
  if(!/^[a-f\d-]{36}$/i.test(origin))throw Error('Native frontend ownership origin is invalid');
  let recorded;
  try{recorded=JSON.parse(readFileSync(join(state,'native',origin,'frontend-owner.json'),'utf8'));}
  catch{throw Error('Native frontend ownership evidence is unavailable');}
  if(recorded.job!==owner.job||recorded.pid!==owner.pid||recorded.identity!==owner.identity)
   throw Error('Native frontend process ownership identity changed');
  if(owner.pid===process.pid&&processIdentity(process.pid)===owner.identity)throw Error('Cannot replace the current startup process');
  const members=inspectWorkerJob(owner.job);
  const live=()=>processIdentity(owner.pid)===owner.identity
   ||owner.childPid!==undefined&&typeof owner.childIdentity==='string'&&processIdentity(owner.childPid)===owner.childIdentity;
  if(members<0&&live())throw Error('Native frontend containment cannot establish ownership of its live process');
  return {owner,job:owner.job,members,live};
}

/** Read-only ownership/capability checks before any startup interruption. */
export function validateNativeFrontendHandover(store:FactoryStore,state:string,project:string):void{
 for(const intake of store.intakes(project).filter(item=>item.native?.owner)){
  const {owner}=ownedFrontend(state,intake),native=intake.native!;
  if(native.backend?.cli==='codex'&&owner.inputReady!==false){
   const journal=native.codexJournal;
   if(!journal||journal.owner!==owner.token||journal.session!==native.session||!/^[a-f\d-]{36}$/i.test(journal.intake))
    throw Error('Native Codex controller journal ownership is unavailable');
   const directory=join(state,'native',journal.intake);
   if(!existsSync(join(directory,'factory-inputs.jsonl'))||!existsSync(join(directory,'codex-events.jsonl')))
    throw Error('Native Codex input recovery evidence is unavailable');
  }
 }
}

/** Called after successful preflight and atomic retirement, before replacement. */
export async function handoverNativeFrontends(store:FactoryStore,state:string,project:string):Promise<Map<string,string>>{
 const recoveredIntakes=new Map<string,string>();
 const retired=store.intakes(project).filter(intake=>intake.native?.owner?.retiring);
 for(const intake of retired){
  const {owner,job,live,members:observed}=ownedFrontend(state,intake);let members=observed;
  if(members>=0)members=inspectWorkerJob(job,true);
  const deadline=Date.now()+15000;
  while((members>0||live())&&Date.now()<deadline){await delay(50);members=inspectWorkerJob(job);}
  if(members>0||live())throw Error('Native frontend process shutdown is unresolved; replacement is fenced');
  const current=store.intakes(project).find(item=>item.native?.owner?.token===owner.token);
  if(!current)throw Error('Native frontend ownership changed during handover');
  if(current.native!.backend?.cli==='codex'){
   // This flag is durably true before thread publication/TUI creation. An
   // explicit false under this owner proves it never exposed new human input.
   if(current.native!.owner!.inputReady!==false||current.native!.codexJournal)syncCodexInput(store,state,current.id,owner.token);
  }
  else syncNativeInput(store,current.id);
  const recovered=store.intake(current.id);
  if(recovered.native?.owner?.token!==owner.token)throw Error('Native frontend ownership changed during input recovery');
  store.updateIntake(recovered.id,recovered.revision,{native:{...recovered.native,owner:undefined,active:false}});
  recoveredIntakes.set(owner.token,recovered.id);
 }
 return recoveredIntakes;
}
