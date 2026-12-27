import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {ticketVerdictInGoal} from '../src/work/ticket-verdict.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {closedCaseBlock} from '../src/checks/closed-cases.ts';
import {readInvocationInput} from '../src/contracts/invocation-input.ts';
import {LESSONS_FILE} from '../src/checks/lessons.ts';
import {sourceVerificationInput} from '../src/temporal/contribution-context.ts';
import {preparePolicy} from '../src/temporal/policy.mjs';
import type {ChangeImpact} from '../src/checks/change-impact.ts';
import type {Invocation} from '../src/agents/herdr.ts';

type Verdict={candidate?:string;pass:boolean;status:string;findings:string[];evidence:string[];followUps?:string[];checkSuggestions?:string[];outsideContribution?:true;ledger?:{finding:number;kind?:string;term?:string;acceptance?:string}[]};
type ReadVerification=(invocation:{id:string;cwd:string;directory:string;stdin?:string},candidate:string,base:string,
  sourceMvp?:{binding:{candidate:string;base:string;briefRevision:number;policyHash:string};acceptance:string[]},compact?:boolean,contribution?:true)=>Promise<Verdict>;
const activities:string='../src/temporal/activities.mjs';
const {readVerification}=await import(activities) as {readVerification:ReadVerification};
const sourceInput:string='../src/temporal/contribution-input.mjs';
const {prepareSourceVerification}=await import(sourceInput) as {prepareSourceVerification:
  (invocation:Invocation,context:{candidate:string;base:string;contributions:[];impact?:ChangeImpact;lessonScopeExempt?:true;policyHash?:string},
    sourceMvp:undefined,contribution:undefined)=>Promise<Invocation|{finding:string}>};

// A Claude Verifier's final turn is normalized into stdout.log as an assistant message,
// often with a short preamble and a fenced JSON verdict.
function claudeVerdict(directory:string,verdict:object){
  mkdirSync(directory,{recursive:true});
  const content='Review complete.\n\n```json\n'+JSON.stringify(verdict)+'\n```';
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'claude',data:{content,toolRequests:[]}})+'\n');
}

