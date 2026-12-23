import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {inspectWorkerJob,launchContainedProcess,readProcessIdentity} from '../src/platform/windows-job.ts';
import {deliverSkillFreshnessNotice,evaluateSkillFreshness,inspectUpstream,runSkillFreshness,selectedSkillFiles,shouldStartSkillFreshnessCheck,skillBundleIdentity,skillFreshnessDirectory,startSkillFreshnessCheck,type SkillSnapshot} from '../src/superagent/skill-freshness.ts';

const snap=(revision:string,files:Record<string,Record<string,string>>,catalog:string[]=['alpha']) : SkillSnapshot=>({revision,files,catalog});
async function settleFixtureBeforeCleanup(root:string,release:()=>void,pending:Promise<unknown>[]):Promise<boolean>{
 release();let timeout:NodeJS.Timeout|undefined;const settled=await Promise.race([Promise.allSettled(pending).then(()=>true),new Promise<boolean>(resolve=>timeout=setTimeout(()=>resolve(false),5000))]);if(timeout)clearTimeout(timeout);
 if(settled)rmSync(root,{recursive:true,force:true});else process.stderr.write(`Preserving freshness fixture because asynchronous work did not settle: ${root}\n`);return settled;
}

test('identical bundled bytes at a different upstream commit stay current',()=>{
  const report=evaluateSkillFreshness({pin:'pin',selected:{alpha:{'SKILL.md':'a','support.md':'s'}},baseline:snap('pin',{alpha:{'SKILL.md':'a','support.md':'s'}}),latest:snap('release',{alpha:{'SKILL.md':'a','support.md':'s'},unrelated:{'SKILL.md':'x'}})});
  assert.equal(report.status,'current');assert.equal(report.changeSet,null);assert.deepEqual(report.changed,[]);
});

test('distinct relevant blob identities produce distinct change sets regardless of release label',()=>{
  const baseline=snap('pin',{alpha:{'SKILL.md':'pinned'}}),selected={alpha:{'SKILL.md':'pinned'}};
  const first=evaluateSkillFreshness({pin:'pin',selected,baseline,latest:snap('release-one',{alpha:{'SKILL.md':'new-one'}})});
  const repeated=evaluateSkillFreshness({pin:'pin',selected,baseline,latest:snap('another-release-label',{alpha:{'SKILL.md':'new-one'}})});
  const second=evaluateSkillFreshness({pin:'pin',selected,baseline,latest:snap('release-two',{alpha:{'SKILL.md':'new-two'}})});
  assert.equal(first.changeSet,repeated.changeSet,'release labels do not affect relevant-content identity');
  assert.notEqual(first.changeSet,second.changeSet,'different immutable upstream blobs must not collide');
});

test('support file additions, removals, provenance changes and genuinely new skills are stable findings',()=>{
  const input={pin:'pin',selected:{alpha:{'SKILL.md':'a','support.md':'s'},beta:{'SKILL.md':'b'}},baseline:snap('pin',{alpha:{'SKILL.md':'a','support.md':'s'},beta:{'SKILL.md':'b'}},['alpha','beta','omitted']),latest:snap('release',{alpha:{'SKILL.md':'a','support.md':'new'},beta:{'SKILL.md':'b'},gamma:{'SKILL.md':'g'}},['alpha','beta','omitted','gamma']),provenance:{LICENSE:'old'},latestProvenance:{LICENSE:'new'}};
  const report=evaluateSkillFreshness(input);assert.equal(report.status,'changes');assert.deepEqual(report.changed,[{skill:'alpha',path:'support.md',kind:'changed',before:'s',after:'new'}]);
  assert.deepEqual(report.addedSkills,['gamma']);assert.deepEqual(report.changedProvenance,['LICENSE']);
  assert.equal(report.changeSet,evaluateSkillFreshness(input).changeSet);
});

test('an already-known but unbundled skill is not reported as new',()=>{
  const report=evaluateSkillFreshness({pin:'pin',selected:{alpha:{'SKILL.md':'a'}},baseline:snap('pin',{alpha:{'SKILL.md':'a'}},['alpha','omitted']),latest:snap('release',{alpha:{'SKILL.md':'a'}},['alpha','omitted'])});
  assert.deepEqual(report.addedSkills,[]);assert.equal(report.status,'current');
});

test('removed skill roots are reported explicitly without guessing a rename',()=>{
  const report=evaluateSkillFreshness({pin:'pin',selected:{alpha:{'SKILL.md':'a'}},baseline:snap('pin',{alpha:{'SKILL.md':'a'},old:{'SKILL.md':'old'}},['alpha','old']),latest:snap('release',{alpha:{'SKILL.md':'a'},replacement:{'SKILL.md':'old'}},['alpha','replacement'])});
  assert.deepEqual(report.removedSkills,['old']);assert.deepEqual(report.addedSkills,['replacement']);assert.equal(report.status,'changes');
});

