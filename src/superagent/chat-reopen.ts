import {spawn} from 'node:child_process';
import {herdrApp,herdrCore} from '../agents/herdr-view.ts';
import {chatToolName} from '../contracts/chat-cli.ts';
import {carriedOptions,chatWords,resumeArguments} from '../contracts/chat-options.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {chatCommandLine,readLiveProcessIdentity} from '../platform/windows-job.ts';
import {chatTabName,herdrTabs,markChatTab,tabOf,type HerdrTab} from './chat-tab.ts';
import {WatchQueue,type ConnectedChat} from './watch-queue.ts';

/*
 * Opens the superagent chats again that were lost with their Herdr terminals, once the owner opens Herdr (#1063). After a restart of the
 * computer or of Herdr Core, Herdr shows the same tabs with a new shell in each terminal. The dashboard notices that and types
 * `crucible superagent open <name>` there. This works for every chat CLI and needs nothing from the chat.
 */

/** How often the dashboard looks. A chat is closed once its shell outlived it this long, which a shutdown of the computer does not take. */
const lookEveryMs=5000,closedAfterMs=15_000;
/**
 * Herdr holds a command back while the owner has an unfinished line, and types it behind that line 60 seconds after the last key. So
 * Crucible gives up on a call soon, and on the terminal before that.
 */
const typeMs=3000,leaveAfterMs=45_000;

/** Whether the process of a recorded chat may still run. Its ID alone is a cheap check that a reused ID passes. */
export function chatProcessRuns(process_:string):boolean {
  try{process.kill(Number(process_.split(' ')[0]),0);return true;}
  catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}
}

/** The options that a running chat was started with, or why they cannot be carried over. */
function startedWith({tool,process:chat}:ConnectedChat):{options:string[]}|{refused:string} {
  const [pid,identity]=chat!.split(' ');
  let words;
  try{words=chatWords(tool,chatCommandLine(Number(pid),identity!));}catch{/* An elevated chat, for example. */}
  if(!words)return {refused:`Crucible cannot read how this ${chatToolName[tool]} chat was started.`};
  const carried=carriedOptions(tool,words);
  return 'unknown' in carried?{refused:`The chat was started with ${carried.unknown}, which Crucible does not carry over.`}:carried;
}

/** What the dashboard's look at the chats uses, so that tests can stand in for Herdr and processes. */
export interface ReopenParts {app:typeof herdrApp;core:typeof herdrCore;runs:(process:string)=>boolean;identity:(pid:number)=>string|undefined;
  startedWith:typeof startedWith;now:()=>number}
const parts:ReopenParts={app:herdrApp,core:herdrCore,runs:chatProcessRuns,identity:readLiveProcessIdentity,startedWith,now:Date.now};

export class ChatReopener {
  private looking=false;
  private last=-Infinity;
  /** Whether a recorded process still runs, checked against its identity when this dashboard first saw it. */
  private readonly running=new Map<string,boolean>();
  /** Since when a chat's shell has outlived it. */
  private readonly ended=new Map<string,number>();
  /** Since when a lost chat waits for a free prompt in the open window, and the shell that was free at the last look. */
  private readonly waiting=new Map<string,{since:number;free?:string}>();
  private readonly queue:WatchQueue;
  private readonly state:string;
  private readonly parts:ReopenParts;
  constructor(queue:WatchQueue,state:string,replaced:Partial<ReopenParts>={}){this.queue=queue;this.state=state;this.parts={...parts,...replaced};}

  /** The dashboard calls this at every poll. It asks Herdr only about a chat whose process is new or lost, and never starts Herdr. */
  async look():Promise<void> {
    const now=this.parts.now();
    if(this.looking||now-this.last<lookEveryMs||this.queue.reopensChats()!=='on')return;
    this.looking=true;this.last=now;
    let tabs:HerdrTab[]|false|undefined,failure:unknown;
    const sessions=new Set<string>();
    try{
      for(const chat of this.queue.connectedChats()){
        const {name,session,terminal,process:own,reopen}=chat;
        // One chat can be connected as two superagents. It opens once.
        if(!terminal||!own||sessions.has(session))continue;
        sessions.add(session);
        const runs=this.runs(own);
        if(runs?reopen?.process===own:!reopen||reopen.closed===own)continue;
        if(!runs&&this.runs(reopen!.shell)){
          // The owner closed the chat, or the computer is shutting down.
          const since=this.ended.get(name)??now;
          this.ended.set(name,since);
          if(now-since>=closedAfterMs)this.close(chat);
          continue;
        }
        this.ended.delete(name);
        tabs??=await herdrTabs(this.parts.app).catch(()=>false as const);
        // The chat waits until the owner opens the Herdr window.
        if(!tabs){this.waiting.clear();continue;}
        // One chat's failure does not keep the others closed. The next look tries it again.
        try{await (runs?this.note(chat,tabs):this.reopen(chat,tabs,now));}catch(error){failure??=error;}
      }
    }finally{this.looking=false;}
    if(failure)throw failure;
  }

