// The project's Rules section in a real browser (#989), against fixture mode. It answers the portal walk's Rules question on
// every PR: for each rule the owner can read its area, its enforcement, and whether it held, was sent back or did not apply on a
// named delivery; an untouched rule shows under "Not tested lately", never under "never sent back".
import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import type {Locator,Page} from 'playwright-core';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {now,open,overflow,shot,skip,states} from './dashboard-browser-fixture.ts';
import {rulesFacts,rulesFixture} from './dashboard-rules-fixture.ts';
import {namedInvariantIndex} from '../src/checks/architecture.ts';
import {rulesView} from '../src/dashboard/dashboard-rules.ts';

const project='fixture-toolkit';
const snapshot=()=>({...structuredClone(states['phone-run']!),projectDetails:{[project]:{
  setup:{repo:'C:/work/billing-api',target:'main',tracker:{type:'none'},roles:[],checks:[{name:'lint',stage:'fast',executable:'npm'}],parallelism:'auto',
    maxRepairRounds:5,triage:{narrowingRounds:2},budgets:{},caseListRequired:false},
  readiness:[],rules:rulesFixture(now,project),
}}}) as unknown as DashboardView;
const section=(page:Page)=>page.getByRole('region',{name:'Invariants',exact:true});
/** The one guide link in this part of the page opens a document this repository publishes, in a new tab. */
async function guideLink(part:Locator){
  const link=part.getByRole('link',{name:'Invariant or check? How to choose'});
  assert.equal(await link.count(),1);
  const url=await link.getAttribute('href');
  const path=/^https:\/\/github\.com\/VAR00000\/crucible\/blob\/canary\/(docs\/[\w-]+\.md)$/.exec(url??'')?.[1];
  assert.ok(path&&existsSync(new URL('../'+path,import.meta.url)),String(url));
  assert.equal(await link.getAttribute('target'),'_blank');
}

