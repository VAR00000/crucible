import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { GitDelivery, TargetCollision } from '../src/project/git.ts';

const execute = promisify(execFile);
async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await execute('git', args, { cwd, windowsHide: true })).stdout.trim();
}

test('detached check attempts start clean at their own SHA and cleanup preserves foreign worktrees', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-check-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'), logical = join(root, 'state', 'c', 'assignment');
  mkdirSync(repo);
  const delivery = new GitDelivery(), project = { repo, target: 'main' };
  await git(repo, 'init', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), 'generated.js\n');
  await git(repo, 'add', '.');
  await git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'base');
  const author = await delivery.create(project, 'author', join(root, 'author'));
  writeFileSync(join(author.path, 'app.cjs'), "require('./generated.js');");
  await git(author.path, 'add', '.');
  await git(author.path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'candidate');
  writeFileSync(join(author.path, 'generated.js'), '// Developer output');
  const candidate = await delivery.candidate(author.path);
  await execute(process.execPath, ['app.cjs'], { cwd: author.path });
  const worktrees = await git(repo, 'worktree', 'list', '--porcelain');

  const {path:first,owner:firstOwner}=await delivery.prepareDetachedWorktree(repo,logical,candidate);
  assert.equal(await git(first,'rev-parse','HEAD'),candidate);
  assert.equal(await git(first,'branch','--show-current'),'');
  await assert.rejects(execute(process.execPath,['app.cjs'],{cwd:first}),/Cannot find module.*generated.js/);
  writeFileSync(join(first,'generated.js'),'// Output of an earlier check');
  const {path:second,owner:secondOwner}=await delivery.prepareDetachedWorktree(repo,logical,author.base);
  assert.notEqual(second,first);
  assert.equal(await git(second,'rev-parse','HEAD'),author.base);
  assert.equal(existsSync(join(second,'generated.js')),false);
  await delivery.removeDetachedWorktree(repo,second,secondOwner);
  assert.equal(existsSync(second),false);

  // A stale cleanup sees a replacement detached worktree at the same path.
  await git(repo,'worktree','remove','--force','--force',first);
  await git(repo,'worktree','add','--detach',first,candidate);
  writeFileSync(join(first,'keep.txt'),'foreign data');
  await assert.rejects(delivery.removeDetachedWorktree(repo,first,firstOwner),/changed (?:Git )?ownership/);
  assert.equal(readFileSync(join(first,'keep.txt'),'utf8'),'foreign data');
  await git(repo,'worktree','remove','--force',first);
  await delivery.removeDetachedWorktree(repo,first,firstOwner);
  assert.equal(await git(repo, 'worktree', 'list', '--porcelain'), worktrees);
  assert.equal(readFileSync(join(author.path, 'generated.js'), 'utf8'), '// Developer output');
  assert.equal(await delivery.candidate(author.path), candidate);
});

test('publication target proof checks linked worktrees and locks on unchecked-out refs', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-publication-target-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const checkout = join(repo, 'checkout');
  const primary = join(repo, 'primary');
  mkdirSync(primary);
  await git(primary, 'init', '-b', 'main');
  await git(primary, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'base');
  const adapter = new GitDelivery();
  const project = { repo: primary, target: 'delivery' };
  const base = await git(primary, 'rev-parse', 'HEAD');
  await git(primary, 'worktree', 'add', '-b', project.target, checkout, base);
  assert.equal(await adapter.isPristinePublicationTarget(project, base), true);
  const localFile = join(checkout, 'keep.txt');
  writeFileSync(localFile, 'user content', { flag: 'wx' });
  assert.equal(await adapter.isPristinePublicationTarget(project, base), false);
  assert.equal(readFileSync(localFile, 'utf8'), 'user content');
  await git(checkout, 'switch', '--detach');
  assert.equal(await adapter.isPristinePublicationTarget(project, base), true);
  const targetLock = await git(primary, 'rev-parse', '--path-format=absolute', '--git-path', 'refs/heads/delivery.lock');
  writeFileSync(targetLock, 'retained transaction', { flag: 'wx' });
  assert.equal(await adapter.isPristinePublicationTarget(project, base), false);
  assert.equal(readFileSync(targetLock, 'utf8'), 'retained transaction');
  assert.equal(await adapter.target(project), base);
});

