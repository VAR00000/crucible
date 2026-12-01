import type {Job} from '../../src/store.ts';

/** Normal fixture completion must not interrupt outstanding owned work. */
export function fixtureMayStop(job:Pick<Job,'phase'|'waitingFor'|'control'>,activeInvocations:number):boolean{
 return !job.control&&activeInvocations===0&&(['Delivered','Completed','Paused','Cancelled'].includes(job.phase)
  ||job.phase==='Waiting'&&job.waitingFor!=='contributions');
}
