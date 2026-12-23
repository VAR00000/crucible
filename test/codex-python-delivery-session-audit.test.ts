import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {assertCodexModelTree} from './live/codex-python-delivery-session-audit.ts';

const model=testModel.modelId,reasoning='low';
function fixture(t:test.TestContext,child:{model?:string;reasoningEffort?:string;cwd?:string;parentThreadId?:string|null}={}){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-session-audit-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const invocationRoot=join(root,'invocations'),directory=join(invocationRoot,'invocation-1'),cwd=join(root,'workspace');
 mkdirSync(directory,{recursive:true});mkdirSync(cwd);
 const executable=realpathSync.native(process.execPath),args=['--test-policy'];
 const binding={executable,sha256:createHash('sha256').update(readFileSync(executable)).digest('hex'),version:'codex-cli 0.166.0',args};
 const invocation={id:'invocation-1',cwd,executable,args,backend:{cli:'codex',model,reasoning},backendCommand:{executable,args}};
 const session={id:invocation.id,provider:'codex',session:'root-thread',version:'0.166.0',model,reasoning,cwd};
 const rootThread={id:'root-thread',parentThreadId:null,model,reasoningEffort:reasoning,cwd};
 const childThread={id:'child-thread',parentThreadId:child.parentThreadId??'root-thread',model:child.model??model,
  reasoningEffort:child.reasoningEffort??reasoning,cwd:child.cwd??cwd};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'native-session.json'),JSON.stringify(session));
 const events:{method:string;params:Record<string,unknown>}[]=[rootThread,childThread].map(thread=>({method:'thread/started',params:{thread}}));
 events.push({method:'turn/started',params:{threadId:'child-thread',turn:{id:'child-turn'}}});
 writeFileSync(join(directory,'codex-events.jsonl'),events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 return {root,cwd,invocationRoot,binding,directory};
}

function retainedJournals(f:ReturnType<typeof fixture>){
 const directory=join(f.root,'home/sessions/2026/11/10');mkdirSync(directory,{recursive:true});
 const write=(id:string,parent?:string)=>{
  const path=join(directory,id+'.jsonl');
  writeFileSync(path,[{type:'session_meta',payload:{id,cli_version:'0.166.0',cwd:f.cwd,...(parent?{parent_thread_id:parent}:{} )}},
   {type:'turn_context',payload:{turn_id:id==='root-thread'?'root-turn':'child-turn',model,effort:reasoning,cwd:f.cwd}}].map(row=>JSON.stringify(row)).join('\n')+'\n');
  return path;
 };
 const path=write('root-thread'),stat=statSync(path);
 writeFileSync(join(f.directory,'native-context-source.json'),JSON.stringify({session:'root-thread',path,start:0,identity:`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`}));
 return {path,child:()=>{
  const child=write('child-thread','root-thread');
  writeFileSync(join(f.directory,'native-family.json'),JSON.stringify({root:'root-thread',threads:[{id:'child-thread',parent:'root-thread',active:false,model,reasoning,path:child}],outstanding:[]}));
  return child;
 }};
}

test('Codex audit binds a resumed root turn to its retained native session journal without a new thread-start event',t=>{
 const f=fixture(t);retainedJournals(f);
 writeFileSync(join(f.directory,'codex-events.jsonl'),JSON.stringify({method:'turn/started',params:{threadId:'root-thread',turn:{id:'root-turn'}}})+'\n');
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:1});
});

test('Codex audit binds missing child-start notifications to native family metadata and actual child journals',t=>{
 const f=fixture(t);retainedJournals(f).child();
 const path=join(f.directory,'codex-events.jsonl');
 const events=readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.method!=='thread/started'||event.params.thread.id!=='child-thread');
 writeFileSync(path,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:2});
});

test('Codex audit accepts a native fork carrying its exact bound parent header',t=>{
 const f=fixture(t),journals=retainedJournals(f),child=journals.child();
 const rows=readFileSync(child,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 rows[0].payload.forked_from_id='root-thread';
 const inherited=JSON.parse(readFileSync(journals.path,'utf8').split('\n')[0]!);
 inherited.timestamp='2026-11-10T04:06:39Z';
 rows.splice(1,0,inherited);
 writeFileSync(child,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:2});
});