test('latest stable annotated tag is resolved and an older stable release is reported without inferring an upgrade',async()=>{
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-api-')),manifest=join(root,'bundle.json');writeFileSync(manifest,JSON.stringify({skills:{alpha:[{path:'SKILL.md',blob:'a'.repeat(40)}]}}));
  let selectedCommit='c'.repeat(40);const calls:string[]=[],api={request:async(path:string)=>{calls.push(path);
    if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1.0.0'};
    if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1.0.0',object:{type:'tag',sha:'b'.repeat(40)}}];
    if(path.includes('/git/tags/'))return {object:{type:'commit',sha:selectedCommit}};
    if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:'a'.repeat(40)}]};
    if(path.includes('/contents/LICENSE'))return {type:'file',sha:'d'.repeat(40)};
    if(path.includes('/compare/'))return {status:'behind'};
    throw Error('Unexpected fixture request '+path);
  }};
  try{const result=await inspectUpstream({repo:'owner/repo',pin:'e'.repeat(40),manifestPath:manifest,fetcher:api});
    assert.equal(result.release,'v1.0.0');assert.equal(result.latest.revision,'c'.repeat(40));assert.equal(result.relationship,'release-behind-pin');
    assert.ok(calls.some(path=>path.includes('/git/tags/')),'annotated tags are dereferenced to commits');
    assert.equal(await result.isCurrent(),true);selectedCommit='f'.repeat(40);assert.equal(await result.isCurrent(),false,'a newer stable target fences the stale snapshot');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('malformed stable release responses and modified local bundled files are explicit failures',async()=>{
  await assert.rejects(inspectUpstream({repo:'owner/repo',pin:'a'.repeat(40),manifestPath:'unused',fetcher:{request:async()=>({tag_name:'v1',prerelease:true})}}),/No valid published stable/);
  await assert.rejects(inspectUpstream({repo:'owner/repo',pin:'a'.repeat(40),manifestPath:'unused',fetcher:{request:async()=>{throw Error('GitHub API 404: no published stable release');}}}),/404.*no published stable release/);
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-integrity-')),dir=join(root,'skills/third-party/matt-pocock/alpha');mkdirSync(dir,{recursive:true});
  const content='required skill\n',attribution='factory attribution\n';writeFileSync(join(dir,'SKILL.md'),content);writeFileSync(join(root,'skills/third-party/matt-pocock/LICENSE'),'license\n');writeFileSync(join(root,'skills/third-party/matt-pocock/README.md'),attribution);
  const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
  const manifest=join(root,'skills/third-party/matt-pocock/bundle.json');writeFileSync(manifest,JSON.stringify({revision:'a'.repeat(40),license:blob('license\n'),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
  try{assert.equal(selectedSkillFiles(manifest,root).alpha?.['SKILL.md'],blob(content));writeFileSync(join(dir,'SKILL.md'),'modified\n');assert.throws(()=>selectedSkillFiles(manifest,root),/Locally invalid pinned skill file/);
    writeFileSync(join(dir,'SKILL.md'),content);writeFileSync(join(root,'skills/third-party/matt-pocock/README.md'),'modified attribution');assert.throws(()=>selectedSkillFiles(manifest,root),/Locally invalid Matt Pocock attribution/);}
  finally{rmSync(root,{recursive:true,force:true});}
});

test('categorized upstream catalogs preserve complete skill inventories and report moves',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-categorized-catalog-')),manifest=join(root,'bundle.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const pin='a'.repeat(40),release='b'.repeat(40),definition='c'.repeat(40),support='d'.repeat(40);
  writeFileSync(manifest,JSON.stringify({skills:{alpha:[{path:'SKILL.md',blob:definition}]}}));
  let duplicate=false;
  const entry=(path:string,sha:string)=>({path,type:'blob',sha});
  const api={request:async(path:string)=>{
    if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'stable'};
    if(path.includes('/matching-refs/'))return [{ref:'refs/tags/stable',object:{type:'commit',sha:release}}];
    if(path.includes('/git/trees/'+pin))return {tree:[
      entry('skills/engineering/alpha/SKILL.md',definition),entry('skills/engineering/alpha/agents/openai.yaml',support)]};
    if(path.includes('/git/trees/'+release))return {tree:[
      entry('skills/productivity/alpha/SKILL.md',definition),entry('skills/productivity/alpha/agents/openai.yaml',support),
      entry('skills/engineering/beta/SKILL.md',definition),entry('skills/engineering/unlisted/notes.md',support),
      ...(duplicate?[entry('skills/engineering/alpha/SKILL.md',definition)]:[])]};
    if(path.includes('/contents/LICENSE'))return {type:'file',sha:support};
    if(path.includes('/compare/'))return {status:'ahead'};
    throw Error(path);
  }};
  const check=()=>inspectUpstream({pin,manifestPath:manifest,skillsRoot:'skills',catalogDepth:2,fetcher:api});
  const {baseline,latest}=await check();
  assert.deepEqual(baseline.files.alpha,{'SKILL.md':definition,'agents/openai.yaml':support});
  assert.deepEqual(latest.catalog,['alpha','beta']);
  const report=evaluateSkillFreshness({pin,selected:baseline.files,baseline,latest});
  assert.deepEqual(report.movedSkills,[{skill:'alpha',before:'skills/engineering/alpha',after:'skills/productivity/alpha'}]);
  assert.deepEqual(report.addedSkills,['beta']);
  assert.deepEqual(report.changed,[]);
  duplicate=true;
  await assert.rejects(check(),/ambiguous upstream skill root.+alpha/i);
});

test('upstream unavailability preserves a successful report for the same bundle',async()=>{
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-offline-')),install=join(root,'install'),state=join(root,'state'),skill=join(install,'skills/third-party/matt-pocock/alpha');mkdirSync(skill,{recursive:true});
  const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex'),content='alpha skill\n',license='MIT License\n';
  writeFileSync(join(skill,'SKILL.md'),content);mkdirSync(join(install,'skills/third-party/matt-pocock'),{recursive:true});writeFileSync(join(install,'skills/third-party/matt-pocock/LICENSE'),license);const attribution='source attribution\n';writeFileSync(join(install,'skills/third-party/matt-pocock/README.md'),attribution);
  const manifestText=JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}});writeFileSync(join(install,'skills/third-party/matt-pocock/bundle.json'),manifestText);
  const identity=skillBundleIdentity(install)!,prior={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),bundleIdentity:identity,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
  mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:identity,lastSuccess:prior,notifiedAvailability:'available',report:prior}));
  try{const result=await runSkillFreshness(state,install,()=>new Date('2026-11-12T01:00:00.000Z'),{request:async()=>{throw Error('offline');}});
    assert.equal(result.status,'unavailable');assert.equal(result.lastSuccess?.checkedAt,prior.checkedAt);assert.equal(JSON.parse(readFileSync(join(state,'freshness.json'),'utf8')).lastSuccess.checkedAt,prior.checkedAt);
    const notices:string[]=[];await deliverSkillFreshnessNotice(state,async message=>{notices.push(message);});assert.match(notices[0]! ,/currently unavailable/);assert.equal(await deliverSkillFreshnessNotice(state,async message=>{notices.push(message);}),false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('malformed upstream LICENSE blob identities are unavailable and preserve prior success',async()=>{
 for(const malformed of ['baseline','release','valid-release-change']){
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-license-identity-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),skill=join(base,'alpha'),state=join(root,'state');
  mkdirSync(skill,{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
  writeFileSync(join(skill,'SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
  const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
  const baselineLicense=blob(license),releaseLicense=malformed==='release'?'not-a-git-sha':malformed==='valid-release-change'?'f'.repeat(40):blob(license);
  writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:baselineLicense,readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
  const identity=skillBundleIdentity(install)!,prior={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),bundleIdentity:identity,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
  mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:identity,lastSuccess:prior,report:prior}));
  const api={request:async(path:string)=>{
   if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1.0.0'};
   if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1.0.0',object:{type:'commit',sha:'c'.repeat(40)}}];
   if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
   if(path.includes('/contents/LICENSE'))return {type:'file',sha:path.includes('?ref=')&&path.endsWith('a'.repeat(40))?(malformed==='baseline'?'not-a-git-sha':baselineLicense):releaseLicense};
   if(path.includes('/compare/'))return {status:'ahead'};
   throw Error(`Unexpected upstream request ${path}`);
  }};
  try{
   const report=await runSkillFreshness(state,install,()=>new Date('2026-11-12T01:00:00.000Z'),api);
   const expected=malformed==='valid-release-change'?'changes':'unavailable';
   assert.equal(report.status,expected,`${malformed} LICENSE identity has truthful provenance classification`);
   if(expected==='unavailable'){
    assert.equal(report.changeSet,null,'invalid provenance cannot define a verified change set');
    assert.equal(report.lastSuccess?.checkedAt,prior.checkedAt,'the prior successful report remains available');
   }else{
    assert.ok(report.changeSet,'valid changed provenance remains a reportable change');
    assert.deepEqual(report.changedProvenance,['LICENSE']);
   }
   const saved=JSON.parse(readFileSync(join(state,'freshness.json'),'utf8'));
   assert.equal(saved.report.status,expected);
   if(expected==='unavailable')assert.equal(saved.lastSuccess.checkedAt,prior.checkedAt);
  }finally{rmSync(root,{recursive:true,force:true});}
 }
});

test('only a human chat launch starts a check and persisted notices deduplicate changes and unavailable transitions',async()=>{
  assert.equal(shouldStartSkillFreshnessCheck('chat',[]),true);assert.equal(shouldStartSkillFreshnessCheck('chat',['--plain']),true);
  for(const command of ['run','watch','status','open','skill-freshness-check'])assert.equal(shouldStartSkillFreshnessCheck(command,[]),false);
  assert.equal(shouldStartSkillFreshnessCheck('run',['--internal-runner']),false);
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-notice-'));
  const report={status:'changes',changeSet:'changeset-1',changed:[],addedSkills:[],removedSkills:[],changedProvenance:[]};
  try{
    writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'pin',report,notifiedAvailability:'available'}));
    const notices:string[]=[];await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);});assert.match(notices[0]!,/changes found/);assert.equal(await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);}),false);
    writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'pin',report:{...report,changeSet:'changeset-2'},notifiedAvailability:'available',notifiedChangeSet:'changeset-1'}));
    await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);});assert.match(notices.at(-1)!,/changes found/);
    const unavailable={status:'unavailable',changeSet:null,changed:[],addedSkills:[],removedSkills:[],changedProvenance:[]};
    writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'pin',report:unavailable,notifiedAvailability:'available'}));
    await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);});assert.match(notices.at(-1)!,/currently unavailable/);assert.equal(await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);}),false);
    writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'pin',report:{...report,status:'current',changeSet:null},notifiedAvailability:'available',notifiedChangeSets:['changeset-1','changeset-2']}));
    assert.equal(await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);}),false);
    writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'pin',report:unavailable,notifiedAvailability:'available'}));
    await deliverSkillFreshnessNotice(root,async message=>{notices.push(message);});assert.match(notices.at(-1)!,/currently unavailable/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('freshness state is shared by repositories of one installation and isolated from another installation',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-freshness-install-')),first=join(root,'runtime-a'),second=join(root,'runtime-b');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(first);mkdirSync(second);
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=join(root,'appdata');
  try{
    const firstRecord=skillFreshnessDirectory(join(root,'project-1'),first);
    assert.equal(skillFreshnessDirectory(join(root,'project-2'),first),firstRecord);
    assert.notEqual(skillFreshnessDirectory(join(root,'project-1'),second),firstRecord);
  }finally{
    if(previous===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
  }
});

test('a new outage after recovery gets a new notice while repeated offline checks stay quiet',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-recovery-')),install=join(root,'install'),state=join(root,'state');
 const base=join(install,'skills/third-party/matt-pocock'),skill=join(base,'alpha');mkdirSync(skill,{recursive:true});
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
 const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
 writeFileSync(join(skill,'SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 let offline=false;
 const api={request:async(path:string)=>{
  if(offline)throw Error('offline');
  if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};
  if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];
  if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
  if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};
  if(path.includes('/compare/'))return {status:'identical'};throw Error(path);
 }};
 const displayed=new Set<string>();
 const deliver=()=>deliverSkillFreshnessNotice(state,async(_message,identity)=>{displayed.add(identity);return {success:true};});
 const check=()=>runSkillFreshness(state,install,()=>new Date('2026-11-21T00:00:00.000Z'),api);
 try{
  assert.equal((await check()).status,'current');assert.equal(await deliver(),false);
  offline=true;assert.equal((await check()).status,'unavailable');assert.equal(await deliver(),true);
  assert.equal((await check()).status,'unavailable');assert.equal(await deliver(),false);assert.equal(displayed.size,1);
  offline=false;assert.equal((await check()).status,'current');assert.equal(await deliver(),false,'recovery stays quiet');
  offline=true;assert.equal((await check()).status,'unavailable');assert.equal(await deliver(),true);
  assert.equal(displayed.size,2,'the Windows receipt cache must see a new identity for the new outage');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a locally invalid bundle has its own result and retains its prior successful evidence',async()=>{
  const root=mkdtempSync(join(tmpdir(),'skill-freshness-invalid-')),install=join(root,'install'),state=join(root,'state');
  const skills=join(install,'skills/third-party/matt-pocock/alpha');mkdirSync(skills,{recursive:true});const content='alpha skill\n';writeFileSync(join(skills,'SKILL.md'),content);
  const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
  const manifestText=JSON.stringify({revision:'a'.repeat(40),license:'b'.repeat(40),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}});
  mkdirSync(join(install,'skills/third-party/matt-pocock'),{recursive:true});writeFileSync(join(install,'skills/third-party/matt-pocock/bundle.json'),manifestText);
  const identity=skillBundleIdentity(install)!,prior={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),bundleIdentity:identity,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
  mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:identity,lastSuccess:prior,notifiedAvailability:'available',report:prior}));
  try{const result=await runSkillFreshness(state,install);assert.equal(result.status,'local-invalid');assert.equal(result.lastSuccess?.checkedAt,prior.checkedAt);
    const notices:string[]=[];await deliverSkillFreshnessNotice(state,async message=>{notices.push(message);});assert.match(notices[0]!,/local Matt Pocock skill bundle is missing or modified/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('SQLite writer ownership excludes a competing process and recovers after its owner dies',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-sqlite-lock-')),install=join(root,'install'),state=join(root,'state');mkdirSync(join(install,'skills/third-party/matt-pocock'),{recursive:true});writeFileSync(join(install,'skills/third-party/matt-pocock/bundle.json'),'{ malformed');
 mkdirSync(state);const ready=join(root,'owner-ready'),log=join(root,'owner.log'),receipt=join(root,'owner.json'),job=randomUUID(),script="import {DatabaseSync} from 'node:sqlite';import {writeFileSync} from 'node:fs';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');writeFileSync(process.argv[2],'ready');setInterval(()=>{},1000);";
 const owner=launchContainedProcess(job,process.execPath,['--input-type=module','-e',script,join(state,'freshness-lock.sqlite'),ready],process.cwd(),log,receipt);let identity:string|undefined,cleanupSafe=false;
 try{identity=owner.identity;assert.ok(identity);assert.equal(readProcessIdentity(owner.pid),identity);assert.ok(inspectWorkerJob(job)>0,'writer is launched inside its own existing kernel containment');
  const deadline=Date.now()+5000;while(Date.now()<deadline&&!existsSync(ready)){if(readProcessIdentity(owner.pid)!==identity)break;await delay(20);}assert.equal(readFileSync(ready,'utf8'),'ready','a separate process acquired and published the SQLite writer transaction');
  let requests=0;const blocked=await runSkillFreshness(state,install,()=>new Date(),{request:async()=>{requests++;throw Error('must not run while writer owns SQLite transaction');}});assert.equal(blocked.status,'checking');assert.equal(requests,0);
  assert.equal(readProcessIdentity(owner.pid),identity);inspectWorkerJob(job,true);const stopped=Date.now()+5000;while(Date.now()<stopped&&inspectWorkerJob(job)>0)await delay(20);
  assert.notEqual(readProcessIdentity(owner.pid),identity,'the exact contained lock owner has exited');assert.ok(inspectWorkerJob(job)<=0,'the owned containment is empty or closed after shutdown');
  const recovered=await runSkillFreshness(state,install);assert.equal(recovered.status,'local-invalid','SQLite releases the writer transaction when its owning process exits');
 }finally{
  if(readProcessIdentity(owner.pid)===identity&&inspectWorkerJob(job)>0)inspectWorkerJob(job,true);
  const stopped=Date.now()+5000;while(Date.now()<stopped&&(readProcessIdentity(owner.pid)===identity||inspectWorkerJob(job)>0))await delay(20);
  cleanupSafe=readProcessIdentity(owner.pid)!==identity&&inspectWorkerJob(job)<=0;
  if(cleanupSafe)rmSync(root,{recursive:true,force:true});
  else process.stderr.write(`Preserving SQLite lock fixture because child shutdown is unverified: ${root} (pid=${owner.pid}, identity=${identity})\n`);
 }
});

test('a fresh check waits for notice delivery, then evaluates upstream instead of returning history',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-notice-check-race-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});
 const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(v:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex');
 const revision='a'.repeat(40),manifest=join(base,'bundle.json');
 writeFileSync(manifest,JSON.stringify({revision,license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 let starts!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>starts=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const api={request:async(path:string)=>{if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};
  if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];
  if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
  if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};
  if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 const identity=skillBundleIdentity(install)!,prior={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:revision,bundleIdentity:identity,baseline:revision,changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:identity,lastSuccess:prior,report:{...prior,status:'changes',changeSet:'retained-change',changed:[{skill:'alpha',path:'SKILL.md',kind:'changed',before:'old',after:'new'}]}}));
 try{const delivery=deliverSkillFreshnessNotice(state,async()=>{starts();await gate;return {success:true};});await started;
  const calls:string[]=[],fetcher={request:async(path:string)=>{calls.push(path);return api.request(path);}};
  let finished=false;const fresh=startSkillFreshnessCheck(state,install,fetcher).then(()=>{finished=true;});await delay(100);
  assert.deepEqual(calls,[],'the launch retry must not return retained success or enter upstream while notice owns state');assert.equal(finished,false);
  release();await delivery;await fresh;assert.equal(finished,true);
  assert.equal(calls[0],'/repos/mattpocock/skills/releases/latest','the launch performs a new upstream evaluation after notification');
  assert.equal(JSON.parse(readFileSync(join(state,'freshness.json'),'utf8')).report.status,'current');
 }finally{release();rmSync(root,{recursive:true,force:true});}
});

