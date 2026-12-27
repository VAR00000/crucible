import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {base,now,open,overflow,shot,skip,states,tab} from './dashboard-browser-fixture.ts';

// Shift left for the portal walk (#974): "A push tells you something happened. You tap it. What do you see?" The push carries
// /#detail=<goal>; the page must open that exact item, the need, the failure or the delivery, in view, on desktop and on a phone.
const layouts = [{width:1440,height:900},{width:390,height:844}];

/** The element's top is inside the viewport and it is not hidden behind anything else. */
async function inView(page:Page,selector:string,text:RegExp) {
  const item = page.locator(selector).filter({hasText:text}).first();
  await item.waitFor();
  const box = (await item.boundingBox())!, height = page.viewportSize()!.height;
  assert.ok(box.y>=0&&box.y+Math.min(box.height,40)<=height,`${selector} "${text}" is in view: ${box.y} of ${height}`);
  const covered = await item.evaluate(node=>{
    const rect = node.getBoundingClientRect(), hit = document.elementFromPoint(rect.left+Math.min(rect.width/2,20),rect.top+Math.min(rect.height/2,10));
    return !hit||!(node===hit||node.contains(hit));
  });
  assert.equal(covered,false,`${selector} "${text}" is not covered`);
}

for (const {width,height} of layouts) test(`a push link opens the need, the failure or the delivery in view at ${width}px (#981)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const mobile = width<1024, errors:string[] = [];
  // The need: the sheet opens on the goal and shows what is asked and where to answer, above the fold.
  let page = await open('blocked',{width,height,mobile,errors,path:'/#detail=b1'});
  try {
    await page.locator('#sheet:not([hidden])').waitFor();
    await inView(page,'#desk-detail .desk-ticket-owner .need-summary',/./);
    await inView(page,'#desk-detail .desk-ticket-owner .answer-where',/superagent/i);
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'sheet-close');
    assert.equal(await overflow(page),0);
    await shot(page,`push-need-${width}`);
    // The delivery: a push that arrives while the page is open moves the sheet to the delivered goal.
    await page.evaluate(()=>{location.hash = 'detail=h1';});
    await inView(page,'#desk-detail .desk-current',/^Delivered to main\.$/);
    assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #16');
    assert.equal(await overflow(page),0);
    await shot(page,`push-delivery-${width}`);
    // From another dashboard page the push opens Now with the goal.
    await page.goto(base+'/superagent');
    await page.goto(base+'/#detail=b1');
    await page.locator('#sheet:not([hidden])').waitFor();
    await inView(page,'#desk-detail .desk-ticket-owner .need-summary',/./);
  } finally {await page.close();}
  // The failure: a goal that ended blocked says where it stopped, above the fold.
  page = await open('split-graph',{width,height,mobile,errors,path:'/#detail=g7-old1'});
  try {
    await inView(page,'#desk-detail .desk-current',/^Blocked at #40 and #41\.$/);
    assert.equal(await overflow(page),0);
    await shot(page,`push-failure-${width}`);
  } finally {await page.close();}
  // A goal the dashboard no longer shows says so instead of leaving the owner on Now with nothing open.
  page = await open('idle',{width,height,mobile,errors,path:'/#detail=gone'});
  try {
    await inView(page,'#sheet-body .empty',/^This goal is not on the dashboard\. Ask your superagent chat about it\.$/);
    assert.equal(await page.locator('#sheet-title').innerText(),'Goal not found');
    await page.locator('#sheet-close').click();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.doesNotMatch(page.url(),/detail=/);
  } finally {await page.close();}
  // One that a later request took over says so and leads there (portal fault 198).
  page = await open('blocked',{width,height,mobile,errors,path:'/#detail=old',snapshot:{...structuredClone(states.blocked!),
    gone:[{id:'old',title:'Add the format option',project:'fixture-toolkit',replacedBy:{id:'b1',title:'Add --format json to the report'}}]}});
  try {
    await inView(page,'#sheet-body .empty p',/^This request is closed: a later request took it over\.$/);
    assert.equal(await page.locator('#sheet-title').innerText(),'Add the format option');
    assert.equal(await overflow(page),0);
    await page.locator('#sheet-body .empty button').click();
    await inView(page,'#desk-detail .desk-ticket-owner .need-summary',/./);
  } finally {await page.close();}
  assert.deepEqual(errors,[]);
});

for (const {width,height} of layouts) test(`the read-only pages offer no action and fit without sideways scrolling at ${width}px (#981)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const mobile = width<1024;
  // Every Now section at once (busy), with the superagent records the Superagent page reads.
  const {superagent} = superagentDashboardSnapshot(structuredClone(states.blocked!),now);
  const page = await open('busy',{width,height,mobile,snapshot:withSuperagentDashboard(structuredClone(states.busy!),superagent!)});
  try {
    /** Ways out are text, never buttons; a pointer cursor marks only links and controls that change the view. */
    const affordances = () => page.evaluate(()=>{
      const visible = [...document.querySelectorAll('body *')].filter(node=>node.getClientRects().length);
      return {
        pointer:visible.filter(node=>getComputedStyle(node).cursor==='pointer'
          &&!node.closest('a[href],button,summary,label,select,input,[role=tab],tr[data-desk-row]')).map(node=>node.tagName+'.'+node.className),
        options:visible.filter(node=>node.closest('.answer-in-chat')&&(node.matches('button,input,select,textarea,[role=button]')
          ||getComputedStyle(node).minHeight!=='auto'&&parseFloat(getComputedStyle(node).minHeight)>0)).map(node=>node.tagName+'.'+node.className),
        removed:document.querySelectorAll('.danger,.more-menu,.card-foot,form').length,
      };
    });
    /** Scroll boxes that would scroll sideways; a shortened cell (ellipsis) is not one. */
    const sideways = (selector:string) => page.locator(selector).evaluateAll(nodes=>nodes.filter(node=>
      ['auto','scroll'].includes(getComputedStyle(node).overflowX)&&node.scrollWidth>node.clientWidth+1).map(node=>node.className));
    const clean = {pointer:[],options:[],removed:0};
    await page.locator('#now-needs .answer-in-chat, #now-needs tr[data-desk-row]').first().waitFor();
    assert.deepEqual(await affordances(),clean,'Now');
    assert.deepEqual(await sideways('#now-needs, #now-since, #now-running, #now-needs *, #now-since *, #now-running *'),[]);
    assert.equal(await overflow(page),0);
    await tab(page,'Needs you');
    await page.locator('.desk-content .answer-where').first().waitFor();
    assert.deepEqual(await affordances(),clean,'Needs you');
    assert.equal(await overflow(page),0);
    await page.goto(base+'/#detail=b1');
    await page.locator('#sheet:not([hidden]) .answer-in-chat').first().waitFor();
    assert.deepEqual(await affordances(),clean,'detail');
    assert.equal(await overflow(page),0);
    await page.goto(base+'/superagent');
    await page.locator('.superagent-panel').waitFor();
    assert.deepEqual(await affordances(),clean,'Superagent');
    assert.deepEqual(await sideways('.superagent-panel, .superagent-panel *'),[]);
    assert.equal(await overflow(page),0);
    await shot(page,`read-only-superagent-${width}`);
  } finally {await page.close();}
});