test('rollback preserves a captured descendant and rejects synthetic ancestry', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-workspace-candidate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Fixture');
  await git(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git(repo, 'commit', '--allow-empty', '-m', 'base');
  const adapter = new GitDelivery();
  const project = { repo, target: 'main' };
  const workspace = await adapter.create(project, 'candidate', join(directory, 'work'));
  await git(workspace.path, 'commit', '--allow-empty', '-m', 'captured candidate');
  const candidate = await adapter.candidate(workspace.path);
  assert.equal(await adapter.isPristineWorkspace(project, workspace, { candidate }), true);
  assert.equal(await adapter.isPristineWorkspace(project, workspace), false);

  const tree = await git(workspace.path, 'rev-parse', 'HEAD^{tree}');
  const unrelated = await git(workspace.path, 'commit-tree', tree, '-m', 'unrelated root');
  await git(workspace.path, 'update-ref', 'HEAD', unrelated, candidate);
  await git(workspace.path, 'replace', unrelated, candidate);
  await git(workspace.path, 'merge-base', '--is-ancestor', workspace.base, unrelated);
  assert.equal(await adapter.isPristineWorkspace(project, workspace, { candidate: unrelated }), false);
  await git(workspace.path, 'replace', '-d', unrelated);
  const grafts = await git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts');
  writeFileSync(grafts, `${unrelated} ${workspace.base}\n`);
  await git(workspace.path, '--no-replace-objects', 'merge-base', '--is-ancestor', workspace.base, unrelated);
  assert.equal(await adapter.isPristineWorkspace(project, workspace, { candidate: unrelated }), false);
  assert.equal(await git(repo, 'rev-parse', 'main'), workspace.base);
  assert.equal(await git(workspace.path, 'rev-parse', 'HEAD'), unrelated);
});

test('verified local integration preserves a dirty user workspace and reconciles a repeated target update', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-git-'));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Factory Test');
  await git(repo, 'config', 'user.email', 'factory@example.invalid');
  writeFileSync(join(repo, 'output.txt'), 'before');
  writeFileSync(join(repo, 'notes.txt'), 'user notes');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-m', 'initial');
  await git(repo, 'branch', 'delivery');
  writeFileSync(join(repo, 'notes.txt'), 'unfinished user edit');
  const project = { repo, target: 'delivery' };
  const adapter = new GitDelivery();
  const work = await adapter.create(project, 'job-one', join(directory, 'work'));
  t.after(async () => {
    await git(repo, 'worktree', 'remove', '--force', work.path);
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(join(work.path, 'output.txt'), 'after');
  await git(work.path, 'add', '.');
  await git(work.path, 'commit', '-m', 'deliver change');
  const candidate = await adapter.candidate(work.path);
  await adapter.publish(project, candidate, work.base);
  await adapter.publish(project, candidate, work.base);
  assert.equal(await git(repo, 'rev-parse', 'delivery'), candidate);
  assert.equal(await git(repo, 'show', 'delivery:output.txt'), 'after');
  assert.equal(readFileSync(join(repo, 'notes.txt'), 'utf8'), 'unfinished user edit');
  assert.equal(readFileSync(join(repo, 'output.txt'), 'utf8'), 'before');
  await assert.rejects(adapter.publish({ repo, target: 'main' }, candidate, work.base), /dirty/);
  assert.equal(await git(repo, 'rev-parse', 'main'), work.base);
});