test('an equivalent check in another process reuses the active installation check',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-cross-process-reuse-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});
 const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(v:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex');
 const manifest=join(base,'bundle.json');writeFileSync(manifest,JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 const ready=join(root,'owner-entered'),childStarted=join(root,'child-started'),childRequests=join(root,'child-requests'),done=join(root,'child-done'),log=join(root,'child.log'),receipt=join(root,'child.json'),job=randomUUID();
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const api={request:async(path:string)=>{if(path.endsWith('/releases/latest')){writeFileSync(ready,'entered');entered();await gate;return {draft:false,prerelease:false,tag_name:'v1'};}
  if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];
  if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
  if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};
  if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 let first:Promise<void>|undefined;let cleanupSafe=false;
 first=startSkillFreshnessCheck(state,install,api);
 let child:{pid:number;identity:string}|undefined;
 try{
  await started;const source=fileURLToPath(new URL('../src/superagent/skill-freshness.ts',import.meta.url));
  const script=`import {appendFileSync,writeFileSync} from 'node:fs';import {createHash} from 'node:crypto';import {startSkillFreshnessCheck} from ${JSON.stringify(pathToFileURL(source).href)};
const [state,root,requests,done,started]=process.argv.slice(1);writeFileSync(started,'started');
const blob=value=>createHash('sha1').update('blob '+Buffer.byteLength(value)+'\\0').update(value).digest('hex');
const content='alpha skill\\n',license='MIT License\\n';
const api={request:async path=>{appendFileSync(requests,path+'\\n');if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};
if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];
if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};
if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
await startSkillFreshnessCheck(state,root,api);writeFileSync(done,'complete');`;
  child=launchContainedProcess(job,process.execPath,['--input-type=module','-e',script,state,install,childRequests,done,childStarted],process.cwd(),log,receipt);
  const startDeadline=Date.now()+5000;while(Date.now()<startDeadline&&!existsSync(childStarted)){if(readProcessIdentity(child.pid)!==child.identity)break;await delay(25);}
  assert.equal(readFileSync(childStarted,'utf8'),'started','the second process reached its real startup path');
  await delay(100);assert.equal(existsSync(done),false,'the second process waits for the matching active check instead of running independently');
  release();await first;
  const finishDeadline=Date.now()+5000;while(Date.now()<finishDeadline&&!existsSync(done)){if(readProcessIdentity(child.pid)!==child.identity)break;await delay(25);}
  assert.equal(readFileSync(done,'utf8'),'complete','the equivalent waiter consumes the completed fresh report');
  assert.equal(existsSync(childRequests),false,'the second process made no duplicate upstream requests');
  assert.equal(JSON.parse(readFileSync(join(state,'freshness.json'),'utf8')).report.status,'current');
 }finally{
  release();if(first!==undefined)await first.catch(()=>{});if(child&&readProcessIdentity(child.pid)===child.identity&&inspectWorkerJob(job)>0)inspectWorkerJob(job,true);
  const deadline=Date.now()+5000;while(child&&Date.now()<deadline&&(readProcessIdentity(child.pid)===child.identity||inspectWorkerJob(job)>0))await delay(25);
  cleanupSafe=!child||readProcessIdentity(child.pid)!==child.identity&&inspectWorkerJob(job)<=0;
  if(cleanupSafe)rmSync(root,{recursive:true,force:true});
  else process.stderr.write(`Preserving cross-process freshness fixture because contained child shutdown is unverified: ${root} (pid=${child?.pid}, identity=${child?.identity})\n`);
 }
});