for(const [name,count,extra,expected] of [
  ['only a compliant lesson',1,false,[]],
  ['a compliant lesson and another out-of-scope file',2,true,['extra.txt']],
  ['a non-compliant lesson change',3,false,[LESSONS_FILE]],
] as const)test('file scope with '+name,async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-scope-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,'repo'),directory=join(root,'verifier'),git=new GitDelivery();
  mkdirSync(join(cwd,'.factory'),{recursive:true});
  await git.command(cwd,'init','-b','main');
  await git.command(cwd,'config','user.name','Proof');await git.command(cwd,'config','user.email','proof@example.invalid');
  writeFileSync(join(cwd,LESSONS_FILE),'# Lessons\n');
  writeFileSync(join(cwd,'README.md'),'base');
  await git.command(cwd,'add','.');await git.command(cwd,'commit','-m','base');
  const base=await git.command(cwd,'rev-parse','HEAD');
  writeFileSync(join(cwd,'README.md'),'updated');
  writeFileSync(join(cwd,LESSONS_FILE),'# Lessons\n'+Array.from({length:count},(_,i)=>`- Validate field ${i+1} before import (#42)\n`).join(''));
  if(extra)writeFileSync(join(cwd,'extra.txt'),'extra');
  await git.command(cwd,'add','.');await git.command(cwd,'commit','-m','candidate');
  const candidate=await git.command(cwd,'rev-parse','HEAD');
  const spec={id:'review',cwd,directory,executable:process.execPath,args:[],
    stdin:ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',acceptance:['Update only README.md.']})+ROLE_EVIDENCE};
  const policy=await preparePolicy(spec,candidate,base,{id:'p',repo:cwd,target:'main',
    checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','']}]});
  const changed=[LESSONS_FILE,...(extra?['extra.txt']:[])];
  const prepared=await prepareSourceVerification(spec,{candidate,base,contributions:[],impact:policy.impact,
    lessonScopeExempt:policy.lessonScopeExempt},undefined,undefined);
  assert.ok(!('finding' in prepared),JSON.stringify(prepared));
  const input=readInvocationInput(prepared)!;
  const context=JSON.parse(input.split('\n\nVerification candidate:\n').at(-1)!);
  claudeVerdict(directory,{candidate,pass:false,findings:[{scopeFiles:changed}],evidence:[]});
  writeFileSync(join(directory,'invocation.json'),JSON.stringify(prepared));
  const verdict=await readVerification(spec,candidate,base);
  assert.deepEqual({files:context.impact.files.map((file:{path:string})=>file.path),status:verdict.status,findings:verdict.findings,
    ownerHold:(verdict as Verdict&{ownerHold?:unknown}).ownerHold},
    {files:[...expected,'README.md'].sort(),status:expected.length?'rejected':'passed',
      findings:expected.length?['Files outside the brief scope: '+expected.join(', ')]:[],ownerHold:undefined});
});

test('a plain bound verdict from a Claude Verifier is accepted without extra review fields',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-plain-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'README.md'),'a');writeFileSync(join(repo,'lead.ts'),'export {};');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'README.md'),'b');await git.command(repo,'commit','-am','candidate');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  const verifier=(name:string)=>({id:name,cwd:repo,directory:join(root,name)});
  const sourceMvp={binding:{candidate,base,briefRevision:1,policyHash:'p'.repeat(64)},acceptance:['Docs updated']};

  claudeVerdict(join(root,'pass'),{candidate,pass:true,findings:[],evidence:['Read README.md']});
  const passed=await readVerification(verifier('pass'),candidate,base,sourceMvp,true);
  assert.equal(passed.status,'passed','A bound pass needs no mvpReview, qualityReview or policy fingerprint');

  claudeVerdict(join(root,'malformed-mvp'),{candidate,pass:true,findings:[],evidence:['Read README.md'],mvpReview:{version:7}});
  assert.equal((await readVerification(verifier('malformed-mvp'),candidate,base,sourceMvp,true)).status,'passed',
    'An unreadable optional mvpReview does not invalidate a readable verdict');

  claudeVerdict(join(root,'reject'),{candidate,pass:false,findings:['README.md lost its title'],evidence:[]});
  const rejected=await readVerification(verifier('reject'),candidate,base,sourceMvp,true);
  assert.equal(rejected.status,'rejected','A failed verdict returns its findings for repair even without evidence');
  assert.deepEqual(rejected.findings,['README.md lost its title']);
  const suggestion='Add a test that asserts README.md contains a title.';
  claudeVerdict(join(root,'suggestion'),{candidate,pass:false,findings:['README.md lost its title'],checkSuggestions:[suggestion],evidence:[]});
  const withGate={...verifier('suggestion'),stdin:sourceVerificationInput(undefined,[],{candidate,base,deterministicGate:true})};
  const proposed=await readVerification(withGate,candidate,base);
  assert.deepEqual(proposed.checkSuggestions,[suggestion]);
  assert.deepEqual(proposed.findings,rejected.findings);

  for(const [name,locations,outside] of [
    ['outside',['lead.ts:1: The publishing boundary must export the field'],true],
    ['quoted-outside',['P2 - Adjust `lead.ts:1` to publish the field'],true],
    ['mixed',['lead.ts:1: Export the field','README.md:1: Document the field'],undefined],
    ['unlocated',['The field is missing'],undefined],
    ['unknown',['missing.ts:1: Export the field'],undefined],
  ] as const){
    claudeVerdict(join(root,name),{candidate,pass:false,findings:locations,evidence:[]});
    assert.equal((await readVerification(verifier(name),candidate,base,undefined,true,true)).outsideContribution,outside,name);
  }
  claudeVerdict(join(root,'structured-outside'),{candidate,pass:false,findings:['The field is missing'],evidence:[],
    mvpReview:{version:1,binding:sourceMvp.binding,findings:[{classification:'BLOCKER',summary:'Publication does not include the field',
      basis:'acceptance',reference:'Docs updated',location:'lead.ts:1',evidence:['The publishing module has no export']}]}});
  assert.equal((await readVerification(verifier('structured-outside'),candidate,base,sourceMvp,true,true)).outsideContribution,true);

  claudeVerdict(join(root,'bare-reject'),{candidate,pass:false,findings:[],evidence:[]});
  const bare=await readVerification(verifier('bare-reject'),candidate,base,undefined,true);
  assert.equal(bare.status,'rejected');assert.equal(bare.findings.length,1);

  claudeVerdict(join(root,'stale'),{candidate:base,pass:true,findings:[],evidence:['Read README.md']});
  const stale=await readVerification(verifier('stale'),candidate,base,undefined,true);
  assert.equal(stale.status,'unavailable','The verdict stays bound to the exact candidate');
  claudeVerdict(join(root,'stale-base'),{candidate,base:candidate,pass:true,findings:[],evidence:[]});
  const staleBase=await readVerification(verifier('stale-base'),candidate,base,undefined,true,true);
  assert.equal(staleBase.status,'unavailable','The contribution verdict stays bound to the reconciled base');
});

