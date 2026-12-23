import {captureInstructions,instructionRoot,nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import {readCodexFamily} from '../agents/codex-family.ts';
import type {CodexConnection} from '../agents/codex-connection.ts';
import type {openNativeFactory} from './native-tools.ts';
import {randomUUID,createHash} from 'node:crypto';
import type {CodexInstructionCheckpoint} from '../agents/codex-instructions.ts';
import {configureCodexSkills} from '../agents/codex-skills.ts';

/** Called from the existing serialized idle checkpoint; never starts inference. */
export function codexInstructionRefresh(factory:ReturnType<typeof openNativeFactory>,connection:Pick<CodexConnection,'request'>,
 invalidate:(checkpoint:CodexInstructionCheckpoint)=>void,acknowledge:(id:string)=>void,
 recordSkills?:(evidence:Awaited<ReturnType<typeof configureCodexSkills>>)=>void){
 const initial=factory.context(),owner=initial.intake.native?.owner?.token,session=initial.binding.session;
 let uncertain=false;
 const current=()=>{
  const value=factory.context(),native=value.intake.native;
  if(!owner||native?.owner?.token!==owner||native.owner.retiring||native.backend?.cli!=='codex'||native.session!==session)
   throw Error('Native Codex guidance refresh ownership changed or is retiring');
  return value;
 };
 const childrenActive=()=>current().intake.native!.delegations?.some(child=>child.owner===owner
  &&(['requested','running'].includes(child.status)||child.operations?.some(operation=>operation.status==='running')));
 return {async refresh(eligible:()=>boolean):Promise<false|'supplied'|'activity'>{
  if(uncertain)return false; // A lost append acknowledgment must not trigger another write.
  const {intake,binding}=current(),previous=intake.native!.suppliedInstructions;
  if(!previous||!eligible()||childrenActive())return false;
  instructionRoot(previous);const next=captureInstructions(binding.state);
  if(next.revision===previous.revision)return false;
  const family=await readCodexFamily(connection,session);
  if(!eligible()||childrenActive()||family.outstanding.length)return false;
  const root=await connection.request<any>('thread/read',{threadId:session,includeTurns:false});
  if(root?.thread?.id!==session||root.thread.status?.type!=='idle')return false;
  const before=current().intake;
  if(!eligible()||childrenActive()||before.id!==intake.id||before.native!.suppliedInstructions?.revision!==previous.revision)return false;
  instructionRoot(next);
  const prompt=nativeAgentPrompt(next),checkpoint={id:randomUUID(),sha256:createHash('sha256').update(prompt).digest('hex')};
  invalidate(checkpoint);
  // Invalidation precedes a potentially effective append. Acknowledgment is
  // supply evidence only; native output must independently establish loading.
  const cleared=current().intake;
  if(cleared.native!.loadedInstructions)factory.store.updateIntake(cleared.id,cleared.revision,{native:{...cleared.native!,loadedInstructions:undefined}});
  uncertain=true;
  const skills=await configureCodexSkills(connection,factory.store.project(binding.project).repo,next);
  const prepared=current().intake;
  if(prepared.id!==intake.id||prepared.native!.suppliedInstructions?.revision!==previous.revision)
   throw Error('Native Codex guidance refresh conversation changed during skill discovery');
  recordSkills?.(skills);
  await connection.request('thread/inject_items',{threadId:session,items:[{type:'message',role:'developer',content:[{type:'input_text',text:
   `<herdr-factory-guidance id="${checkpoint.id}">\n${prompt}\n</herdr-factory-guidance>`}]}]});
  const after=current().intake;
  if(after.id!==intake.id||after.native!.suppliedInstructions?.revision!==previous.revision)
   throw Error('Native Codex guidance refresh conversation changed after append');
  factory.store.updateIntake(after.id,after.revision,{native:{...after.native!,suppliedInstructions:next,loadedInstructions:undefined}});
  acknowledge(checkpoint.id);
  uncertain=false;return eligible()?'supplied':'activity';
 }};
}
