import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../platform/process-identity.ts';
import {readSuperagentToken} from './superagent-install.ts';
import {launcherWords,superagentEnvironment,type SuperagentHook} from './superagent-launcher.ts';
import {superagentRun,type WakeResult,type WakeRun} from './superagent-queue.ts';
import {watchBusy,type WatchQueue} from './watch-queue.ts';
import {watchCommandEntry} from './watch-security.ts';
import {bindSuperagentWake,inspectWorkerJob,stopOwnedProcess,workerJobMembership} from '../platform/windows-job.ts';

type Stop=(result:'timed-out'|'stopped')=>void;
type WakeEnd={result:WakeResult;reason?:string;session?:{id:string;at:number}};

/** The dashboard owns the hook. SQLite fences admission and records its process binding before it can launch. */
export class SuperagentWaking {
  private readonly stops=new Map<string,Stop>();
  private readonly ended=new Map<WakeRun,WakeEnd>();
  private ownerIdentity:string|undefined;
  private readonly queue:WatchQueue;
  private readonly now:()=>number;
  private readonly env:NodeJS.ProcessEnv;

  constructor(queue:WatchQueue,now:()=>number,env:NodeJS.ProcessEnv){this.queue=queue;this.now=now;this.env=env;}

  reconcile(){
    const now=this.now();
    for(const run of this.queue.superagents.activeWakes()){
      const stop=this.stops.get(run.id);
      if(stop){
        if(!this.queue.superagents.wakeCurrent(run))stop('stopped');
        else if(now>=run.deadline)stop('timed-out');
      }else if(![...this.ended.keys()].some(ended=>ended.id===run.id)&&processIdentity(run.owner_pid)!==run.owner_identity){
        if(run.pid&&run.identity&&workerJobMembership(run.id,run.pid,run.identity)==='owned')stopOwnedProcess(run.pid,run.identity);
        if(inspectWorkerJob(run.id)<=0)this.ended.set(run,{result:now>=run.deadline?'timed-out':'interrupted'});
      }
    }
    for(const [run,result] of this.ended)this.persist(run,result);
  }

  async deliver(name:string){
    this.ownerIdentity??=processIdentity(process.pid);
    if(!this.ownerIdentity)throw Error('The dashboard process identity is unavailable.');
    const admission=this.queue.reserveSuperagentWake(name,{pid:process.pid,identity:this.ownerIdentity},this.now());
    if(!admission)return;
    const {run,launcher,tool,session}=admission;
    const end:WakeEnd={result:'failed'};
    try {
      const credential=this.queue.superagents.credential(name);
      const token=readSuperagentToken(this.queue.state,credential.credential,credential.token_hash,this.env);
      if(this.queue.superagents.wakeCurrent(run)){
        const request:SuperagentHook={method:'superagent',id:run.id,event:run.event,launcher,tool,session};
        end.result=await this.launch(run,request,token,id=>{
          if(!superagentRun.test(id))return;
          end.session={id,at:this.now()};
          try{this.queue.superagents.wakeSession(run,id,end.session.at);}
          catch(error){if(!watchBusy(error))throw error;}
        },reason=>{end.reason=reason;});
      }
    } catch(error) {
      end.reason??='The wake could not start: '+launcherWords((error as Error).message);
      throw error;
    } finally {
      this.ended.set(run,end);
      const deadline=performance.now()+1500;
      for(;;){
        try{if(this.persist(run,end)||performance.now()>=deadline)break;}
        catch(error){if(!watchBusy(error)||performance.now()>=deadline)throw error;}
        await delay(20);
      }
    }
  }

  private persist(run:WakeRun,{result,reason,session}:WakeEnd){
    if(inspectWorkerJob(run.id)>0)return false;
    if(session)this.queue.superagents.wakeSession(run,session.id,session.at);
    this.queue.finishSuperagentWake(run,result,this.now(),reason);
    this.ended.delete(run);
    return true;
  }

  private launch(run:WakeRun,request:SuperagentHook,token:string,onSession:(id:string)=>void,onFailure:(reason:string)=>void){
    const child=spawn(process.execPath,[watchCommandEntry],{env:superagentEnvironment(this.env),
      stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
    let identity:string|undefined,interruption:WakeResult|undefined,admitted=false;
    const completion=Promise.withResolvers<WakeResult>();
    const finish=(result:WakeResult)=>{
      clearTimeout(timer);
      this.stops.delete(run.id);
      completion.resolve(result);
    };
    child.on('error',()=>{});
    const stop:Stop=result=>{
      interruption??=result;
      if(child.connected)child.disconnect();
      if(child.pid&&identity){
        stopOwnedProcess(child.pid,identity);
        finish(interruption);
      }
    };
    const timer=setTimeout(()=>{try{stop('timed-out');}catch{/* The next poll reconciles the exact process. */}},Math.max(1,run.deadline-this.now()));
    this.stops.set(run.id,stop);
    child.on('message',(message:{ready?:string;session?:string;failure?:string})=>{
      try{
        if(interruption)return;
        if(!admitted&&message.ready&&child.pid&&workerJobMembership(run.id,child.pid,message.ready)==='owned'){
          identity=message.ready;
          if(this.now()>=run.deadline){stop('timed-out');return;}
          admitted=this.queue.startSuperagentWake(run,child.pid,identity);
          if(!admitted){stop('stopped');return;}
          bindSuperagentWake(run.id,child.pid,identity);
          child.send({name:run.name,state:this.queue.state,token},error=>{if(error&&child.connected)child.disconnect();});
        }else if(admitted&&message.session)onSession(message.session);
        else if(admitted&&typeof message.failure==='string')onFailure(message.failure.slice(0,500));
      }catch{
        interruption??='failed';
        if(child.connected)child.disconnect();
      }
    });
    child.send(request,error=>{if(error&&child.connected)child.disconnect();});
    child.once('exit',code=>{if(interruption||!child.connected)finish(interruption??(admitted&&code===0?'finished':'failed'));});
    child.once('close',code=>finish(interruption??(admitted&&code===0?'finished':'failed')));
    return completion.promise;
  }

  stop(){
    for(const stop of this.stops.values())try{stop('stopped');}catch{/* The disconnected hook still needs exit confirmation. */}
  }
}