test('an overlapping waiter consumes token-bound completion while marker and producer remain live',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-live-terminal-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state'),marker=join(state,'freshness-check.json');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));mkdirSync(state);
 const bundle=skillBundleIdentity(install)!,token=randomUUID(),identity=readProcessIdentity(process.pid);assert.ok(identity);const owner={token,bundleIdentity:bundle,pid:process.pid,identity,startedAt:new Date(Date.now()-1000).toISOString()};writeFileSync(marker,JSON.stringify(owner));
 const unfinished={status:'checking',checkedAt:new Date(Date.now()-500).toISOString(),pin:'a'.repeat(40),bundleIdentity:bundle,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle,report:unfinished}));
 const writer=new DatabaseSync(join(state,'freshness-lock.sqlite'));writer.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');let pending:Promise<import('../src/superagent/skill-freshness.ts').SkillFreshnessReport>|undefined,writerClosed=false,cleaned=false;
 try{pending=runSkillFreshness(state,install);await delay(80);
  const completed={...unfinished,status:'current',checkedAt:new Date().toISOString()};writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle,completedCheckToken:token,lastSuccess:completed,report:completed}));writer.exec('COMMIT;');writer.close();writerClosed=true;
  const observed=await Promise.race([pending.then(report=>({report})),delay(2000).then(()=>undefined)]);assert.equal(observed?.report.status,'current','the waiter consumes the completed token without waiting for producer exit or marker deletion');assert.equal(existsSync(marker),true);assert.equal(readProcessIdentity(process.pid),identity);
 }finally{cleaned=await settleFixtureBeforeCleanup(root,()=>{if(!writerClosed){try{writer.exec('COMMIT;');}catch{}try{writer.close();}catch{}writerClosed=true;}rmSync(marker,{force:true});},[...(pending!==undefined?[pending]:[])]);}
 assert.equal(cleaned,true,'fixture scratch is removed only after the waiter settles');
});

