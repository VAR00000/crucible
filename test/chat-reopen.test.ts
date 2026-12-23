import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';
import type {Project} from '../src/contracts/project-types.ts';
import type {SuperagentTool} from '../src/contracts/record-types.ts';
import {readSetupStatus} from '../src/install/setup-status.ts';
import {readLiveProcessIdentity} from '../src/platform/windows-job.ts';
import {FactoryStore} from '../src/store.ts';
import {ChatReopener,type ReopenParts} from '../src/superagent/chat-reopen.ts';
import {chatTabName,markChatTab,releaseChatTab} from '../src/superagent/chat-tab.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import {cliDouble,fixture,insideClaudeCode,limits,type FixtureCommand} from './superagent-fixture.ts';

// Crucible opens superagent chats again that were lost with their Herdr terminals (#1063).

/** An identity, and commands of its connected chat, whose shell sees `terminal` as Herdr set it. */
function superagent(t:TestContext,name='factory',tool:SuperagentTool='claude'){
  const f=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),session=randomUUID();
  f.queue.installSuperagent({name,tool,credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const modules:Record<string,string>={'./superagent-chat.ts':`export const claudeChatSessions=()=>async()=>[{id:${JSON.stringify(session)},name:'Nightwatch'}];
    export const claudeChatSender=()=>async()=>undefined;`};
  const command=(terminal:NodeJS.ProcessEnv,...args:string[])=>cliDouble(f.state,modules,token,f.state,
    {CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:session,CRUCIBLE_SUPERAGENT_RUN:undefined,HC_TERMINAL_ID:undefined,...terminal}).command(args,name);
  return {...f,token,session,command,modules};
}

/**
 * Herdr as the dashboard sees it, with one chat in terminal t1. A process here is "<pid> <identity>": the chat's shell is 100, its CLI is 200.
 */
function herdr(t:TestContext){
  const f=superagent(t),{queue,state}=f,chat='200 1';
  const now={at:0,windowOpen:true,running:new Map([[100,'1'],[200,'1']]),shell:100,front:200,tab:'1',terminal:'t1',calls:[] as string[],taken:true};
  const parts:Partial<ReopenParts>={
    app:async(command,args)=>{
      now.calls.push(command);
      if(!now.windowOpen)throw Error('no Herdr window');
      return command==='ls'?{spaces:[{tabs:[{id:'a',name:now.tab,terminals:[{terminal:now.terminal}]}]}]}:void(now.tab=String(args!.name));
    },
    core:async args=>{
      now.calls.push(args.join(' '));
      if(args[0]==='send'&&!now.taken)throw Error('the owner is typing');
      return JSON.stringify({pid:now.shell,foreground:{pid:now.front}});
    },
    runs:process=>now.running.has(Number(process.split(' ')[0])),identity:pid=>now.running.get(pid),startedWith:()=>({options:['--model','opus']}),now:()=>now.at,
  };
  const start=()=>new ChatReopener(queue,state,parts);
  let dashboard=start();
  /** What the looks of so many seconds, 5 apart, asked of Herdr. */
  const look=async(seconds=5)=>{for(let left=seconds;left>0;left-=5){now.at+=5000;await dashboard.look();}return now.calls.splice(0);};
  /** The terminal is lost with everything in it, and Herdr puts another shell there. */
  const lose=(shell:number)=>{now.running=new Map([[shell,'2']]);now.shell=now.front=shell;};
  queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),f.session,{ancestors:[],own:chat,terminal:'t1'});
  queue.setReopensChats('on');
  const typed=`send t1 crucible superagent open factory --state "${state}"`;
  return {...f,chat,now,look,lose,typed,restart:()=>{dashboard=start();}};
}
const asked=['ls','get --json t1'];

