import type {CodexConnection} from './codex-connection.ts';
import type {SessionModels} from './native-model.ts';
import {readCodexModels} from './codex-catalog.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {MAX_TIMEOUT_MS} from '../platform/timeouts.ts';

export function codexSessionModels(connection:Pick<CodexConnection,'request'>,threadId:string,assertCurrent:()=>void,settleTimeoutMs=15_000):SessionModels{
 if(!Number.isSafeInteger(settleTimeoutMs)||settleTimeoutMs<=0||settleTimeoutMs>MAX_TIMEOUT_MS)throw Error('Invalid Codex settings deadline');
 const request=async(method:string,params:Record<string,unknown>)=>{
  assertCurrent();const result=await connection.request<any>(method,params);assertCurrent();return result;
 };
 const getCurrent:SessionModels['getCurrent']=async()=>{
  const result=await request('thread/read',{threadId,includeTurns:false}),thread=result?.thread;
  if(!thread||thread.id!==threadId||typeof thread.model!=='string'||!thread.model.trim()
   ||(thread.reasoningEffort!=null&&(typeof thread.reasoningEffort!=='string'||!thread.reasoningEffort.trim())))
   throw Error('Invalid Codex thread model settings');
  return {modelId:thread.model,...(thread.reasoningEffort==null?{}:{reasoningEffort:thread.reasoningEffort})};
 };
 return {getCurrent,
  async list(){return {list:(await readCodexModels(request)).map(model=>({
   id:model.id,...(model.name?{name:model.name}:{}),capabilities:{supports:{reasoning_effort:model.reasoning}}
  }))};},
  async switchTo(choice){
   await request('thread/settings/update',{threadId,model:choice.modelId,
    ...(choice.reasoningEffort===undefined?{}:{effort:choice.reasoningEffort})});
   // The native acknowledgment means queued, not applied. Never repeat the write.
   const deadline=Date.now()+settleTimeoutMs;
   for(;;){
    const actual=await getCurrent();
    if(actual.modelId===choice.modelId&&(choice.reasoningEffort===undefined||actual.reasoningEffort===choice.reasoningEffort))return actual;
    const remaining=deadline-Date.now();
    if(remaining<=0)throw Error('Codex model settings were not applied before the readback deadline; the queued change may still apply');
    await delay(Math.min(50,remaining));
   }
  }
 };
}
