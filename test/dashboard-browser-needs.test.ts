import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {base,fixture,now,open,openNeed,overflow,shot,skip,states,tab} from './dashboard-browser-fixture.ts';

/** The hold fixture with the lookout identity's Codex chat "planning" connected, served the way the dashboard decorates it. */
function connected(change=(_view:DashboardView)=>{}) {
  const view=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  change(view);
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
    // One sentence above the requests, and again on the page of each.
    assert.equal(await page.locator('.desk-content .answer-where').innerText(),'Answer in your superagent chat: Codex chat “planning”.');
    const cases=page.locator('.desk-case'),count=await cases.count();
    assert.ok(count);
    for(let index=0;index<count;index++){
      assert.ok((await cases.nth(index).locator('.need-summary').innerText()).trim(),'each item says what is asked');
      const asked=await openNeed(page,cases.nth(index));
      assert.equal(await asked.locator('.answer-where').first().innerText(),'Answer in your superagent chat: Codex chat “planning”.');
      await page.keyboard.press('Escape');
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
    // While something waits, the missing chat is the first card under Needs you, and one more in each count (#978). No line repeats it.
    const down=page.locator('#now-needs .stop-card');
    await down.waitFor();
    assert.match(await down.innerText(),/not connected[\s\S]*crucible superagent connect --as/);
    assert.equal(await page.locator('#now-needs .answer-where').count(),0);
    assert.equal(await page.locator('[data-desk-focus="metric:Needs you"] strong').innerText(),'2');
    await tab(page,'Needs you');
    await page.locator('.desk-content .stop-card').waitFor();
    assert.equal(await page.locator('.desk-content .answer-where').count(),0);
    assert.match(await (await openNeed(page)).locator('.answer-where').first().innerText(),/^No superagent chat connected for .+\. Connect one/);
  }finally{await page.close();}
});

test('a stopped ticket names the command that runs it again when no chat is connected (#1468)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const view = superagentDashboardSnapshot(structuredClone(states.blocked!),now);
  for (const entry of view.superagent!.registrations) {
    entry.chat=undefined;entry.superagent!.listening=false;delete entry.superagent!.waking;entry.reach=superagentReach(entry);
  }
  const page = await open('blocked',{width:390,snapshot:withSuperagentDashboard(view,view.superagent!)});
  try {
    await tab(page,'Needs you');
    const item = await openNeed(page);
    assert.match(await item.innerText(),/No superagent chat connected[^]+Or do it without a chat, .+Run again: crucible retry --intake \S+ \S+/);
    assert.equal(await overflow(page),0);
    await shot(page,'needs-run-again-command');
  } finally {await page.close();}
});

test('the header stays on the page at every width, whatever its status and the news say',async t=>{
  if(skip())return t.skip(skip() as string);
  const since=new Date(now-60_000).toISOString(),sections=[{version:'1.5.4',body:'- One line.'}] as never;
  const page=await open('phone-hold-after-replan',{width:1440,snapshot:connected(view=>{
    view.whatsNew={sections,releaseId:'next'} as never;view.factoryPause={since,by:'owner',working:true};})});
  try{
    await page.locator('#updated button').waitFor();
    // The other words of the status, long and short, as the page draws them.
    for(const [long,short] of [['Not stopped','Still runs'],['Chat not reachable','No chat'],['Page is out of date','Outdated'],['Offline: last update 11:58','Offline'],['Connecting…']])for(const news of [true,false]){
      const over:number[]=[];
      for(let width=320;width<=1240;width+=width<900?10:40){
        await page.setViewportSize({width,height:800});
        if(await page.evaluate(([long,short,news])=>{
          const status=document.querySelector<HTMLElement>('#updated')!;
          if(short)status.innerHTML=`<button type="button"><span class="status-long">${long}</span><span class="status-short">${short}</span></button>`;
          else{status.textContent=long as string;status.dataset.state='connecting';}
          document.querySelector<HTMLElement>('#whats-new-link')!.hidden=!news;
          return [...document.querySelectorAll('header.top :is(a,button,summary,#updated)')].some(item=>!item.closest('.help-panel')&&item.getBoundingClientRect().right>innerWidth+.5);
        },[long,short,news] as const))over.push(width);
      }
      assert.deepEqual(over,[],`${long}${news?" with What's new":''}`);
    }
    // The menu beside the page has room for its longest name and a count of two digits.
    for(const width of [1024,1100,1280]){
      await page.setViewportSize({width,height:800});
      assert.deepEqual(await page.evaluate(()=>{
        const menu=document.querySelector('.needs-nav')!;
        if(!menu.querySelector('.desk-count'))menu.insertAdjacentHTML('beforeend','<span class="desk-count"></span>');
        menu.querySelector('.desk-count')!.textContent='70';
        return [...document.querySelectorAll('.desk-rail nav:first-child .desk-nav > span')].filter(name=>name.scrollWidth>name.clientWidth).map(name=>name.textContent);
      }),[],`the menu at ${width}px`);
    }
  }finally{await page.close();}
});