test('the Rules section shows each rule\'s area, enforcement and what it did on each delivery, read-only (#989)',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-run',{width:1440,height:1000,path:'/project?project='+project,snapshot:snapshot(),errors});
  try{
    const rules=section(page);
    await rules.getByRole('heading',{name:'Invariants',level:2}).waitFor();
    await rules.getByText('read-only: change invariants through your superagent.').waitFor();
    assert.equal(await rules.getByRole('tab').count(),5);
    assert.equal(await rules.getByRole('tab',{selected:true}).innerText(),'Invariants');
    await guideLink(rules);
    await rules.getByRole('tab',{name:'Compare'}).click();
    // Areas come from the rule file or ID prefix; the numbered rules are Project-wide.
    for(const area of ['Ledger invariants','Access invariants','Billing invariants','Project-wide invariants'])await rules.getByRole('table',{name:area}).waitFor();
    const ledger=rules.getByRole('table',{name:'Ledger invariants'});
    const row=ledger.getByRole('row',{name:/LEDGER-002/});
    assert.match(await row.innerText(),/Verifier/);
    await row.getByRole('button',{name:'LEDGER-002 on #147: Sent back, then fixed'}).waitFor();
    await row.getByRole('button',{name:'LEDGER-002 on #149: Not touched'}).waitFor();
    await ledger.getByRole('row',{name:/LEDGER-001/}).getByRole('button',{name:'LEDGER-001 on #144: Changed by your decision'}).waitFor();
    assert.match(await ledger.getByRole('row',{name:/LEDGER-001/}).innerText(),/Verifier \+ check/);
    assert.match(await rules.getByRole('table',{name:'Access invariants'}).getByRole('row',{name:/AUTH-001/}).innerText(),/Verifier \+ test/);
    await rules.getByRole('table',{name:'Billing invariants'}).getByText('Scope typo: applies everywhere').waitFor();
    // A square opens the rule's page with that delivery's evidence highlighted.
    await row.getByRole('button',{name:'LEDGER-002 on #147: Sent back, then fixed'}).click();
    const rulePage=rules.getByRole('article',{name:'LEDGER-002'});
    await rulePage.getByText('only the Verifier guards it.',{exact:false}).waitFor();
    await rulePage.getByText('The adjustment row has no author.',{exact:false}).waitFor();
    assert.match(await rulePage.locator('li[aria-current]').innerText(),/#147/);
    await ledger.getByRole('button',{name:/^LEDGER-001 Never overwrite/}).click();
    await rules.getByRole('article',{name:'LEDGER-001'}).getByText('npx vitest run test/ledger/append.test.ts').waitFor();
    // Nothing in the section changes state.
    assert.equal(await rules.locator('form,input,textarea,select').count(),0);
    await shot(page,'rules-desktop');

    await rules.getByRole('tab',{name:'Health'}).click();
    const lists=rules.getByRole('tabpanel');
    const untested=lists.getByRole('region',{name:'Not tested lately'}),quiet=lists.getByRole('region',{name:'Applied often, never sent anything back'});
    await untested.getByRole('button',{name:/AUTH-003/}).waitFor();
    assert.equal(await quiet.getByRole('button',{name:/AUTH-003/}).count(),0);
    assert.equal(await quiet.getByRole('button',{name:/BILLING-001/}).count(),0);
    await quiet.getByRole('button',{name:/Invariant 1/}).waitFor();
    await lists.getByRole('region',{name:'Sent back often'}).getByRole('button',{name:/LEDGER-002/}).waitFor();
    const checks=lists.getByRole('table',{name:'This project’s checks'});
    await guideLink(lists.getByRole('region',{name:'This project’s checks'}));
    // The full tier runs again at integration; hosted CI runs once on the change, and integration carries its result over.
    const when=(name:RegExp)=>checks.getByRole('row',{name}).getByRole('cell').first().innerText();
    assert.equal(await when(/^lint/),'Every change');
    assert.equal(await when(/^integration/),'Every change and at merge');
    assert.equal(await when(/^GitHub Actions/),'Every change');
    await checks.getByText('npm run lint → eslint src --max-warnings 0').waitFor();
    assert.match(await checks.getByRole('row',{name:/^lint/}).innerText(),/\b9\b[\s\S]*\b0\b/);
    await checks.getByText('Linked to LEDGER-001').waitFor();
    await shot(page,'rules-health');

    await rules.getByRole('tab',{name:'Deliveries'}).click();
    const first=rules.getByRole('tabpanel').getByRole('listitem').filter({hasText:'Partial refunds for annual plans'}).first();
    await first.getByText('coverage 84% (min 80)').waitFor();
    await first.getByText('mutation: 0 survivors in changed files (max 1)').waitFor();
    await first.getByRole('button',{name:/Show checks and tools/}).click();
    await rules.getByRole('list',{name:'Checks of #151'}).getByText('failed, then passed after the fix (round 1)',{exact:false}).waitFor();
    assert.deepEqual(await rules.getByRole('list',{name:'Checks of #151'}).locator('.rules-tier').allTextContents(),
      ['Every change (fast)','Every change and at merge (full)','Every change (hosted CI)']);
    await rules.getByRole('tabpanel').getByRole('listitem').filter({hasText:'Allow reversal entries'}).first().getByText('mutation: not configured').waitFor();

    await rules.getByRole('tab',{name:'Changes'}).click();
    await rules.getByRole('tabpanel').getByText('Why: Allow reversals for chargebacks').waitFor();
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('when the project setup cannot be read, the page says so for the invariants instead of reading them for ever',async t=>{
  if(skip())return t.skip(skip() as string);
  const broken={...snapshot(),projectDetails:{[project]:{problem:'Project setup is unavailable.'}}} as unknown as DashboardView;
  const page=await open('phone-run',{path:'/project?project='+project,snapshot:broken});
  try{
    await section(page).getByRole('status').filter({hasText:'The invariants could not be read.'}).waitFor();
    assert.equal(await page.getByText('Reading the invariants…').count(),0);
  }finally{await page.close();}
});

test('an update of the project page keeps the invariant grids where they were scrolled and the keyboard where it was',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('phone-run',{width:390,height:844,mobile:true,path:'/project?project='+project,snapshot:snapshot()});
  try{
    await section(page).getByRole('tab',{name:'Compare'}).click();
    const rules=section(page), grid=rules.locator('.rules-grid-wrap').nth(1);
    await grid.waitFor();
    await grid.evaluate(element=>{element.scrollLeft=120;});
    for(const control of [rules.getByRole('button',{name:'LEDGER-002 on #147: Sent back, then fixed'}),rules.getByRole('tab',{name:'Invariants'}),
      page.getByRole('link',{name:/^Delivered /})]){
      await control.focus();
      const before=await grid.evaluate(element=>element.scrollLeft);
      const shown=await control.elementHandle();
      // A minute later the page draws itself again.
      await page.clock.fastForward(61_000);
      await page.waitForFunction(element=>!element!.isConnected,shown);
      assert.equal(await control.evaluate(element=>element===document.activeElement),true,await control.textContent()??'');
      assert.equal(await grid.evaluate(element=>element.scrollLeft),before);
    }
  }finally{await page.close();}
});

test('choosing an invariant brings its page into view only when it is out of sight',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const [width,height,mobile] of [[390,844,true],[1024,700,false],[1440,1000,false]] as const){
    const page=await open('phone-run',{width,height,mobile,path:'/project?project='+project,snapshot:snapshot()});
    try{
      await section(page).getByRole('tab',{name:'Compare'}).click();
      const rules=section(page), button=rules.getByRole('button',{name:/^LEDGER-001 Never overwrite/});
      const title=rules.getByRole('article',{name:'LEDGER-001'}).getByRole('heading',{level:3});
      const seen=()=>title.evaluate(element=>{const box=element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.left+2,box.top+box.height/2));});
      await button.evaluate(element=>element.scrollIntoView({block:'center'}));
      await button.click();
      const beside=width===1440, before=await page.evaluate(()=>scrollY);
      await page.waitForFunction(()=>{const box=document.querySelector('.rules-page h3')!.getBoundingClientRect();return box.top>=0&&box.bottom<=innerHeight;});
      await page.waitForTimeout(600);
      assert.equal(await seen(),true,width+': the invariant\'s page is in sight, below the header');
      if(beside){
        // It stands beside the grids: with its name in sight a choice leaves the page where it is.
        await title.evaluate(element=>element.scrollIntoView({block:'center'}));
        const place=await page.evaluate(()=>scrollY);
        await rules.getByRole('button',{name:'LEDGER-001 on #144: Changed by your decision'}).evaluate(element=>(element as HTMLElement).click());
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(()=>scrollY),place,'from '+before);
      }
    }finally{await page.close();}
  }
});