test('a rejection whose findings are objects keeps every finding and is never read as having none',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-object-finding-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'README.md'),'a');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'README.md'),'b');await git.command(repo,'commit','-am','candidate');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  const criterion='For text output, the CLI appends a `Gaps` section after the report.';
  // A second review that returns its finding as an object and misuses the note fields.
  claudeVerdict(join(root,'verifier'),{candidate,pass:false,summary:'The Gaps section is printed before the top transaction list.',criteria:[],invariants:[],followUps:[],
    findings:[{acceptance:criterion,kind:'undefined-term',term:'after the report',inputClass:'text output modes that append more output, including `--top`',
      input:'An ordinary call combining `--min-date-gap DAYS` and `--top N` prints the `Gaps` section before the top transaction list.'}],
    ledger:[{finding:1,class:'consequence: --total-only omits requested gap section',readingPoint:'text output after report',
      kind:'boundary: Gaps section placement relative to later --top output',acceptance:criterion}],evidence:[]});
  const rejected=await readVerification({id:'verifier',cwd:repo,directory:join(root,'verifier')},candidate,base,undefined,true);
  assert.equal(rejected.status,'rejected');
  assert.equal(rejected.findings.length,1);
  assert.match(rejected.findings[0]!,/--top N` prints the `Gaps` section before the top transaction list/);
  assert.doesNotMatch(rejected.findings.join(' '),/without a specific finding/);
  assert.deepEqual(rejected.ledger?.map(note=>[note.finding,note.kind,note.term]),[[1,'undefined-term','after the report']]);

  claudeVerdict(join(root,'object-pass'),{candidate,pass:true,findings:[{evidence:'README.md lost its title'}],evidence:[]});
  assert.equal((await readVerification({id:'object-pass',cwd:repo,directory:join(root,'object-pass')},candidate,base,undefined,true)).status,'rejected',
    'a pass that still lists a finding is not a pass');
});

test('a retained pass that still lists an object finding is not read as the delivering verdict',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ticket-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const candidate='a'.repeat(40),NL=String.fromCharCode(10);
  const retained=(name:string,findings:unknown[])=>{
    const directory=join(root,name,'verifier');
    claudeVerdict(directory,{candidate,pass:true,findings,criteria:[{met:true,note:'observed'}],evidence:[]});
    writeFileSync(join(root,name,'outcome-key.txt'),'k');
    const stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',acceptance:['Docs updated']})+ROLE_EVIDENCE+NL+NL+'Verification candidate:'+NL+JSON.stringify({candidate});
    writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:name,agent:{role:'verifier'},directory,stdin}));
    writeFileSync(join(directory,'result.json'),JSON.stringify({id:name,state:'completed',exitCode:0}));
    return ticketVerdictInGoal(root,'k',[],{directory});
  };
  assert.deepEqual(retained('clean',[])?.met,[true]);
  assert.equal(retained('string',['README.md lost its title']),undefined);
  assert.equal(retained('object',[{evidence:'README.md lost its title'}]),undefined,'the same reading as the activity that rejects it');
});

test('a verdict says which criteria an amendment changed, and a position that does not exist is not believed (#1244)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-amended-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const candidate='a'.repeat(40);
  const amended=(name:string,amendedCriteria:unknown)=>{
    const directory=join(root,name,'verifier');
    claudeVerdict(directory,{candidate,pass:true,findings:[],criteria:[{met:true,note:'seen'},{met:true,note:'seen'}],evidence:[],amendedCriteria});
    writeFileSync(join(root,name,'outcome-key.txt'),'k');
    const stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',acceptance:['First','Second']})+ROLE_EVIDENCE+'\n\nVerification candidate:\n'+JSON.stringify({candidate});
    writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:name,agent:{role:'verifier'},directory,stdin}));
    writeFileSync(join(directory,'result.json'),JSON.stringify({id:name,state:'completed',exitCode:0}));
    const verdict=ticketVerdictInGoal(root,'k',[],{directory});
    assert.deepEqual(verdict?.met,[true,true]);
    return verdict?.amended;
  };
  assert.deepEqual([amended('second',[2]),amended('none',[]),amended('missing',undefined),amended('outside',[3]),amended('words',['Second'])],
    [[2],[],undefined,undefined,undefined]);
});

test('bound source verdicts require all note conversion conditions',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-closed-cases-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=new GitDelivery();
  await git.command(root,'init','-b','main');
  await git.command(root,'-c','user.name=T','-c','user.email=t@example.invalid','commit','--allow-empty','-m','base');
  const base=await git.command(root,'rev-parse','HEAD');
  await git.command(root,'-c','user.name=T','-c','user.email=t@example.invalid','commit','--allow-empty','-m','candidate');
  const candidate=await git.command(root,'rev-parse','HEAD');
  const fence=(json:string,info='crucible-cases')=>['```'+info,json,'```'].join('\n');
  const list=fence('{"cases":[{"id":"expected","text":"Read the expected input"}]}');
  const edge={summary:'A different input is refused',case:'none'};
  const blocker={summary:'The expected input is refused',case:'expected'};
  const criteria=[{met:true,note:'Expected input was read'},{met:true,note:'Read all listed cases'}];
  const assess=(name:string,brief:string,findings:object[],extra:object={},sourceMvp?:Parameters<ReadVerification>[3])=>{
    const directory=join(root,name);
    claudeVerdict(directory,{candidate,pass:false,findings,...extra});
    const stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',outcome:`Read input\n\n${brief}`,
      acceptance:['Read the expected input','Report the matching input type']})+ROLE_EVIDENCE;
    return readVerification({id:name,cwd:root,directory,stdin},candidate,base,sourceMvp,true);
  };
  await t.test('a plain rejection keeps a none finding',async()=>{
    const verdict=await assess('plain-rejection',list,[edge]);
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[edge.summary]);
    assert.equal(verdict.followUps,undefined);
  });
  await t.test('an omitted acceptance criterion keeps the finding in the rejection',async()=>{
    const verdict=await assess('partial-criteria',list,[edge],{criteria:criteria.slice(0,1)});
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[edge.summary]);
    assert.equal(verdict.followUps,undefined);
  });
  await t.test('a ledger citation keeps a none finding in the rejection',async()=>{
    const acceptance='Read the expected input';
    const verdict=await assess('ledger-acceptance',list,[edge],{criteria,ledger:[{finding:1,acceptance}]});
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[edge.summary]);
    assert.equal(verdict.ledger?.[0]?.acceptance,acceptance);
    assert.equal(verdict.followUps,undefined);
  });
  // #1076: planning wrote the case list and the criteria, so a requirement it lost is in neither; the quoted sentence keeps it blocking.
  await t.test('a finding that quotes the owner\'s request is never turned into a note',async()=>{
    const acceptance='The reader also reports the line number.',summary=`The owner asked "${acceptance}" and it is missing`;
    // The tag and the quoted sentence each keep it blocking: a real run gave the sentence in the summary only.
    for(const [index,[tag,ledger]] of ([['owner',[]],['none',[{finding:1,acceptance}]]] as const).entries()){
      const verdict=await assess(`owner-request-${index}`,list,[{summary,case:tag}],{criteria,ledger});
      assert.equal(verdict.status,'rejected');
      assert.equal(verdict.findings?.length,1);
      assert.match(verdict.findings![0]!,/The reader also reports the line number/);
      assert.equal(verdict.followUps,undefined);
    }
  });
  const passed=await assess('only-note',list,[edge],{criteria});
  assert.equal(passed.status,'passed');
  assert.deepEqual(passed.followUps,[edge.summary]);
  for(const [name,brief,findings] of [
    ['missing-tag',list,[{summary:edge.summary}]],['unknown-id',list,[{...edge,case:'Expected'}]],['listed-id',list,[blocker]],
    ['missing-block','Read inputs',[edge]],['invalid-json',fence('{invalid'),[edge]],['empty-list',fence('{"cases":[]}'),[edge]],
    ['duplicate-id',fence('{"cases":[{"id":"a","text":"one"},{"id":"a","text":"two"}]}'),[edge]],
    ['duplicate-block',list+'\n'+list,[edge]],['look-alike',list.replace('crucible-cases','crucible-cases-extra'),[edge]],
    ['nested-fence',['````markdown',list,'````'].join('\n'),[edge]],
  ] as const){
    const verdict=await assess(name,brief,[...findings],{criteria});
    assert.equal(verdict.status,'rejected',name);
    assert.equal(verdict.followUps,undefined,name);
  }
  await t.test('mixed findings retain the whole rejection and ledger',async()=>{
    const verdict=await assess('mixed',list,[edge,blocker],{criteria,ledger:[{finding:1,class:'edge'},{finding:2,class:'expected'}]});
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[edge.summary,blocker.summary]);
    assert.equal(verdict.followUps,undefined);
    assert.deepEqual(verdict.ledger?.map(note=>[note.finding,(note as {class?:string}).class]),[[1,'edge'],[2,'expected']]);
  });
  // #1146: these notes never left the verdict, so a known bug was delivered as "nothing is missing".
  await t.test('a noted wrong result leaves the verdict whether the review passes or rejects, and a minor remark does not',async()=>{
    const wrong='A second undo repeats a row (sum.mjs:4)',followUps=[{kind:'wrong-result',note:wrong},{kind:'test-gap',note:'Test one row'},{kind:'idea',note:'Rename it'}];
    const accepted=await assess('noted-pass',list,[],{pass:true,criteria,followUps});
    assert.equal(accepted.status,'passed');
    assert.deepEqual(accepted.followUps,[wrong]);
    const rejected=await assess('noted-rejection',list,[blocker],{criteria,followUps});
    assert.equal(rejected.status,'rejected');
    assert.deepEqual(rejected.findings,[blocker.summary],'a note never becomes a finding to repair');
    assert.deepEqual(rejected.followUps,[wrong]);
    assert.deepEqual((await assess('noted-both',list,[edge],{criteria,followUps})).followUps,[edge.summary,wrong]);
  });
  const unmetCriteria=[{met:false,note:'Expected input remains unreadable'},criteria[1]];
  const unmet=await assess('unmet-criterion',list,[edge],{pass:true,criteria:unmetCriteria});
  assert.equal(unmet.status,'rejected','a case note cannot satisfy an unmet acceptance criterion');
  await t.test('an unmet acceptance criterion keeps the finding in the rejection',async()=>{
    const verdict=await assess('unmet-rejection',list,[edge],{criteria:unmetCriteria});
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[edge.summary]);
    assert.equal(verdict.followUps,undefined);
  });
  await t.test('a matching structured acceptance blocker survives an absent criteria report',async()=>{
    const binding={candidate,base,briefRevision:1,policyHash:'p'.repeat(64)};
    const reference='Read the expected input';
    const finding={summary:blocker.summary,case:'none'};
    const verdict=await assess('structured-acceptance',list,[finding],{mvpReview:{version:1,binding,findings:[{
      ...finding,classification:'BLOCKER',basis:'acceptance',reference,location:'reader',evidence:['Input was refused'],
    }]}},{binding,acceptance:[reference]});
    assert.equal(verdict.status,'rejected');
    assert.deepEqual(verdict.findings,[finding.summary]);
    assert.equal(verdict.followUps,undefined);
  });
  await t.test('case fences allow only three backticks and ASCII spaces around the specified markers',async t=>{
    const [opening,payload,closing]=list.split('\n');
    assert.ok(opening&&payload&&closing);
    for(const [name,start,end] of [
      ['closing-nbsp',opening,closing+'\u00a0'],['opening-nbsp',opening+'\u00a0',closing],
      ['long-fence','`'+opening,'`'+closing],['indented-opening',' '+opening,closing],
      ['indented-closing',opening,' '+closing],['opening-tab',opening+'\t',closing],
    ] as const)await t.test(name,async()=>{
      const verdict=await assess(name,[start,payload,end].join('\n'),[edge],{criteria});
      assert.equal(verdict.status,'rejected');
      assert.equal(verdict.followUps,undefined);
    });
    const valid=await assess('fence-ascii-spaces',[opening+'  ',payload,closing+'  '].join('\r\n'),[edge],{criteria});
    assert.equal(valid.status,'passed');
  });
});

test('closed case parsing ignores terminated and unterminated HTML comments',async t=>{
  const list=['```crucible-cases','{"cases":[{"id":"expected","text":"Read the expected input"}]}','```'].join('\n');
  for(const end of ['\n-->',''])await t.test(end?'terminated':'unterminated',()=>{
    assert.equal(closedCaseBlock('<!--\n'+list+end),undefined);
    assert.deepEqual(closedCaseBlock(list+'\n<!--\n'+list+end),closedCaseBlock(list));
  });
});