for(const width of [1440,390])test(`a paused Crucible is one calm card, and the page goes back by itself, at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const since=new Date(now-60_000).toISOString();
  const running=connected(()=>{}),view=connected(view=>{
    view.factoryPause={since,by:'owner'};
    for(const entry of view.superagent!.registrations){entry.paused=true;entry.superagent!.listening=false;entry.reach=superagentReach(entry);}
  });
  const page=await open('phone-hold-after-replan',{width,height:width<1024?844:900,mobile:width<1024,snapshot:view});
  try{
    const card=page.locator('#now-needs .stop-card'),status=page.locator('#updated');
    const said=['You paused Crucible at 11:59. Nothing runs, and nothing is lost.','What to do: Run crucible resume on the computer that runs Crucible.'];
    await card.waitFor();
    assert.deepEqual(await card.locator('p').allInnerTexts(),said);
    assert.deepEqual(await card.locator('code').allInnerTexts(),['crucible resume']);
    // A pause is a choice: it counts as nothing that needs the owner.
    assert.equal(await page.locator('[data-desk-focus="metric:Needs you"] strong').innerText(),'1');
    assert.notEqual(await status.locator('button').evaluate(node=>getComputedStyle(node).color),await page.evaluate(()=>{
      const red=document.createElement('i');red.style.color='var(--blocked)';document.body.append(red);const color=getComputedStyle(red).color;red.remove();return color;}));
    assert.equal(await status.innerText(),'Paused');
    assert.match(await page.locator('#now-needs .answer-where').innerText(),/^Answer in your superagent chat: Codex chat “planning”\. Crucible is paused, so your answer is only taken after crucible resume\.$/);
    assert.equal(await overflow(page),0);
    await shot(page,'paused-'+width);
    await page.goto(base+'/superagent');
    await page.locator('.superagent-heading .desk-chip').getByText('Paused',{exact:true}).waitFor();
    assert.equal(await status.innerText(),'Paused');
    assert.equal(await overflow(page),0);
    await shot(page,'paused-superagent-'+width);
    await page.goto(base+'/');
    await card.waitFor();
    const warnings=await page.locator('#bell-count').innerText();
    // Pausing also stops the dashboard server: the page keeps what it knew and says nothing about a fault.
    await page.route('**/api/dashboard',route=>route.abort());
    await page.clock.runFor(100_000);
    assert.equal(await status.innerText(),'Paused');
    // Only that it was paused is known then, and since when nothing was heard.
    assert.match(await card.locator('p').first().innerText(),/^You paused Crucible at 11:59\. This page has heard nothing from Crucible since 12:0\d, so it shows what it knew then\. Nothing is lost\.$/);
    assert.equal(await card.locator('p').nth(1).innerText(),said[1]);
    assert.equal(await page.locator('#now-needs').isVisible(),true);
    assert.equal(await page.locator('#boot').isVisible(),false);
    assert.deepEqual([await page.locator('#bell-count').innerText(),await page.locator('#bell-count').getAttribute('data-serious')],[warnings,'false']);
    await shot(page,'paused-offline-'+width);
    writeFileSync(fixture,JSON.stringify(running));
    await page.unroute('**/api/dashboard');
    await page.clock.runFor(4_000);
    await card.waitFor({state:'detached'});
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    assert.equal(await page.locator('#now-needs .answer-where').innerText(),'Answer in your superagent chat: Codex chat “planning”.');
  }finally{await page.close();}
});

// #1123: every project can have its own superagent, so one sentence above the rows would send the owner to the wrong chat.
for(const width of [1440,390])test(`rows of projects with different superagent chats each say where they are answered, at ${width}px (#1123)`,async t=>{
  if(skip())return t.skip(skip() as string);
  // The same hold in a project that no connected chat covers.
  let project='';
  const view=connected(view=>{
    const held=view.needsYou[0]!,{id,name}=view.projects.find(entry=>entry.id!==held.project)!;
    project=name;
    view.needsYou.push({...structuredClone(held),id:'t9',project:id,projectName:name});
  });
  const page=await open('phone-hold-after-replan',{width,height:width<1024?844:900,snapshot:view});
  try{
    const own=page.locator('#now-needs [data-desk-row]').filter({hasText:'Codex chat'}),other=page.locator('#now-needs [data-desk-row]').filter({hasText:'No superagent'});
    await other.waitFor();
    assert.equal(await own.locator('.answer-where').innerText(),'Answer in your superagent chat: Codex chat “planning”.');
    assert.equal(await other.locator('.answer-where').innerText(),`No superagent chat connected for ${project}.`);
    assert.equal(await page.locator('#now-needs .now-answer-where').innerText(),'');
    assert.ok(await own.locator('.desk-cell-ticket > div').evaluate(cell=>cell.scrollWidth<=cell.clientWidth),'the whole sentence shows');
    assert.equal(await overflow(page),0);
    await shot(page,'needs-two-projects-'+width);
    // Only one of them left on the page: one sentence says it again.
    writeFileSync(fixture,JSON.stringify({...view,needsYou:[view.needsYou[1]]}));
    await own.waitFor({state:'detached'});
    await page.locator('#now-needs .now-answer-where .answer-where').waitFor();
    assert.equal(await page.locator('#now-needs .answer-where').count(),1);
    await tab(page,'Needs you');
    assert.match(await page.locator('.desk-content .answer-where').innerText(),new RegExp(`^No superagent chat connected for ${project}\\. Connect one`));
  }finally{await page.close();}
});