test('at phone width the Rules grid scrolls sideways inside its box and the page does not (#989)',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-run',{width:390,height:844,mobile:true,path:'/project?project='+project,snapshot:snapshot(),errors});
  try{
    const rules=section(page);
    await rules.getByRole('tab',{name:'Compare'}).tap();
    await rules.getByRole('table',{name:'Ledger invariants'}).waitFor();
    assert.equal(await overflow(page),0);
    const wrap=rules.locator('.rules-grid-wrap').first();
    assert.ok(await wrap.evaluate(element=>element.scrollWidth>element.clientWidth),'the grid scrolls inside its box');
    await rules.getByRole('tab',{name:'Health'}).tap();
    await rules.getByRole('region',{name:'Not tested lately'}).waitFor();
    assert.equal(await overflow(page),0);
    await shot(page,'rules-phone');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

/** The project page with `rules`, on the given screen. */
const withRules=(rules:unknown)=>{const view=snapshot();(view as unknown as {projectDetails:Record<string,{rules:unknown}>}).projectDetails[project]!.rules=rules;return view;};
/** Six invariants of the fixture and 60 more in two areas, as a project with many has them. */
const manyRules=()=>{
  const facts=rulesFacts(now,project);
  const more=['stock','ways'].flatMap(area=>Array.from({length:30},(_,number)=>{
    const id=area.toUpperCase()+'-'+String(number+1).padStart(3,'0');
    return {index:namedInvariantIndex(id),id,source:`docs/invariants/${area}.md`,rule:`**${id}** **Promise ${number+1} of ${area} is kept.** It holds for all. check: test/${area}.test.ts "promise ${number+1}"`};
  }));
  return rulesView({...facts,rules:[...facts.rules,...more],checkLines:Object.fromEntries(['stock','ways'].map(area=>[`docs/invariants/${area}.md`,
    Array.from({length:30},(_,number)=>`check: test/${area}.test.ts "promise ${number+1}"`)]))});
};

test('a property test and a Lean proof stand out among the checks, and the box says in words what each property test showed (#1173)',async t=>{
  if(skip())return t.skip(skip() as string);
  const facts=rulesFacts(now,project),property=(name:string)=>({name,kind:'property test' as const,tier:'fast' as const,tool:'node --test properties/a.js'});
  facts.checks=[...facts.checks.map(check=>check.name==='LEDGER-001 append test'?{...check,kind:'property test' as const}:check),
    property('LEDGER-001 random order'),property('random totals'),{name:'LEDGER-002 Author',kind:'Lean proof',tier:'fast',tool:'proofs/Ledger.lean'}];
  const view=rulesView(facts),stat=(name:string)=>view.health.checks.find(check=>check.name===name)!;
  assert.deepEqual([stat('LEDGER-001 append test').last,stat('LEDGER-001 random order').last],['passed',undefined]);
  // Seven more that held: the box names the ones that need a look and only counts most of these.
  for(let number=1;number<=7;number++)view.health.checks.push({...stat('random totals'),name:'held '+number,tried:{times:number,failed:0,unsteady:0},last:'passed'});
  view.health.checks.push({...stat('random totals'),name:'broken now',tried:{times:3,failed:2,unsteady:0},last:'failed'},{...stat('random totals'),name:'long ago',last:'passed'});
  for(const [width,height,mobile] of [[1440,1000,false],[844,390,true],[390,844,true]] as const){
    const page=await open('phone-run',{width,height,mobile,path:'/project?project='+project,snapshot:withRules(view)});
    try{
      const rules=section(page);
      await rules.getByRole('tab',{name:'Health'}).click();
      const row=(name:string)=>rules.getByRole('table',{name:'This project’s checks'}).getByRole('row',{name:new RegExp('^'+name)}).locator('.rules-kind');
      assert.equal(await row('LEDGER-001 append test').innerText(),'Property test');
      assert.equal(await row('LEDGER-002 Author').innerText(),'Lean proof');
      const colours=await Promise.all(['lint','LEDGER-001 append test','LEDGER-002 Author','coverage','mutation','GitHub Actions'].map(name=>row(name).evaluate(label=>getComputedStyle(label).color)));
      assert.equal(new Set(colours).size,6,'Each kind has its own colour');
      assert.equal(await row('LEDGER-001 append test').locator('svg').count(),1);
      assert.deepEqual(await rules.getByRole('region',{name:'Property tests'}).getByRole('listitem').allInnerTexts(),[
        'broken now: ran 3 times, failed 2 times. The last run failed.',
        'LEDGER-001 “Never overwrite a posted entry” (LEDGER-001 append test): ran 9 times, failed once. The last run passed.',
        'LEDGER-001 “Never overwrite a posted entry” (LEDGER-001 random order): no run recorded yet.',
        'random totals: no run recorded yet.','long ago: has not run in the last 30 days.',
        'held 1: ran once, never broken.','held 2: ran 2 times, never broken.','held 3: ran 3 times, never broken.','held 4: ran 4 times, never broken.',
        '3 more ran and were never broken.']);
      assert.equal(await overflow(page),0);
    }finally{await page.close();}
  }
});

test('the list shows invariants by area with who guards each and its result, and opens one in full (#1326)',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-run',{width:390,height:844,mobile:true,path:'/project?project='+project,snapshot:snapshot(),errors});
  try{
    const panel=section(page).getByRole('tabpanel'),entry=panel.locator('.rules-entry');
    assert.deepEqual(await panel.locator('.rules-group > summary strong').allInnerTexts(),['Access','Billing','Ledger','Project-wide']);
    assert.match(await panel.getByRole('button',{name:/^LEDGER-001/}).innerText(),/Verifier \+ check\s+Check passed on #151/);
    assert.match(await panel.getByRole('button',{name:/^LEDGER-002/}).innerText(),/Verifier only/);
    assert.match(await section(page).innerText(),/6 invariants in 4 areas: 1 has a test or check that passed, 1 has a test or check without a result, 4 are guarded by the Verifier only\./);
    assert.match(await panel.getByRole('button',{name:/^BILLING-001/}).innerText(),/Scope typo: applies everywhere/);
    // A filter that finds nothing is not offered.
    assert.equal(await panel.getByRole('button',{name:/^Check failed/}).count(),0);
    const search=panel.getByRole('searchbox');
    await search.fill('AUTH-001');
    assert.equal(await entry.count(),1);
    await entry.tap();
    const detail=panel.getByRole('article');
    assert.match(await detail.innerText(),/Tests tagged AUTH-001 has no result yet/);
    await panel.getByRole('button',{name:'Back to all invariants'}).tap();
    await search.fill('');
    await panel.getByRole('button',{name:/^Verifier only ·/}).tap();
    assert.equal(await entry.count(),4);
    await panel.getByRole('button',{name:/LEDGER-002/}).tap();
    assert.match(await detail.innerText(),/Record who made every manual adjustment/);
    assert.match(await detail.innerText(),/only the Verifier guards it/);
    // One word per thing: "invariant" and "Verifier".
    for(const tab of ['Invariants','Compare','Health']){
      await section(page).getByRole('tab',{name:tab}).tap();
      assert.doesNotMatch(await section(page).innerText(),/\brules?\b|\bAI\b|matrix|deterministic/i);
    }
    assert.equal(await overflow(page),0);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('a long list starts as its areas, and both ways back from an invariant return to where it was opened (#1326)',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const [width,height,mobile,turned] of [[390,844,true,false],[390,844,true,true],[1440,1000,false,false]] as const){
    const page=await open('phone-run',{width,height,mobile,path:'/project?project='+project,snapshot:withRules(manyRules())});
    try{
      if(turned){await page.setViewportSize({width:height,height:width});await page.waitForFunction(()=>innerWidth===1024);}
      const panel=section(page).getByRole('tabpanel'),row=panel.getByRole('button',{name:/^WAYS-025/});
      assert.equal(await panel.locator('.rules-entry:visible').count(),0);
      // A named test is no proof that it runs, and no sign that nothing guards the invariant: the page says just that it is named.
      assert.match(await section(page).innerText(),/66 invariants in 6 areas: 1 has a test or check that passed, 1 has a test or check without a result, 60 name a test or check, 4 are guarded by the Verifier only\./);
      assert.match(await panel.locator('.rules-filters').innerText(),/Names a test or check · 60\s+Verifier only · 4/);
      assert.doesNotMatch(await section(page).innerText(),/not tracked|no check|no linked/i);
      await panel.locator('summary',{hasText:'Ways'}).click();
      assert.equal(await panel.locator('.rules-entry:visible').count(),30);
      for(const back of ['button','browser','reload']){
        await row.evaluate(element=>element.scrollIntoView({block:'center'}));
        const before=(await row.boundingBox())!.y;
        assert.match(await row.innerText(),/Verifier\s+Names a test or check/);
        await row.click();
        const detail=panel.getByRole('article',{name:'WAYS-025'});
        await detail.getByText('test/ways.test.ts "promise 25"').waitFor();
        assert.doesNotMatch(await detail.locator('.rules-text').innerText(),/check:/);
        assert.match(await detail.innerText(),/If one of the project’s checks runs it, a failure sends the change back\. To see the result here, ask your superagent for a check named WAYS-025\./);
        const button=panel.getByRole('button',{name:'Back to all invariants'});
        assert.equal(await button.evaluate(element=>{const box=element.getBoundingClientRect();return element.contains(document.elementFromPoint(box.left+4,box.top+box.height/2));}),true,'the way back is in sight');
        if(back==='reload'){await page.reload();await button.waitFor();}
        if(back==='button')await button.click();else await page.goBack();
        await row.waitFor();
        await page.waitForFunction(before=>Math.abs([...document.querySelectorAll('.rules-entry')].find(item=>item.textContent!.startsWith('WAYS-025'))!.getBoundingClientRect().top-before)<3,before);
        assert.equal(await row.evaluate(element=>element===document.activeElement),true);
      }
      assert.match(page.url(),/\/project\?project=/);
    }finally{await page.close();}
  }
});
