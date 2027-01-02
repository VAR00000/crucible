import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,readlinkSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {GitDelivery,TargetObstructed} from '../src/project/git.ts';
import {removeProject} from '../src/install/project-removal.ts';
import {writeSetupSettings} from '../src/install/setup-settings.ts';
import {FactoryStore} from '../src/store.ts';
import {generator} from './properties.ts';

type Files=Record<string,string|null|{link:string}|{mode:number;text:string}>;
function repository(t:TestContext,init:string[]=[]){
  const root=mkdtempSync(join(tmpdir(),'hf-publication-safety-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,args.join(' ')+': '+result.stderr+result.stdout);
    return result.stdout.trim();
  };
  git('init','-q','-b','main',...init);
  git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  // Git for Windows writes other line ends. Here every computer does the same, and a test that wants them sets them itself.
  git('config','core.autocrlf','false');git('config','core.eol','lf');
  const write=(files:Files)=>{
    for(const [name,value] of Object.entries(files)){
      const file=join(repo,name);
      rmSync(file,{recursive:true,force:true});
      if(value===null)continue;
      mkdirSync(dirname(file),{recursive:true});
      if(typeof value==='string')writeFileSync(file,value);
      else if('link' in value)symlinkSync(value.link,file);
      else{writeFileSync(file,value.text);chmodSync(file,value.mode);}
    }
  };
  const commit=(files:Files,message='change')=>{write(files);git('add','-A','-f','.');git('commit','-q','--allow-empty','-m',message);return git('rev-parse','HEAD');};
  /** A candidate on its own branch, with main checked out again. */
  const candidate=(files:Files)=>{git('switch','-q','-c','candidate');const made=commit(files,'candidate');git('switch','-q','main');return made;};
  return {root,repo,git,write,commit,candidate};
}
/** What a person sees in the folder: every tracked and untracked file with its content. */
function folder(repo:string){
  const names=spawnSync('git',['-C',repo,'ls-files','-z','--cached','--others'],{encoding:'utf8',windowsHide:true}).stdout.split('\0').filter(Boolean);
  return Object.fromEntries([...new Set(names)].sort().map(name=>{
    let found;
    try{found=lstatSync(join(repo,name));}catch{/* Missing, or below a file. */}
    return [name,!found?'missing':found.isSymbolicLink()?'link '+readlinkSync(join(repo,name)):found.isDirectory()?'folder':readFileSync(join(repo,name),'utf8')];
  }));
}
const state=(git:(...args:string[])=>string,repo:string)=>({main:git('rev-parse','main'),status:git('status','--porcelain'),index:git('ls-files','-s'),files:folder(repo)});

/** Git as it behaves when the disk, a right or another program stops one of its steps. */
class FailingGit extends GitDelivery {
  steps:string[]=[];failAt=-1;after=false;tamper?:()=>void;
  private async step<T>(args:string[],run:()=>Promise<T>):Promise<T>{
    const index=this.steps.push(args.join(' '))-1;
    const failure=()=>Object.assign(Error('Command failed: git '+args[0]),{stderr:'error: injected failure\n',code:128});
    if(index===this.failAt&&!this.after)throw failure();
    const value=await run();
    if(args[0]==='read-tree'&&args.includes('-u')){const tamper=this.tamper;this.tamper=undefined;tamper?.();}
    if(index===this.failAt)throw failure();
    return value;
  }
  override async commandRaw(cwd:string,...args:string[]){return this.step(args,()=>super.commandRaw(cwd,...args));}
  override async commandWith(cwd:string,input:string,args:string[],settings:NodeJS.ProcessEnv={}){return this.step(args,()=>super.commandWith(cwd,input,args,settings));}
}

for(const place of ['its own folder','a linked worktree'] as const)for(const operation of ['rebase','stacked rebase'] as const)
  test(`a ${operation} of the target in ${place} stops the delivery and stays untouched (#1436)`,async t=>{
    const {root,repo,git,commit}=repository(t);
    commit({x:'0\n'},'first');
    git('switch','-q','-c','child');commit({x:'child\n'});
    git('switch','-q','main');const base=commit({x:'main\n'});
    git('switch','-q','-c','candidate');const made=commit({y:'delivered\n'});
    git('switch','-q','child');
    const work=place==='its own folder'?repo:join(root,'linked ü');
    if(work===repo)git('switch','-q','main');else git('worktree','add','-q',work,'main');
    const there=(...args:string[])=>spawnSync('git',['-C',work,...args],{encoding:'utf8',windowsHide:true});
    if(operation==='rebase')assert.notEqual(there('rebase','child').status,0);
    else{
      there('switch','-q','-c','stacked');writeFileSync(join(work,'z'),'z');there('add','-A');there('commit','-q','-m','stacked');
      assert.notEqual(there('rebase','--update-refs','child').status,0);
    }
    const before=[there('status').stdout,there('ls-files','-s','-u').stdout,folder(work)];
    await assert.rejects(new GitDelivery().publish({repo,target:'main'},made,base),(error:Error)=>{
      assert.ok(error instanceof TargetObstructed,error.stack);
      assert.match(error.message,/^A Git rebase of main is under way in /);
      assert.ok(error.message.includes(work===repo?'repo':'linked ü'),error.message);
      return true;
    });
    assert.equal(git('rev-parse','main'),base);
    assert.deepEqual([there('status').stdout,there('ls-files','-s','-u').stdout,folder(work)],before);
    // Once it has ended, the same delivery lands.
    assert.equal(there('rebase','--abort').status,0);
    if(operation==='stacked rebase')there('switch','-q','main');
    await new GitDelivery().publish({repo,target:'main'},made,base);
    assert.equal(git('rev-parse','main'),made);
  });

test('a bisect of the target stops no delivery, because its end only checks the branch out again (#1436)',async t=>{
  for(const left of ['under way','forgotten'] as const){
    const {repo,git,commit,candidate}=repository(t);
    commit({x:'0\n'});commit({x:'1\n'});const base=commit({x:'2\n'}),made=candidate({y:'delivered\n'});
    git('bisect','start');git('bisect','bad');git('bisect','good','HEAD~2');
    if(left==='forgotten')git('checkout','-q','main');
    await new GitDelivery().publish({repo,target:'main'},made,base);
    git('bisect','reset');
    assert.deepEqual([git('rev-parse','HEAD'),git('symbolic-ref','HEAD'),git('status','--porcelain'),git('rev-parse','main')],[made,'refs/heads/main','',made]);
  }
});

test('a rebase in a worktree whose folder was deleted stops no delivery, one in a locked worktree does (#1436)',async t=>{
  const {root,repo,git,commit}=repository(t),work=join(root,'gone');
  commit({x:'0\n'});git('switch','-q','-c','child');commit({x:'child\n'});
  git('switch','-q','main');const base=commit({x:'main\n'});
  git('switch','-q','-c','candidate');const made=commit({y:'delivered\n'});
  git('worktree','add','-q',work,'main');
  assert.notEqual(spawnSync('git',['-C',work,'rebase','child'],{windowsHide:true}).status,0);
  git('worktree','lock',work);rmSync(work,{recursive:true});
  await assert.rejects(new GitDelivery().publish({repo,target:'main'},made,base),/A Git rebase of main is under way/);
  git('worktree','unlock',work);
  await new GitDelivery().publish({repo,target:'main'},made,base);
  assert.equal(git('rev-parse','main'),made);
});

test('a rebase of another branch stops no delivery (#1436)',async t=>{
  const {repo,git,commit}=repository(t);
  commit({x:'0\n'});git('switch','-q','-c','mine');commit({x:'mine\n'});
  git('switch','-q','main');const base=commit({x:'main\n'});
  git('switch','-q','-c','candidate');const made=commit({y:'delivered\n'});
  git('switch','-q','mine');
  assert.notEqual(spawnSync('git',['-C',repo,'rebase','main'],{windowsHide:true}).status,0);
  await new GitDelivery().publish({repo,target:'main'},made,base);
  assert.equal(git('rev-parse','main'),made);
});

const before:Files={'kept/file':'1\n','gone/deep/file':'1\n','x.js':'1\n','was-file':'1\n','was-folder/a':'1\n'};
const after:Files={'kept/file':'2\n','gone/deep/file':null,'x.js':'2\n','was-file':null,'was-file/b':'2\n','was-folder/a':null,'was-folder':'2\n','new/one':'2\n'};

test('a file that Git could not delete stops the delivery, and the folder is as it was (#1439)',async t=>{
  const {repo,git,commit,candidate}=repository(t);
  const base=commit(before),made=candidate(after),was=state(git,repo),delivery=new FailingGit();
  delivery.tamper=()=>{mkdirSync(join(repo,'gone/deep'),{recursive:true});writeFileSync(join(repo,'gone/deep/file'),'1\n');};
  await assert.rejects(delivery.publish({repo,target:'main'},made,base),(error:Error)=>{
    assert.ok(error instanceof TargetObstructed,error.stack);
    assert.match(error.message,/nothing was delivered\. These files could not be deleted: "gone\/deep\/file"\. Its files are as they were before\./);
    return true;
  });
  assert.deepEqual(state(git,repo),was);
  await new GitDelivery().publish({repo,target:'main'},made,base);
  assert.deepEqual([git('rev-parse','main'),git('status','--porcelain')],[made,'']);
});

test('a folder without write permission: neither a deletion nor a change is half delivered (#1439)',
  {skip:process.platform==='win32'&&'Uses POSIX folder rights'||process.getuid?.()===0&&'root ignores folder rights'},async t=>{
  for(const value of [null,'2\n']){
    const {repo,git,commit,candidate}=repository(t);
    const base=commit({'locked/file':'1\n','x.js':'1\n'}),made=candidate({'locked/file':value,'x.js':'2\n'}),was=state(git,repo);
    mkdirSync(join(repo,'locked'),{recursive:true});
    chmodSync(join(repo,'locked'),0o555);
    try{
      await assert.rejects(new GitDelivery().publish({repo,target:'main'},made,base),/locked\/file.*Its files are as they were before/s);
      assert.deepEqual(state(git,repo),was);
    }finally{chmodSync(join(repo,'locked'),0o755);}
    await new GitDelivery().publish({repo,target:'main'},made,base);
    assert.deepEqual([git('rev-parse','main'),git('status','--porcelain')],[made,'']);
  }
});

test('what the owner saves while a failed delivery is undone stays (#1439)',async t=>{
  const {repo,git,commit,candidate}=repository(t);
  const base=commit(before),made=candidate(after),delivery=new FailingGit();
  delivery.tamper=()=>{writeFileSync(join(repo,'x.js'),'mine\n');writeFileSync(join(repo,'new/one'),'mine too\n');throw Object.assign(Error('stopped'),{stderr:'error: disk full'});};
  await assert.rejects(delivery.publish({repo,target:'main'},made,base),/disk full\. These files there may still differ from before, so compare them with git diff: "new\/one", "x\.js"/);
  assert.equal(git('rev-parse','main'),base);
  assert.deepEqual(folder(repo),{...before,'x.js':'mine\n','new/one':'mine too\n'});
});

test('whichever Git step of a delivery fails, before or after its effect, the folder holds one whole version (#1439)',async t=>{
  const count=async()=>{
    const {repo,commit,candidate}=repository(t),base=commit(before),made=candidate(after),delivery=new FailingGit();
    await delivery.publish({repo,target:'main'},made,base);
    return delivery.steps;
  };
  const steps=await count(),results:string[]=[];
  assert.ok(steps.length>10,steps.join('\n'));
  await Promise.all([0,1,2,3].map(async lane=>{
    for(let index=lane;index<steps.length*2;index+=4){
      const {repo,git,commit,candidate}=repository(t),base=commit(before),made=candidate(after),delivery=new FailingGit();
      delivery.failAt=index>>1;delivery.after=index%2===1;
      const was=state(git,repo),label=`step ${index>>1} ${delivery.after?'after':'before'} its effect: ${steps[index>>1]}`;
      const failed=await delivery.publish({repo,target:'main'},made,base).then(()=>false,()=>true),now=state(git,repo);
      if(now.main===base){assert.ok(failed,label);assert.deepEqual(now,was,label);results.push('kept');}
      // Reported as failed or not, a target that moved goes with its complete files.
      else{assert.equal(now.main,made,label);assert.equal(now.status,'',label);results.push('delivered');}
    }
  }));
  assert.ok(results.includes('kept')&&results.includes('delivered'),results.join());
});

// Everything here is valid in Git. A delivery either lands whole or leaves everything as it was.
const links=process.platform!=='win32';
const shapes:Record<string,{init?:string[];config?:Record<string,string>;base:Files;next:Files;prepare?:(tools:ReturnType<typeof repository>)=>void}>={
  'names with spaces, quotes and other letters':{base:{'a b/ü é.txt':'1\n',"it's [x]{y}.txt":'1\n','日本/語.txt':'1\n','-dash':'1\n','#hash':'1\n'},
    next:{'a b/ü é.txt':'2\n',"it's [x]{y}.txt":null,'日本/語.txt':'2\n','-dash':null,'#hash':'2\n','-new':'2\n','%TEMP%.txt':'2\n'}},
  ...links?{'names only Linux allows, links and execute bits':{base:{'new\nline':'1\n','tab\tname':'1\n','quote".txt':'1\n','glob*?':'1\n','back\\slash':'1\n',link:{link:'target'},dir:{link:'.'},'run.sh':'1\n'},
    next:{'new\nline':'2\n','tab\tname':null,'quote".txt':null,'glob*?':'2\n','back\\slash':null,link:{link:'elsewhere'},dir:null,'dir/file':'2\n','run.sh':{mode:0o755,text:'1\n'}}}}:{},
  'a file that becomes a folder and the reverse':{base:{a:'1\n','b/c':'1\n','b/d/e':'1\n'},next:{a:null,'a/x/y':'2\n','b/c':null,'b/d/e':null,b:'2\n'}},
  'only the case of a name changes':{base:{'Readme.md':'1\n','Dir/a':'1\n'},next:{'Readme.md':null,'README.md':'2\n','Dir/a':null,'dir/a':'1\n'}},
  'Windows line ends kept by attributes':{config:{'core.autocrlf':'true'},base:{'.gitattributes':'*.bat text eol=crlf\r\n*.bin -text\r\n','run.bat':'one\r\ntwo\r\n','raw.bin':'a\r\nb\n','x.txt':'1\r\n'},
    next:{'run.bat':'one\r\nthree\r\n','raw.bin':'b\n','x.txt':'2\r\n'}},
  'new line-end rules with the files they change':{base:{'.gitattributes':'# none\n','x.txt':'1\n','d/y.txt':'1\n'},next:{'.gitattributes':'*.txt text eol=crlf\n','x.txt':'2\n','d/y.txt':'2\n'}},
  'a SHA-256 repository':{init:['--object-format=sha256'],base:{x:'1\n',y:'1\n'},next:{x:'2\n',y:null,z:'2\n'}},
  'packed branches and an unborn neighbour':{base:{x:'1\n',y:'1\n'},next:{x:'2\n',y:null},prepare:({git})=>{git('pack-refs','--all','--prune');git('gc','-q');}},
  'an empty commit':{base:{x:'1\n'},next:{}},
  'the first file and the last file':{base:{},next:{x:'2\n'}},
  'everything deleted':{base:{x:'1\n','y/z':'1\n'},next:{x:null,'y/z':null}},
  'files that attributes, ignore rules and hooks touch':{base:{'.gitignore':'*.log\n!keep.log\n','keep.log':'1\n','forced.log':'1\n','.gitattributes':'* text=auto\n'},
    next:{'.gitignore':'*\n','keep.log':'2\n','forced.log':null,'other.log':'2\n'},
    prepare:({repo})=>{for(const hook of ['post-checkout','post-merge','reference-transaction'])writeFileSync(join(repo,'.git','hooks',hook),hook==='reference-transaction'?'#!/bin/sh\nexit 0\n':'#!/bin/sh\nexit 1\n',{mode:0o755});}},
  'large and empty files':{base:{big:'1'.repeat(3_000_000),empty:''},next:{big:'2'.repeat(3_000_000),empty:'2\n',other:''}},
};
for(const [name,{init,config={},base:files,next,prepare}] of Object.entries(shapes))
  test('a delivery lands whole or not at all: '+name,async t=>{
    const tools=repository(t,init),{repo,git,commit,candidate}=tools;
    for(const [key,value] of Object.entries(config))git('config',key,value);
    const base=commit(files),made=candidate(next);
    prepare?.(tools);
    git('reset','-q','--hard');
    const was=state(git,repo),project={repo,target:'main'};
    assert.equal(was.status,'');
    const stopped=new FailingGit();
    stopped.tamper=()=>{throw Object.assign(Error('stopped'),{stderr:'error: injected failure'});};
    await assert.rejects(stopped.publish(project,made,base),/Its files are as they were before/);
    assert.deepEqual(state(git,repo),was);
    await new GitDelivery().publish(project,made,base);
    const landed=state(git,repo);
    assert.deepEqual([landed.main,landed.status],[made,'']);
    // The same files as a fresh checkout of the candidate.
    const fresh=join(tools.root,'fresh');
    git('-c','core.hooksPath='+join(tools.root,'none'),'worktree','add','-q','--detach',fresh,made);
    assert.deepEqual(landed.files,folder(fresh));
  });

test('a sparse checkout and a submodule take part in a delivery without false alarms',async t=>{
  const {root,repo,git,commit}=repository(t),library=join(root,'library');
  spawnSync('git',['clone','-q',repo,library],{windowsHide:true});
  for(const args of [['config','user.name','F'],['config','user.email','f@example.invalid'],['commit','-q','--allow-empty','-m','one']])spawnSync('git',['-C',library,...args],{windowsHide:true});
  const pin=spawnSync('git',['-C',library,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).stdout.trim();
  commit({'in/a':'1\n','in/b':'1\n','out/a':'1\n','out/b':'1\n'});
  git('update-index','--add','--cacheinfo',`160000,${pin},module`);git('commit','-q','-m','submodule');
  const base=git('rev-parse','HEAD');
  git('switch','-q','-c','candidate');
  git('rm','-q','--cached','module');
  for(const name of ['in/a','out/a'])writeFileSync(join(repo,name),'2\n');
  rmSync(join(repo,'in/b'));rmSync(join(repo,'out/b'));git('add','-A','in','out');git('commit','-q','-m','candidate');
  const made=git('rev-parse','HEAD');
  git('switch','-q','main');
  git('sparse-checkout','set','in');
  const was=state(git,repo),stopped=new FailingGit();
  stopped.tamper=()=>{throw Error('stopped');};
  await assert.rejects(stopped.publish({repo,target:'main'},made,base),/Its files are as they were before/);
  assert.deepEqual(state(git,repo),was);
  await new GitDelivery().publish({repo,target:'main'},made,base);
  assert.deepEqual([git('rev-parse','main'),git('status','--porcelain'),readFileSync(join(repo,'in/a'),'utf8'),existsSync(join(repo,'in/b')),existsSync(join(repo,'out/a'))],[made,'','2\n',false,false]);

});

test('random changes of random files land whole or not at all, whichever step fails and whatever the owner saves meanwhile',{timeout:600_000},async t=>{
  const seed=Number(process.env.CRUCIBLE_PROPERTY_SEED??1439),ends={kept:0,delivered:0,edited:0};
  await Promise.all([0,1,2,3].map(async lane=>{
    for(let index=lane;index<32;index+=4){
      const random=generator(seed*1000+index),label=`seed ${seed}, case ${index}`,{repo,git,commit,candidate}=repository(t);
      // Names that are a file on one side and a folder on the other, and names that differ little.
      const names=['a','a/b','a/b/c','a b','d/é','d/e','d','-x','.gitattributes','.gitignore','n','n.txt','m/.gitattributes','m/n.txt'];
      const tree=():Files=>{
        const files:Files={};
        for(const name of random.shuffle(names).slice(0,2+random.int(8))){
          if(Object.keys(files).some(other=>other.startsWith(name+'/')||name.startsWith(other+'/')))continue;
          files[name]=name.endsWith('.gitattributes')?random.pick(['* text=auto\n','*.txt text eol=crlf\n','# none\n']):name==='.gitignore'?random.pick(['*\n','n*\n','!a\n']):random.pick(['','1\n','2\n','no end','1\n2\n']);
        }
        return files;
      };
      if(random.int(2)){git('config','core.autocrlf',random.pick(['true','false']));git('config','core.eol','crlf');}
      const first=tree(),second=tree(),base=commit(first);
      const made=candidate({...Object.fromEntries(Object.keys(first).filter(name=>!(name in second)).map(name=>[name,null])),...second});
      // Written again by Git, so that every file has the line ends of a checkout.
      for(const name of Object.keys(first))rmSync(join(repo,name),{force:true});
      git('reset','-q','--hard');
      const was=state(git,repo),delivery=new FailingGit(),edit=random.int(3)===0?random.pick(Object.keys(second)):undefined;
      delivery.failAt=edit?-1:random.int(30);delivery.after=random.int(2)===1;
      if(edit)delivery.tamper=()=>{writeFileSync(join(repo,edit),'the owner saved this\n');throw Error('stopped');};
      await delivery.publish({repo,target:'main'},made,base).catch(()=>{});
      const now=state(git,repo);
      if(edit&&now.files[edit]==='the owner saved this\n'){
        // Only that file, and what its name has to replace, can differ.
        assert.equal(now.main,base,label);ends.edited++;
        const apart=(files:Record<string,string>)=>Object.fromEntries(Object.entries(files).filter(([name])=>name!==edit&&!name.startsWith(edit+'/')&&!edit.startsWith(name+'/')));
        // With other rules for line ends, which the owner just saved, Git writes the same files with other line ends.
        const text=(files:Record<string,string>)=>edit.endsWith('.gitattributes')?Object.fromEntries(Object.entries(files).map(([name,value])=>[name,value.replaceAll('\r\n','\n')])):files;
        assert.deepEqual(text(apart(now.files)),text(apart(was.files)),label);
      }else if(now.main===base){assert.deepEqual(now,was,label);ends.kept++;}
      else{assert.deepEqual([now.main,now.status],[made,''],label);ends.delivered++;}
    }
  }));
  assert.ok(ends.kept>2&&ends.delivered>2&&ends.edited>2,JSON.stringify(ends));
});

/** Makes one Git step of everything in this process fail, and counts the steps. */
function failingSteps(t:TestContext){
  const control={steps:0,failAt:-1,after:false},{commandRaw,commandWith}=GitDelivery.prototype;
  const step=async<T>(run:()=>Promise<T>)=>{
    const fails=control.steps++===control.failAt,failure=()=>Object.assign(Error('injected failure'),{stderr:'error: injected failure\n',code:128});
    if(fails&&!control.after)throw failure();
    const value=await run();
    if(fails)throw failure();
    return value;
  };
  t.mock.method(GitDelivery.prototype,'commandRaw',function(this:GitDelivery,...args:Parameters<typeof commandRaw>){return step(()=>commandRaw.apply(this,args));});
  t.mock.method(GitDelivery.prototype,'commandWith',function(this:GitDelivery,...args:Parameters<typeof commandWith>){return step(()=>commandWith.apply(this,args));});
  return control;
}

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
