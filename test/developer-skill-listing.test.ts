import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {captureInstructions,developerSkillNames} from '../src/contracts/engineering-skills.ts';
import {prepareClaudePlugin} from '../src/agents/claude-worker.ts';
import {nativeModelPlugin} from '../src/agents/native-worker-model.ts';
import {prepareCodexThread} from '../src/agents/codex-session.ts';
import {testModel} from '../src/install/test-model.ts';
import type {Invocation} from '../src/agents/herdr.ts';

// Backend parity (invariant 12): every backend lists a Developer's own skills and the code graph, and every other role the whole catalog.
const root=mkdtempSync(join(tmpdir(),'hf-skill-listing-')),instructions=captureInstructions(join(root,'state'));
const developer=[...developerSkillNames(instructions)].sort();
const listed=(directory:string)=>readdirSync(directory).sort();
const all=listed(join(instructions.directory,'skills'));

test('the Developer skill set is its profile plus the code graph',()=>{
  assert.equal(developer.length,7);assert.ok(developer.includes('codebase-memory'));
  assert.ok(all.length>developer.length);
});

for(const role of ['developer','verifier',undefined] as const)test(`Claude lists ${role==='developer'?'only the Developer skills':'the whole catalog'} for ${role??'an Orchestrator'}`,()=>{
  const directory=join(root,'claude-'+String(role));mkdirSync(directory,{recursive:true});
  const plugin=prepareClaudePlugin({id:'id',directory,cwd:root,executable:'x',args:[],stdin:'',instructions,mvpMode:role==='developer'?'change':'review',
    ...(role?{agent:{role,name:'n'}}:{})} as unknown as Invocation);
  assert.deepEqual(listed(join(plugin,'skills')),role==='developer'?developer:all);
});

for(const role of ['developer','verifier',undefined] as const)test(`Copilot lists ${role==='developer'?'only the Developer skills':'the whole catalog'} for ${role??'an Orchestrator'}`,()=>{
  const directory=join(root,'copilot-'+String(role));mkdirSync(directory,{recursive:true});
  const plugin=nativeModelPlugin(directory,'owned',instructions,role);
  if(role==='developer')assert.deepEqual(listed(join(plugin,'skills')),developer);
  else assert.deepEqual(listed(join(plugin,'skills')),all);
});

for(const role of ['developer','verifier',undefined] as const)test(`Codex registers ${role==='developer'?'only the Developer skills':'the whole catalog'} for ${role??'an Orchestrator'}`,async()=>{
  const directory=join(root,'codex-'+String(role)),cwd=join(root,'cwd-'+String(role));mkdirSync(directory,{recursive:true});mkdirSync(cwd,{recursive:true});
  let registered='';
  const connection={async request<T>(method:string,params:Record<string,any>):Promise<T>{
    if(method==='skills/extraRoots/set'){registered=params.extraRoots[0];return {} as T;}
    if(method==='skills/list'){
      const skills=listed(registered).map(name=>({name,path:join(registered,name,'SKILL.md'),enabled:true}));
      return {data:[{cwd,errors:[],skills}]} as T;
    }
    return {thread:{id:'thread',cliVersion:'0.166.0'},model:testModel.modelId,reasoningEffort:'low'} as T;
  }};
  await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd,directory,role,prompt:'Assignment',instructions});
  if(role==='developer'){
    assert.deepEqual(listed(registered),developer);
    for(const name of developer)assert.equal(readFileSync(join(registered,name,'SKILL.md'),'utf8'),readFileSync(join(instructions.directory,'skills',name,'SKILL.md'),'utf8'));
  }else assert.deepEqual(listed(registered),all);
});