test('fixture cleanup settles pending work after an early assertion failure',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-early-cleanup-')),written=join(root,'settled');let release!:()=>void,completed=false;
 const gate=new Promise<void>(resolve=>release=resolve),pending=gate.then(async()=>{await delay(20);writeFileSync(written,'complete');completed=true;});let failure:unknown,cleaned=false;
 try{assert.fail('injected early assertion before the normal pending-work await');}catch(error){failure=error;}finally{cleaned=await settleFixtureBeforeCleanup(root,release,[pending]);}
 assert.match(String(failure),/injected early assertion/);assert.equal(completed,true);assert.equal(cleaned,true);assert.equal(existsSync(root),false);
});

test('notification delivery retries failures and acknowledges each change set only after native log success',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-delivery-')),report={status:'changes',changeSet:'changeset-a',changed:[],addedSkills:[],removedSkills:[],changedProvenance:[]};
 try{writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'bundle-a',report}));let attempts=0;
   assert.equal(await deliverSkillFreshnessNotice(root,async()=>{attempts++;throw Error('native log unavailable');}),false);
   const deferred=JSON.parse(readFileSync(join(root,'freshness.json'),'utf8'));assert.equal(deferred.notifiedChangeSets,undefined,'failure must not mark it delivered');assert.ok(deferred.noticeRetryAfter>Date.now());
   assert.equal(await deliverSkillFreshnessNotice(root,async()=>{attempts++;return false;}),false,'the minute retry gate suppresses per-observer helper launches');
   deferred.noticeRetryAfter=0;writeFileSync(join(root,'freshness.json'),JSON.stringify(deferred));assert.equal(await deliverSkillFreshnessNotice(root,async()=>{attempts++;return false;}),false);
   const retry=JSON.parse(readFileSync(join(root,'freshness.json'),'utf8'));retry.noticeRetryAfter=0;writeFileSync(join(root,'freshness.json'),JSON.stringify(retry));
   const sent:string[]=[];await deliverSkillFreshnessNotice(root,async(message)=>{attempts++;sent.push(message);});
   assert.equal(sent.length,1);assert.equal(attempts,3);await deliverSkillFreshnessNotice(root,async message=>sent.push(message));assert.equal(sent.length,1,'acknowledged change sets are not delivered twice');
   writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'bundle-a',report:{...report,changeSet:'changeset-b'},notifiedChangeSets:['changeset-a']}));
   await deliverSkillFreshnessNotice(root,async message=>sent.push(message));assert.equal(sent.length,2,'a different change set remains notifiable');
   writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'bundle-a',report:{...report,changeSet:'changeset-c'},notifiedChangeSets:['changeset-a','changeset-b']}));
   let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>enter=resolve),wait=new Promise<void>(resolve=>release=resolve);
   const first=deliverSkillFreshnessNotice(root,async message=>{sent.push(message);enter();await wait;});await entered;
   assert.equal(await deliverSkillFreshnessNotice(root,async message=>sent.push(message)),false,'concurrent relay cannot duplicate an in-flight delivery');release();assert.equal(await first,true);
   assert.equal(await deliverSkillFreshnessNotice(root,async message=>sent.push(message)),false);assert.equal(sent.length,3);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a new change set is not delayed by the retry gate for an earlier undelivered notice',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-notice-identity-'));
 try{writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:'bundle-a',report:{status:'changes',changeSet:'change-a',changed:[],addedSkills:[],removedSkills:[],changedProvenance:[]}}));
  await deliverSkillFreshnessNotice(root,async()=>{throw Error('native display unavailable');});
  const retry=JSON.parse(readFileSync(join(root,'freshness.json'),'utf8'));assert.equal(typeof retry.noticeRetryIdentity,'string');
  retry.report={...retry.report,changeSet:'change-b'};writeFileSync(join(root,'freshness.json'),JSON.stringify(retry));let delivered=0;
  assert.equal(await deliverSkillFreshnessNotice(root,async()=>{delivered++;return {success:true};}),true);assert.equal(delivered,1);
  const final=JSON.parse(readFileSync(join(root,'freshness.json'),'utf8'));assert.deepEqual(final.notifiedChangeSets,['change-b']);assert.equal(final.noticeRetryIdentity,undefined);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('notice delivery is fenced from a report retained for an obsolete installation bundle',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-stale-notice-')),oldBundle='old-bundle',report={status:'changes',bundleIdentity:oldBundle,changeSet:'old-change',changed:[],addedSkills:[],removedSkills:[],changedProvenance:[]};
 try{writeFileSync(join(root,'freshness.json'),JSON.stringify({bundle:oldBundle,report}));let shown=0;assert.equal(await deliverSkillFreshnessNotice(root,async()=>{shown++;return {success:true};},'current-bundle'),false);assert.equal(shown,0);assert.equal(JSON.parse(readFileSync(join(root,'freshness.json'),'utf8')).notifiedChangeSets,undefined);}
 finally{rmSync(root,{recursive:true,force:true});}
});

