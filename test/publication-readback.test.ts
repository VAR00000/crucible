import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {GitDelivery} from '../src/project/git.ts';
import {publicationReadback} from '../src/project/publication-readback.ts';

test('foreground closeout retains unavailable mergeability as pending instead of omitting it',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-pr-readback-')),repo=join(root,'repo');mkdirSync(repo);const git=new GitDelivery();await git.command(repo,'init','-b','main');
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:crypto.randomUUID()},session=crypto.randomUUID(),intake=store.createNativeIntake('p',{session,owner});
 const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Bootstrap'}));const factory=openNativeFactory(binding);
 try{
  const reply=await factory.tools.find(tool=>tool.name==='factory-context')!.handler({publication_readback:{id:1,source:'a'.repeat(40),base:'b'.repeat(40),sourceRef:'feature',baseRef:'main'}});
  assert.equal(reply.resultType,'success',reply.textResultForLlm);const readback=JSON.parse(reply.textResultForLlm).publicationReadback;
  assert.ok(readback,'Closeout must expose actual mergeability or a concrete pending readback');assert.equal(readback.status,'pending');assert.match(readback.reason,/remote|provider/i);assert.equal(store.intakes().length,1);assert.equal(store.list().length,0);
 }finally{factory.close();store.close();}
});

for(const provider of ['github','azure'] as const)test(`${provider} readback binds current refs and distinguishes pending, conflict, blocked, inactive and clean`,async()=>{
 const repo=mkdtempSync(join(tmpdir(),'hf-pr-provider-')),git=new GitDelivery();await git.command(repo,'init','-b','main');
 await git.command(repo,'remote','add','origin',provider==='github'?'https://github.com/fixture/project.git':'https://dev.azure.com/fixture/team/_git/project');
 const project={id:'p',repo,target:'main',checks:[]},input={id:42,source:'a'.repeat(40),base:'b'.repeat(40),sourceRef:'feature/workbook',baseRef:'main'};
 let mergeState=provider==='github'?'unknown':'queued',active=true,liveSource=input.source,calculatedBase=input.base,wrongIdentity=false,draft=false,fork=false,renamed='';
 const calls:string[]=[];
 const read=async(url:string)=>{
  calls.push(url);
  if(url.includes('/pulls/'))return {number:42,state:active?'open':'closed',draft,mergeable:mergeState==='unknown'?null:mergeState!=='dirty',mergeable_state:mergeState,
   head:{sha:input.source,ref:input.sourceRef,repo:{full_name:'fixture/project'}},base:{sha:calculatedBase,ref:wrongIdentity?'other':input.baseRef,repo:{full_name:renamed||'fixture/project'}}};
  if(provider==='github'&&url.endsWith('/repos/fixture/project'))return {full_name:'fixture/current'};
  if(url.includes('/pullrequests/'))return {pullRequestId:42,status:active?'active':'abandoned',isDraft:draft,mergeStatus:mergeState,...(fork?{forkSource:{repository:{id:'other-repository'}}}:{}),repository:{id:'target-repository',name:wrongIdentity?'other':'project',project:{name:'team'}},
   lastMergeSourceCommit:{commitId:input.source},lastMergeTargetCommit:{commitId:calculatedBase},sourceRefName:'refs/heads/'+input.sourceRef,targetRefName:'refs/heads/'+input.baseRef};
  const isSource=url.includes('feature%2Fworkbook');const ref=isSource?input.sourceRef:input.baseRef,sha=isSource?liveSource:input.base;
  return provider==='github'?{ref:'refs/heads/'+ref,object:{sha}}:{value:[{name:'refs/heads/'+ref,objectId:sha}]};
 };
 const observe=()=>publicationReadback(git,project,input,read);
 assert.equal((await observe()).status,'pending');mergeState=provider==='github'?'dirty':'conflicts';assert.equal((await observe()).status,'conflicts');
 mergeState=provider==='github'?'clean':'succeeded';assert.equal((await observe()).status,'clean');
 if(provider==='azure'){fork=true;assert.equal((await observe()).status,'pending','A target branch cannot establish current fork source identity');fork=false;}
 liveSource='c'.repeat(40);assert.equal((await observe()).status,'stale');liveSource=input.source;
 calculatedBase='c'.repeat(40);assert.equal((await observe()).status,'stale');calculatedBase=input.base;
 if(provider==='github'){renamed='fixture/current';assert.equal((await observe()).status,'clean','the remote may name the repository from before its rename (#1047)');renamed='another/project';assert.equal((await observe()).status,'stale');renamed='';}
 wrongIdentity=true;assert.equal((await observe()).status,'stale');wrongIdentity=false;
 draft=true;assert.equal((await observe()).status,'blocked');draft=false;active=false;assert.equal((await observe()).status,'inactive');active=true;
 mergeState=provider==='github'?'blocked':'rejectedByPolicy';assert.equal((await observe()).status,'blocked');
 mergeState='unrecognized';assert.equal((await observe()).status,'pending');
 const unavailable=await publicationReadback(git,project,input,async()=>{throw Error('Sensitive provider transport detail');});assert.equal(unavailable.status,'pending');assert.ok(!unavailable.reason.includes('Sensitive'));
 assert.ok(calls.every(url=>provider==='github'?url==='https://api.github.com/repos/fixture/project'||url.startsWith('https://api.github.com/repos/fixture/project/'):url.startsWith('https://dev.azure.com/fixture/team/_apis/git/repositories/project/')));
 assert.ok(calls.some(url=>url.includes('/git/ref/heads/')||url.includes('/refs?filter=')),'Current refs must be read separately from cached merge calculation');
});