for(const defect of ['foreign-header','changed-parent-header','missing-fork','wrong-fork','duplicate-header','changed-inherited-model','inherited-turn-as-child'] as const)
test('native fork evidence rejects '+defect,t=>{
 const f=fixture(t),journals=retainedJournals(f),child=journals.child();
 const rows=readFileSync(child,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 rows[0].payload.forked_from_id='root-thread';
 const inherited=JSON.parse(readFileSync(journals.path,'utf8').split('\n')[0]!);
 rows.splice(1,0,inherited);
 if(defect==='foreign-header')inherited.payload.id='foreign-thread';
 if(defect==='changed-parent-header')inherited.payload.cli_version='0.166.1';
 if(defect==='missing-fork')delete rows[0].payload.forked_from_id;
 if(defect==='wrong-fork')rows[0].payload.forked_from_id='foreign-thread';
 if(defect==='duplicate-header')rows.splice(2,0,structuredClone(inherited));
 if(defect==='changed-inherited-model')rows.splice(2,0,{type:'turn_context',payload:{turn_id:'parent-turn',model:'gpt-6-sol',effort:reasoning,cwd:f.cwd}});
 if(defect==='inherited-turn-as-child'){
  rows[2].payload.turn_id='root-turn';
  const events=join(f.directory,'codex-events.jsonl');writeFileSync(events,readFileSync(events,'utf8').replace('child-turn','root-turn'));
 }
 writeFileSync(child,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/inherited|header|fork|model|turn/i);
});

for(const defect of ['source-identity','source-boundary','family-owner','family-model','journal-parent','journal-model','journal-effort','journal-workspace','journal-version','journal-turn','outside-store','unknown-parent','cycle'] as const)
test('retained Codex evidence rejects '+defect,t=>{
 const f=fixture(t),journals=retainedJournals(f),child=journals.child(),eventsPath=join(f.directory,'codex-events.jsonl');
 const events=readFileSync(eventsPath,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.method!=='thread/started'||event.params.thread.id!=='child-thread');
 writeFileSync(eventsPath,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:2});
 const sourcePath=join(f.directory,'native-context-source.json'),source=JSON.parse(readFileSync(sourcePath,'utf8'));
 const familyPath=join(f.directory,'native-family.json'),family=JSON.parse(readFileSync(familyPath,'utf8'));
 const rows=readFileSync(child,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 if(defect==='source-identity')source.identity+='-changed';
 if(defect==='source-boundary')source.start=statSync(journals.path).size+1;
 if(defect==='family-owner')family.root='foreign-owner';
 if(defect==='family-model')family.threads[0].model='gpt-6-sol';
 if(defect==='journal-parent')rows[0].payload.parent_thread_id='foreign-owner';
 if(defect==='journal-model')rows[1].payload.model='gpt-6-sol';
 if(defect==='journal-effort')rows[1].payload.effort='high';
 if(defect==='journal-workspace')rows[1].payload.cwd=f.root;
 if(defect==='journal-version')rows[0].payload.cli_version='0.166.1';
 if(defect==='journal-turn')rows[1].payload.turn_id='other-turn';
 if(defect==='outside-store'){
  const outside=join(f.root,'outside.jsonl');writeFileSync(outside,readFileSync(child));family.threads[0].path=outside;
 }
 if(defect==='unknown-parent'||defect==='cycle')family.threads[0].parent=rows[0].payload.parent_thread_id='unobserved-parent';
 if(defect==='cycle'){
  const path=join(child,'..','parent.jsonl'),parent=structuredClone(rows);
  parent[0].payload.id='unobserved-parent';parent[0].payload.parent_thread_id='child-thread';
  writeFileSync(path,parent.map(row=>JSON.stringify(row)).join('\n')+'\n');
  family.threads.push({id:'unobserved-parent',parent:'child-thread',active:false,model,reasoning,path});
 }
 writeFileSync(sourcePath,JSON.stringify(source));writeFileSync(familyPath,JSON.stringify(family));writeFileSync(child,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/source|boundary|identity|owner|model|parent|effort|workspace|version|turn|store|truncated|cycle/i);
});

test('Codex session audit verifies root and descendant model, effort, workspace and parent binding',t=>{
 const f=fixture(t);
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:2});
});

test('Codex session audit rejects a descendant with a different model or effort',t=>{
 for(const child of [{model:'gpt-6-sol'},{reasoningEffort:'high'}]){
  const f=fixture(t,child);
  assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/model|reasoning/i);
 }
});

test('Codex session audit normalizes the qualified display version to the exact native session version',t=>{
 const f=fixture(t);
 assert.deepEqual(assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),{invocations:1,threads:2});
 for(const mutation of [
  (session:{provider:string;version:string})=>({...session,provider:'copilot'}),
  (session:{provider:string;version:string})=>({...session,version:'0.166.1'}),
 ]){
  const path=join(f.directory,'native-session.json'),current=JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(path,JSON.stringify(mutation(current)));
  assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/provider|version/i);
  writeFileSync(path,JSON.stringify(current));
 }
});

test('Codex session audit rejects a turn for an unobserved child thread even when the turn omits its model',t=>{
 const f=fixture(t),path=join(f.directory,'codex-events.jsonl');
 writeFileSync(path,readFileSync(path,'utf8')+JSON.stringify({method:'turn/started',params:{threadId:'unknown-child',turn:{id:'unbound-turn'}}})+'\n');
 assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/thread/i);
});

test('Codex session audit rejects a descendant from another workspace or an unknown parent',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-other-workspace-'));
 try{
  const f=fixture(t,{cwd});
  assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/workspace/i);
 }finally{rmSync(cwd,{recursive:true,force:true});}
 const f=fixture(t,{parentThreadId:'unobserved-thread'});
 assert.throws(()=>assertCodexModelTree(f.invocationRoot,f.binding,{model,reasoning}),/parent/i);
});