test('pinned source mapping rejects a valid-looking blob that disagrees with the pin and license provenance',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-pinned-source-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock');mkdirSync(join(base,'alpha'),{recursive:true});
 const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(v:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex');
 const manifest=join(base,'bundle.json');writeFileSync(manifest,JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 const apiFor=(treeSha:string,licenseSha:string)=>({request:async(path:string)=>{if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];
  if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:treeSha}]};if(path.includes('/contents/LICENSE'))return {type:'file',sha:licenseSha};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}});
 try{let result=await runSkillFreshness(join(root,'state'),install,()=>new Date(),apiFor('d'.repeat(40),blob(license)));assert.equal(result.status,'local-invalid');assert.match(result.error!,/pinned source mapping/i);
  result=await runSkillFreshness(join(root,'state'),install,()=>new Date(),apiFor(blob(content),'e'.repeat(40)));assert.equal(result.status,'local-invalid');assert.match(result.error!,/license provenance/i);}
 finally{rmSync(root,{recursive:true,force:true});}
});

test('upstream tree rejects malformed object IDs and duplicate paths',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-tree-')),manifest=join(root,'bundle.json');writeFileSync(manifest,JSON.stringify({skills:{alpha:[{path:'SKILL.md',blob:'a'.repeat(40)}]}}));
 try{for(const tree of [[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:'not-a-sha'}],[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:'a'.repeat(40)},{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:'b'.repeat(40)}]]){
  const api={request:async(path:string)=>{if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];if(path.includes('/git/trees/'))return {tree};if(path.includes('/contents/LICENSE'))return {type:'file',sha:'e'.repeat(40)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
  await assert.rejects(inspectUpstream({repo:'owner/repo',pin:'a'.repeat(40),manifestPath:manifest,fetcher:api}),/malformed|duplicate|incomplete/i);
 }}finally{rmSync(root,{recursive:true,force:true});}
});

test('overlapping check reuses only its bundle identity and fences a late result after bundle replacement',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-bundle-fence-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n';let attribution='first attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(v:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex');
 const manifestPath=join(base,'bundle.json'),writeManifest=()=>writeFileSync(manifestPath,JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));writeManifest();
 let entered!:()=>void,unblock!:()=>void;const waiting=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>unblock=resolve);let hold=true;
 const api={request:async(path:string)=>{if(path.endsWith('/releases/latest')){if(hold){hold=false;entered();await gate;}return {draft:false,prerelease:false,tag_name:'v1'};}
  if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};
  if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 try{const first=runSkillFreshness(state,install,()=>new Date(),api);await waiting;const oldBundle=skillBundleIdentity(install)!;
  attribution='second attribution\n';writeFileSync(join(base,'README.md'),attribution);writeManifest();const newBundle=skillBundleIdentity(install)!;assert.notEqual(oldBundle,newBundle);
  const joined=await runSkillFreshness(state,install,()=>new Date(),api);assert.equal(joined.status,'checking');assert.equal(joined.bundleIdentity,newBundle,'an in-flight report for another bundle is never reused');
  unblock();const stale=await first;assert.equal(stale.status,'unavailable');assert.match(stale.error!,/bundle changed/i);
  const stateAfter=JSON.parse(readFileSync(join(state,'freshness.json'),'utf8'));assert.equal(stateAfter.report.bundleIdentity,oldBundle,'the late result cannot overwrite or claim the new bundle');
  const current=await runSkillFreshness(state,install,()=>new Date(),api);assert.equal(current.bundleIdentity,newBundle);assert.equal(current.status,'current');
 }finally{unblock?.();rmSync(root,{recursive:true,force:true});}
});

