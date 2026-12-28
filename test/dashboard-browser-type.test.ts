// Astra's typography (#1267) on every page: titles in Lora at its one weight, everything else in Inter, and pages that still fit.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {base,fixtureLink,browser,now,open,overflow,shot,skip,states,use} from './dashboard-browser-fixture.ts';
import {withCostHolds} from '../src/dashboard/cost-hold-view.ts';
import {dashboardView,goalView,type GoalFacts,type OutcomeFacts,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {goal,outcome} from './dashboard-facts.ts';
import {dot,graphIn,rested} from './dashboard-graph-fixture.ts';

/** Every text on the page that is set in Lora, and every heading, with its font, weight and size. */
const titles = (page:Page) => page.evaluate(()=>[...document.querySelectorAll('body *')].filter(node=>node.getClientRects().length&&node.textContent!.trim()).flatMap(node=>{
  const {fontFamily,fontWeight,fontSize} = getComputedStyle(node), font = fontFamily.split(',')[0]!;
  const lora = font==='Lora', heading = node.matches('h1,h2,h3,h4,[role=heading]'), words = [...node.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim());
  return lora&&words||heading ? [{text:node.textContent!.trim().slice(0,40),kind:node.tagName.toLowerCase(),font,weight:fontWeight,size:parseFloat(fontSize),cap:node.matches('.desk-cap')}] : [];
}));

for (const [width,page_,section] of [[390,30,20],[1440,34,22]] as const) test(`titles are Lora at its one weight and never a small label, on every page at ${width}px (#1267)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('phone-hold-after-replan',{width,snapshot:superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now)});
  try {
    const seen:Awaited<ReturnType<typeof titles>> = [];
    for (const path of ['/','/#needs','/#history','/#drafts','/usage','/projects','/superagent','/whats-new','/project?project=fixture-toolkit']) {
      await page.goto(base+path);
      await page.locator('#boot').waitFor({state:'hidden'});
      await page.locator(':is(#desktop h1,#superagent-title,#whats-new-title,#sheet-title):visible').first().waitFor();
      const all = await titles(page), lora = all.filter(item=>item.font==='Lora');
      assert.ok(lora.some(item=>item.size===page_),path+' has a title of '+page_+'px: '+JSON.stringify(lora));
      assert.deepEqual(lora.filter(item=>item.weight!=='400'),[],path+' makes no title bold by force');
      assert.deepEqual(all.filter(item=>item.cap&&(item.font!=='Inter'||item.size>12)),[],path+' keeps its small labels small');
      assert.ok(await overflow(page)<=0,path+' fits its screen');
      seen.push(...lora);
    }
    assert.ok(seen.some(item=>item.text==='Action log'&&item.size===section),'the action log is a section like the others: '+JSON.stringify(seen.map(item=>[item.text,item.size])));
  } finally {await page.close();}
});

test('the small label over the decided requests stays a label (#1267)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440});
  try {
    // No demo state has a decided request: the label's own rule against the one for titles.
    const label = await page.locator('.desk-content').evaluate(content=>{
      const node = document.createElement('h2');node.className = 'desk-cap';node.textContent = 'Applied decisions · 2';content.append(node);
      const {fontFamily,fontSize,textTransform} = getComputedStyle(node);
      return [fontFamily.split(',')[0],fontSize,textTransform];
    });
    assert.deepEqual(label,['Inter','11px','uppercase']);
  } finally {await page.close();}
});

test('the map measures its names again when the page’s font arrives after it was drawn (#1267)',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('split-graph');
  const context = await browser!.newContext({viewport:{width:1440,height:900}}), page = await context.newPage();
  try {
    let release!:()=>void;
    const wait = new Promise<void>(resolve=>{release = resolve;});
    await page.route('**/fonts/inter.woff2',async route=>{await wait;await route.continue();});
    await page.addInitScript(()=>sessionStorage.setItem('crucible-opened','1'));
    await page.goto(fixtureLink(),{waitUntil:'commit'});
    await page.goto(base+'/projects',{waitUntil:'commit'});
    await dot(graphIn(page),'#41').waitFor();
    await rested(graphIn(page));
    // The map is laid out anew each time its canvas gets a size.
    await graphIn(page).locator('canvas').evaluate(canvas=>{
      const seen = window as unknown as {laid:string[]};seen.laid = [];
      new MutationObserver(()=>seen.laid.push([...document.fonts].find(font=>font.family==='Inter')!.status)).observe(canvas,{attributes:true,attributeFilter:['width']});
    });
    const laid = () => page.evaluate(()=>(window as unknown as {laid:string[]}).laid);
    await page.waitForTimeout(500);
    assert.deepEqual(await laid(),[],'nothing changes while the font is on its way');
    release();
    await page.waitForFunction(()=>(window as unknown as {laid:string[]}).laid.length>0);
    assert.equal((await laid())[0],'loaded');
  } finally {await context.close();}
});

test('the map is never empty for a moment when its size changes (#1267)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width:1440,path:'/projects'});
  try {
    const graph = graphIn(page);
    await dot(graph,'#41').waitFor();
    await rested(graph);
    // Looks in the same moment the picture gets its new size, before any later picture.
    await graph.locator('canvas').evaluate(node=>{
      const canvas = node as HTMLCanvasElement, seen = window as unknown as {empty:number;looked:number};
      seen.empty = seen.looked = 0;
      new MutationObserver(()=>{seen.looked++;if (!canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data.some(value=>value>40)) seen.empty++;})
        .observe(canvas,{attributes:true,attributeFilter:['width']});
    });
    for (const width of [1300,1100,1440]) {await page.setViewportSize({width,height:900});await page.clock.runFor(400);}
    const seen = await page.evaluate(()=>{const {empty,looked} = window as unknown as {empty:number;looked:number};return {empty,looked};});
    assert.ok(seen.looked>0);
    assert.equal(seen.empty,0);
  } finally {await page.close();}
});

for (const width of [390,601,651,768,844]) test(`the Projects page and the project's details fit ${width}px (#1267)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width,path:'/projects'});
  try {
    await dot(graphIn(page),'#41').waitFor();
    const wide = await page.locator('.map-counts').evaluate(node=>node.scrollWidth-node.clientWidth);
    assert.ok(wide<=0,'the row of counts is '+wide+'px too wide');
    await page.goto(base+'/project?project=rust-workbench');
    const name = page.locator('#desktop h1, #sheet-title').locator('visible=true').first();
    await name.waitFor();
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await name.evaluate(node=>{const range = document.createRange();range.selectNodeContents(node);return new Set([...range.getClientRects()].map(box=>Math.round(box.top))).size;})===1,'the name stands on one line');
    assert.ok(await overflow(page)<=0);
  } finally {await page.close();}
});

