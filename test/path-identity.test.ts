import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {validateCodexThreadDirectory} from '../src/agents/codex-session.ts';
import {canonicalPath,insidePath,samePath,stateLocation} from '../src/platform/path-identity.ts';

/** Windows paths compare without case; Linux paths are case-sensitive, so only Windows folds them here. */
const folded=(path:string)=>process.platform==='win32'?path.toLowerCase():path;

/** A migrated home: crucible is the real directory, herdr-factory the junction a migration leaves. */
function home(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'hf-path-identity-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const real=join(root,'crucible'),junction=join(root,'herdr-factory'),work=join(real,'worktrees','job','work');
 mkdirSync(work,{recursive:true});symlinkSync(real,junction,'junction');
 return {root,real,junction,work,viaJunction:join(junction,'worktrees','job','work')};
}

test('a Codex thread directory reported through the real path matches a workspace named through the junction, and vice versa',t=>{
 const f=home(t);
 const lower=folded(f.viaJunction);
 validateCodexThreadDirectory(realpathSync.native(f.work),lower);
 validateCodexThreadDirectory(lower,realpathSync.native(f.work));
 assert.throws(()=>validateCodexThreadDirectory(join(f.real,'worktrees'),f.viaJunction),/does not match the selected workspace/);
});

test('path identity resolves junctions, 8.3 names and case, also for paths not created yet',t=>{
 const f=home(t);
 assert.ok(samePath(f.viaJunction,f.work));
 assert.ok(samePath(join(f.junction,'worktrees','new','work'),join(f.real,'worktrees','new','work')),'a path below an existing junction');
 assert.ok(insidePath(f.junction,f.work));
 assert.ok(!insidePath(f.real,join(f.root,'crucible-backup','x')),'a sibling sharing the prefix is outside');
 assert.ok(!insidePath(f.real,f.real),'a root is not inside itself');
 assert.equal(canonicalPath(f.viaJunction),canonicalPath(f.work));
});

test('new work is placed under the real state directory even when the route names the old home',t=>{
 const f=home(t);
 const location=stateLocation(join(folded(f.junction),'factory.sqlite'));
 assert.equal(location,realpathSync.native(f.real));
 assert.equal(stateLocation(join(f.root,'missing','factory.sqlite')),join(f.root,'missing'),'a state that does not exist yet keeps its path');
});
