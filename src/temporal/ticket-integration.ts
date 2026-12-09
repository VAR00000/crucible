import {defineQuery,defineSignal} from '@temporalio/workflow';

export const integrationCollectionMs=15_000;
export const integrationRunMs=30*60_000;
export const integrationMessageMs=10_000;
export const integrationSettlementMs=30_000;

export interface TicketIntegrationGroup {
  workflowId:string;
  expiresAt:number;
  pausableDeadline?:true;
  settlementDirectory?:string;
}

export interface TicketIntegrationMember {
  key:string;
  workflowId:string;
  runId?:string;
  offerId?:string;
  base:string;
  candidate:string;
  files:string[];
  policyHash:string;
  outcome:string;
  acceptance:string[];
  authorDirectory:string;
  evidenceDirectory:string;
}

export interface TicketIntegrationStep {
  keys:string[];
  files:string[];
  conflicts?:string[];
  state:'collecting'|'integrating'|'withdrawing'|'delivered'|'fallback';
  workflowId?:string;
  directory:string;
  verificationDirectory?:string;
  startedAt:string;
  deadlineAt?:string;
  finishedAt?:string;
  reason?:string;
}

export interface IntegratedDelivery {
  status:'delivered';
  base:string;
  commit:string;
  commits?:string[];
  policyHash:string;
}

export interface IntegrationUpdate {
  offerId?:string;
  finished:boolean;
  step?:TicketIntegrationStep;
  delivery?:IntegratedDelivery;
  publicationHeld?:boolean;
}

export type IntegrationPublicationHold={workflowId:string}&({held:true}|{held:false;expiresAt:number});
export const integrationPublicationHold=defineSignal<[IntegrationPublicationHold]>('integrationPublicationHold');
export const offerTicketIntegration=defineSignal<[TicketIntegrationMember]>('offerTicketIntegration');
export const withdrawTicketIntegration=defineSignal<[{key:string;workflowId:string;offerId?:string;reason?:string;candidate?:string}]>('withdrawTicketIntegration');
export const ticketIntegrationUpdate=defineSignal<[IntegrationUpdate]>('ticketIntegrationUpdate');
export const ticketIntegrationAdmission=defineQuery<string|null>('ticketIntegrationAdmission');

/** Find the first connected set in plan order, using committed file changes from a common base. */
export function overlappingTickets(offers:TicketIntegrationMember[]):TicketIntegrationMember[]{
  const paths=new Map(offers.map(offer=>[offer,new Set(offer.files.map(file=>file.toLowerCase()))]));
  const seen=new Set<TicketIntegrationMember>();
  for(const first of offers){
    if(seen.has(first))continue;
    const members=[first];
    seen.add(first);
    for(const member of members){
      for(const other of offers){
        if(seen.has(other)||other.base!==member.base||other.policyHash!==member.policyHash)continue;
        if(other.files.some(file=>paths.get(member)!.has(file.toLowerCase()))){
          seen.add(other);
          members.push(other);
        }
      }
    }
    if(members.length>1)return offers.filter(offer=>members.includes(offer));
  }
  return [];
}
