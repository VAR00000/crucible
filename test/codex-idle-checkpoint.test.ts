import {test} from 'node:test';
import assert from 'node:assert/strict';
import {codexInputObserver} from '../src/frontend/codex-input.ts';

function fixture(callbacks:{submit:()=>Promise<void>;error:()=>void}){
 const session='idle-guidance-session';
 const intake={id:'intake',messages:[],native:{owner:{token:'owner',retiring:false},active:false}};
 const factory={context:()=>({binding:{backend:{cli:'codex'},session},intake}),
  store:{observeCodexActivity:(_id:string,_session:string,_owner:string,active:boolean)=>{intake.native.active=active;}}};
 const observer=codexInputObserver(factory as unknown as Parameters<typeof codexInputObserver>[0],session,new Set(),callbacks);
 return {observer,session,intake,close:()=>observer.close()};
}

test('rechecking guidance preserves successful idle and retiring-owner fences',async()=>{
 const f=fixture({submit:async()=>{throw Error('No inference is authorized');},error:()=>{}});
 let observed=0;const refresh=async()=>{observed++;};
 try{
  await f.observer.atIdle(refresh,true);
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'interrupted'}}});
  await f.observer.atIdle(refresh,true);
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'interrupted',status:'interrupted'}}});
  await f.observer.atIdle(refresh,true);
  assert.equal(observed,0);
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'completed'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'completed',status:'completed'}}});
  await f.observer.atIdle(refresh);await f.observer.atIdle(refresh);
  assert.equal(observed,1,'Existing one-shot idle actions retain their behavior');
  const pending=f.observer.atIdle(refresh,true);f.intake.native.owner.retiring=true;
  await pending;assert.equal(observed,1);
 }finally{f.close();}
});

test('an installed guidance update is observed while the same native turn remains idle',async()=>{
 const f=fixture({submit:async()=>{throw Error('Guidance observation must not start inference');},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  const before=structuredClone(f.intake);let installed='first',loaded='first',injections=0;
  const refresh=async(eligible:()=>boolean)=>{
   assert.equal(eligible(),true);
   if(installed!==loaded){loaded=installed;injections++;}
  };
  await f.observer.atIdle(refresh,true);
  installed='published-after-idle-check';
  await f.observer.atIdle(refresh,true);
  await f.observer.atIdle(refresh,true);
  assert.equal(loaded,installed,'The existing observation loop must notice a later installation without a human nudge');
  assert.equal(injections,1,'Unchanged guidance must not be supplied again');
  assert.deepEqual(f.intake.messages,before.messages);
  installed='superseded-by-human-turn';
  const pending=f.observer.atIdle(refresh,true);
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'next'}}});
  await pending;
  assert.equal(injections,1,'A new native turn still fences a queued refresh');
 }finally{f.close();}
});
