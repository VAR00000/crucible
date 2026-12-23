import {spawn} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {chatSendBudgetMs,claudeSessionLookup,resolveClaudeSession,retryClaudeSession,type ClaudeSessionLookup} from '../agents/claude-sessions.ts';
import {chatMessage,claudeChatSender,type ChatSender} from './superagent-chat.ts';
import {codexChatSender,codexChatSessions} from './codex-chat.ts';
import {copilotChatSender,copilotChatSessions} from './copilot-chat.ts';
import {chatToolName} from '../contracts/chat-cli.ts';
import type {SuperagentTool} from './superagent-queue.ts';
import {completeResumeDigest} from './superagent-resume-sources.ts';
import {SuperagentWaking} from './superagent-waking.ts';
import {chatSessionLost} from './watch-events.ts';
import {watchBusy,type WatchQueue,type WatchResult,type WatchWake} from './watch-queue.ts';
import {watchCommandEntry} from './watch-security.ts';

type CommandHook=Extract<WatchWake,{method:'command'}>;
type Webhook=Extract<WatchWake,{method:'webhook'}>;

function outputSample(line:string) {
  const text=line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x1f\x7f]/g,'').trim();
  if (/(?:^|[^a-z0-9])(?:authorization|bearer|basic|tokens?|keys?|pass(?:word|wd)?|secrets?|credentials?|cookies?|signatures?)(?=$|[^a-z0-9])/i.test(text) ||
      /(?:token|key|password|secret|credential|cookie|signature)['"]?\s*[:=]/i.test(text)) return '[redacted]';
  return text.replace(/\b(?:gh[pousr]_|github_pat_|sk[-_]|xox[baprs]-|AKIA)[\w-]+|\beyJ[\w-]+(?:\.[\w-]+){1,2}|\b[\da-f]{16,}\b|[\w+\/=-]{20,}/gi,'[redacted]').slice(0,160);
}

function captureOutput(logOutput:boolean) {
  let bytes=0,line=Buffer.alloc(0),done=false;
  return {
    read(data:Buffer) {
      bytes+=data.length;
      if(!logOutput||done)return;
      const end=data.findIndex(byte=>byte===10||byte===13);
      const fragment=data.subarray(0,end<0?data.length:end);
      if(line.length+fragment.length>2048){line=Buffer.alloc(0);done=true;return;}
      line=Buffer.concat([line,fragment]);
      done=end>=0;
    },
    get bytes() {return bytes;},
    sample:()=>outputSample(line.toString('utf8'))
  };
}

async function post(wake:Webhook,json:string,signal:AbortSignal):Promise<WatchResult> {
  let secret:Buffer;
  try {secret=await readFile(wake.secretFile,{signal});}
  catch {return {failure:signal.aborted?'Webhook timed out or stopped.':'Webhook secret file could not be read.'};}
  if(!secret.length)return {failure:'Webhook secret file is empty.'};
  const signature='sha256='+createHmac('sha256',secret).update(json).digest('hex');
  try {
    const response=await fetch(wake.url,{method:'POST',body:json,redirect:'error',signal,
      headers:{'content-type':'application/json','x-crucible-signature':signature}});
    void response.body?.cancel().catch(()=>{});
    return response.ok?{}:{failure:`Webhook returned HTTP ${response.status}.`};
  } catch {return {failure:signal.aborted?'Webhook timed out or stopped.':'Webhook request failed.'};}
}

function runCommand(wake:CommandHook,json:string,signal:AbortSignal):Promise<WatchResult> {
  return new Promise(resolve=>{
    if(signal.aborted){resolve({failure:'Watcher command timed out or stopped.'});return;}
    const group=process.platform!=='win32';
    const child=spawn(process.execPath,[watchCommandEntry],{stdio:['pipe','pipe','pipe','ipc'],windowsHide:true,detached:group});
    const kill=()=>{
      if(group&&child.pid) {try {process.kill(-child.pid,'SIGKILL');}catch {/* Already exited. */}}
      else child.kill();
    };
    const stdout=captureOutput(wake.logOutput===true),stderr=captureOutput(wake.logOutput===true);
    let launchFailed=false;
    child.stdout?.on('data',stdout.read);
    child.stderr?.on('data',stderr.read);
    child.on('error',()=>{launchFailed=true;});
    child.stdin?.on('error',()=>{});
    signal.addEventListener('abort',kill,{once:true});
    child.once('exit',()=>{if(group)kill();});
    child.once('close',code=>{
      signal.removeEventListener('abort',kill);
      const failure=signal.aborted?'Watcher command timed out or stopped.':launchFailed?'Watcher command could not start.':
        code===0?undefined:`Watcher command exited with ${code??'a signal'}.`;
      const out=stdout.sample(),err=stderr.sample();
      resolve({failure,exitCode:code,stdoutBytes:stdout.bytes,stderrBytes:stderr.bytes,
        ...(out?{stdout:out}:{}),...(err?{stderr:err}:{})});
    });
    child.send(wake,error=>{if(error){launchFailed=true;kill();}});
    child.stdin?.end(json+'\n');
  });
}

/** Slow and failing hooks each hold only their own registration's fenced delivery lease. */
export class WatchDelivery {
  private readonly queue:WatchQueue;
  private readonly budgetMs:number;
  private readonly chatBudgetMs:number;
  private readonly retryMs:number;
  private readonly now:()=>number;
  private readonly waking:SuperagentWaking;
  private readonly transports:Record<SuperagentTool,{send:ChatSender;lookup:ClaudeSessionLookup}>;
  private readonly shutdown=new AbortController();
  private readonly running=new Map<string,Promise<void>>();

  /**
   * budgetMs bounds hooks; chat sends can run a model turn, so they have their own, longer chatBudgetMs. Each chat goes
   * through its identity's CLI (#779); `sendChat` and `lookupSessions` replace the transport for every CLI.
   */
  constructor(queue:WatchQueue,{budgetMs=15_000,chatBudgetMs=chatSendBudgetMs,retryMs=60_000,now=Date.now,env=process.env,
    sendChat,lookupSessions}:
    {budgetMs?:number;chatBudgetMs?:number;retryMs?:number;now?:()=>number;env?:NodeJS.ProcessEnv;sendChat?:ChatSender;
      lookupSessions?:ClaudeSessionLookup}={}) {
    this.queue=queue;
    this.budgetMs=budgetMs;
    this.chatBudgetMs=chatBudgetMs;
    this.transports={
      claude:{send:sendChat??claudeChatSender(env),lookup:lookupSessions??claudeSessionLookup(env)},
      codex:{send:sendChat??codexChatSender(env),lookup:lookupSessions??codexChatSessions(env)},
      copilot:{send:sendChat??copilotChatSender(env),lookup:lookupSessions??copilotChatSessions(env)},
    };
    this.retryMs=retryMs;
    this.now=now;
    this.waking=new SuperagentWaking(queue,now,env);
  }

  async pump() {
    if(this.shutdown.signal.aborted)return;
    const started:Promise<void>[]=[];
    try {
      this.waking.reconcile();
      for(const {name,method} of this.queue.list()) {
        if(this.running.has(name))continue;
        const route=this.queue.chatRoute(name,this.now());
        if(route==='connected')continue;
        const auto=method==='superagent';
        if(route==='fallback'&&(method==='wait'||(auto?!this.queue.superagentWakeDue(name,this.now()):!this.queue.hookDue(name,Date.now()))))continue;
        const operation=(route==='send'?this.deliverChat(name):this.deliver(name,auto)).finally(()=>this.running.delete(name));
        this.running.set(name,operation);
        started.push(operation);
      }
    } finally {await Promise.all(started);}
  }

  private async deliverChat(name:string) {
    if(!await this.queue.verifyHooks()||this.shutdown.signal.aborted)return;
    const claim=this.queue.reserveChatSend(name,this.now(),this.chatBudgetMs+30_000);
    if(!claim)return;
    const signal=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(this.chatBudgetMs)]);
    let failure:string|undefined,reached=claim.session;
    try {
      const transport=this.transports[claim.tool]??this.transports.claude;
      const target=await resolveClaudeSession(transport.lookup,claim,signal,chatToolName[claim.tool]);
      if('failure' in target)failure=target.failure;
      else if(signal.aborted)failure='Chat send timed out or stopped.';
      else {
        reached=target.name;
        if('summary' in claim)claim.summary.digest=await completeResumeDigest(this.queue.state,claim.summary.digest,this.queue.superagents.get(claim.name).startGrants);
        const text=chatMessage(claim),tried=[reached];
        failure=await transport.send(reached,text,signal,claim.sessionId??undefined);
        // A renamed session refuses the old name. Read the listing again and retry once under the name it answers to now.
        if(chatSessionLost(failure)&&!signal.aborted){
          const next=await retryClaudeSession(transport.lookup,claim,tried,signal,chatToolName[claim.tool]);
          if(next&&'failure' in next)failure=next.failure;
          else if(next&&!signal.aborted){reached=next.name;failure=await transport.send(reached,text,signal,claim.sessionId??undefined);}
        }
      }
    }
    catch {failure='Chat send command could not start.';}
    const retryAt=this.now()+this.retryMs*2**Math.min(claim.attempt-1,4);
    await this.settle(()=>this.queue.settleChatSend(claim,failure,retryAt,this.now(),reached));
  }

  private async deliver(name:string,auto:boolean) {
    if(!await this.queue.verifyHooks()||this.shutdown.signal.aborted)return;
    if(auto){await this.waking.deliver(name);return;}
    const claim=this.queue.claim(name,Date.now(),this.budgetMs+30_000);
    if(!claim)return;
    const signal=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(this.budgetMs)]);
    const json=JSON.stringify(claim.event);
    const started=performance.now();
    let result:WatchResult;
    try {result=await (claim.wake.method==='command'?runCommand(claim.wake,json,signal):post(claim.wake,json,signal));}
    catch {result={failure:'Watcher delivery could not start.'};}
    const retryAt=Date.now()+this.retryMs;
    result={...(claim.wake.method==='command'?{exitCode:null,stdoutBytes:0,stderrBytes:0}:{}),
      ...result,durationMs:Math.round(performance.now()-started)};
    await this.settle(()=>this.queue.settle(claim,result,retryAt));
  }

  private async settle(write:()=>void) {
    const deadline=performance.now()+500;
    for(;;) {
      try {write();return;}
      catch(error) {if(!watchBusy(error)||performance.now()>=deadline)throw error;}
      await delay(20);
    }
  }

  async stop() {this.shutdown.abort();this.waking.stop();await Promise.allSettled(this.running.values());}
}
