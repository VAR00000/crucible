import '../require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {asyncLocalStorage} from '@temporalio/activity';
import {GitDelivery} from '../../src/project/git.ts';
import {reconcileAmendedPublication} from '../../src/temporal/activities.mjs';

// #946 (day-in-the-life seed 2807601974): the owner answered a revoked-decision hold while another goal held the repository's
// publication slot. The amended ticket read that goal's reservation as its own interrupted publication and ended Blocked with
// "Amendment cannot reconcile unrelated publication ownership". Another goal's publication is not this ticket's to reconcile.
test('an amended ticket resumes while another goal holds the publication slot, and leaves that reservation alone',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-amended-publication-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  await git.command(root,'init','-b','main',repo);
  await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'target.txt'),'original');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const base=await git.command(repo,'rev-parse','HEAD');
  const route={state:join(root,'state'),admission:'temporal',attempt:'attempt-1'};
  const other=join(root,'goals','other','outcome');
  const reservation={state:other,owner:{workflowId:'other/outcome/first',runId:'run-other'},
    effect:{kind:'temporal-delivery',invocation:'other-developer',candidate:base,base,
      publication:{id:'other-developer-publication',directory:other+'-publication'}}};
  const directory=realpathSync.native(await git.command(repo,'rev-parse','--path-format=absolute','--git-common-dir'));
  const database=new DatabaseSync(join(directory,'herdr-factory-owner.sqlite'));
  const document=JSON.stringify({...reservation,route});
  try{
    database.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
    database.prepare('INSERT INTO ownership VALUES (1,?)').run(document);
  }finally{database.close();}
  const owner={id:'mine-developer',directory:join(root,'goals','mine','outcome'),cwd:repo};
  const review={project:{id:'sample',repo,target:'main'},base,temporalRoute:route,priorOwners:[]};
  const context={cancellationSignal:new AbortController().signal,heartbeat(){}};
  const reconciled=await asyncLocalStorage.run(context,()=>reconcileAmendedPublication(owner,review));
  assert.deepEqual(reconciled,{base},'nothing of this ticket was published, so it resumes on its own base');
  const after=new DatabaseSync(join(directory,'herdr-factory-owner.sqlite'),{readOnly:true});
  try{assert.equal(after.prepare('SELECT document FROM ownership WHERE id=1').get().document,document,'the other goal keeps its reservation');}
  finally{after.close();}
});
