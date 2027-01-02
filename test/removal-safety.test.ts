import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {GitDelivery,KeepWorktreeError} from '../src/project/git.ts';
import {formatRemovalPreview,previewProjectRemoval,removeProject} from '../src/install/project-removal.ts';
import {writeSetupSettings} from '../src/install/setup-settings.ts';
import {FactoryStore} from '../src/store.ts';
import {repository,failingSteps} from './publication-fixture.ts';

// Who can still need a branch. Git itself refuses `git branch -D` for all of these except where noted.
const users={
  nobody:()=>{},
  'an unrelated rebase':({git,write}:ReturnType<typeof repository>)=>{git('switch','-q','-c','own','main~1');write({x:'own\n'});git('commit','-qam','own');assert.notEqual(spawnSync('git',['-C',git('rev-parse','--show-toplevel'),'rebase','main'],{windowsHide:true}).status,0);},
  'a checkout':({there}:{there:(...args:string[])=>void},branch:string)=>there('switch','-q',branch),
  'a rebase':({there}:{there:(...args:string[])=>void},branch:string)=>{there('switch','-q',branch);there('rebase','main');},
  'a stacked rebase':({there}:{there:(...args:string[])=>void},branch:string)=>{there('switch','-q','-c','stacked',branch);there('commit','-q','--allow-empty','-m','more');there('rebase','--update-refs','main');},
  'a bisect':({there}:{there:(...args:string[])=>void},branch:string)=>{there('switch','-q',branch);there('bisect','start');there('bisect','bad');there('bisect','good','main~1');},
};
type Use=keyof typeof users;
for(const place of ['the main folder','a linked worktree'] as const)for(const use of Object.keys(users) as Use[])
  test(`a branch that ${use} in ${place} needs is not deleted, and any other is (#1438, #1445)`,async t=>{
    for(const branch of ['factory/job','feature/cart']){
      const tools=repository(t),{root,repo,git,commit}=tools;
      commit({x:'0\n'});
      git('switch','-q','-c',branch);commit({x:'1\n'});commit({x:'2\n'});const tip=commit({x:'3\n'});
      git('switch','-q','main');commit({x:'main\n'});
      const folder=place==='the main folder'?repo:join(root,'linked ü');
      if(folder!==repo)git('worktree','add','-q','--detach',folder,'main');
      const there=(...args:string[])=>{spawnSync('git',['-C',folder,...args],{windowsHide:true});};
      users[use]({...tools,git:(...args:string[])=>{const result=spawnSync('git',['-C',folder,...args],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);return result.stdout.trim();},
        write:files=>{for(const [name,value] of Object.entries(files))writeFileSync(join(folder,name),value as string);},there},branch);
      const look=()=>[git('for-each-ref'),spawnSync('git',['-C',folder,'status'],{encoding:'utf8',windowsHide:true}).stdout];
      const was=look(),needed=use!=='nobody'&&use!=='an unrelated rebase';
      const remove=async()=>branch==='factory/job'?await new GitDelivery().deleteFactoryBranch(repo,branch,tip):await new GitDelivery().discardFeature(repo,branch,tip);
      if(needed){
        await assert.rejects(remove(),(error:Error)=>{
          assert.ok(error instanceof KeepWorktreeError,error.stack);
          assert.ok(error.message.includes(branch)&&error.message.includes(folder===repo?'repo':'linked ü'),error.message);
          return true;
        });
        assert.deepEqual(look(),was);
        // Git agrees.
        assert.notEqual(spawnSync('git',['-C',repo,'branch','-D',branch],{windowsHide:true}).status,0);
        // Once its folder is gone nobody needs the branch any more.
        if(folder!==repo&&use!=='a checkout'){rmSync(folder,{recursive:true});await remove();assert.equal(git('branch','--list',branch),'');}
      }else{await remove();assert.equal(git('branch','--list',branch),'');}
    }
  });