test('settings that only crucible setup saved stop no delivery that leaves their file alone, and are never lost',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-saved-settings-')),repo=join(directory,'repo'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  mkdirSync(repo);
  await git(repo,'init','-b','main');
  await git(repo,'config','user.name','Factory Test');
  await git(repo,'config','user.email','factory@example.invalid');
  writeFileSync(file,'{"day":1}\n');
  writeFileSync(join(repo,'output.txt'),'0');
  await git(repo,'add','.');await git(repo,'commit','-m','initial');
  const adapter=new GitDelivery(),project={repo,target:'main'};
  const save=(text:string)=>adapter.saveSettings(file,text,()=>writeFileSync(file,text));
  let number=0;
  const candidate=async (name:string)=>{
    const work=await adapter.create(project,'job-'+ ++number,join(directory,'work-'+number));
    writeFileSync(join(work.path,name),'delivered '+number);
    await git(work.path,'commit','-am','change '+name);
    return {candidate:await adapter.candidate(work.path),base:work.base};
  };
  // Two savings in a row, then a delivery of other files: it lands, and the settings stay as they were saved.
  assert.equal(await save('{"day":2}\n'),true);
  assert.equal(await save('{"day":3}\n'),true);
  const other=await candidate('output.txt');
  assert.deepEqual(await adapter.targetChanges(project,other),[]);
  await adapter.publish(project,other.candidate,other.base);
  assert.deepEqual([await git(repo,'rev-parse','main'),readFileSync(file,'utf8'),readFileSync(join(repo,'output.txt'),'utf8')],
    [other.candidate,'{"day":3}\n','delivered 1']);
  assert.equal(await git(repo,'status','--porcelain'),'M crucible.json');
  // Staged alone they still stop nothing. Once setup saves over a staged version, that version can be the owner's own, so it stops.
  const staged=await candidate('output.txt');
  await git(repo,'add','crucible.json');
  assert.deepEqual(await adapter.targetChanges(project,staged),[]);
  assert.equal(await save('{"day":4}\n'),true);
  assert.deepEqual(await adapter.targetChanges(project,staged),['crucible.json']);
  await assert.rejects(adapter.publish(project,staged.candidate,staged.base),/dirty/);
  assert.equal(await git(repo,'show',':crucible.json'),'{"day":3}');
  await git(repo,'reset','-q','--','crucible.json');
  assert.equal(await save('{"day":3}\n'),true);
  assert.deepEqual(await adapter.targetChanges(project,staged),[]);
  // A delivery that changes the settings file itself stops.
  const same=await candidate('crucible.json');
  assert.deepEqual(await adapter.targetChanges(project,same),['crucible.json']);
  await assert.rejects(adapter.publish(project,same.candidate,same.base),/dirty/);
  assert.equal((await adapter.savedSettings(repo))?.path,'crucible.json');
  // Any edit of the owner makes the file theirs, also when a setup command saves on top of it.
  const next=await candidate('output.txt');
  writeFileSync(file,'{"day":3,"own":true}\n');
  assert.deepEqual(await adapter.targetChanges(project,next),['crucible.json']);
  assert.equal(await save('{"day":4,"own":true}\n'),false);
  assert.deepEqual(await adapter.targetChanges(project,next),['crucible.json']);
  assert.equal(await adapter.savedSettings(repo),undefined);
  await assert.rejects(adapter.publish(project,next.candidate,next.base),/dirty/);
  assert.equal(readFileSync(file,'utf8'),'{"day":4,"own":true}\n');
  // Another file of the owner still stops it, and is the only one named.
  await git(repo,'checkout','--','crucible.json');
  assert.equal(await save('{"day":5}\n'),true);
  writeFileSync(join(repo,'output.txt'),'unfinished user edit');
  assert.deepEqual(await adapter.targetChanges(project,next),['output.txt']);
});

test('recovering a lost workspace-creation result preserves its reserved base and unfinished edits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-workspace-recovery-'));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Factory Test');
  await git(repo, 'config', 'user.email', 'factory@example.invalid');
  writeFileSync(join(repo, 'README.md'), 'base');
  await git(repo, 'add', '.'); await git(repo, 'commit', '-m', 'base');
  const adapter = new GitDelivery();
  const project = { repo, target: 'main' };
  const work = await adapter.create(project, 'retained', join(directory, 'work'));
  writeFileSync(join(work.path, 'README.md'), 'unfinished owner work');
  writeFileSync(join(repo, 'other.md'), 'another delivery');
  await git(repo, 'add', '.'); await git(repo, 'commit', '-m', 'target advanced');
  const recovered = await adapter.create(project, 'retained', work.path, work.base);
  assert.deepEqual(recovered, work);
  assert.equal(readFileSync(join(work.path, 'README.md'), 'utf8'), 'unfinished owner work');
  assert.equal(await git(work.path, 'rev-parse', 'HEAD'), work.base);
  assert.notEqual(await git(repo, 'rev-parse', 'main'), work.base);
});

test('feature-branch integration preserves unrelated untracked files and rejects files that would be overwritten',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-feature-publish-')),repo=join(directory,'repo');mkdirSync(repo);
  await git(repo,'init','-b','VR/123_Task');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'README.md'),'before\n');writeFileSync(join(repo,'.gitignore'),'ignored.txt\n');
  await git(repo,'add','.');await git(repo,'commit','-m','base');
  const adapter=new GitDelivery(),project={repo,target:'VR/123_Task'},work=await adapter.create(project,'feature',join(directory,'work'));
  writeFileSync(join(repo,'local-notes.txt'),'untracked user work');
  writeFileSync(join(work.path,'README.md'),'after\n');await git(work.path,'add','.');await git(work.path,'commit','-m','change');
  const candidate=await adapter.candidate(work.path);await adapter.publish(project,candidate,work.base);
  assert.equal(await adapter.target(project),candidate);assert.equal(readFileSync(join(repo,'README.md'),'utf8').replaceAll('\r\n','\n'),'after\n');
  assert.equal(readFileSync(join(repo,'local-notes.txt'),'utf8'),'untracked user work');
  for(const file of ['collision.txt','ignored.txt']){
    writeFileSync(join(work.path,file),'committed version');await git(work.path,'add','-f',file);await git(work.path,'commit','-m','add '+file);
    writeFileSync(join(repo,file),'user version');
    await assert.rejects(adapter.publish(project,await adapter.candidate(work.path),candidate),/overwritten/i);
    assert.equal(await adapter.target(project),candidate);assert.equal(readFileSync(join(repo,file),'utf8'),'user version');
    // Keep the candidate path free so the next iteration tests a different collision.
    await git(work.path,'rm',file);await git(work.path,'commit','-m','remove fixture '+file);
  }
});

