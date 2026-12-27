import type {ProviderUsage} from './provider-usage.ts';
import {copilotHold,type CopilotFailure,type ProviderHold} from './claude-worker.ts';
import {existsSync,openSync,closeSync,fstatSync,readSync,writeSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {probeTokens,type TicketCheckTokenBudget} from '../contracts/ticket-need-budget.ts';

export const nativeWorkerJournalPath=(session:string)=>join(process.env.COPILOT_HOME??join(homedir(),'.copilot'),'session-state',session,'events.jsonl');
export type ObservedNativeJournal={path:string;bytes:number;sha256:string};

export function nativeWorkerPrompt(directory:string):string{
 return `Read ${JSON.stringify(join(directory,'stdin.txt'))} and execute that complete assignment. Return its required structured result. Send any need for clarification through that result to the Orchestrator. This is an owned worker session; the runner closes it after the final answer.`;
}

// The native UI owns the PTY. Its session journal supplies the same structured
// evidence that prompt-mode workers wrote to stdout, without a second agent.
export class NativeWorkerJournal {
  private offset=0;
  private observed=createHash('sha256');
  private partial='';
  private identified=false;
  private requested=false;
  private finalAnswer=false;
  private children=new Map<string,boolean>();
  private initialChildTurns=new Set<string>();
  private childParents=new Map<string,string|undefined>();
  private taskParents=new Map<string,string|undefined>();
  private decoder=new StringDecoder('utf8');
  private session:string;
  private output:number;
  private expectedPrompt?:string;
  private replaying=false;
  private identity:string|undefined;
  private budget?:TicketCheckTokenBudget;
  private usage?:ProviderUsage;
  sessionInfo:{session:string;path:string;version?:string;cwd?:string}|undefined;
  complete=false;
  error:string|undefined;
  /** The wait that the session's error asks for, when it is a limit, a missing sign-in or a lost connection. */
  hold:ProviderHold|undefined;
  /** The model has answered since this launch. */
  answered=false;
  get assignmentStarted():boolean{return this.requested;}
  get completionSource():ObservedNativeJournal|undefined{
    const path=nativeWorkerJournalPath(this.session);
    if(this.complete&&!this.error&&!this.partial&&statSync(path).size===this.offset)
      return {path,bytes:this.offset,sha256:this.observed.copy().digest('hex')};
    return;
  }
  constructor(session:string,output:number,options:{resume?:boolean;expectedPrompt?:string;budget?:TicketCheckTokenBudget;usage?:ProviderUsage}={}){
    this.session=session;this.output=output;this.expectedPrompt=options.expectedPrompt;
    this.budget=options.budget;this.usage=options.usage;
    if(options.resume){
      const file=nativeWorkerJournalPath(session),length=statSync(file).size;this.replaying=true;
      while(this.offset<length){const before=this.offset;this.capture();if(this.offset<=before)throw Error('Retained native worker journal is unavailable; attachment made no progress');}
      if(!this.identified||this.partial||this.decoder.end()||statSync(file).size!==length)throw Error('Retained native worker journal is incomplete or changed during attachment');
      this.replaying=false;this.requested=false;this.finalAnswer=false;this.complete=false;this.error=undefined;this.hold=undefined;this.answered=false;
      // The agents of the process that ended run no more. One that gets a new message counts again.
      this.children.clear();this.initialChildTurns.clear();
    }
  }

  capture(mode?:'settled'):void{
    const file=nativeWorkerJournalPath(this.session);
    if(!existsSync(file))return;
    if(mode==='settled'){
      const end=statSync(file).size;
      do{
        const previous=this.offset;
        this.capture();
        if(this.offset===previous&&this.offset<end)throw Error('Settled native worker journal made no read progress');
      }while(this.offset<end);
      if(this.offset!==end||statSync(file).size!==end)throw Error('Native worker journal changed during final capture');
      return;
    }
    const fd=openSync(file,'r');
    try{
      const stat=fstatSync(fd),identity=`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      if(this.identity&&identity!==this.identity||stat.size<this.offset)throw Error('Native worker journal was replaced or truncated');
      this.identity=identity;const length=stat.size-this.offset;if(length<=0)return;
      const buffer=Buffer.alloc(Math.min(length,1024*1024));
      const count=readSync(fd,buffer,0,buffer.length,this.offset);this.offset+=count;
      const observed=buffer.subarray(0,count);
      this.observed.update(observed);
      this.partial+=this.decoder.write(observed);
      const end=this.partial.lastIndexOf('\n');if(end<0)return;
      const lines=this.partial.slice(0,end+1);this.partial=this.partial.slice(end+1);
      for(const line of lines.split('\n').filter(Boolean)){
        const event=JSON.parse(line);
        if(this.usage&&!this.replaying&&this.identified&&(!this.expectedPrompt||this.requested)){
          if(event.type==='session.usage_record')this.usage.copilot(event.data?.usage);
          else this.usage.copilotTool(event);
        }
        if(this.budget&&this.identified&&this.requested){
          if(event.agentId)throw Error('A ticket check delegated to another agent');
          if(event.type==='session.usage_record'){
            const usage=event.data?.usage;
            // Copilot counts its cache reads and writes inside the input.
            this.budget.observe(usage?.apiCallId,probeTokens(usage?.inputTokens,probeTokens(usage?.outputTokens)));
          }
        }
        const matches=event.type==='user.message'&&!event.agentId&&(!this.expectedPrompt||event.data?.content===this.expectedPrompt);
        if(!this.replaying&&(!this.expectedPrompt||this.requested||matches))writeSync(this.output,line+'\n');
        if(event.type==='tool.execution_start'&&event.data?.toolName==='task'&&event.data.toolCallId)
          this.taskParents.set(event.data.toolCallId,event.agentId);
        if(event.agentId){
          const agent=event.agentId;
          if(event.type==='subagent.started'){
            this.initialChildTurns.add(agent);
            this.childParents.set(agent,typeof event.data?.parentId==='string'?event.data.parentId:this.taskParents.get(event.data?.toolCallId));
          }
          if(['subagent.started','user.message','assistant.turn_start','tool.execution_start'].includes(event.type)){
            this.children.set(agent,false);this.complete=false;this.finalAnswer=false;
          }else if(event.type==='assistant.message'){
            this.children.set(agent,!event.data?.toolRequests?.length&&typeof event.data?.content==='string'&&!!event.data.content.trim());
          }else if(['subagent.completed','subagent.failed'].includes(event.type)){
            this.initialChildTurns.delete(agent);
            if(this.children.delete(agent)){this.complete=false;this.finalAnswer=false;}
          }else if(event.type==='assistant.turn_end'&&this.children.get(agent)&&!this.initialChildTurns.has(agent)
            &&![...this.children.keys()].some(child=>this.childParents.get(child)===agent)){
            // Finishing a child does not finish its parent. Wait for the owner
            // to collect the result and produce another final answer. Initial
            // calls retain lifecycle ownership even when they yield to a
            // descendant. Resumed calls have no new lifecycle-start event.
            if(this.children.delete(agent)){this.complete=false;this.finalAnswer=false;}
          }
          continue;
        }
        if(event.type==='session.start'){
          this.identified=event.data?.sessionId===this.session;
          if(this.identified)this.sessionInfo={session:this.session,path:file,version:event.data.copilotVersion,cwd:event.data.context?.cwd};
        }
        if(!this.identified)throw Error('Native worker journal has the wrong session identity');
        if(event.type==='user.message'||event.type==='assistant.turn_start'){
          if(matches)this.requested=true;
          this.complete=false;this.finalAnswer=false;
        }
        if(event.type==='assistant.message'){
          this.answered=true;
          // A message that requests tools is intermediate even when it contains
          // prose. The runner validates the final answer's structured contract.
          this.finalAnswer=!event.data?.toolRequests?.length&&typeof event.data?.content==='string'&&!!event.data.content.trim();
        }
        if(event.type==='assistant.turn_end'&&this.requested&&this.finalAnswer&&!this.children.size)this.complete=true;
        if(event.type==='session.error'){this.error=String(event.data?.message??'Native session error');this.hold=copilotHold((event.data??{}) as CopilotFailure);}
      }
    }finally{closeSync(fd);}
  }
}
