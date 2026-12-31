// What the reader has in front of them stays: over a turn of the phone, an update, a reload and a lost connection.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {base,browser,fixture,held,nextDashboardPoll,now,open,signIn,skip,states} from './dashboard-browser-fixture.ts';
import {usageState} from './usage-fixture.ts';

const at = (page:Page) => page.evaluate(()=>Math.round(scrollY));
const comeBack = (page:Page) => page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));

for (const [width,height] of [[320,568],[390,844]] as const) test(`turning a phone of ${width}x${height} and back returns to the place the reader was at, on every long page (#1315)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const goal = states['split-graph']!.running.find(item=>item.outcomes.length>1)!, errors:string[] = [];
  const page = await open('split-graph',{width,height,mobile:true,snapshot:{...usageState(states['split-graph']!,now),running:states['split-graph']!.running},errors});
  try {
    for (const path of ['/','/#history','/usage','/#detail='+goal.id]) {
      await page.setViewportSize({width,height});
      await page.goto('about:blank');
      await page.goto(base+path);
      await page.locator('#boot').waitFor({state:'hidden'});
      if (path==='/usage') await page.locator('.ur-timeline').first().waitFor();
      const seen = () => page.evaluate(()=>{
        const main = document.querySelector('main')!.getBoundingClientRect();
        return Math.round(scrollY/(main.height-innerHeight+1)*100);
      });
      await page.evaluate(()=>scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*.6));
      const place = await at(page), part = await seen();
      assert.ok(place>40,path+' is long enough to scroll: '+place);
      await page.clock.runFor(500);
      await page.setViewportSize({width:height,height:width});
      await page.waitForFunction(()=>innerWidth===1024);
      await page.clock.runFor(1500);
      if (part>0) assert.ok(await seen()>part/4,`${path} on its side does not start at the top: ${await seen()} of ${part}`);
      await page.setViewportSize({width,height});
      await page.waitForFunction(wide=>innerWidth===wide,width);
      await page.clock.runFor(1500);
      assert.ok(Math.abs(await at(page)-place)<8,`${path}: ${await at(page)} instead of ${place}`);
    }
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('news about a goal does not move the reader of its graph (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['split-graph']!), goal = snapshot.running.find(item=>item.outcomes.length>1)!;
  const page = await open('split-graph',{width:390,height:700,mobile:true,snapshot,path:'/#detail='+goal.id});
  try {
    await page.locator('.desk-request-tickets').getByRole('button',{name:'Graph',exact:true}).click();
    await page.getByRole('region',{name:'Goal graph',exact:true}).waitFor();
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight-innerHeight-200));
    const place = await at(page);
    goal.outcomes.find(item=>item.state==='running')!.rounds = 7;
    goal.reason = 'Something new.';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);await nextDashboardPoll(page);
    assert.ok(place>100&&Math.abs(await at(page)-place)<40,`${await at(page)} instead of ${place}`);
  } finally {await page.close();}
});

test('a reload keeps the place on every page (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  writeFileSync(fixture,JSON.stringify(usageState(states.busy!,now)));
  // Without the test clock, which hides from a page how it was navigated to.
  const page = await browser!.newPage({viewport:{width:390,height:500},isMobile:true,hasTouch:true});
  try {
    await signIn(page);
    for (const path of ['/','/#history','/usage']) {
      await page.goto('about:blank');
      await page.goto(base+path);
      await page.locator('#boot').waitFor({state:'hidden'});
      if (path==='/usage') await page.locator('.ur-timeline').first().waitFor();
      const place = await page.evaluate(()=>{scrollTo(0,200);return scrollY;});
      assert.equal(place,200,path);
      await page.waitForTimeout(500);
      await page.reload();
      await page.waitForFunction(place=>Math.abs(scrollY-place)<2,place,{timeout:8000});
    }
  } finally {await page.close();}
});

test('a refresh that hangs after a return gives the page back, and what the loading screen covers takes no key (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440,height:900});
  try {
    const nav = page.locator('.desk-rail [data-desk-focus="projects"]');
    await nav.focus();
    const release = await held(page);
    await comeBack(page);
    await page.locator('#boot').waitFor();
    await page.keyboard.press('Enter');
    assert.equal(new URL(page.url()).pathname,'/','Enter does not open a page behind the loading screen');
    await page.clock.runFor(6000);
    await page.locator('#boot').waitFor({state:'hidden'});
    assert.equal(await nav.evaluate(node=>node===document.activeElement),true,'the focus is back');
    release();
  } finally {await page.close();}
});

test('a return that brings news keeps the focus on what the reader had (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.busy!), page = await open('busy',{width:1440,height:900,snapshot,path:'/#needs'});
  try {
    const request = page.locator('.desk-request :is(a,button)').first();
    await request.focus();
    const name = () => page.evaluate(()=>(document.activeElement as HTMLElement).innerText.slice(0,60)), before = await name(), release = await held(page);
    await comeBack(page);
    await page.locator('#boot').waitFor();
    for (const goal of snapshot.needsYou) goal.title += ', changed';
    writeFileSync(fixture,JSON.stringify(snapshot));
    release();
    await page.locator('#boot').waitFor({state:'hidden'});
    await page.getByText(', changed').first().waitFor();
    assert.ok(before);
    assert.equal(await name(),before);
    assert.equal(await request.evaluate(node=>node.contains(document.activeElement)),true);
  } finally {await page.close();}
});

test('what the reader does right after a turn wins (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844,mobile:true});
  try {
    await page.evaluate(()=>scrollTo(0,600));
    await page.clock.runFor(500);
    await page.setViewportSize({width:844,height:390});
    await page.waitForFunction(()=>innerWidth===1024);
    await page.evaluate(()=>{dispatchEvent(new Event('touchstart'));scrollTo(0,10);});
    await page.clock.runFor(1500);
    assert.equal(await at(page),10);
  } finally {await page.close();}
});

test('a phone without memory for the loading picture still refreshes on its return (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('busy',{width:390,height:844,mobile:true,errors});
  try {
    await page.evaluate(()=>{HTMLCanvasElement.prototype.getContext = () => null;});
    const asked = page.waitForRequest('**/api/dashboard');
    await comeBack(page);
    await asked;
    await page.locator('#boot').waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('without a connection a link to another page keeps the page, and Usage reads again by itself (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('busy',{width:390,height:844,mobile:true,path:'/usage',snapshot:usageState(states.busy!,now),errors});
  try {
    await page.locator('.usage-report[aria-busy=false]').waitFor();
    await page.route('**/api/**',route=>route.abort('connectionreset'));
    await page.getByLabel('Period',{exact:true}).selectOption({label:'Today'});
    await page.locator('.ur-blank[role=alert]').waitFor();
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent!=='Online');
    await page.locator('#superagent-link').click();
    await page.getByText('The dashboard is not connected.').waitFor();
    assert.equal(new URL(page.url()).pathname,'/usage');
    await page.unroute('**/api/**');
    await page.clock.runFor(6000);
    await page.locator('.usage-report').getByRole('alert').waitFor({state:'detached'});
    assert.match(await page.locator('.ur-foot, .usage-report').first().innerText(),/Jan 15, 2026/);
  } finally {await page.close();}
});

test('the graph of a finished goal shows its tickets and what waited for what (#1315)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['split-graph']!), goal = snapshot.running.find(item=>item.outcomes.length>1)!;
  Object.assign(goal,{state:'delivered',active:false,needsYou:false,need:undefined,needs:undefined,endedAt:new Date(now-60_000).toISOString()});
  for (const outcome of goal.outcomes) Object.assign(outcome,{state:'delivered',active:false,phase:undefined,step:'Delivered'});
  snapshot.running = snapshot.running.filter(item=>item!==goal);
  snapshot.needsYou = snapshot.needsYou.filter(item=>item.id!==goal.id);
  snapshot.history.unshift(goal);
  const page = await open('split-graph',{width:1440,height:900,snapshot,path:'/#detail='+goal.id});
  try {
    await page.locator('.desk-request-tickets').getByRole('button',{name:'Graph',exact:true}).click();
    const graph = page.getByRole('region',{name:'Goal graph',exact:true});
    await graph.waitFor();
    assert.equal(await graph.locator('.map-ticket').count(),goal.outcomes.length);
    assert.match(await graph.locator('.map-ticket',{hasText:'#45'}).getAttribute('aria-label')??'',/Delivered/);
    assert.match(await graph.locator('.map-ticket',{hasText:'#45'}).getAttribute('aria-label')??'',/waited for #41, #42, held up #46/);
    if (process.env.HF_DASHBOARD_SHOTS) await graph.screenshot({path:process.env.HF_DASHBOARD_SHOTS+'/finished-goal.png'});
  } finally {await page.close();}
});

test('back from a ticket the Usage list stands where the reader left it',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:664,mobile:true,path:'/usage',snapshot:usageState(states.busy!,now)});
  const report = page.locator('.usage-report[aria-busy=false]');
  try {
    await report.waitFor();
    // A tap further down the page notes that place, and the next page of the report starts at its top.
    await page.evaluate(()=>scrollTo(0,900));
    await page.getByRole('tab',{name:'Tickets'}).or(page.getByRole('button',{name:'Tickets',exact:true})).or(page.getByRole('link',{name:'Tickets',exact:true})).first().click();
    await report.waitFor();
    const row = page.locator('.usage-report').getByRole('button',{name:/^#\d+/}).first();
    // The reader looks through the whole list, then goes up and taps at once.
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    await page.waitForTimeout(500);
    await row.evaluate(node=>node.scrollIntoView({block:'center'}));
    const before = await page.evaluate(()=>scrollY);
    await row.evaluate(node=>(node as HTMLElement).click());
    await page.locator('#sheet').waitFor();
    await page.goBack();
    await page.locator('#sheet').waitFor({state:'hidden'});
    await report.waitFor();
    await page.waitForTimeout(500);
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-before)<5,`${before} became ${await page.evaluate(()=>scrollY)}`);
  } finally {await page.close();}
});