test('a chat that was lost with its terminal opens again once Herdr is open, one time (#1063)',async t=>{
  const {queue,chat,now,look,lose,typed,restart}=herdr(t);
  assert.deepEqual(await look(),[...asked,'ls','tab.rename']);
  assert.equal(now.tab,'🔥 Global superagent');
  assert.deepEqual(queue.connectedChats()[0]!.reopen,{process:chat,shell:'100 1',options:['--model','opus']});
  assert.deepEqual(await look(60),[],'a chat that is known and runs costs nothing');
  // The computer restarts. Nothing is asked of Herdr Core while the window is closed, because that would start it.
  lose(101);now.windowOpen=false;restart();
  assert.deepEqual(await look(120),Array(24).fill('ls'));
  now.windowOpen=true;
  // The same free prompt at two looks.
  assert.deepEqual(await look(10),[...asked,...asked,typed]);
  // The chat runs again, in a new process, and is lost again later.
  queue.noteChatProcess('factory',queue.connectedChats()[0]!.session,'300 2');
  now.running.set(300,'2');now.front=300;
  assert.deepEqual(await look(),[...asked,'ls']);
  lose(102);
  assert.deepEqual(await look(10),[...asked,...asked,typed]);
  assert.deepEqual(await look(120),[],'a chat that did not start is not typed again');
});

test('a chat that the owner closed stays closed, also after a restart (#1063)',async t=>{
  for(const windowOpen of [true,false]){
    const {queue,chat,now,look,lose,restart}=herdr(t);
    await look();
    now.running.delete(200);now.front=100;now.windowOpen=windowOpen;
    assert.deepEqual(await look(20),[],'Herdr is not needed to see it');
    assert.equal(queue.connectedChats()[0]!.reopen!.closed,chat);
    lose(101);now.windowOpen=true;restart();
    assert.deepEqual(await look(60),[]);
  }
  // The owner closed the tab, so its shell is gone too, and the window shows no such terminal.
  const {queue,chat,now,look}=herdr(t);
  await look();
  now.running.clear();now.terminal='t9';
  assert.deepEqual(new Set(await look(60)),new Set(['ls']));
  assert.equal(queue.connectedChats()[0]!.reopen!.closed,chat);
});

test('a chat that the owner moved or started differently is known by its new process (#1063)',async t=>{
  const {queue,session,now,look}=herdr(t);
  await look();
  now.running.delete(200);now.front=100;
  await look(20);
  // The owner opens the closed chat in another tab, where its first command says so.
  now.running.set(300,'1');
  queue.noteChatProcess('factory',session,'300 1');
  await look();
  now.running.set(110,'1');Object.assign(now,{terminal:'t2',shell:110,front:300});
  queue.noteChatTerminal('factory',session,'t2');
  await look();
  assert.deepEqual(queue.connectedChats()[0]!.reopen,{process:'300 1',shell:'110 1',options:['--model','opus']});
  // They close the first tab, and later the chat.
  now.running.delete(100);now.running.delete(300);now.front=110;
  assert.deepEqual(await look(60),[]);
  // A resumed chat that the dashboard did not see running: its earlier options could give it more rights.
  now.running.set(400,'1');now.windowOpen=false;
  queue.noteChatProcess('factory',session,'400 1');
  await look();
  now.running=new Map([[120,'2']]);Object.assign(now,{windowOpen:true,shell:120,front:120});
  assert.deepEqual((await look(60)).filter(call=>call.startsWith('send')),[]);
});

test('process IDs that other programs got meanwhile count as gone (#1063)',async t=>{
  const {now,look,lose,typed,restart}=herdr(t);
  await look();
  // After a restart of the computer, another program has the chat's ID, and the new shell the old shell's.
  lose(100);now.running.set(200,'2');restart();
  assert.equal((await look(10)).at(-1),typed);
  // Only Herdr Core stopped, and the dashboard still ran when the ID was free.
  const later=herdr(t);
  await later.look();
  later.lose(101);later.now.windowOpen=false;
  await later.look();
  later.now.running.set(200,'2');later.now.windowOpen=true;
  assert.equal((await later.look(10)).at(-1),later.typed);
});

