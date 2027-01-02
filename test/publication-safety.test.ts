import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {changeImpact} from '../src/checks/change-impact.ts';
import {GitDelivery,TargetObstructed,UncommittedChangesError} from '../src/project/git.ts';
import {generator} from './properties.ts';
import {prepareProject} from '../src/project/startup.ts';
import {FactoryStore} from '../src/store.ts';
import {repository,folder,state,FailingGit,type Files} from './publication-fixture.ts';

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
  ...Object.fromEntries(['none','all'].map((ignore):[string,(typeof shapes)[string]]=>['submodules with the setting ignore = '+ignore,{config:{'diff.ignoreSubmodules':ignore},
    base:{'.gitmodules':['moved','gone','turned'].map(name=>`[submodule "${name}"]\n\tpath = ${name}\n\turl = ./${name}\n\tignore = ${ignore}\n`).join(''),moved:{pin:'1'.repeat(40)},gone:{pin:'1'.repeat(40)},turned:{pin:'1'.repeat(40)},x:'1\n'},
    next:{moved:{pin:'2'.repeat(40)},gone:null,turned:'2\n',come:{pin:'1'.repeat(40)}}}])),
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
    assert.equal(git('write-tree'),git('rev-parse',made+'^{tree}'));
    // The same files as a fresh checkout of the candidate.
    const fresh=join(tools.root,'fresh');
    git('-c','core.hooksPath='+join(tools.root,'none'),'worktree','add','-q','--detach',fresh,made);
    assert.deepEqual(landed.files,folder(fresh));
    // The checks are chosen by what really changed, whatever the repository hides from a person's own git diff (#1440).
    const entries=(commit:string)=>new Map(git('ls-tree','-r','-z',commit).split('\0').filter(Boolean).map(entry=>[entry.slice(entry.indexOf('\t')+1),entry]));
    const [was1,now1]=[entries(base),entries(made)],differ=[...new Set([...was1.keys(),...now1.keys()])].filter(path=>was1.get(path)!==now1.get(path));
    const {files:seen}=await changeImpact(new GitDelivery(),repo,base,made);
    assert.deepEqual(seen.flatMap(file=>file.previousPath?[file.previousPath,file.path]:[file.path]).sort(),differ.sort());
  });

test('no comparison of two commits lets a repository hide its submodules (#1440)',()=>{
  // Each of these looks at a folder, one named file or Crucible's own repository, or lists Git commands without running them.
  const others=new Set(['init.ts','guard/guard-command-corpus.ts','install/changelog.ts','install/installer.ts','work/planning-source.ts']);
  const found:string[]=[],root=join(import.meta.dirname,'..','src');
  for(const name of readdirSync(root,{recursive:true,encoding:'utf8'})){
    if(!/\.(?:ts|mjs)$/.test(name))continue;
    const text=readFileSync(join(root,name),'utf8');
    for(const match of text.matchAll(/(?<=[[(, ])'(?:diff|diff-tree|diff-index)'(?=,)/g)){
      const call=text.slice(match.index,text.indexOf(')',match.index)),file=name.replaceAll('\\','/');
      if(others.has(file))continue;
      if(call.includes('--ignore-submodules=none')||call.includes('...options')||call.includes('--diff-filter=U'))continue;
      found.push(file+' '+call.replace(/\s+/g,' ').slice(0,90));
    }
  }
  assert.deepEqual(found,[]);
});

test('a submodule that moved without a commit is an uncommitted change, whatever the repository hides (#1440)',async t=>{
  for(const ignore of ['none','all']){
    const {root,repo,git,commit}=repository(t),library=join(root,'library');
    spawnSync('git',['clone','-q',repo,library],{windowsHide:true});
    const at=(folder:string,...args:string[])=>{const result=spawnSync('git',['-C',folder,...args],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);return result.stdout.trim();};
    at(library,'config','user.name','F');at(library,'config','user.email','f@example.invalid');at(library,'commit','-q','--allow-empty','-m','one');
    commit({x:'1\n'});
    git('-c','protocol.file.allow=always','submodule','--quiet','add',library,'module');
    git('config','-f','.gitmodules','submodule.module.ignore',ignore);git('config','diff.ignoreSubmodules',ignore);
    git('add','.gitmodules');git('commit','-q','-m','submodule');
    const head=git('rev-parse','HEAD'),delivery=new GitDelivery();
    assert.equal(await delivery.candidate(repo),head);
    // What a build leaves in the submodule is no change, as it is none in the project itself.
    writeFileSync(join(repo,'module','built'),'1');
    assert.equal(await delivery.candidate(repo),head);
    rmSync(join(repo,'module','built'));
    at(join(repo,'module'),'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','--allow-empty','-m','two');
    await assert.rejects(delivery.candidate(repo),UncommittedChangesError);
  }
});

const everything=(git:(...args:string[])=>string,repo:string)=>({...state(git,repo),refs:git('for-each-ref','--format=%(refname) %(objectname) %(symref)'),head:git('symbolic-ref','--no-recurse','HEAD')});
test('a target that is only another name for a branch is refused and nothing moves (#1437)',async t=>{
  for(const when of ['from the start','while the delivery runs'] as const)for(const at of ['main','other'] as const){
    const {root,repo,git,commit,candidate}=repository(t),base=commit({'x.js':'1\n'}),made=candidate({'x.js':'2\n'}),delivery=new FailingGit();
    git('branch','other');
    const alias=()=>git('symbolic-ref','refs/heads/release','refs/heads/'+at);
    if(when==='from the start')alias();
    else{
      git('branch','release');
      const ancestor=delivery.checkedOutTarget.bind(delivery);
      delivery.checkedOutTarget=async project=>{const path=await ancestor(project);git('update-ref','--no-deref','-d','refs/heads/release');alias();return path;};
    }
    const was=when==='from the start'?everything(git,repo):undefined;
    if(was){
      // Said when the project starts, not after its work is done.
      const store=new FactoryStore(join(root,'factory.sqlite'));
      try{
        writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'release',checks:[{name:'test',executable:'node',args:['test.js']}]}));
        await assert.rejects(prepareProject(repo,store),/The target branch release is only another name for/);
      }finally{store.close();rmSync(join(repo,'crucible.json'));}
    }
    await assert.rejects(delivery.publish({repo,target:'release'},made,base),new RegExp(`The target branch release is only another name for ${at}\\. Choose the branch itself as the target\\.|release.*symbolic|regular ref`),when+' '+at);
    if(was)assert.deepEqual(everything(git,repo),was);
    assert.deepEqual([git('rev-parse','main'),git('rev-parse','other'),git('symbolic-ref','refs/heads/release'),git('status','--porcelain')],[base,base,'refs/heads/'+at,'']);
  }
});

test('a folder that has the target checked out under another name gets the delivered files (#1437)',async t=>{
  const {repo,git,commit,candidate}=repository(t),base=commit({'x.js':'1\n'}),made=candidate({'x.js':'2\n'});
  git('symbolic-ref','refs/heads/release','refs/heads/main');git('switch','-q','release');
  await new GitDelivery().publish({repo,target:'main'},made,base);
  assert.deepEqual([git('rev-parse','main'),git('status','--porcelain'),readFileSync(join(repo,'x.js'),'utf8')],[made,'','2\n']);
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

test('random changes of random files land whole or not at all, whichever step fails and whatever the owner saves meanwhile',{timeout:840_000},async t=>{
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
