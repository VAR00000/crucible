import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {now,open,overflow,shot,skip,states,tab} from './dashboard-browser-fixture.ts';

/** The hold fixture with the lookout identity's Codex chat "planning" connected, served the way the dashboard decorates it. */
function connected() {
  const view=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const superagent=view.superagent!;
  for(const entry of superagent.registrations)if(entry.name==='lookout'){
    entry.chat={session:'planning',failure:null};
    entry.reach=superagentReach(entry);
  }
  // The time the dashboard read every ticket's status from its workflow (#972).
  return {...withSuperagentDashboard(view,superagent),at:new Date(now-5*60_000).toISOString()};
}

// Shift left for the portal walk (#974): "You want to answer that question. Where do you go?" The page must name the superagent
// chat that holds it, or say that none is connected and how to connect one; and it says how old its record is.
for(const width of [1440,390])test(`Needs you comes first and names the superagent chat to answer in, with an as-of time, at ${width}px (#977)`,async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('phone-hold-after-replan',{width,height:width<1024?844:900,snapshot:connected(),errors});
  try{
    const asOf=page.locator('#as-of');
    await asOf.waitFor();
    // A phone shows only the time beside the status dot; the words stay for screen readers.
    assert.equal(await asOf.textContent(),'as of 11:55');
    assert.equal(await asOf.locator('time').isVisible(),true);
    assert.equal(await asOf.locator('time').getAttribute('datetime'),new Date(now-5*60_000).toISOString());
    // Now opens with Needs you, which says where to answer.
    const sections=await page.locator('.now-board > section').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-now-section')));
    assert.equal(sections[0],'needs');
    // The combined Now (#977-#980): Needs you, then Since you last looked, then Work in progress.
    const ids=await page.locator('.now-board > section').evaluateAll(nodes=>nodes.map(node=>node.id));
    assert.deepEqual(ids.slice(0,3),['now-needs','now-since','now-running']);
    assert.equal(await page.locator('#now-heading-running').innerText(),'Work in progress');
    const where=page.locator('#now-needs .answer-where');
    await where.waitFor();
    assert.equal(await where.innerText(),'Answer in your superagent chat: Codex chat “planning”.');
    await tab(page,'Needs you');
    const cases=await page.locator('.desk-case:has(.answer-in-chat)').all();
    assert.ok(cases.length,'a Needs you case lists where to answer');
    for(const item of cases){
      assert.ok((await item.locator('.need-summary').first().innerText()).trim(),'each item says what is asked');
      assert.equal(await item.locator('.answer-where').innerText(),'Answer in your superagent chat: Codex chat “planning”.');
    }
    assert.equal(await overflow(page),0);
    assert.deepEqual(errors,[]);
    await shot(page,'needs-chat-'+width);
  }finally{await page.close();}
});

test('Needs you says no superagent is connected and how to connect one (#977)',async t=>{
  if(skip())return t.skip(skip() as string);
  // The superagent records exist but no chat is connected.
  const view=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  for(const entry of view.superagent!.registrations){
    entry.chat=undefined;entry.superagent!.listening=false;delete entry.superagent!.waking;entry.reach=superagentReach(entry);
  }
  const page=await open('phone-hold-after-replan',{width:1440,snapshot:withSuperagentDashboard(view,view.superagent!)});
  try{
    const where=page.locator('#now-needs .answer-where');
    await where.waitFor();
    assert.equal(await where.getAttribute('data-chat'),'none');
    // The superagent's one line sits on top of the page, above Needs you (#978).
    const down=page.locator('#superagent-down');
    assert.equal(await down.isVisible(),true);
    assert.ok((await down.boundingBox())!.y<(await page.locator('#now-needs').boundingBox())!.y);
    assert.match(await where.innerText(),/^No superagent chat connected\. Connect one from your chat with crucible superagent connect --session "<chat name>" --as <superagent>, then answer there\.$/);
    await tab(page,'Needs you');
    for(const item of await page.locator('.desk-case .answer-in-chat').all())
      assert.match(await item.locator('.answer-where').innerText(),/^No superagent chat connected\./);
  }finally{await page.close();}
});
