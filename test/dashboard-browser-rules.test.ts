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
import {rulesFixture} from './dashboard-rules-fixture.ts';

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
    assert.equal(await rules.getByRole('tab').count(),4);
    assert.equal(await rules.getByRole('tab',{selected:true}).innerText(),'Invariants');
    await guideLink(rules);
    // Areas come from the rule file or ID prefix; the numbered rules are Project-wide.
    for(const area of ['Ledger invariants','Access invariants','Billing invariants','Project-wide invariants'])await rules.getByRole('table',{name:area}).waitFor();
    const ledger=rules.getByRole('table',{name:'Ledger invariants'});
    const row=ledger.getByRole('row',{name:/LEDGER-002/});
    assert.match(await row.innerText(),/Verifier/);
    await row.getByRole('button',{name:'LEDGER-002 on #147: Sent back, then fixed'}).waitFor();
    await row.getByRole('button',{name:'LEDGER-002 on #149: Not touched'}).waitFor();
    await ledger.getByRole('row',{name:/LEDGER-001/}).getByRole('button',{name:'LEDGER-001 on #144: Changed by your decision'}).waitFor();
    assert.match(await ledger.getByRole('row',{name:/LEDGER-001/}).innerText(),/Check/);
    assert.match(await rules.getByRole('table',{name:'Access invariants'}).getByRole('row',{name:/AUTH-001/}).innerText(),/Pending/);
    await rules.getByRole('table',{name:'Billing invariants'}).getByText('Scope typo: applies everywhere').waitFor();
    // A square opens the rule's page with that delivery's evidence highlighted.
    await row.getByRole('button',{name:'LEDGER-002 on #147: Sent back, then fixed'}).click();
    const rulePage=rules.getByRole('article',{name:'LEDGER-002'});
    await rulePage.getByText('Verifier judges').waitFor();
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
    await lists.getByRole('region',{name:'Worth a real check'}).getByRole('button',{name:/LEDGER-002/}).waitFor();
    const checks=lists.getByRole('table',{name:'This project’s checks'});
    await guideLink(lists.getByRole('region',{name:'This project’s checks'}));
    // The full tier runs again at integration; hosted CI runs once on the change, and integration carries its result over.
    const when=(name:RegExp)=>checks.getByRole('row',{name}).getByRole('cell').first().innerText();
    assert.equal(await when(/^lint/),'Every change');
    assert.equal(await when(/^integration/),'Every change and at merge');
    assert.equal(await when(/^GitHub Actions/),'Every change');
    await checks.getByText('npm run lint → eslint src --max-warnings 0').waitFor();
    assert.match(await checks.getByRole('row',{name:/^lint/}).innerText(),/\b9\b[\s\S]*\b0\b/);
    await checks.getByText('Proves LEDGER-001').waitFor();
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

test('at phone width the Rules grid scrolls sideways inside its box and the page does not (#989)',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-run',{width:390,height:844,mobile:true,path:'/project?project='+project,snapshot:snapshot(),errors});
  try{
    const rules=section(page);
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
