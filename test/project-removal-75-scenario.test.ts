import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {cliDouble,fixtureGit} from './superagent-fixture.ts';

// The #75 production scenario: a compiled project is archived after its goals finished, its assignment worktrees hold only ignored bin/ and obj/,
// the owner opens Remove project in the dashboard, reads the preview, ticks the one checkbox and removes it. The dashboard action runs the same
// code as the real server (performAction), and the CLI is the real crucible process; a goal that finished is read without Temporal.
test('public #75 scenario: archived compiled project, finished goals, worktrees with only ignored bin/ and obj/: preview, tick the box, remove',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-75-scenario-'));
  const {repo}=fixtureGit(state);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-c','user.name=F','-c','user.email=f@example.invalid','-C',repo,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  writeFileSync(join(repo,'App.cs'),'class App{}');writeFileSync(join(repo,'.gitignore'),'bin/\nobj/\n');
  git('add','App.cs','.gitignore');git('commit','-m','App');
  const project={id:'compiled-app',repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{try{store.close();}catch{/* Closed by the test. */}rmSync(state,{recursive:true,force:true});});
  store.registerProject(project);
  const worktrees:string[]=[];
  for(const name of ['one','two']){
    const intake=store.createIntake(project.id,'Build '+name,{project,backend:null});
    store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date().toISOString()});
    const assignment='assignment-'+name,path=join(state,'worktrees',assignment,'work');
    mkdirSync(join(state,'native',intake.id,'artifacts','run',assignment),{recursive:true});
    mkdirSync(join(state,'worktrees',assignment),{recursive:true});
    git('worktree','add','-b','factory/'+assignment,path,'main');
    for(const dir of ['bin/Debug/net8.0','obj/Debug'])mkdirSync(join(path,dir),{recursive:true});
    writeFileSync(join(path,'bin','Debug','net8.0','App.dll'),'built');writeFileSync(join(path,'obj','Debug','App.cache'),'built');
    worktrees.push(path);
  }
  const {setArchived}=await import('../src/dashboard-archive.ts');
  setArchived(state,project.id,true);
  store.close();

  // The CLI preview: the build output is what stands in the way, and it names the flag.
  const run=cliDouble(state,{},undefined);
  const dry=run(['project','remove',project.id,'--dry-run','--json']);
  assert.equal(dry.status,0,dry.stderr);
  const preview=JSON.parse(dry.stdout);
  assert.equal(preview.project.archived,true);
  assert.deepEqual(preview.blocking,[]);
  assert.deepEqual(preview.unlanded,[]);
  assert.deepEqual(preview.removes.dirty,[]);
  assert.deepEqual(preview.removes.leftovers.map((item:{path:string})=>item.path).sort(),[...worktrees].sort());
  assert.ok(preview.removes.bytes>0);

  // The dashboard's preview endpoint and the dialog's two steps: refused until the box is ticked, then removed.
  const {performAction}=await import('../src/dashboard-actions.ts');
  const unticked=await performAction(state,{kind:'remove-project',project:project.id,confirm:project.id},{busy:()=>undefined});
  assert.equal(unticked.ok,false);
  assert.match(unticked.message,/untracked or ignored files/);
  assert.ok(worktrees.every(path=>existsSync(join(path,'bin','Debug','net8.0','App.dll'))),'nothing was removed by the refusal');
  const ticked=await performAction(state,{kind:'remove-project',project:project.id,confirm:project.id,discardUnlanded:true},{busy:()=>undefined});
  assert.equal(ticked.ok,true,ticked.message);
  assert.ok(worktrees.every(path=>!existsSync(path)),'the worktrees and their build output are gone');
  assert.equal(git('branch','--list','factory/*').trim(),'');
  assert.equal(existsSync(join(repo,'App.cs')),true,'the repository is untouched');
  const after=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{assert.deepEqual(after.projects().map(item=>item.id),[]);}finally{after.close();}
  assert.equal(run(['project','remove',project.id,'--confirm',project.id]).status,1,'the CLI agrees it is gone');
});
