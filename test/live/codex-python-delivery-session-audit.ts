import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync,realpathSync} from 'node:fs';
import {join,dirname,basename,relative,isAbsolute} from 'node:path';
import {assertCodexExecutionBinding,type CodexExecutionBinding} from './codex-python-delivery-policy.ts';
import {codexInstructionBoundary} from '../../src/agents/codex-instructions.ts';

interface Thread {id?:string;parentThreadId?:string|null;forkedFromId?:string|null;model?:string;reasoningEffort?:string;cwd?:string}
interface Event {method?:string;params?:{thread?:Thread;threadId?:string;threadSettings?:{model?:string;reasoningEffort?:string};turn?:{id?:string;model?:string;reasoningEffort?:string}}}
const json=<T>(path:string):T=>JSON.parse(readFileSync(path,'utf8')) as T;
const canonical=(path:string)=>{const value=realpathSync.native(path);return process.platform==='win32'?value.toLowerCase():value;};
function readEvents(path:string):Event[]{
 const lines=readFileSync(path,'utf8').split(/\r?\n/);const events:Event[]=[];
 for(const [index,line] of lines.entries()){
  if(!line.trim())continue;
  try{events.push(JSON.parse(line) as Event);}catch{assert.fail(`Codex event log has malformed record at line ${index+1}`);}
 }
 return events;
}
function assertTuple(value:{model?:string;reasoningEffort?:string},expected:{model:string;reasoning:string},label:string){
 assert.equal(value.model,expected.model,`${label} Codex model changed`);
 assert.equal(value.reasoningEffort,expected.reasoning,`${label} Codex reasoning effort changed`);
}
function journalHeader(path:string):Record<string,unknown>{
 const first=readFileSync(path,'utf8').split('\n').find(line=>line.trim());
 assert.ok(first,'Native journal header is missing');const row=JSON.parse(first);
 assert.equal(row.type,'session_meta','Native journal must start with its session header');return row.payload;
}
function journalTurns(path:string,id:string,parent:string|undefined,cwd:string,version:string,expected:{model:string;reasoning:string},floor=0,inherited:Map<string,Record<string,unknown>>=new Map(),ancestorTurns:Set<string>=new Set()):Set<string>{
 let offset=0,headers=0;const turns=new Set<string>(),seenHeaders=new Set<string>();let ownHeader:Record<string,unknown>|undefined;
 for(const [index,line] of readFileSync(path,'utf8').split('\n').entries()){
  const at=offset;offset+=Buffer.byteLength(line)+1;if(!line.trim())continue;
  let row;try{row=JSON.parse(line);}catch{assert.fail(`Native Codex journal has malformed record at line ${index+1}`);}
  const item=row.payload;
  if(row.type==='session_meta'){
   assert.ok(!seenHeaders.has(item?.id),'Native journal session header repeated');seenHeaders.add(item?.id);
   if(headers++===0){
    assert.equal(index,0,'Native journal must start with its session header');ownHeader=item;
    assert.equal(item?.id,id,'Native journal session identity changed');assert.equal(item?.cli_version,version,'Native journal CLI version changed');
    assert.equal(item?.parent_thread_id??undefined,parent,'Native journal parent changed');assert.equal(canonical(item?.cwd),canonical(cwd),'Native journal workspace changed');
   }else{
    assert.ok(parent&&ownHeader?.forked_from_id===parent,'Native journal inherited header has no bound fork');
    assert.ok(inherited.has(item?.id),'Native journal inherited session identity is unbound');
    assert.deepEqual(item,inherited.get(item.id),'Native journal inherited header differs from its bound ancestor');
   }
  }
  if(row.type==='turn_context'){
   assertTuple({model:item?.model,reasoningEffort:item?.effort},expected,'Native journal turn');
   assert.equal(canonical(item?.cwd),canonical(cwd),'Native journal turn workspace changed');
   assert.ok(typeof item?.turn_id==='string'&&item.turn_id,'Native journal turn has no identity');if(at>=floor&&!ancestorTurns.has(item.turn_id))turns.add(item.turn_id);
  }
 }
 assert.ok(headers,'Native journal session header is missing');assert.ok(turns.size,'Native journal has no bound turn context');return turns;
}
function auditInvocation(directory:string,binding:CodexExecutionBinding,expected:{model:string;reasoning:string}):number{
 const invocation=json<{id:string;cwd:string;executable:string;args:string[];backend?:{cli:string;model:string;reasoning:string};backendCommand?:{executable:string;args:string[]}}>(join(directory,'invocation.json'));
 assert.equal(invocation.backend?.cli,'codex','Model invocation changed provider');
 assert.equal(invocation.backend.model,expected.model,'Invocation model changed');assert.equal(invocation.backend.reasoning,expected.reasoning,'Invocation reasoning changed');
 assertCodexExecutionBinding(binding,{executable:binding.executable,args:binding.args},invocation as Parameters<typeof assertCodexExecutionBinding>[2]);
 const session=json<{id:string;provider:string;session:string;version:string;model:string;reasoning:string;cwd:string}>(join(directory,'native-session.json'));
 assert.equal(session.id,invocation.id,'Native session invocation identity changed');assert.equal(session.provider,'codex','Native session provider changed');
 const qualifiedVersion=/^codex-cli ([^\s]+)$/.exec(binding.version);
 assert.ok(qualifiedVersion,'Codex binding version must retain its qualified display label');
 assert.equal(session.version,qualifiedVersion[1],'Native Codex version changed');assertTuple({model:session.model,reasoningEffort:session.reasoning},expected,'Native session');
 assert.equal(canonical(session.cwd),canonical(invocation.cwd),'Native session workspace changed');
 const events=readEvents(join(directory,'codex-events.jsonl'));
 const threads=events.filter(event=>event.method==='thread/started').map(event=>event.params?.thread).filter((thread):thread is Thread=>!!thread);
 const retainedTurns=new Map<string,Set<string>>(),sourceFile=join(directory,'native-context-source.json');
 if(existsSync(sourceFile)){
  const source=json<{session:string;path:string;start:number;identity:string}>(sourceFile);
  assert.equal(source.session,session.session,'Native journal source session changed');assert.ok(isAbsolute(source.path),'Native journal source path must be absolute');
  assert.ok(Number.isSafeInteger(source.start)&&source.start>=0,'Native journal source boundary is invalid');
  const boundary=codexInstructionBoundary(source.path);assert.equal(boundary.identity,source.identity,'Native journal source identity changed');
  assert.ok(boundary.offset>=source.start,'Native journal source was truncated');
  retainedTurns.set(session.session,journalTurns(source.path,session.session,undefined,invocation.cwd,qualifiedVersion[1]!,expected,source.start));
  if(!threads.some(thread=>thread.id===session.session))threads.push({id:session.session,model:session.model,reasoningEffort:session.reasoning,cwd:session.cwd});
  const familyFile=join(directory,'native-family.json');
  if(existsSync(familyFile)){
   const family=json<{root:string;threads:{id:string;parent:string;active:boolean;model:string;reasoning:string;path:string}[];outstanding:string[]}>(familyFile);
   assert.equal(family.root,session.session,'Native family owner changed');assert.deepEqual(family.outstanding,[],'Native family has outstanding work');
   const sessions=dirname(dirname(dirname(dirname(canonical(source.path)))));assert.equal(basename(sessions),'sessions','Native journal source is outside its session store');
   const seen=new Set<string>();
   const inheritedHeaders=(parent:string)=>{
    const result=new Map<string,Record<string,unknown>>(),turns=new Set<string>();let ancestor:string|undefined=parent;
    const retain=(id:string,path:string)=>{
     result.set(id,journalHeader(path));
     for(const line of readFileSync(path,'utf8').split('\n')){if(!line.trim())continue;const row=JSON.parse(line);if(row.type==='turn_context')turns.add(row.payload?.turn_id);}
    };
    while(ancestor){
     assert.ok(!result.has(ancestor),'Native family parent chain contains a cycle');
     if(ancestor===session.session){retain(ancestor,source.path);break;}
     const entry=family.threads.find(item=>item.id===ancestor);assert.ok(entry,'Native family parent is unobserved');
     const within=relative(sessions,canonical(entry.path));assert.ok(within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('../')&&!within.startsWith('..\\'),'Native ancestor journal is outside its session store');
     retain(ancestor,entry.path);ancestor=entry.parent;
    }
    return {headers:result,turns};
   };
   for(const child of family.threads){
    assert.ok(typeof child.id==='string'&&child.id&&child.id!==session.session&&!seen.has(child.id),'Native family child identity is invalid');seen.add(child.id);
    assert.equal(child.active,false,'Native family child is still active');assert.ok(typeof child.parent==='string'&&child.parent&&child.parent!==child.id,'Native family parent is invalid');
    assertTuple({model:child.model,reasoningEffort:child.reasoning},expected,'Native family child');
    assert.ok(typeof child.path==='string'&&isAbsolute(child.path),'Native child journal path is unavailable');
    const within=relative(sessions,canonical(child.path));assert.ok(within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('../')&&!within.startsWith('..\\'),'Native child journal is outside its session store');
    const ancestry=inheritedHeaders(child.parent);
    retainedTurns.set(child.id,journalTurns(child.path,child.id,child.parent,invocation.cwd,qualifiedVersion[1]!,expected,0,ancestry.headers,ancestry.turns));
    const observed=threads.find(thread=>thread.id===child.id);
    if(observed)assert.equal(observed.parentThreadId??observed.forkedFromId,child.parent,'Native family parent conflicts with observed thread');
    else threads.push({id:child.id,parentThreadId:child.parent,model:child.model,reasoningEffort:child.reasoning,cwd:invocation.cwd});
   }
  }
 }
 assert.ok(threads.length,'Codex launch has no observed thread/start or bound native journal');
 const ids=new Set<string>();
 for(const thread of threads){
  assert.ok(typeof thread.id==='string'&&thread.id,'Codex thread has no identity');assert.ok(!ids.has(thread.id),'Codex thread identity repeated');ids.add(thread.id);
  assertTuple({model:thread.model,reasoningEffort:thread.reasoningEffort},expected,`Codex thread ${thread.id}`);
  assert.equal(typeof thread.cwd,'string','Codex thread workspace is unavailable');assert.equal(canonical(thread.cwd!),canonical(invocation.cwd),'Codex thread workspace changed');
 }
 const roots=threads.filter(thread=>!thread.parentThreadId&&!thread.forkedFromId);
 assert.equal(roots.length,1,'Codex thread audit requires one root thread');assert.equal(roots[0]!.id,session.session,'Codex root thread differs from the recorded native session');
 for(const thread of threads){
  const parent=thread.parentThreadId??thread.forkedFromId;
  if(parent)assert.ok(ids.has(parent),`Codex descendant ${thread.id} has an unobserved parent thread`);
 }
 const byId=new Map(threads.map(thread=>[thread.id!,thread]));
 for(const thread of threads){
  const chain=new Set<string>();let current=thread;
  while(current.id!==session.session){
   assert.ok(current.id&&!chain.has(current.id),'Native Codex parent chain contains a cycle');chain.add(current.id);
   const parent=current.parentThreadId??current.forkedFromId;assert.ok(parent&&byId.has(parent),'Native Codex parent chain is unobserved');current=byId.get(parent)!;
  }
 }
 for(const event of events){
  if(event.method==='thread/settings/updated'){
   const thread=byId.get(event.params?.threadId??'');assert.ok(thread,'Codex settings update references an unobserved thread');
   const settings=event.params?.threadSettings??{};
   if(settings.model!==undefined)assert.equal(settings.model,expected.model,'Codex thread model changed');
   if(settings.reasoningEffort!==undefined)assert.equal(settings.reasoningEffort,expected.reasoning,'Codex thread reasoning effort changed');
  }
  if(event.method==='turn/started'){
   const threadId=event.params?.threadId;assert.ok(typeof threadId==='string'&&threadId,'Codex turn has no thread identity');
   const thread=byId.get(threadId);assert.ok(thread,`Codex turn references an unobserved thread ${threadId}`);
   assertTuple({model:thread.model,reasoningEffort:thread.reasoningEffort},expected,`Codex turn thread ${threadId}`);
   assert.equal(canonical(thread.cwd!),canonical(invocation.cwd),'Codex turn workspace changed');
   const turn=event.params?.turn??{};
   const nativeTurns=retainedTurns.get(threadId);
   if(nativeTurns)assert.ok(typeof turn.id==='string'&&nativeTurns.has(turn.id),'Codex turn has no matching retained native turn context');
   assertTuple({model:turn.model??thread.model,reasoningEffort:turn.reasoningEffort??thread.reasoningEffort},expected,`Codex turn ${threadId}`);
  }
 }
 return threads.length;
}
export function assertCodexModelTree(invocationsRoot:string,binding:CodexExecutionBinding,expected:{model:string;reasoning:string}):{invocations:number;threads:number}{
 let invocations=0,threads=0;
 function visit(directory:string){
  const manifest=join(directory,'invocation.json');
  if(existsSync(manifest)){
   const value=json<{backend?:{cli?:string};nativeCopilot?:boolean;agent?:unknown}>(manifest);
   if(value.backend){assert.equal(value.backend.cli,'codex','Fixture model invocation changed provider');threads+=auditInvocation(directory,binding,expected);invocations++;}
   else assert.ok(!value.nativeCopilot&&!value.agent,'Unbound agent cannot bypass Codex invocation audit');
  }
  for(const entry of readdirSync(directory,{withFileTypes:true}))if(entry.isDirectory()&&!['.git','node_modules','instructions','vendor','repo','work','review'].includes(entry.name))visit(join(directory,entry.name));
 }
 visit(invocationsRoot);assert.ok(invocations,'No actual Codex model launch was audited');
 return {invocations,threads};
}
