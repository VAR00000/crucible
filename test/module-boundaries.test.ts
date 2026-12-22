import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';

const {checkBoundaries,checkPackaged,checkPaths,importsOf,repositoryBoundaries}=await import(new URL('../scripts/module-boundaries.mjs',import.meta.url).href);
const map={modules:[{name:'platform',level:1,files:['paths.ts']},{name:'work',level:4,files:['plan.ts']}]};
const check=(sources:Record<string,string>,exceptions:string[]=[])=>
  checkBoundaries({files:Object.keys(sources),read:(file:string)=>sources[file],map,exceptions}).problems;

test('every source file belongs to a module and imports only its own level or below',()=>{
  assert.deepEqual(repositoryBoundaries().problems,[]);
});

test('every form of relative import is seen',()=>{
  const text=["import {a} from './a.ts';","import type {B} from '../b.ts';","import './c.ts';const d=1;import './d.ts';",
    "export * from './e.mjs';","const f=await import('./f.ts');","import {\n g,\n} from './g.ts';","import fs from 'node:fs';"].join('\n');
  assert.deepEqual(importsOf('x/file.ts',text),['x/a.ts','b.ts','x/c.ts','x/d.ts','x/e.mjs','x/f.ts','x/g.ts']);
});

test('a wrong-way import fails unless it is a listed exception, and an exception nobody needs fails too',()=>{
  const sources={'paths.ts':"import type {Plan} from './plan.ts';",'plan.ts':"import {root} from './paths.ts';"};
  assert.match(check(sources).join(),/src\/paths\.ts \(platform\) must not import src\/plan\.ts \(work\)/);
  assert.deepEqual(check(sources,['paths.ts -> plan.ts']),[]);
  assert.match(check({...sources,'paths.ts':''},['paths.ts -> plan.ts']).join(),/no longer needed/);
});

test('a new file is placed by its folder or by a line in the module map',()=>{
  const sources={'paths.ts':'','plan.ts':''};
  assert.deepEqual(check({...sources,'work/goal.ts':''}),[]);
  assert.match(check({...sources,'loose.ts':''}).join(),/src\/loose\.ts belongs to no module/);
  assert.match(check({'paths.ts':''}).join(),/src\/plan\.ts is listed by work but does not exist/);
});

test('a path that depends on its file’s folder must resolve from source and from the built package',()=>{
  const tree=new Set(['.','src/agents/launch.ts','src/agents/bridge.ts']);
  const paths=(text:string)=>checkPaths({files:['agents/launch.ts'],read:()=>text,exists:(path:string)=>tree.has(path)});
  const root="new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url)";
  assert.deepEqual(paths(root+";new URL('./bridge.'+extension,import.meta.url);factoryModule('bridge')"),[]);
  // The depth that was right one folder higher.
  assert.match(paths("new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url)").join(),/src from source but dist from the built package/);
  assert.match(paths("new URL(import.meta.url.endsWith('.ts')?'./gone.ts':'./gone.js',import.meta.url)").join(),/src\/agents\/gone\.ts does not exist/);
  assert.match(paths("new URL('src/temporal/gone.mjs',factoryRoot)").join(),/does not exist/);
});

test('nothing the installer loads at start comes from the folder the update package leaves out',()=>{
  const sources:Record<string,string>={'install/installer.ts':"import {a} from '../a.ts';",
    'a.ts':"import type {T} from './temporal/types.ts';const later=()=>import('./temporal/later.mjs');\nexport {b} from './temporal/b.ts';"};
  const problems=checkPackaged({files:Object.keys(sources),read:(file:string)=>sources[file]});
  assert.deepEqual(problems,['The update package omits src/temporal/, but the installer loads it: install/installer.ts -> a.ts -> temporal/b.ts.']);
  assert.match(checkPackaged({files:['a.ts'],read:()=>''})[0],/nothing checks/);
});
