import {dashboardOptionCount} from '../dashboard/dashboard-runtime.ts';
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {processIdentity} from '../platform/process-identity.ts';
import {inspectWorkerJob,readHarnessProcesses,readWorkerJobProcesses,workerJobMembership,
  type HarnessProcess,type WorkerProcessIdentity} from '../platform/windows-job.ts';

export const testRunId=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
export const testScratchRegistry=(temporary=tmpdir())=>join(temporary,'herdr-factory-tests');
export interface TestRun {version:1;id:string;pid:number;identity:string}
export type TestService={pid:number;identity:string}&(
  {kind:'herdr';session:string}|{kind:'dashboard';port:number}|{kind:'temporal'});
type ReportEvidence=(message:string)=>void;
interface TestJobEvidence {
  id:string;
  owner:WorkerProcessIdentity;
  anchor:WorkerProcessIdentity;
  members:HarnessProcess[];
}

function validProcess(process:{pid?:unknown;identity?:unknown}):process is WorkerProcessIdentity {
  const {pid,identity}=process;
  return typeof pid==='number'&&Number.isInteger(pid)&&pid>0&&pid<=0x7fffffff&&
    typeof identity==='string'&&/^[1-9]\d{0,31}$/.test(identity);
}

// Other harness controllers may have already reclaimed a listed path.
export function ifPresent<T>(operation:()=>T):T|undefined {
  try{return operation();}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

/** Native Windows can place different logon sessions under Temp or Temp\<number>. */
export const worktreeTestScratch=(workspace:string)=>join(workspace,'.factory','test-scratch');

export function testScratchRegistries(temporary=tmpdir(),local=process.env.LOCALAPPDATA,workspace?:string):string[] {
  const selected=testScratchRegistry(temporary);
  const registries=[selected];
  if(local){
    const standard=join(local,'Temp'),part=relative(standard,temporary);
    if(!part||/^\d+$/.test(part)){
      const stat=ifPresent(()=>lstatSync(standard));
      if(stat?.isDirectory()&&!stat.isSymbolicLink()){
        registries.push(testScratchRegistry(standard));
        for(const entry of ifPresent(()=>readdirSync(standard,{withFileTypes:true}))??[]){
          if(entry.isDirectory()&&!entry.isSymbolicLink()&&/^\d+$/.test(entry.name))
            registries.push(testScratchRegistry(join(standard,entry.name)));
        }
      }
    }
  }
  if(workspace)registries.push(worktreeTestScratch(workspace));
  return [...new Map(registries.map(path=>[resolve(path).toLowerCase(),path])).values()];
}

export function checkedTestRunRoot(base:string,id:string):string {
  if(!testRunId.test(id))throw Error('Invalid test scratch identity');
  if(lstatSync(base).isSymbolicLink())throw Error('Test scratch registry changed. Preserve it.');
  const root=join(realpathSync.native(base),id);
  if(!lstatSync(root).isDirectory()||realpathSync.native(root).toLowerCase()!==resolve(root).toLowerCase())
    throw Error('Test scratch root changed. Preserve it.');
  return root;
}

export function* testRunRoots(base:string,report:ReportEvidence):Generator<{id:string;root:string}> {
  if(ifPresent(()=>lstatSync(base))?.isSymbolicLink())throw Error('Test scratch registry changed. Preserve it.');
  for(const entry of ifPresent(()=>readdirSync(base,{withFileTypes:true}))??[]){
    if(!testRunId.test(entry.name))continue;
    try {
      if(!entry.isDirectory())throw Error('Expected a test scratch directory');
      const root=ifPresent(()=>checkedTestRunRoot(base,entry.name));
      if(root!==undefined)yield {id:entry.name,root};
    }catch(error){report(testEvidenceWarning(join(base,entry.name),error));}
  }
}

const evidenceMessage=(error:unknown)=>error instanceof Error?error.message:String(error);
export const testEvidenceWarning=(path:string,error:unknown)=>'Preserving test scratch '+path+'. '+evidenceMessage(error);

export function testRunOwner(root:string,id:string):TestRun|undefined {
  const path=join(root,'owner.json');
  try{
    const stat=ifPresent(()=>lstatSync(path));
    if(!stat)return;
    if(!stat.isFile()||stat.size>4096)throw Error('Expected a regular owner file');
    const contents=ifPresent(()=>readFileSync(path,'utf8'));
    if(contents===undefined)return;
    const run:TestRun=JSON.parse(contents);
    if(!run||run.version!==1||run.id!==id||!validProcess(run))throw Error('Invalid test scratch owner');
    return run;
  }catch(error){throw Error('Could not read owner.json. '+evidenceMessage(error),{cause:error});}
}

function readTestRunGate(root:string,run:TestRun) {
  const path=join(root,'start'),stat=ifPresent(()=>lstatSync(path));
  const gate=stat?.isFile()&&stat.size<=512?ifPresent(()=>readFileSync(path,'utf8')):undefined;
  const [id,pid,identity,...extra]=gate?.split('|')??[],member={pid:Number(pid),identity};
  if(gate===undefined||id!==run.id||!validProcess(member)||String(member.pid)!==pid||
      extra.length||BigInt(member.identity)<BigInt(run.identity))throw Error('Missing or invalid test worker gate (start)');
  return {gate,member};
}

export function* testWrapperReceipts(directory:string):Generator<string>{
  for(const entry of ifPresent(()=>readdirSync(directory,{withFileTypes:true}))??[]){
    const path=join(directory,entry.name);
    if(entry.name==='started.json')yield path;
    else if(entry.isDirectory()&&!entry.isSymbolicLink())yield* testWrapperReceipts(path);
  }
}

function readReceipt(path:string){
  const stat=ifPresent(()=>lstatSync(path));
  if(stat&&!stat.isFile())throw Error('Expected a regular file at '+path);
  const contents=stat&&ifPresent(()=>readFileSync(path,'utf8'));
  if(contents!==undefined)return JSON.parse(contents);
}

function inspectJob(id:string,anchor:WorkerProcessIdentity,owner:WorkerProcessIdentity):TestJobEvidence|undefined {
  const membership=workerJobMembership(id,anchor.pid,anchor.identity);
  if(membership==='owned'){
    const members=readWorkerJobProcesses(id,anchor);
    if(members.length)return {id,owner,anchor,members};
    return;
  }
  if((membership==='exited'||membership==='absent')&&inspectWorkerJob(id)<=0)return;
  throw Error('Test job '+id+' member PID '+anchor.pid+' has '+membership+' membership');
}

function containedPath(root:string,path:string,description:string):string {
  if(process.platform==='win32'?!/^(?:[a-z]:[/\\]|[/\\]{2})/i.test(path):!isAbsolute(path))throw Error(description+' has no verified absolute path');
  let real:string;
  try{real=realpathSync.native(path);}
  catch(error){throw Error(description+' path cannot be resolved',{cause:error});}
  const part=relative(root,real);
  if(part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw Error(description+' resolves outside scratch');
  return real;
}

function containedDatabase(root:string,path:string,description:string){
  if(!lstatSync(containedPath(root,path,description)).isFile())throw Error(description+' is not a regular file');
  for(const suffix of ['-wal','-shm','-journal']){
    const sidecar=path+suffix;
    if(ifPresent(()=>lstatSync(sidecar)))containedPath(root,sidecar,description+' '+suffix);
  }
}

function option(args:string[],name:string,equals=false):string|undefined {
  let value:string|undefined;
  for(const [index,arg] of args.entries()){
    if(arg!==name&&!(equals&&arg.startsWith(name+'=')))continue;
    const selected=arg===name?args[index+1]:arg.slice(name.length+1);
    if(value!==undefined||!selected||selected.startsWith('--'))throw Error('Unverified '+name+' argument');
    value=selected;
  }
  return value;
}

const dashboardEntry=/(^|[/\\])src[/\\]dashboard\.(?:ts|js)$/i;
function dashboardPort(args:string[],root:string):number|undefined {
  if(!args.some(arg=>dashboardEntry.test(arg)))return;
  let entry=dashboardOptionCount(args);
  while(args[entry]?.startsWith('-')){
    const flag=args[entry++];
    if(flag==='--no-warnings')continue;
    if(flag!=='--import')throw Error('Unverified dashboard command line');
    entry++;
  }
  if(!dashboardEntry.test(args[entry]??''))return;
  const options=args.slice(entry+1);
  const fixture=option(options,'--fixture'),state=option(options,'--state');
  if(!fixture&&!state)throw Error('Dashboard has no recorded state or fixture path');
  if(fixture)containedPath(root,fixture,'Dashboard fixture');
  if(state){
    const directory=containedPath(root,state,'Dashboard state');
    if(!lstatSync(directory).isDirectory())throw Error('Dashboard state is not a directory');
    const database=join(directory,'factory.sqlite');
    if(!fixture||ifPresent(()=>lstatSync(database)))containedDatabase(root,database,'Dashboard database');
  }
  const value=option(options,'--port');
  if(!value||!/^\d+$/.test(value)||Number(value)>65535)throw Error('Dashboard port is unverified');
  return Number(value);
}

function temporalPorts(args:string[],root:string):number[] {
  const options=args.slice(2);
  for(let index=0;index<options.length;index++){
    const arg=options[index]!;
    if(arg==='--headless')continue;
    const [name]=arg.split('=',1);
    if(!['--ip','--port','--ui-port','--db-filename'].includes(name!))throw Error('Unverified Temporal server argument');
    if(!arg.includes('=')){
      const value=options[++index];
      if(!value||value.startsWith('--'))throw Error('Incomplete Temporal server arguments');
    }
  }
  const data=option(options,'--db-filename',true);
  if(data)containedDatabase(root,data,'Temporal data');
  return [option(options,'--port',true),option(options,'--ui-port',true)].map(Number);
}

/** The harness and doctor use the same evidence. */
export async function inspectTestRun(root:string,run:TestRun){
  const issues:string[]=[],jobs:TestJobEvidence[]=[],services:TestService[]=[];
  const {gate,member}=readTestRunGate(root,run);
  const inspect=(operation:()=>void)=>{
    try{operation();}
    catch(error){issues.push(evidenceMessage(error));}
  };
  inspect(()=>{
    const job=inspectJob(run.id,member,run);
    if(job)jobs.push(job);
  });
  for(const path of testWrapperReceipts(root))inspect(()=>{
    const started=readReceipt(path);
    if(!started||!('wrapperPid' in started||'wrapperIdentity' in started))return;
    const wrapper={pid:started.wrapperPid,identity:started.wrapperIdentity};
    if(typeof started.id!=='string'||!testRunId.test(started.id)||!validProcess(wrapper))
      throw Error('Incomplete test wrapper receipt '+path);
    const binding=readReceipt(join(dirname(path),'check-owner.json'));
    const job=inspectJob(started.id,wrapper,member);
    if(!job)return;
    if(binding?.owner!==gate)throw Error('Missing or mismatched check-owner.json for test wrapper PID '+wrapper.pid);
    jobs.push(job);
  });
  const temporary=containedPath(root,join(root,'tmp'),'Test temporary directory');
  if(relative(join(root,'tmp'),temporary)||!lstatSync(temporary).isDirectory())throw Error('Test temporary directory changed');
  const marked=readHarnessProcesses(temporary,gate,member.identity);
  const key=(process:WorkerProcessIdentity)=>process.pid+'|'+process.identity;
  const members=new Map(jobs.flatMap(job=>job.members.map(process=>[key(process),process] as const)));
  if(!marked.length&&!members.size)return {issues,jobs,services};
  const candidates=new Map(members);
  for(const observed of marked){
    const identity=key(observed),member=candidates.get(identity);
    if(member&&(member.name!==observed.name||JSON.stringify(member.args)!==JSON.stringify(observed.args)))
      issues.push('Test process '+observed.pid+' changed during service inspection');
    candidates.set(identity,observed);
  }
  const {dashboardListeners,DEFAULT_PORT}=await import('../dashboard-launch.ts');
  const listeners=dashboardListeners();
  for(const [identity,process] of candidates){
    inspect(()=>{
      if(!validProcess(process))throw Error('Incomplete test service process identity');
      const {pid,identity:created,session,args}=process;
      // Windows reports image names (node.exe); Linux reports the command name (node).
      const name=globalThis.process.platform==='win32'?process.name:process.name+'.exe';
      const ports=listeners.filter(item=>item.pid===pid).map(item=>item.port);
      if(ports.includes(DEFAULT_PORT))issues.push('PID '+pid+' is listening on protected port '+DEFAULT_PORT);
      if((name==='node.exe'||name==='temporal.exe')&&!args)throw Error('Test process '+pid+' command line is unreadable');
      let service:TestService|undefined;
      if(name==='hc.exe'&&session&&session.startsWith('factory-test-')&&testRunId.test(session.slice(13))){
        service={kind:'herdr',pid,identity:created,session};
      }else if(name==='node.exe'){
        const port=dashboardPort(args!,root);
        if(port!==undefined){
          if(port===DEFAULT_PORT)issues.push('Dashboard PID '+pid+' is configured for protected port '+DEFAULT_PORT);
          service={kind:'dashboard',pid,identity:created,port:ports.find(value=>value===port)??ports[0]??port};
        }
      }else if(name==='temporal.exe'&&args?.[0]==='server'&&args[1]==='start-dev'){
        if(temporalPorts(args,root).includes(DEFAULT_PORT))
          issues.push('Temporal PID '+pid+' is configured for protected port '+DEFAULT_PORT);
        service={kind:'temporal',pid,identity:created};
      }
      if(!service&&members.has(identity))return;
      if(service){
        services.push(service);
        if(!members.has(identity))issues.push(describeTestServices([service])[0]+' is outside verified test jobs');
      }else if(name==='hc.exe'){
        issues.push('Herdr PID '+pid+' has no verified test session');
      }
    });
  }
  return {issues,jobs,services};
}

/** Doctor can inspect the same ownership evidence without changing the registry. */
export async function inspectTestLeftovers(registries=testScratchRegistries(),report:ReportEvidence=()=>{}):Promise<TestService[]> {
  const leftovers:TestService[]=[];
  if(process.platform!=='win32'&&process.platform!=='linux')return leftovers;
  for(const base of registries){
    try{
      for(const {id,root} of testRunRoots(base,report)){
        try{
          const run=testRunOwner(root,id);
          if(!run)throw Error('Missing test scratch owner (owner.json)');
          if(processIdentity(run.pid)===run.identity)continue;
          const {jobs,issues,services}=await inspectTestRun(root,run);
          leftovers.push(...services);
          for(const issue of issues)report(testEvidenceWarning(root,issue));
          for(const job of jobs)report('Leftover test job '+job.id+' in '+root+' (PIDs '+job.members.map(member=>member.pid).join(', ')+')');
        }catch(error){report(testEvidenceWarning(root,error));}
      }
    }catch(error){report(testEvidenceWarning(base,error));}
  }
  return leftovers;
}

export function describeTestServices(services:TestService[]):string[] {
  const groups=new Map<string,{name:string;pids:Set<number>}>();
  for(const service of services){
    const name=service.kind==='herdr'?'Herdr test session '+service.session:service.kind==='temporal'?'Temporal dev server':
      'test dashboard'+(service.port?' on port '+service.port:'');
    const key=service.kind==='herdr'?name:service.pid+'|'+service.identity;
    const group=groups.get(key)??{name,pids:new Set<number>()};
    group.pids.add(service.pid);
    groups.set(key,group);
  }
  return [...groups.values()].map(({name,pids})=>name+' (PID'+(pids.size===1?' ':'s ')+[...pids].sort((a,b)=>a-b).join(', ')+')');
}