test('a project removal that meets a branch in use changes nothing, and finishes once the branch is free (#1438)',async t=>{
  for(const place of ['the main folder','a linked worktree'] as const)for(const use of ['a rebase','a bisect'] as const){
    const {root,repo,git,commit}=repository(t),folder=join(root,'state'),work=place==='the main folder'?repo:join(root,'mine');
    mkdirSync(join(folder,'native'),{recursive:true});
    commit({x:'0\n'});git('switch','-q','-c','factory/assignment-a');commit({x:'1\n'});commit({x:'2\n'});
    git('switch','-q','main');commit({x:'main\n'});
    if(work!==repo)git('worktree','add','-q','--detach',work,'main');
    const there=(...args:string[])=>{spawnSync('git',['-C',work,...args],{windowsHide:true});};
    users[use]({there},'factory/assignment-a');
    const store=new FactoryStore(join(folder,'factory.sqlite')),project={id:'sample',repo,target:'main',checks:[]},options={finished:async()=>true,discardUnlanded:true};
    try{
      store.registerProject(project);
      const goal=store.createIntake('sample','Work',{project,backend:null});
      store.updateIntake(goal.id,goal.revision,{dashboardDismissedAt:new Date().toISOString()});
      const evidence=join(folder,'native',goal.id,'artifacts','run','assignment-a');
      mkdirSync(evidence,{recursive:true});
      const was=git('for-each-ref');
      assert.match(formatRemovalPreview(await previewProjectRemoval(folder,store,'sample',options)),/Refused until these branches are free:\n  a Git /);
      await assert.rejects(removeProject(folder,store,'sample',options),new RegExp(`a Git ${use.slice(2)} of factory/assignment-a is under way in [^\\n]*(?:repo|mine)\\n(?:.*\\n)*Nothing was removed`));
      assert.deepEqual([git('for-each-ref'),existsSync(evidence),existsSync(join(folder,'project-removals')),store.projects().length],[was,true,false,1]);
      there(use.slice(2),use==='a rebase'?'--abort':'reset');there('switch','-q','--detach','main');
      await removeProject(folder,store,'sample',options);
      assert.deepEqual([git('branch','--list','factory/*'),existsSync(evidence),store.projects()],['',false,[]]);
    }finally{store.close();}
  }
});

test('an interrupted removal is finished only for exactly its own project (#1442)',async t=>{
  const ids=['shop.api','shop_api','shop-api','Shop.api','shop api','shöp','sh_p'];
  // Written by this version, or under the shorter name of an older one.
  for(const named of ['now','before'] as const)for(const own of ids){
    const root=mkdtempSync(join(tmpdir(),'hf-removal-journal-'));
    t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
    const store=new FactoryStore(join(root,'factory.sqlite')),left=join(root,'native','left'),journals=join(root,'project-removals');
    try{
      mkdirSync(left,{recursive:true});writeFileSync(join(left,'evidence.json'),'{}');mkdirSync(journals);
      const file=join(journals,own.replace(/[^A-Za-z0-9_-]/g,'_')+(named==='now'?'-'+createHash('sha256').update(own).digest('hex').slice(0,16):'')+'.json');
      writeFileSync(file,JSON.stringify({id:own,startedAt:'now',directories:[left],files:[],runs:[],goals:['left']}));
      for(const other of ids)if(other!==own)await assert.rejects(removeProject(root,store,other),/not registered/,other);
      assert.ok(existsSync(join(left,'evidence.json'))&&existsSync(file),own);
      assert.equal((await removeProject(root,store,own)).resumed,true);
      assert.deepEqual([existsSync(left),readdirSync(journals)],[false,[]]);
    }finally{store.close();}
  }
});

