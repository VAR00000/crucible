import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';

test('a repository without a route is routed to Temporal at first startup and keeps that route',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-temporal-route-')),repo=join(root,'repo');
 execFileSync('git',['init','-q','-b','main',repo],{windowsHide:true});writeFileSync(join(repo,'README.md'),'x\n');
 const store=new FactoryStore(join(root,'factory.sqlite'));t.after(()=>store.close());
 assert.equal(store.temporalRouteForRepository(repo),undefined);
 ensureTemporalRoute(store,{id:'p',repo,target:'main',checks:[]});
 const route=store.temporalRouteForRepository(repo);
 assert.equal(route?.admission,'temporal');assert.match(route!.attempt,/^automatic-temporal-/);
 ensureTemporalRoute(store,{id:'p',repo,target:'main',checks:[]});
 assert.deepEqual(store.temporalRouteForRepository(repo),route,'an existing route is never replaced');
});

test('store-only intake before Git setup tolerates a mount boundary but still rejects a broken Git pointer',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-before-git-'));
 const store=new FactoryStore(join(root,'factory.sqlite'));t.after(()=>store.close());
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const accept=()=>store.accept({project:'p',outcome:'Draft',acceptance:['Record intake'],dependencies:[]});
 assert.ok(accept().id);
 writeFileSync(join(root,'.git'),'gitdir: ./missing\n');
 assert.throws(accept,/not a git repository|invalid gitfile|gitfile does not point to a valid repository/i);
 assert.equal(store.list('p').length,1);
});
