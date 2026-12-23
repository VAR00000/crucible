import type { WorkflowClient } from '@temporalio/client';

type Match='matched'|'absent'|'unavailable';
const normalize=(value:string)=>value.normalize('NFC').toLowerCase().replace(/\s+/gu,' ').trim();

export function matchDiagnosis(findings:unknown,query:string):Match{
  if(!Array.isArray(findings))return 'unavailable';
  const phrase=normalize(query);
  let complete=findings.length<=16;
  for(const finding of findings.slice(0,16)){
    if(typeof finding!=='string'){complete=false;continue;}
    if(normalize(finding.slice(0,2048)).includes(phrase))return 'matched';
    if(finding.length>2048)complete=false;
  }
  return complete?'absent':'unavailable';
}

interface DiagnosisReceipt {
  directory:string;candidate:string;base?:string;aggregate:boolean;match:Match;
}

/** Interpret only structured results of completed verification activities on the exact run. */
export async function readPriorDiagnoses(client:WorkflowClient,execution:{workflowId:string;runId:string},query:string){
  const activityNames=new Set(['readVerification','readAssessmentVerification','readAggregateGoalReview']);
  const scheduled=new Map<string,string>(),receipts:DiagnosisReceipt[]=[];
  let nextPageToken:Uint8Array|undefined;
  for(let page=0;page<2;page++){
    const response=await client.workflowService.getWorkflowExecutionHistory({
      execution,namespace:client.options.namespace,maximumPageSize:128,nextPageToken,
    });
    for(const event of response.history?.events??[]){
      const name=event.activityTaskScheduledEventAttributes?.activityType?.name;
      if(name&&activityNames.has(name))scheduled.set(String(event.eventId),name);
      const completed=event.activityTaskCompletedEventAttributes;
      const activity=completed&&scheduled.get(String(completed.scheduledEventId));
      const payload=completed?.result?.payloads?.[0];
      if(!activity||!payload?.data?.length||payload.data.length>65_536||
        Buffer.from(payload.metadata?.encoding??[]).toString()!=='json/plain')continue;
      try{
        const value=JSON.parse(Buffer.from(payload.data).toString()) as Record<string,unknown>;
        const aggregate=activity==='readAggregateGoalReview';
        if(typeof value.directory!=='string'||typeof value.candidate!=='string'||
          !aggregate&&typeof value.base!=='string')continue;
        receipts.push({directory:value.directory,candidate:value.candidate,
          base:typeof value.base==='string'?value.base:undefined,aggregate,match:matchDiagnosis(value.findings,query)});
      }catch{ /* Older or unsupported payloads remain unavailable. */ }
    }
    nextPageToken=response.nextPageToken??undefined;
    if(!nextPageToken?.length)break;
  }
  return receipts;
}