test('what stops the work reads whole on a phone: a budget, a signed-out or unreachable Claude, and a pause (#1267)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const ago = (minutes:number) => new Date(now-minutes*60_000).toISOString(), ticket = {label:'AB#232',url:'https://dev.azure.com/o/p/_workitems/edit/232',title:'Update the expected value of the hourly report'};
  const work = (last:Partial<TimedEvent>,facts:Partial<GoalFacts>={}) => goalView(goal({turns:[{at:ago(30),end:ago(29)}],ticketsAt:ago(28),startedAt:ago(28),tickets:[ticket],outcomes:[outcome({ticket,title:ticket.title,
    events:[{stage:'Working',at:ago(20),directory:'a/developer'},...last.stage?[{directory:'a/developer',at:ago(5),...last} as TimedEvent]:[]]} as Partial<OutcomeFacts>)],...facts}),now);
  const view = (item:ReturnType<typeof work>) => ({superagent:superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now).superagent,...dashboardView([item],{at:new Date(now).toISOString(),state:'S',build:'b',temporalUi:'http://localhost:8233/',
    projects:[{id:'p',name:'testbed'}],health:{temporal:'up',worker:'up'}})});
  const resumeAt = new Date(now+6*60_000).toISOString();
  const stops = {
    budget:withCostHolds(view(work({})),[{id:'h',goal:'g1',reason:'Goal g1 budget reached. Goal reached its limit.',limits:[{daily:false,used:'1,204,310 tokens',limit:'1,000,000 tokens'}],
      raise:{say:'raise the limit of each request to 12,500,000 tokens and the daily limit to 125,000,000 tokens, then go on',
        command:'crucible setup budget --goal 710000 --project "shop"',why:'This leaves at least 5,000,000 tokens more than is used now. Nothing was built here in the last 30 days that shows what a request takes, so this is a guess with room to spare.'}}]),
    'signed-out':view(work({stage:'Waiting',cli:'claude',signedOut:'claude',detail:'Claude is signed out: Not logged in',resumeAt})),
    unreachable:view(work({stage:'Waiting',cli:'claude',offline:true,detail:'Claude cannot be reached: Connection error',resumeAt})),
    paused:{...view(work({},{paused:'user',pausedAt:ago(5),pause:{by:'lookout',since:ago(5),crucible:true}})),factoryPause:{since:ago(5),by:'lookout'}},
  };
  for (const [name,snapshot] of Object.entries(stops)) {
    const page = await open('busy',{width:390,height:844,mobile:true,snapshot});
    // Text that is wider than its own box and hidden there, or a word that leaves the screen.
    const lost = (scope:string) => page.locator(scope).first().evaluate(root=>[...root.querySelectorAll('*'),root].filter(node=>node.getClientRects().length&&[...node.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim())).filter(node=>{
      const box = node.getBoundingClientRect(), {overflow,display} = getComputedStyle(node);
      return box.width>1&&(box.right>innerWidth+1||box.left<-1||display!=='inline'&&overflow!=='visible'&&(node.scrollWidth>node.clientWidth+1||node.scrollHeight>node.clientHeight+1));
    }).map(node=>node.className+': '+node.textContent!.trim().slice(0,60)));
    try {
      await page.evaluate(()=>document.fonts.ready);
      const card = name==='budget' ? '#now-needs' : '#now-needs .stop-card';
      await page.locator(card).first().waitFor();
      assert.equal(await overflow(page),0,name+' fits the page');
      assert.deepEqual([await lost(card),await lost('#updated')],[[],[]],name);
      await shot(page,'stop-'+name);
      await page.locator('.desk-ticket').first().click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      assert.equal(await overflow(page),0,name+' fits the ticket page');
      assert.deepEqual(await lost('#sheet-body'),[],name+' on the ticket page');
      const said = await page.locator('#sheet-body').innerText();
      if (name==='budget') assert.equal(said.match(/raise the limit of each request to 12,500,000 tokens/g)?.length,1,'the answer stands once: '+said);
      if (name==='paused') assert.match(said,/^Paused\. The superagent lookout paused Crucible at 11:55\. This is no fault, and nothing is lost\. To go on, run crucible resume\.$/m);
      await shot(page,'stop-'+name+'-ticket');
    } finally {await page.close();}
  }
});
