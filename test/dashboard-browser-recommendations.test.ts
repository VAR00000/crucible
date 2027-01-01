import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {demoState} from './dashboard-demo-fixture.ts';
import {base,now,open,overflow,shot,skip} from './dashboard-browser-fixture.ts';
import {readerFaults} from './dashboard-screens-fixture.ts';

const project='expense-report';
const snapshot=()=>{const {view,projectDetails}=demoState(now);return {...view,projectDetails} as unknown as DashboardView;};

for(const mobile of [false,true])test(`the project says what it does not use yet, and Back returns to its page, on a ${mobile?'phone':'desktop'}`,async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-run',{...(mobile?{width:390,height:844,mobile}:{width:1440,height:1000}),path:'/project?project='+project,snapshot:snapshot(),errors});
  try{
    const link=page.getByRole('link',{name:/^Recommendations \(\d+\)$/});
    const count=Number(/\d+/.exec(await link.innerText())![0]);
    await link.click();
    await page.getByRole('heading',{name:'Recommendations',level:1}).waitFor();
    const worth=page.getByRole('region',{name:'Worth a look'});
    assert.equal(await worth.getByRole('listitem').count(),count);
    const offer=worth.locator('[data-offer="app-evidence"]');
    assert.match(await offer.innerText(),/This project has a user interface\.[\s\S]*“Set up the running-app check for this project\.”/);
    assert.match(await offer.getByRole('link',{name:'Guide: Running-app check'}).getAttribute('href')??'',/^https:\/\/github\.com\/VAR00000\/crucible\/blob\/canary\/docs\//);
    // Every kind of check stands together, used or not, with what it does.
    const kinds=page.getByRole('region',{name:'Every kind of check'});
    assert.equal(await kinds.getByRole('listitem').count(),15);
    assert.match(await kinds.locator('[data-check=mutation]').innerText(),/^Mutation testing\s+Plants small bugs in the changed code to see whether your tests notice\.\s+In use$/);
    assert.match(await kinds.locator('[data-check=evals]').innerText(),/^Tests of your app’s AI features \(evals\)[\s\S]*Not used yet$/);
    // A kind that has nothing to look at says why, and the TypeScript project shows it in use.
    assert.match(await kinds.locator('[data-check=type-check]').innerText(),/\sNo TypeScript or Python found$/);
    assert.doesNotMatch(await kinds.innerText(),/apply here/);
    const others=await page.getByRole('region',{name:'Also in use'}).innerText();
    assert.match(others,/Issue tracker\s+Starts work from/);
    assert.doesNotMatch(others,/Mutation testing/);
    const words=await page.locator('main').innerText();
    assert.ok(words.indexOf('Not interested in one?')<words.indexOf('\nAlso in use\n'),'what you use already is nothing to turn down');
    assert.equal(await page.locator('.offer button').count(),0,'read-only: nothing here switches anything on');
    assert.equal(await overflow(page),0);
    assert.deepEqual(await readerFaults(page),[]);
    await shot(page,'recommendations-'+(mobile?'phone':'desktop'));
    // A reload stays here, and Back leads to the project.
    await page.reload();
    await page.getByRole('heading',{name:'Recommendations',level:1}).waitFor();
    await page.goBack();
    await page.getByRole('heading',{name:project,level:1}).waitFor();
    // Opened from Projects, the button leads to the project too.
    await page.goto(base+'/projects?project='+project);
    await page.locator('.desk-projects-head').getByRole('link',{name:'Recommendations'}).click();
    await page.getByRole('button',{name:'Back to '+project}).click();
    await page.getByRole('heading',{name:project,level:1}).waitFor();
    assert.ok(!page.url().includes('recommendations'));
    await page.goto(base+'/project?project=rates-service#recommendations=1');
    await page.getByRole('heading',{name:'Recommendations',level:1}).waitFor();
    assert.match(await page.locator('[data-check=type-check]').innerText(),/\sIn use$/);
    assert.deepEqual(await readerFaults(page),[]);
    await shot(page,'recommendations-typescript-'+(mobile?'phone':'desktop'));
    await page.goto(base+'/projects?project='+project);
    await page.locator('.desk-projects-head').waitFor();
    await shot(page,'recommendations-projects-'+(mobile?'phone':'desktop'));
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('settings that cannot be read give no list instead of a wrong one',async t=>{
  if(skip())return t.skip(skip() as string);
  const broken={...snapshot(),projectDetails:{[project]:{problem:'Project setup is unavailable.'}}} as unknown as DashboardView;
  const page=await open('phone-run',{path:'/project?project='+project+'#recommendations=1',snapshot:broken});
  try{
    await page.getByRole('status').filter({hasText:'There is no list'}).waitFor();
    assert.equal(await page.locator('.offer').count(),0);
  }finally{await page.close();}
});