test('a chat that is connected as two superagents opens once (#1063)',async t=>{
  const {queue,session,chat,look,lose,typed}=herdr(t);
  queue.installSuperagent({name:'night',tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  queue.connectSuperagentChat({name:'night'},'Nightwatch',Date.now(),session,{ancestors:[],own:chat,terminal:'t1'});
  assert.equal(queue.connectedChats().length,2);
  await look();
  lose(101);
  // A slow shell still shows its prompt after Crucible typed the command.
  assert.deepEqual((await look(60)).filter(call=>call.startsWith('send')),[typed]);
});

test('a computer that shuts down ends the chat before its terminal, and the chat still comes back (#1063)',async t=>{
  const {now,look,lose,typed,restart}=herdr(t);
  await look();
  now.running.delete(200);now.front=100;
  assert.deepEqual(await look(10),[]);
  lose(101);restart();
  assert.equal((await look(10)).at(-1),typed);
});

test('Crucible types nothing where another program runs, such as a chat that Herdr itself started again (#1063)',async t=>{
  const {now,look,lose}=herdr(t);
  await look();
  lose(101);
  // A program that starts a moment after the shell.
  assert.deepEqual(await look(),asked);
  now.front=900;
  assert.equal((await look(60)).some(call=>call.startsWith('send')),false);
  now.front=101;
  assert.deepEqual(await look(30),[],'the terminal is the owner\'s');
});

test('a command that Herdr holds back while the owner types is tried again, and given up before Herdr would type it anyway (#1063)',async t=>{
  const {now,look,lose,typed}=herdr(t),sends=async(seconds:number)=>{
    const calls:string[]=[];
    for(let left=seconds;left>0;left-=5)calls.push(...await look().catch(error=>{assert.match(String(error),/typing/);return now.calls.splice(0);}));
    return calls.filter(call=>call.startsWith('send'));
  };
  await look();
  lose(101);now.taken=false;
  assert.deepEqual(await sends(15),[typed,typed]);
  now.taken=true;
  assert.deepEqual(await sends(20),[typed]);
  const later=herdr(t);
  await later.look();
  later.lose(101);later.now.taken=false;
  for(let tries=0;tries<9;tries++)await later.look().catch(()=>{});
  later.now.taken=true;later.now.calls.length=0;
  assert.deepEqual((await later.look(60)).filter(call=>call.startsWith('send')),[]);
});

test('one switch covers every superagent, and Crucible asks nothing of Herdr while it is off (#1063)',async t=>{
  const {state,queue,session,command,look}=herdr(t);
  const chosen=async()=>(await readSetupStatus(state,undefined,{localAppData:state})).superagent.reopen;
  const owner=(...args:string[])=>{const result=cliDouble(state,{},undefined,state,{CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined})(['superagent','reopen',...args]);
    assert.equal(result.status,0,result.stderr);return result.stdout;};
  assert.match(owner('off'),/does not open superagent chats again/);
  assert.deepEqual([await chosen(),await look()],['off',[]]);
  const own=`${process.pid} ${readLiveProcessIdentity(process.pid)}`;
  queue.noteChatProcess('factory',session,own);
  queue.noteChatReopen('factory',session,{process:own,shell:'100 1',refused:'The chat was started with --worktree, which Crucible does not carry over.'});
  const [on]=insideClaudeCode(state,[command({},'superagent','reopen','on','--json')]);
  assert.equal(on!.status,0,on!.stderr);
  assert.deepEqual(JSON.parse(on!.stdout),{reopen:'on',refused:[{name:'factory',reason:'The chat was started with --worktree, which Crucible does not carry over.'}]});
  assert.equal(await chosen(),'on');
  assert.match(owner(),/opens every connected superagent chat again[^]*Not factory: The chat was started with --worktree/);
  queue.noteChatReopen('factory',session,{process:own,shell:'100 1',closed:own});
  assert.match(owner(),/factory is closed[^]*run crucible superagent open factory/);
  // The switch is for the whole installation, so a connected chat changes it only as its identity, never as the owner.
  const [asOwner]=insideClaudeCode(state,[cliDouble(state,{},undefined,state,{CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:session}).command(['superagent','reopen','off'])]);
  assert.equal(asOwner!.status,1);
  assert.equal(await chosen(),'on');
});

test('the dashboard reads how a running chat was started, and a chat resumed by hand counts from its next command (#1063)',t=>{
  const {state,queue,session,command}=superagent(t),probe=join(state,'probe.ts'),module=(path:string)=>JSON.stringify(new URL(path,import.meta.url).href);
  queue.setReopensChats('on');
  writeFileSync(probe,`import {ChatReopener} from ${module('../src/superagent/chat-reopen.ts')};import {WatchQueue} from ${module('../src/superagent/watch-queue.ts')};
    const queue=new WatchQueue(${JSON.stringify(state)}),app=async()=>({spaces:[{tabs:[{id:'a',name:'Mine',terminals:[{terminal:'t1'},{terminal:'t2'}]}]}]});
    await new ChatReopener(queue,${JSON.stringify(state)},{app,core:async()=>JSON.stringify({pid:${process.pid}})}).look();
    process.stdout.write(JSON.stringify(queue.connectedChats()[0]));queue.close();`);
  const look:FixtureCommand={args:['--no-warnings',probe],cwd:state,env:process.env};
  const read=(options:string[],terminal:string,...args:string[])=>{
    const [ran,looked]=insideClaudeCode(state,[command({HC_TERMINAL_ID:terminal},...args),look],{options});
    assert.equal(ran!.status,0,ran!.stderr);
    assert.equal(looked!.status,0,looked!.stderr);
    return JSON.parse(looked!.stdout);
  };
  const shell=`${process.pid} ${readLiveProcessIdentity(process.pid)}`,options=['--model','opus','--append-system-prompt','Say "så" & go'],first=read(options,'t1','superagent','connect','--json');
  assert.deepEqual([first.session,first.terminal,first.reopen],[session,'t1',{process:first.process,shell,options}]);
  const second=read(['--resume',session,'--worktree'],'t2','superagent','heartbeat');
  assert.notEqual(second.process,first.process);
  assert.deepEqual([second.terminal,second.reopen],['t2',{process:second.process,shell,refused:'The chat was started with --worktree, which Crucible does not carry over.'}]);
  // An earlier Crucible connected the chat without recording its process. The update keeps that row (#1088).
  const file=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{file.prepare('UPDATE watch_superagent_chats SET own_process=NULL,reopen=NULL').run();}finally{file.close();}
  const updated=read(options,'t2','superagent','heartbeat');
  assert.ok(updated.process);
  assert.deepEqual([updated.terminal,updated.reopen],['t2',{process:updated.process,shell,options}]);
  // A Codex that this chat started runs the first command after the update: the chat that connected is still the one above it.
  const inner=join(state,'inner','node_modules','@openai','codex','bin','codex.cjs');
  mkdirSync(join(inner,'..'),{recursive:true});
  writeFileSync(inner,`const {args,cwd}=JSON.parse(process.argv[2]),ran=require('node:child_process').spawnSync(process.execPath,args,{cwd,encoding:'utf8',windowsHide:true});
    process.stderr.write(ran.stderr);process.exitCode=ran.status;`);
  const forget={args:['--no-warnings','-e',`new (require('node:sqlite').DatabaseSync)(${JSON.stringify(join(state,'watcher','queue.sqlite'))}).exec('UPDATE watch_superagent_chats SET own_process=NULL')`],cwd:state,env:process.env};
  const terminal={HC_TERMINAL_ID:'t2'},beat=command(terminal,'superagent','heartbeat');
  const [connected,before,forgotten,within,after]=insideClaudeCode(state,[command(terminal,'superagent','connect','--json'),look,forget,
    {...beat,args:[inner,JSON.stringify({args:beat.args,cwd:beat.cwd})]},look],{options});
  for(const ran of [connected,before,forgotten,within,after])assert.equal(ran!.status,0,ran!.stderr);
  assert.equal(JSON.parse(after!.stdout).process,JSON.parse(before!.stdout).process);
});

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const hc=(...args:string[])=>execFileSync(process.env.HERDR_CORE_PATH??defaultHerdrCorePath(),args,{encoding:'utf8',windowsHide:true,timeout:120_000});
const wait=(ms:number)=>new Promise(resolve=>{setTimeout(resolve,ms);});

/**
 * Stand-ins for the chat CLIs, and a `crucible` command, in a directory for PATH. A chat writes its process ID, arguments, whether it has a
 * terminal, and its CRUCIBLE_STATE to `started`, and exits with 7 a moment later.
 */
function chatStandIns(state:string){
  const bin=join(state,'bin'),started=join(state,'started.txt');
  mkdirSync(bin,{recursive:true});
  for(const chat of ['claude','codex']){
    if(process.platform==='win32'){
      const source=join(bin,chat+'.cs');
      writeFileSync(source,`using System;using System.Diagnostics;using System.IO;using System.Linq;class Chat{static int Main(string[] words){
        File.WriteAllLines(@"${started}.partial",new[]{Process.GetCurrentProcess().Id.ToString()}.Concat(words)
          .Concat(new[]{(!Console.IsInputRedirected&&!Console.IsOutputRedirected).ToString(),"="+Environment.GetEnvironmentVariable("CRUCIBLE_STATE")}));
        File.Move(@"${started}.partial",@"${started}");System.Threading.Thread.Sleep(3000);return 7;}}`);
      execFileSync(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),['/nologo','/out:'+join(bin,chat+'.exe'),source],{windowsHide:true});
    }else writeFileSync(join(bin,chat),`#!/bin/sh
[ -t 0 ] && [ -t 1 ] && terminal=True || terminal=False
printf '%s\\n' $$ "$@" "$terminal" "=$CRUCIBLE_STATE" > '${started}.partial'
mv '${started}.partial' '${started}'
sleep 3
exit 7
`,{mode:0o755});
  }
  if(process.platform==='win32')writeFileSync(join(bin,'crucible.cmd'),`@set "LOCALAPPDATA=${state}"\r\n@"${process.execPath}" --no-warnings "${cli}" %*\r\n`);
  else writeFileSync(join(bin,'crucible'),`#!/bin/sh\nexport LOCALAPPDATA='${state}'\nexec '${process.execPath}' --no-warnings '${cli}' "$@"\n`,{mode:0o755});
  return {started,path:bin+delimiter+process.env.PATH};
}
const lines=(text:string)=>text.trimEnd().split(/\r?\n/);

/** Runs Crucible commands one after another in one Herdr terminal, and returns what each one and the chat it started did. */
function inTerminal(state:string,commands:{args:string[];piped?:boolean}[]){
  const {started,path}=chatStandIns(state),runs=join(state,'runs.json'),pane=join(state,'pane.cjs');
  writeFileSync(pane,`const {spawnSync}=require('node:child_process'),{existsSync,readFileSync,rmSync,writeFileSync}=require('node:fs'),started=${JSON.stringify(started)};
    writeFileSync(${JSON.stringify(runs)},JSON.stringify(${JSON.stringify(commands)}.map(({args,piped})=>{
      const {status,stderr}=spawnSync(process.execPath,['--no-warnings',${JSON.stringify(cli)},...args],{stdio:piped?'pipe':['inherit','inherit','pipe'],
        encoding:'utf8',env:{...process.env,PATH:${JSON.stringify(path)},LOCALAPPDATA:${JSON.stringify(state)},CRUCIBLE_STATE:''}});
      const chat=existsSync(started)?readFileSync(started,'utf8'):undefined;rmSync(started,{force:true});
      return {status,stderr,chat};})));`);
  const {address}=JSON.parse(hc('run','--json','--bg','--no-parent','--cwd',state,'--',process.execPath,pane));
  hc('wait',address,'--timeout','110');
  const results=JSON.parse(readFileSync(runs,'utf8')) as {status:number;stderr:string;chat?:string}[];
  return {screen:hc('read',address),results:results.map(({chat,...result})=>({...result,...(chat?{chat:lines(chat)}:{})}))};
}

test('a chat comes back in its terminal after a restart of Herdr Core (#1063)',{skip:herdrCoreSkip},async t=>{
  const {state,queue,session}=superagent(t),{started,path}=chatStandIns(state),before={HC_SESSION:process.env.HC_SESSION,PATH:process.env.PATH};
  let address:string|undefined;
  // A Herdr Core of its own, because this test stops it.
  Object.assign(process.env,{HC_SESSION:'factory-reopen-'+randomUUID().slice(0,8),PATH:path});
  try{
    // The owner's shell, as the Herdr window opens one.
    ({address}=JSON.parse(hc('run','--json','--bg','--keep','--no-parent','--cwd',tmpdir())));
    const {pid}=JSON.parse(hc('get',address!,'--json')) as {pid:number},shell=`${pid} ${readLiveProcessIdentity(pid)}`,gone='99999999 1';
    queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),session,{ancestors:[],own:gone,terminal:address!});
    queue.noteChatReopen('factory',session,{process:gone,shell,options:['--model','opus','--append-system-prompt','Say "så" & go']});
    queue.setReopensChats('on');
    let at=0;
    const reopener=new ChatReopener(queue,state,{app:async()=>({spaces:[{tabs:[{id:'a',name:'Mine',terminals:[{terminal:address!}]}]}]}),now:()=>at+=5000});
    await reopener.look();
    assert.equal(existsSync(started),false,'its shell still lives');
    hc('server','stop');
    hc('server','start');
    // Herdr Core answers before the lost terminals have their new shells.
    for(let tries=0;!JSON.parse(hc('get',address!,'--json')).pid&&tries<30;tries++)await wait(500);
    // On Windows, Herdr Core gives a new shell the PATH of the registry, whatever its own is.
    if(process.platform==='win32')hc('send',address!,`$env:PATH='${path}'`);
    for(let tries=0;!existsSync(started)&&tries<30;tries++){await reopener.look();await wait(1000);}
    assert.ok(existsSync(started),hc('read',address!)+hc('get',address!,'--json'));
    assert.deepEqual(lines(readFileSync(started,'utf8')).slice(1),['--resume',session,'--model','opus','--append-system-prompt','Say "så" & go','True','='+(process.env.CRUCIBLE_STATE??'')]);
    assert.notEqual(queue.connectedChats()[0]!.reopen!.shell,shell);
  }finally{
    if(address)hc('kill',address);
    hc('server','stop');
    for(const [name,value] of Object.entries(before))if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
});