test('integration identifies untracked file and ignored directory obstructions without touching them',async()=>{
  for(const directoryCollision of [false,true]){
    const directory=mkdtempSync(join(tmpdir(),'hf-path-collision-')),repo=join(directory,'repo');mkdirSync(repo);
    await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
    writeFileSync(join(repo,'.gitignore'),'*.local\n');await git(repo,'add','.');await git(repo,'commit','-m','base');
    const adapter=new GitDelivery(),project={repo,target:'main'},work=await adapter.create(project,'collision',join(directory,'work'));
    const name='draft [notes]';
    if(directoryCollision){
      writeFileSync(join(work.path,name),'candidate file');mkdirSync(join(repo,name));writeFileSync(join(repo,name,'user.local'),'user work');
    }else{
      mkdirSync(join(work.path,name));writeFileSync(join(work.path,name,'new.txt'),'candidate child');writeFileSync(join(repo,name),'user work');
    }
    await git(work.path,'add','.');await git(work.path,'commit','-m','candidate');
    await assert.rejects(adapter.publish(project,await adapter.candidate(work.path),work.base),(error:unknown)=>{
      assert.ok(error instanceof TargetCollision);assert.ok(error.paths.some(path=>path.startsWith(name)));return true;
    });
    assert.equal(await adapter.target(project),work.base);
    assert.equal(readFileSync(directoryCollision?join(repo,name,'user.local'):join(repo,name),'utf8'),'user work');
  }
});

test('Windows filesystem collisions are identified when Git case folding is disabled',{skip:process.platform!=='win32'},async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-case-collision-')),repo=join(directory,'repo');mkdirSync(repo);
  await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'README.md'),'base');await git(repo,'add','.');await git(repo,'commit','-m','base');await git(repo,'config','core.ignorecase','false');
  const adapter=new GitDelivery(),project={repo,target:'main'},work=await adapter.create(project,'case',join(directory,'work'));
  writeFileSync(join(work.path,'notes.txt'),'candidate');await git(work.path,'add','.');await git(work.path,'commit','-m','candidate');
  writeFileSync(join(repo,'Notes.txt'),'user work');
  await assert.rejects(adapter.publish(project,await adapter.candidate(work.path),work.base),(error:unknown)=>{
    assert.ok(error instanceof TargetCollision);assert.deepEqual(error.paths,['Notes.txt']);return true;
  });
  assert.equal(await adapter.target(project),work.base);assert.equal(readFileSync(join(repo,'Notes.txt'),'utf8'),'user work');
});


test('switching the checked-out branch before the ref transaction leaves both branches and files untouched', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-publish-switch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Factory Test');
  await git(repo, 'config', 'user.email', 'factory@example.invalid');
  writeFileSync(join(repo, 'file.txt'), 'base');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-m', 'base');
  await git(repo, 'branch', 'other');

  const project = { repo, target: 'main' };
  const adapter = new GitDelivery();
  const work = await adapter.create(project, 'branch-switch', join(directory, 'work'));
  writeFileSync(join(work.path, 'file.txt'), 'candidate');
  await git(work.path, 'commit', '-am', 'candidate');
  const candidate = await adapter.candidate(work.path);

  const switchBeforePublish = new class extends GitDelivery {
    override async command(cwd: string, ...args: string[]): Promise<string> {
      const output = await super.command(cwd, ...args);
      if (args[0] === 'worktree' && args[1] === 'list') await git(repo, 'switch', 'other');
      return output;
    }
  }();
  await assert.rejects(switchBeforePublish.publish(project, candidate, work.base), /switched branches/);
  assert.equal(await git(repo, 'rev-parse', 'main'), work.base);
  assert.equal(await git(repo, 'rev-parse', 'other'), work.base);
  assert.equal(readFileSync(join(repo, 'file.txt'), 'utf8'), 'base');
  assert.equal(await git(repo, 'status', '--porcelain'), '');
});