for(const width of [1440,390])test(`Needs you gives its room to the question, oldest first, and every counter agrees, at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=structuredClone(states.question!),template=snapshot.needsYou[0]!;
  const context='The request says that `total(cart)` returns 0 for an empty cart. The project rule says that an empty cart is an error, and three callers rely on that error today. ';
  const ask=(id:string,minutes:number,question:string):typeof template=>({...structuredClone(template),id,title:`Add \`${id}(cart)\` to \`src/cart.mjs\``,
    since:new Date(now-minutes*60_000).toISOString(),question,needs:[{kind:'question',attention:true,question,summary:'The Orchestrator asks: '+question,asksOnly:true,
      suggestions:[{label:'Answer',action:'answer',primary:true},{label:'Discard',action:'discard',rare:true}]}],need:undefined});
  snapshot.needsYou=[ask('newest',1,'Which file?'),ask('oldest',9,context+context+'Which do you want? (a) Keep the error. (b) Return 0. I recommend (a).')];
  snapshot.running=[];snapshot.drafts=[];
  const page=await open('question',{width,height:width<1024?844:900,snapshot});
  try{
    const rows=page.locator('#now-needs [data-desk-row]');
    await rows.first().waitFor();
    assert.deepEqual(await rows.locator('.desk-ticket strong').allInnerTexts(),['Add oldest(cart) to src/cart.mjs','Add newest(cart) to src/cart.mjs']);
    const wants=rows.first().locator('.desk-row-wants');
    assert.equal(await wants.innerText(),'The request says that total(cart) returns 0 for an empty cart. The project rule says that an empty cart is an error, and three callers rely on that error today. … Which do you want? (a) Keep the error. (b) Return 0. I recommend (a).');
    assert.equal(await wants.evaluate(node=>node.scrollHeight<=node.clientHeight+1),true,'the whole question is readable');
    assert.doesNotMatch(await rows.first().innerText(),/Waiting for you/);
    if(width>=1024)assert.deepEqual(await page.locator('#now-needs').getByRole('columnheader').allInnerTexts(),['Ticket','Project','Status','Time']);
    assert.equal(await page.locator('[data-desk-focus="metric:Needs you"] strong').innerText(),'2');
    await shot(page,'needs-question-'+width);
    await tab(page,'Needs you');
    assert.equal(await page.locator('.desk-rail .needs-nav .desk-count').innerText(),'2');
    const cases=page.locator('.desk-case');
    assert.deepEqual(await cases.locator('h3').allInnerTexts(),['Add oldest(cart) to src/cart.mjs','Add newest(cart) to src/cart.mjs']);
    const asked=await openNeed(page,cases.first());
    assert.equal((await asked.innerText()).split('Which do you want?').length-1,1,'the question stands once (portal fault 215)');
    assert.match(await asked.locator('.answer-in-chat .need-choices').innerText(),/choices of its own.*Answer with one of those, with one of these suggested answers, or just say what you want/);
    assert.equal(await asked.locator('.answer-in-chat .answer-name code').innerText(),'Add oldest(cart) to src/cart.mjs: (a)');
    await page.keyboard.press('Escape');
    assert.equal(await (await openNeed(page,cases.nth(1))).locator('.need-choices').innerText(),'Suggested answers, or just say what you want:');
    assert.equal(await overflow(page),0);
  }finally{await page.close();}
});

test('a phone shows until when a provider limit lasts',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('busy',{width:390,height:844});
  try{
    const chip=page.locator('#now-running .desk-row-stages',{hasText:'Waiting for provider limit'}).first();
    assert.match(await chip.innerText(),/resumes ~\d\d:\d\d$/);
    assert.equal(await chip.evaluate(node=>node.scrollWidth<=node.clientWidth&&node.scrollHeight<=node.clientHeight+1),true,'nothing of it is cut off');
    assert.equal(await overflow(page),0);
    await shot(page,'provider-limit-390');
  }finally{await page.close();}
});

test('opened from Needs you, a ticket shows its question, whichever tab was open before (#1319)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked',{width:390,mobile:true});
  try {
    await tab(page,'Needs you');
    const item = await openNeed(page), order = () => page.evaluate(()=>!!(document.querySelector('.desk-ticket-owner')!.compareDocumentPosition(document.getElementById('desk-ticket-panel')!)&Node.DOCUMENT_POSITION_FOLLOWING));
    await item.waitFor();
    assert.equal(await order(),true,'the question comes first');
    await page.locator('#desk-tab-evidence').click();
    assert.equal(await order(),false,'a tab shows its own content first');
    await page.locator('#sheet-close').click();
    await openNeed(page);
    assert.equal(await page.locator('#desk-tab-pipeline').getAttribute('aria-selected'),'true');
    assert.equal(await order(),true);
  } finally {await page.close();}
});