test('malformed local manifest is retained as local-invalid and keeps the last successful check separate',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-malformed-manifest-')),install=join(root,'install'),state=join(root,'state'),manifest=join(install,'skills/third-party/matt-pocock/bundle.json');
 mkdirSync(join(install,'skills/third-party/matt-pocock'),{recursive:true});writeFileSync(manifest,'{ malformed');
 const previous={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:'previous-bundle',lastSuccess:previous,report:previous}));
 try{const result=await runSkillFreshness(state,install);assert.equal(result.status,'local-invalid');assert.match(result.error!,/manifest/i);
  const saved=JSON.parse(readFileSync(join(state,'freshness.json'),'utf8'));assert.equal(saved.report.status,'local-invalid');assert.equal(saved.report.bundleIdentity,skillBundleIdentity(install));assert.equal(saved.lastSuccess.checkedAt,previous.checkedAt);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('malformed manifest entry shapes are local-invalid rather than upstream unavailable',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-malformed-shape-')),install=join(root,'install'),state=join(root,'state'),base=join(install,'skills/third-party/matt-pocock');
 mkdirSync(base,{recursive:true});writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),skills:{alpha:[null]}}));
 const previous={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:'previous-bundle',lastSuccess:previous,report:previous}));
 try{const result=await runSkillFreshness(state,install);assert.equal(result.status,'local-invalid');assert.match(result.error!,/manifest|mapping/i);
  const saved=JSON.parse(readFileSync(join(state,'freshness.json'),'utf8'));assert.equal(saved.report.status,'local-invalid');assert.equal(saved.lastSuccess.checkedAt,previous.checkedAt);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('failure to publish the check owner is coordination unavailable and preserves prior success',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-coordination-failure-')),install=join(root,'install'),bundle=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(bundle,{recursive:true});writeFileSync(join(bundle,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),skills:{alpha:[{path:'SKILL.md',blob:'b'.repeat(40)}]}}));
 mkdirSync(state);mkdirSync(join(state,'freshness-check.json'));
 const previous={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:'previous-bundle',lastSuccess:previous,report:previous}));
 try{const report=await runSkillFreshness(state,install);assert.equal(report.status,'unavailable');assert.match(report.error??'',/rename|EEXIST|directory/i);assert.equal(report.lastSuccess?.checkedAt,previous.checkedAt);}
 finally{rmSync(root,{recursive:true,force:true});}
});

test('SQLite writer releases when marker removal fails and a later writer can proceed',{skip:process.platform!=='win32'&&'Only Windows sharing locks can make the marker removal fail'},async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-finish-cleanup-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state'),marker=join(state,'freshness-check.json'),ready=join(root,'locked'),gate=join(root,'release'),log=join(root,'holder.log'),receipt=join(root,'holder.json'),job=randomUUID();
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 let holder:{pid:number;identity:string}|undefined;
 const script=join(root,'hold-marker.ps1');
 writeFileSync(script,`param([string]$lockPath,[string]$readyPath,[string]$gatePath)
$ErrorActionPreference = 'Stop'
while(-not (Test-Path -LiteralPath $lockPath)){
 if(Test-Path -LiteralPath $gatePath){return}
 Start-Sleep -Milliseconds 20
}
$s=[System.IO.File]::Open($lockPath,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::Read)
try {
 [System.IO.File]::WriteAllText($readyPath,"locked")
 while(-not (Test-Path -LiteralPath $gatePath)){Start-Sleep -Milliseconds 20}
} finally {$s.Dispose()}
`);
 const powershell=join(process.env.WINDIR??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 let holderReady:Promise<{ready:boolean}|{error:unknown}>|undefined;
 const api={request:async(path:string)=>{if(path.endsWith('/releases/latest')){
   // Readiness errors are asserted by the test after runSkillFreshness returns.
   await holderReady;
   return {draft:false,prerelease:false,tag_name:'v1'};
  }
  if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 try{
  const owned=holder=launchContainedProcess(job,powershell,['-NoProfile','-NonInteractive','-File',script,marker,ready,gate],process.cwd(),log,receipt);
  holderReady=(async()=>{
   const deadline=Date.now()+30_000;
   while(!existsSync(ready)&&Date.now()<deadline&&readProcessIdentity(owned.pid)===owned.identity)await delay(20);
   return existsSync(ready);
  })().then(ready=>({ready}),(error:unknown)=>({error}));
  const failure=await runSkillFreshness(state,install,()=>new Date(),api).then(()=>undefined,(error:unknown)=>error);
  const readiness=await holderReady;
  if('error' in readiness)throw readiness.error;
  assert.ok(readiness.ready,`The marker holder never became ready. ${existsSync(log)?readFileSync(log,'utf8'):''}`);
  assert.ok(failure instanceof Error,'Removing the locked marker must fail');
  assert.equal((failure as NodeJS.ErrnoException&{path?:string}).path,marker);
  assert.equal(readProcessIdentity(holder.pid),holder.identity);assert.ok(inspectWorkerJob(job)>0);
  writeFileSync(gate,'release');const deadline=Date.now()+5000;while(Date.now()<deadline&&(readProcessIdentity(holder.pid)===holder.identity||inspectWorkerJob(job)>0))await delay(20);assert.notEqual(readProcessIdentity(holder.pid),holder.identity);assert.ok(inspectWorkerJob(job)<=0);
  const retry=await runSkillFreshness(state,install,()=>new Date(),api);assert.equal(retry.status,'current','the next independent writer proceeds after cleanup obstruction clears');
 }finally{writeFileSync(gate,'release');if(holder&&readProcessIdentity(holder.pid)===holder.identity&&inspectWorkerJob(job)>0)inspectWorkerJob(job,true);const deadline=Date.now()+5000;while(holder&&Date.now()<deadline&&(readProcessIdentity(holder.pid)===holder.identity||inspectWorkerJob(job)>0))await delay(20);const cleanupSafe=!holder||readProcessIdentity(holder.pid)!==holder.identity&&inspectWorkerJob(job)<=0;if(cleanupSafe)rmSync(root,{recursive:true,force:true});else process.stderr.write(`Preserving finish-check fixture because contained lock holder shutdown is unverified: ${root} (pid=${holder?.pid}, identity=${holder?.identity})\n`);}
});

test('a later launch does not reuse a completed check while notification owns the writer',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-terminal-notice-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
 writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 mkdirSync(state);const bundle=skillBundleIdentity(install)!,token='completed-owner-token',oldReport={status:'changes',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),bundleIdentity:bundle,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:'old-change'};
 writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle,completedCheckToken:token,lastSuccess:oldReport,report:oldReport}));
 writeFileSync(join(state,'freshness-check.json'),JSON.stringify({token,bundleIdentity:bundle,pid:2147483647,identity:'1',startedAt:'2026-11-11T23:59:00.000Z'}));
 let release!:()=>void,noticeStarted!:()=>void,delivery:Promise<boolean>|undefined,launch:Promise<void>|undefined;const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>noticeStarted=resolve),calls:string[]=[];
 const api={request:async(path:string)=>{calls.push(path);if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 try{delivery=deliverSkillFreshnessNotice(state,async()=>{noticeStarted();await gate;return {success:true};},bundle);await started;
  launch=startSkillFreshnessCheck(state,install,api);await delay(80);assert.deepEqual(calls,[],'the notification writer blocks upstream work');
  release();await Promise.all([delivery,launch]);assert.equal(calls[0],'/repos/mattpocock/skills/releases/latest','a later launch performs a fresh upstream evaluation');
 }finally{await settleFixtureBeforeCleanup(root,()=>release?.(),[...(delivery!==undefined?[delivery]:[]),...(launch!==undefined?[launch]:[])]);}
});