test('superagent open starts the connected chat in its terminal, with its options, and passes its exit code on (#1063)',{skip:herdrCoreSkip},t=>{
  const {state,queue,session}=superagent(t),day={name:'day'},thread=randomUUID(),gone='99999999 1',own=(process:string)=>({ancestors:[],own:process,terminal:'t1'});
  for(const name of ['day','night','late','busy'])queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),session,own(gone));
  queue.noteChatReopen('factory',session,{process:gone,shell:gone,options:['--model','opus','--append-system-prompt','Say "så" & go']});
  queue.connectSuperagentChat(day,'Day',Date.now(),thread,own(gone));
  queue.connectSuperagentChat({name:'night'},'Night',Date.now(),randomUUID(),own(gone));
  queue.noteChatReopen('night',queue.connectedChats().find(chat=>chat.name==='night')!.session,{process:gone,shell:gone,refused:'Crucible cannot read how this Codex chat was started.'});
  queue.connectSuperagentChat({name:'busy'},'Busy',Date.now(),randomUUID(),own(`${process.pid} ${readLiveProcessIdentity(process.pid)}`));
  const open=(name:string)=>['superagent','open',name,'--state',state];
  const {screen,results:[claude,codex,refused,late,busy,piped]}=inTerminal(state,[{args:open('factory')},{args:open('day')},{args:open('night')},{args:open('late')},{args:open('busy')},{args:open('day'),piped:true}]);
  assert.equal(claude!.status,7,claude!.stderr);
  assert.deepEqual(claude!.chat!.slice(1),['--resume',session,'--model','opus','--append-system-prompt','Say "så" & go','True','=']);
  assert.equal(codex!.status,7,codex!.stderr);
  assert.deepEqual(codex!.chat!.slice(1),['resume',thread,'--no-daemon','True','=']);
  // The new process is the chat's, so its next loss is noticed too.
  assert.deepEqual(queue.connectedChats().filter(({name})=>name==='day'||name==='factory').map(chat=>chat.process!.split(' ')[0]),[codex!.chat![0],claude!.chat![0]]);
  assert.match(screen,/Opening the Claude Code chat of superagent factory\.\s+Opening the Codex chat of superagent day\./);
  for(const [result,message] of [[refused,/cannot read how this Codex chat was started\. Open it yourself, with the options you want: codex resume \S+ --no-daemon/],
    [late,/late has no connected chat/],[busy,/The Codex chat of busy is already open/],[piped,/in a terminal/]] as const){
    assert.deepEqual([result!.status,result!.chat],[1,undefined]);
    assert.match(result!.stderr,message);
  }
});