test('a damaged removal note of an older version stops no removal, and a worktree that Git forgot holds no branch',async t=>{
  const {root,repo,git,commit}=repository(t),folder=join(root,'state'),linked=join(root,'linked');
  mkdirSync(join(folder,'project-removals'),{recursive:true});
  commit({x:'0\n'});git('switch','-q','-c','factory/job');const tip=commit({x:'1\n'});git('switch','-q','main');commit({x:'main\n'});
  git('worktree','add','-q',linked,'factory/job');
  spawnSync('git',['-C',linked,'rebase','main'],{windowsHide:true});
  rmSync(join(repo,'.git','worktrees','linked','gitdir'));
  assert.equal(await new GitDelivery().deleteFactoryBranch(repo,'factory/job',tip),'deleted');
  writeFileSync(join(folder,'project-removals','shop_api.json'),'');
  const store=new FactoryStore(join(folder,'factory.sqlite'));
  try{
    store.registerProject({id:'shop_api',repo,target:'main',checks:[]});
    await removeProject(folder,store,'shop_api');
    assert.deepEqual(store.projects(),[]);
    await assert.rejects(removeProject(folder,store,'shop_api'),/not registered/);
  }finally{store.close();}
});

test('whichever Git step of a setup command fails, the project file holds one whole version',async t=>{
  const control=failingSteps(t);
  for(let index=-1,total=0;index<total*2;index++){
    const {root,repo,commit}=repository(t),folder=join(root,'state'),file=join(repo,'crucible.json');
    mkdirSync(folder);
    commit({'crucible.json':JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'test',executable:'node',args:['test.js']}]},null,2)+'\n'});
    const store=new FactoryStore(join(folder,'factory.sqlite'));store.registerProject(loadProject(file));store.close();
    Object.assign(control,{steps:0,failAt:index<0?-1:index>>1,after:index%2===1});
    const done=await writeSetupSettings(folder,'sample','setup checks add',['lint'],new Map(),['node','lint.js']).then(()=>true,()=>false);
    if(index<0)total=control.steps;
    const names=JSON.parse(readFileSync(file,'utf8')).checks.map((check:{name:string})=>check.name);
    if(index<0)assert.ok(done&&total>3,`${total} steps`);
    assert.deepEqual(names,done?['test','lint']:['test'],`step ${index>>1}`);
    assert.deepEqual(readdirSync(repo).sort(),['.git','crucible.json']);
  }
});

test('whichever Git step of a project removal fails, running it again finishes it and nothing of the project is lost before the backup',async t=>{
  const control=failingSteps(t),options={finished:async()=>true};
  let stopped=0;
  for(let index=-1,total=0;index<total*2;index++){
    const {root,repo,git,commit}=repository(t),folder=join(root,'state'),work=join(folder,'worktrees','assignment-a','work');
    mkdirSync(dirname(work),{recursive:true});
    commit({'.gitignore':'node_modules/\n',x:'1\n'});
    git('worktree','add','-q','-b','factory/assignment-a',work,'main');
    mkdirSync(join(work,'node_modules'));writeFileSync(join(work,'node_modules','a.js'),'x');
    const store=new FactoryStore(join(folder,'factory.sqlite')),project={id:'sample',repo,target:'main',checks:[]};
    try{
      store.registerProject(project);
      const goal=store.createIntake('sample','Work',{project,backend:null});
      store.updateIntake(goal.id,goal.revision,{dashboardDismissedAt:new Date().toISOString()});
      mkdirSync(join(folder,'native',goal.id,'artifacts','run','assignment-a'),{recursive:true});
      Object.assign(control,{steps:0,failAt:index<0?-1:index>>1,after:index%2===1});
      const first=await removeProject(folder,store,'sample',options).catch((error:Error)=>error);
      if(index<0)total=control.steps;
      control.failAt=-1;
      if(first instanceof Error){
        stopped++;
        assert.equal(store.intake(goal.id).id,goal.id,`step ${index>>1}: ${first.message}`);
        await removeProject(folder,store,'sample',options);
      }
      assert.deepEqual([store.projects(),existsSync(work),git('branch','--list','factory/*')],[[],false,''],`step ${index>>1}`);
    }finally{store.close();}
  }
  assert.ok(stopped>3,`${stopped} removals stopped`);
});