test('a completed marker left by failed cleanup is reconciled under the next SQLite writer',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-stale-marker-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
 writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));mkdirSync(state);
 const bundle=skillBundleIdentity(install)!,token='completed-marker-token',report={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),bundleIdentity:bundle,baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 const ownerIdentity=readProcessIdentity(process.pid);assert.ok(ownerIdentity);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle,completedCheckToken:token,lastSuccess:report,report}));
 writeFileSync(join(state,'freshness-check.json'),JSON.stringify({token,bundleIdentity:bundle,pid:process.pid,identity:ownerIdentity,startedAt:'2026-11-12T00:00:00.000Z'}));
 const calls:string[]=[],api={request:async(path:string)=>{calls.push(path);if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:'v1'};if(path.includes('/matching-refs/'))return [{ref:'refs/tags/v1',object:{type:'commit',sha:'c'.repeat(40)}}];if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 try{const result=await runSkillFreshness(state,install,()=>new Date(),api);assert.equal(result.status,'current');assert.ok(calls.includes('/repos/mattpocock/skills/releases/latest'),'the next writer starts a fresh upstream check');assert.equal(existsSync(join(state,'freshness-check.json')),false,'the new completed marker is finalized');}
 finally{rmSync(root,{recursive:true,force:true});}
});

test('null array and primitive manifests are local-invalid and retain previous success',async()=>{
 for(const raw of ['null','[]','"primitive"','7']){const root=mkdtempSync(join(tmpdir(),'skill-freshness-manifest-root-shape-')),install=join(root,'install'),state=join(root,'state'),manifest=join(install,'skills/third-party/matt-pocock/bundle.json');
  mkdirSync(join(install,'skills/third-party/matt-pocock'),{recursive:true});writeFileSync(manifest,raw);const previous={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:'previous',lastSuccess:previous,report:previous}));
  try{const result=await runSkillFreshness(state,install);assert.equal(result.status,'local-invalid',`${raw} is local corruption`);assert.match(result.error??'',/manifest/i);assert.equal(result.lastSuccess?.checkedAt,previous.checkedAt);}
  finally{rmSync(root,{recursive:true,force:true});}
 }
});

test('incompatible bundle state preserves prior success when its upstream request fails',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-bundle-history-')),install=join(root,'install'),state=join(root,'state'),base=join(install,'skills/third-party/matt-pocock');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='replacement skill\n',license='replacement license\n',attribution='replacement attribution\n';
 writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(value:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');
 writeFileSync(join(base,'bundle.json'),JSON.stringify({revision:'b'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 const previous={status:'current',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};
 mkdirSync(state);writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:'older-bundle',lastSuccess:previous,report:previous}));
 try{const result=await runSkillFreshness(state,install,()=>new Date(),{request:async()=>{throw Error('offline');}});
  assert.equal(result.status,'unavailable','valid replacement source reaches upstream and reports its network failure');
  const saved=JSON.parse(readFileSync(join(state,'freshness.json'),'utf8'));assert.equal(saved.lastSuccess.checkedAt,previous.checkedAt);
  assert.equal(saved.report.status,'unavailable');assert.equal(saved.report.lastSuccess.checkedAt,previous.checkedAt);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('stale stable-release races preserve unavailable notice suppression until recovery',async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-freshness-release-race-')),install=join(root,'install'),base=join(install,'skills/third-party/matt-pocock'),state=join(root,'state');
 mkdirSync(join(base,'alpha'),{recursive:true});const content='alpha skill\n',license='MIT License\n',attribution='source attribution\n';writeFileSync(join(base,'alpha/SKILL.md'),content);writeFileSync(join(base,'LICENSE'),license);writeFileSync(join(base,'README.md'),attribution);
 const {createHash}=await import('node:crypto'),blob=(v:string)=>createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex');
 const manifest=join(base,'bundle.json');writeFileSync(manifest,JSON.stringify({revision:'a'.repeat(40),license:blob(license),readme:blob(attribution),skills:{alpha:[{path:'SKILL.md',blob:blob(content)}]}}));
 mkdirSync(state);const initial={status:'unavailable',checkedAt:'2026-11-12T00:00:00.000Z',pin:'a'.repeat(40),baseline:'a'.repeat(40),changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null};writeFileSync(join(state,'freshness.json'),JSON.stringify({bundle:skillBundleIdentity(install),lastAvailability:'unavailable',notifiedAvailability:'unavailable',report:initial}));
 let latest=0;const api={request:async(path:string)=>{if(path.endsWith('/releases/latest'))return {draft:false,prerelease:false,tag_name:`v${++latest}`};if(path.includes('/matching-refs/'))return [{ref:`refs/tags/v${latest}`,object:{type:'commit',sha:(latest%2?'c':'d').repeat(40)}}];if(path.includes('/git/trees/'))return {tree:[{path:'.github/skills/alpha/SKILL.md',type:'blob',sha:blob(content)}]};if(path.includes('/contents/LICENSE'))return {type:'file',sha:blob(license)};if(path.includes('/compare/'))return {status:'identical'};throw Error(path);}};
 try{const first=await runSkillFreshness(state,install,()=>new Date(),api);const second=await runSkillFreshness(state,install,()=>new Date(),api);assert.equal(first.status,'unavailable');assert.equal(second.status,'unavailable');
  let shown=0;assert.equal(await deliverSkillFreshnessNotice(state,async()=>{shown++;return {success:true};}),false);assert.equal(shown,0,'repeated release races must not re-open an already acknowledged unavailable transition');
 }finally{rmSync(root,{recursive:true,force:true});}
});