test('the tab of a superagent chat is named after what it looks after, unless the owner named it (#1063)',async t=>{
  const {state,queue}=superagent(t),store=new FactoryStore(join(state,'factory.sqlite')),repo=join(state,'webshop');
  mkdirSync(repo);
  store.registerProject({id:'p-1f2e',repo,target:'main',targetSource:'checkout',checks:[]} as unknown as Project);
  store.close();
  for(const [name,project] of [['night','p-1f2e'],['late','p-1f2e'],['api','billing-api'],['spare',undefined]] as const){
    queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits,...(project?{project}:{})});
    await new Promise(resolve=>{setTimeout(resolve,2);});
  }
  assert.deepEqual(['factory','spare','night','late','api'].map(name=>chatTabName(queue,state,name)),
    ['🔥 Global superagent','🔥 Global superagent (spare)','🔥 webshop (p-1f2e) superagent','🔥 webshop (p-1f2e) superagent (late)','🔥 billing-api superagent']);

  const tab=(id:string,name:string,...terminals:string[])=>({id,name,terminals:terminals.map(terminal=>({terminal}))}),renamed:unknown[]=[];
  const spaces=[{tabs:[tab('a','1','t1','t2'),tab('b','🔥 Fix login','t3')]},{tabs:[tab('c','🔥 Global superagent','t4'),tab('d','🔥 webshop superagent','t5')]},{}];
  const app=async(command:string,args?:Record<string,unknown>)=>command==='ls'?{spaces}:void renamed.push([command,args]);
  for(const terminal of ['t2','t3','t4','t5','t9'])await markChatTab(terminal,'🔥 Global superagent',app);
  assert.deepEqual(renamed.splice(0),[['tab.rename',{id:'a',name:'🔥 Global superagent'}],['tab.rename',{id:'d',name:'🔥 Global superagent'}]]);
  // A tab that a chat left: the name goes, or becomes that of another superagent whose chat is there.
  queue.connectSuperagentChat({name:'night'},'Night',Date.now(),randomUUID(),{ancestors:[],terminal:'t4'});
  for(const terminal of ['t1','t3','t4','t5'])await releaseChatTab(queue,state,terminal,app);
  assert.deepEqual(renamed,[['tab.rename',{id:'c',name:'🔥 webshop (p-1f2e) superagent'}],['tab.rename',{id:'d',name:''}]]);
});

