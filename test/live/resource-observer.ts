import {cpus,freemem,totalmem} from 'node:os';
import {appendFileSync} from 'node:fs';

const snapshot=()=>{
 const processors=cpus();
 return {idle:processors.reduce((sum,cpu)=>sum+cpu.times.idle,0),
  total:processors.reduce((sum,cpu)=>sum+Object.values(cpu.times).reduce((a,b)=>a+b,0),0),
  at:performance.now(),usage:process.cpuUsage(),cores:processors.length};
};

/** Temporary test-driver sampling; the timer does not keep the driver alive. */
export function observeTestResources(file:string,owned:()=>unknown,intervalMs=30000){
 if(!Number.isSafeInteger(intervalMs)||intervalMs<=0)throw Error('Invalid resource observation interval');
 let previous=snapshot(),stopped=false,samples=0;const errors:string[]=[];
 const record=(final=false)=>{
  try{
   const current=snapshot(),total=current.total-previous.total,idle=current.idle-previous.idle,elapsed=current.at-previous.at;
   const ownCpu=current.usage.user+current.usage.system-previous.usage.user-previous.usage.system;
   const measured=samples>0;
   const row={at:new Date().toISOString(),final,intervalMs:measured?elapsed:null,
    systemCpuPct:measured&&total>0&&idle>=0&&idle<=total?Math.round(1000*(total-idle)/total)/10:null,
    parentCpuPct:measured&&elapsed>0&&current.cores?Math.round(10*ownCpu/1000/elapsed/current.cores*100)/10:null,
    availableMemoryPct:Math.round(100*freemem()/totalmem()),parentRssMb:Math.round(process.memoryUsage().rss/1024/1024),owned:owned()};
   previous=current;appendFileSync(file,JSON.stringify(row)+'\n');samples++;
  }catch(error){
   const kind=error instanceof Error?error.name:'unavailable';errors.push(kind);
   try{appendFileSync(file,JSON.stringify({at:new Date().toISOString(),final,observationUnavailable:kind})+'\n');}catch{ /* Preserve the driver; report the missing observation after cleanup. */ }
  }
 };
 record();const timer=setInterval(record,intervalMs);timer.unref();
 return {stop(){if(!stopped){clearInterval(timer);record(true);stopped=true;}return {samples,errors:[...errors]};}};
}