  private runs(process_:string){
    const [pid,identity]=process_.split(' ');
    if(!this.parts.runs(process_))this.running.set(process_,false);
    else if(!this.running.has(process_))this.running.set(process_,this.parts.identity(Number(pid))===identity);
    return this.running.get(process_)!;
  }

  private close({name,session,process:own,reopen}:ConnectedChat){
    this.ended.delete(name);this.waiting.delete(name);
    this.queue.noteChatReopen(name,session,{...reopen!,closed:own!});
  }

  /** The first process of a terminal in the window, and whether its prompt is free. */
  private async shell(terminal:string,tabs:HerdrTab[]):Promise<{process:string;free:boolean}|undefined>{
    if(!tabOf(tabs,terminal))return;
    const {pid,foreground}=JSON.parse(await this.parts.core(['get','--json',terminal])) as {pid?:number|null;foreground?:{pid:number}};
    // Herdr Core has no new shell there yet.
    if(!pid)return;
    const identity=this.parts.identity(pid);
    return identity===undefined?undefined:{process:`${pid} ${identity}`,free:foreground?.pid===pid};
  }

  /** A chat in a new process: keeps how it was started, and names its tab. */
  private async note(chat:ConnectedChat,tabs:HerdrTab[]){
    const {name,session,terminal,process:own}=chat,shell=await this.shell(terminal!,tabs);
    if(!shell)return;
    this.waiting.delete(name);
    this.queue.noteChatReopen(name,session,{process:own!,shell:shell.process,...this.parts.startedWith(chat)});
    await markChatTab(terminal!,chatTabName(this.queue,this.state,name),this.parts.app);
  }

  private async reopen(chat:ConnectedChat,tabs:HerdrTab[],now:number){
    const {name,session,terminal,reopen}=chat,{since,free}=this.waiting.get(name)??{since:now};
    // Its tab is gone, or the owner or another program uses the terminal.
    if(now-since>=leaveAfterMs)return this.close(chat);
    const shell=await this.shell(terminal!,tabs);
    this.waiting.set(name,{since,...(shell?.free?{free:shell.process}:{})});
    // A chat CLI that Herdr starts again itself, or a start-up program of the shell, is in front by the second look.
    if(!shell?.free||shell.process!==free)return;
    await this.parts.core(['send',terminal!,`crucible superagent open ${name} --state "${this.state}"`],typeMs);
    this.waiting.delete(name);
    this.queue.noteChatReopen(name,session,{...reopen!,shell:shell.process});
  }
}

/** Opens a superagent's connected chat in this terminal, as the same conversation with the options it had, and stays until it ends. */
export async function openChat(state:string,name:string):Promise<number> {
  const withQueue=<T>(read:(queue:WatchQueue)=>T)=>{const queue=new WatchQueue(state);try{return read(queue);}finally{queue.close();}};
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Run crucible superagent open in a terminal: the chat opens there.');
  const chat=withQueue(queue=>queue.connectedChats().find(chat=>chat.name===name));
  if(!chat)throw Error(`${name} has no connected chat. Start a chat and run crucible superagent connect --as ${name} in it.`);
  const {tool,session,reopen}=chat,label=chatToolName[tool];
  const [pid,identity]=chat.process?.split(' ')??[];
  if(pid&&readLiveProcessIdentity(Number(pid))===identity)throw Error(`The ${label} chat of ${name} is already open.`);
  if(reopen?.refused)throw Error(`${reopen.refused} Open it yourself, with the options you want: ${tool} ${resumeArguments(tool,session).join(' ')}`);
  console.log(`Opening the ${label} chat of superagent ${name}.`);
  // Ctrl+C belongs to the chat.
  process.on('SIGINT',()=>{});
  const child=spawn(findCliExecutable(tool),resumeArguments(tool,session,reopen?.options),{stdio:'inherit',windowsHide:true});
  const ended=new Promise<number>((resolve,reject)=>child.once('error',reject).once('exit',code=>resolve(code??1)));
  const started=child.pid&&readLiveProcessIdentity(child.pid);
  if(started)withQueue(queue=>{
    queue.noteChatProcess(name,session,`${child.pid} ${started}`);
    // This process was started as the earlier one was.
    if(reopen)queue.noteChatReopen(name,session,reopen);
  });
  return ended;
}