test('the tab name follows the superagent to its chat and its scope, and leaves with it (#1063)',t=>{
  const {state,queue,command,modules}=superagent(t),log=join(state,'tabs.txt');
  const tabs=`import {appendFileSync} from 'node:fs';const note=text=>appendFileSync(${JSON.stringify(log)},text+'\\n');
    export const chatTabName=(_queue,_state,name)=>name;export const markChatTab=async(terminal,name)=>note('mark '+terminal+' '+name);
    export const releaseChatTab=async(_queue,_state,terminal)=>note('release '+terminal);export const herdrTabs=async()=>[],tabOf=()=>undefined;`;
  const run=(terminal:string,...args:string[])=>insideClaudeCode(state,[command({HC_TERMINAL_ID:terminal},...args)])[0]!;
  const named=(expected:string[],result:{status:number|null;stderr:string})=>{
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(lines(readFileSync(log,'utf8')),expected);
    writeFileSync(log,'');
  };
  const owner=(...args:string[])=>cliDouble(state,{'./chat-tab.ts':tabs},undefined,state,{HC_TERMINAL_ID:undefined})(args);
  modules['./chat-tab.ts']=tabs;
  named(['mark t1 factory'],run('t1','superagent','connect','--json'));
  named(['release t1','mark t2 factory'],run('t2','superagent','heartbeat'));
  named([''],run('t2','superagent','heartbeat'));
  queue.connectSuperagentChat({name:'factory'},'Day shift',Date.now(),randomUUID(),{ancestors:[],terminal:'t3'});
  named(['release t3','mark t2 factory'],run('t2','superagent','connect','--json'));
  named(['mark t2 factory'],owner('superagent','scope','factory','--events','needs-owner'));
  named(['release t2'],owner('superagent','remove','factory'));
});
