// Drives the dashboard in a real browser (installed Edge or Chrome through playwright-core) against fixture mode:
// canned /api/dashboard states and a recording action backend. HF_DASHBOARD_SHOTS=<directory> also saves screenshots.
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Browser,Page} from 'playwright-core';
import {fixtureStates} from './dashboard-fixtures.ts';
import {dashboardCredentials,ownerLink,ownerOrigin} from '../src/dashboard-auth.ts';

const root = fileURLToPath(new URL('../',import.meta.url));
const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-browser-'));
const fixture = join(directory,'state.json'), actions = fixture+'.actions.jsonl';
const shots = process.env.HF_DASHBOARD_SHOTS;
// Fixture times and the page clock start from one fixed local noon, so a run that crosses midnight renders the same.
const now = new Date(2026,0,15,12,0).getTime();
const states = fixtureStates(now);
const instance=randomUUID();
let browser:Browser|undefined, server:ChildProcess|undefined, base = '', unavailable = '';

before(async()=>{
  let chromium;
  try {({chromium} = await import('playwright-core'));} catch {unavailable = 'playwright-core is not installed';return;}
  for (const channel of [undefined,'msedge','chrome']) {
    try {browser = await chromium.launch({channel});break;} catch {/* Try the next installed browser. */}
  }
  if (!browser) {unavailable = 'Playwright could not launch Chromium, Microsoft Edge or Google Chrome';return;}
  use('idle');
  server = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0','--launch-id',instance],
    {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:directory}});
  base = await new Promise<string>((resolve,reject)=>{
    server!.stdout!.on('data',chunk=>{const port = /127\.0\.0\.1:(\d+)/.exec(String(chunk))?.[1];if (port) resolve(ownerOrigin(fixture,Number(port)));});
    server!.once('exit',code=>reject(Error('fixture server exited '+code)));
  });
});
after(async()=>{
  await browser?.close();
  server?.kill();
  rmSync(directory,{recursive:true,force:true});
});
function use(state:keyof typeof states) {writeFileSync(fixture,JSON.stringify(states[state]));rmSync(actions,{force:true});}
/** Waits until the action backend recorded an action of this kind; a click reaches it asynchronously. */
async function recordedAction(kind:string) {
  for (let attempt=0; attempt<100 && recorded().at(-1)?.kind!==kind; attempt++) await new Promise(resolve=>setTimeout(resolve,50));
}
const recorded = () => existsSync(actions) ? readFileSync(actions,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)) : [];
async function open(state:keyof typeof states,options:{width?:number;height?:number;dark?:boolean;path?:string;mobile?:boolean}={}):Promise<Page> {
  use(state);
  const page = await browser!.newPage({viewport:{width:options.width??1400,height:options.height??900},colorScheme:options.dark?'dark':'light',
    ...(options.mobile?{isMobile:true,hasTouch:true}:{})});
  await page.clock.install({time:now});
  await page.goto(fixtureLink());
  if (options.path) await page.goto(base+options.path);
  // The shell is there at once; the page is ready when the first snapshot replaced it.
  await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
  await page.locator(options.path?.startsWith('/projects') ? '#project-view > *' : '.panel:not([hidden]) > *').first().waitFor();
  return page;
}
const fixtureLink=()=>ownerLink(base,readFileSync(join(dashboardCredentials(fixture,directory),'owner-key'),'utf8'),instance);
async function shot(page:Page,name:string) {
  if (!shots) return;
  mkdirSync(shots,{recursive:true});
  await page.screenshot({path:join(shots,name+'.png')});
}
const skip = () => unavailable ? unavailable : false;
async function tab(page:Page,name:'Now'|'Needs you') {
  await page.getByRole('tab',{name:new RegExp('^'+name)}).click();
  await page.locator('.panel:not([hidden]) > *').first().waitFor();
}
/** Opens a request's detail from its line (in History when asked) and returns the sheet's body. */
async function detail(page:Page,text:string|RegExp,where:'Now'|'Needs you'|'History'='Now') {
  await tab(page,where==='History'?'Now':where);
  const scope = where==='History' ? page.locator('.panel:not([hidden]) details.fold',{has:page.locator(':scope > summary',{hasText:'History'})}) : page.locator('.panel:not([hidden])');
  if (where==='History') for (const fold of await scope.all()) await fold.evaluate(node=>{(node as HTMLDetailsElement).open = true;});
  await scope.locator('.row-line',{hasText:text}).first().click();
  await page.locator('#sheet:not([hidden]) .sheet-detail').waitFor();
  return page.locator('#sheet-body');
}
/** Picks an action from a More menu. */
async function fromMore(scope:ReturnType<Page['locator']>,name:string) {
  await scope.locator('details.more-menu > summary').last().click();
  await scope.getByRole('menuitem',{name:new RegExp('^'+name)}).click();
}
const overflow = (page:Page) => page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);

test('a long proposed rule stays readable at phone width',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('proposed-rule',{width:360,height:800,mobile:true});
  try{
    const card=page.locator('.panel:not([hidden]) .need-rule');
    assert.deepEqual(await card.locator('.need-summary').allInnerTexts(),[
      'Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.']);
    assert.deepEqual(await card.locator('button.primary').allInnerTexts(),['Use the proposed rule']);
    assert.match(await card.innerText(),/concrete rule[\s\S]*last ticket/);
    assert.doesNotMatch(await card.innerText(),/acceptance|finding class|boundary:|hold H1|End of rule/);
    const disclosure=card.getByText('Show the full rule',{exact:true});
    await disclosure.click();
    assert.match(await card.locator('.full-rule').innerText(),/End of rule/);
    const textWidth=(await card.locator('.need-summary').first().boundingBox())!.width;
    assert.ok((await card.locator('.full-rule').boundingBox())!.width>=textWidth-2);
    assert.equal(await overflow(page),0);
    await card.getByRole('button',{name:'Use the proposed rule'}).click();
    await recordedAction('amend');
    assert.equal(recorded().at(-1)?.answer,'A1');
  }finally{await page.close();}
});

test('dashboard connection stays steady across successful polls and recovers after failures',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:360});
  try {
    const indicator = page.locator('#updated');
    assert.equal(await indicator.innerText(),'Online');
    assert.equal(await indicator.getAttribute('role'),'status');
    assert.equal(await indicator.getAttribute('aria-live'),'polite');
    const initial = await indicator.evaluateHandle(element=>{
      const start = {node:element.firstChild,width:element.getBoundingClientRect().width,changes:0};
      new MutationObserver(records=>{start.changes += records.length;}).observe(element,{childList:true,characterData:true,subtree:true});
      return start;
    });
    let lastUpdate = await indicator.getAttribute('title');
    for (let poll=0; poll<3; poll++) {
      await page.waitForFunction(previous=>document.getElementById('updated')!.title!==previous,lastUpdate);
      lastUpdate = await indicator.getAttribute('title');
      assert.match(lastUpdate ?? '',/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.ok(await indicator.evaluate((element,start)=>element.firstChild===start.node &&
        element.getBoundingClientRect().width===start.width && start.changes===0,initial));
      assert.equal(await indicator.innerText(),'Online');
    }
    let failing = true;
    await page.route('**/api/dashboard',route=>failing
      ? route.fulfill({status:503,json:{problem:'Temporarily unavailable'}}) : route.continue());
    await page.locator('#boot').waitFor({timeout:6000});
    assert.equal(await indicator.getAttribute('title'),lastUpdate);
    await page.clock.fastForward(31_000);
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent!.startsWith('Offline:'));
    const offline = await indicator.innerText();
    assert.match(offline,/^Offline: last update \d\d:\d\d$/);
    assert.equal(await indicator.evaluate(element=>getComputedStyle(element).whiteSpace),'nowrap');
    assert.ok(await indicator.evaluate(element=>element.getBoundingClientRect().right<=innerWidth));
    await page.clock.fastForward(60_000);
    assert.equal(await indicator.innerText(),offline);
    failing = false;
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    assert.notEqual(await indicator.getAttribute('title'),lastUpdate);
  } finally {await page.close();}
});

test('the main page has two tabs: Now groups live work under each project, Needs you says calmly when nothing waits',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  try {
    assert.equal(await page.locator('h1').innerText(),'Crucible');
    const tabs = page.getByRole('tablist');
    assert.deepEqual((await tabs.getByRole('tab').allInnerTexts()).map(text=>text.replace(/\s+/g,' ')),['Now 1','Needs you 0']);
    assert.equal(await page.getByRole('tab',{name:/^Now/}).getAttribute('aria-selected'),'true','with nothing waiting, Now opens');
    const block = page.locator('#panel-now .project-block').first();
    assert.equal(await block.locator('.project-name').innerText(),'fixture-toolkit');
    assert.equal(await block.locator('.project-mark').innerText(),'FT');
    assert.match(await block.locator('.project-line').innerText(),/^1 running · \d+ of \d+ tickets delivered$/);
    const row = block.locator('.live-row').first();
    assert.match(await row.locator('.row-state').innerText(),/●\s*Running/);
    assert.equal(await row.locator('.row-number').innerText(),'#8');
    assert.match(await row.locator('.row-figure').innerText(),/^Developer · implementing · \d+ min \d\d s$/);
    assert.equal(await row.locator('.tail-label').innerText(),'Developer editing');
    assert.equal(await row.locator('.tail-what').innerText(),'src/report.js');
    assert.equal(await row.locator('.tail-what').evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono')),true,'the command reads in monospace');
    // Finished work waits behind History; the main tabs carry no list of it.
    assert.equal(await block.locator('details.fold',{hasText:'History'}).evaluate(node=>(node as HTMLDetailsElement).open),false);
    // Keyboard: arrows move between the tabs.
    await page.getByRole('tab',{name:/^Now/}).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tab',{name:/^Needs you/}).getAttribute('aria-selected'),'true');
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'tab-needs');
    assert.equal(await page.locator('#panel-needs').getAttribute('role'),'tabpanel');
    assert.equal(await page.locator('#panel-needs').innerText(),'✓ Nothing needs you right now.');
    assert.equal(await page.locator('#panel-now').isVisible(),false);
    await shot(page,'main-calm');
  } finally {await page.close();}
});

test('a running line keeps its height while its time ticks and its worker activity changes',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390});
  try {
    const row = page.locator('.live-row').first();
    const measure = () => row.evaluate(node=>({row:node.getBoundingClientRect().height,tail:node.querySelector('.row-tail')!.getBoundingClientRect().height,
      top:node.getBoundingClientRect().top}));
    const before = await measure();
    const elapsed = await row.locator('.row-figure .elapsed').innerText();
    await page.waitForFunction(previous=>document.querySelector('.live-row .row-figure .elapsed')?.textContent!==previous,elapsed,{timeout:5000});
    assert.deepEqual(await measure(),before,'a tick moves nothing');
    // The worker's next activity is a long command: it wraps within the same reserved height.
    const changed = JSON.parse(JSON.stringify(states.running));
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:'Running rg -n -i "quota|reset|usage|threshold|window|limit" src/ledger_lab tests/integration --glob "!*.snap" '.repeat(3),at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(changed));
    await page.waitForFunction(()=>/^rg -n/.test(document.querySelector('.live-row .tail-what')?.textContent??''),undefined,{timeout:6000});
    assert.deepEqual(await measure(),before,'new activity moves nothing');
    assert.ok(await row.locator('.tail-what').evaluate(node=>node.scrollHeight>node.clientHeight),'a long command wraps to four lines and is cut there');
    assert.equal(await overflow(page),0);
    await shot(page,'main-live-phone');
  } finally {await page.close();}
});

test('a detail opens in a sheet with the existing content, keeps focus inside, and closes with Close, Esc or Back',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1400]) {
    const page = await open('running',{width});
    try {
      const row = page.locator('.live-row').first();
      await row.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute('aria-modal'),'true');
      assert.match(await dialog.getAttribute('aria-labelledby') ?? '',/sheet-title/);
      assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #8');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),'sheet-close');
      assert.equal(await page.locator('#sheet-body .stepper').count(),1,'the existing detail: its pipeline');
      const box = await page.locator('.sheet-panel').boundingBox();
      if (width<1000) assert.ok(box!.width===width && box!.y>0,'a bottom sheet on a phone');
      else assert.ok(box!.x>width/3 && box!.height>=880,'a side drawer on a desktop');
      for (let index=0; index<30; index++) await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(()=>document.getElementById('sheet')!.contains(document.activeElement)),'focus stays in the sheet');
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('row-line')),true,'focus returns to the line');
      await row.click();await dialog.waitFor();
      assert.match(page.url(),/#detail=r1$/);
      await page.goBack();
      await dialog.waitFor({state:'hidden'});
      await row.click();await dialog.waitFor();
      await page.locator('#sheet-close').click();
      await dialog.waitFor({state:'hidden'});
      if (width<1000) {await row.click();await dialog.waitFor();await shot(page,'sheet-phone');}
    } finally {await page.close();}
  }
});

test('a cold open shows each project at rest and keeps recent work behind History, with its pipeline, ticket and commit',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle');
  assert.match(await page.locator('#panel-now .project-block').first().innerText(),/fixture-toolkit[\s\S]*idle · last delivered[\s\S]*History/);
  assert.equal(await page.locator('#panel-now').getByText('Nothing running.').count(),0,'an idle project is one compact line');
  await tab(page,'Now');
  const fold = page.locator('#panel-now details.fold',{hasText:'History'}).first();
  await fold.locator(':scope > summary').click();
  const rows = fold.locator('.row-line');
  assert.equal(await rows.count(),4);
  assert.match(await rows.nth(3).innerText(),/café, naïve, 日本語…/,'non-ASCII titles arrive intact');
  assert.match(await rows.first().innerText(),/✓\s*Delivered\s*#16/);
  await rows.nth(1).click();
  const card = page.locator('#sheet-body article.card');
  // A repair reads in order in the pipeline: Developer, Verifier rejected, Repair 1, Verifier passed, Checks, Merged.
  const names = (await card.locator(':scope > .stepper .step-name').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(names,['Planning','Ticket filed','Developer','Verifier','Repair 1','Verifier','Checks','Merged']);
  assert.match(await card.locator('.step.failed').innerText(),/rejected: README sample output duplicates/);
  const badge = card.locator('a.badge');
  assert.match(await badge.getAttribute('title') ?? '',/same Developer got the findings/);
  await badge.click();
  const rejection = card.locator('.story-item.failed');
  assert.equal(await rejection.evaluate(element=>(element as HTMLDetailsElement).open),true);
  assert.match(await rejection.innerText(),/What the Developer received for the repair:[\s\S]*README sample output duplicates/);
  const passed = card.locator('.story-item.passed').last();
  await passed.locator(':scope > summary').click();
  assert.match(await passed.locator(':scope > summary').innerText(),/Passed: all three acceptance criteria hold/);
  assert.match(await passed.innerText(),/Follow-ups \(not blocking\)/i);
  assert.equal(await passed.locator('details.method').evaluate(element=>(element as HTMLDetailsElement).open),false,'method details are folded');
  assert.equal(await card.locator('.acceptance li.met').count(),3);
  await page.locator('#sheet-close').click();
  await rows.first().click();
  assert.equal(await page.locator('#sheet-body a.ticket').first().getAttribute('href'),'https://github.com/example-owner/fixture-toolkit/issues/16');
  await page.locator('#sheet-close').click();
  assert.equal(await page.locator('#panel-now details.fold',{hasText:'Drafts'}).count(),1,'an old unanswered plan is a draft, not a request for the owner');
  assert.equal(await page.locator('#count-needs').innerText(),'0');
  await shot(page,'idle-wide');
  await page.close();
});

test('a route question is answered with one tap from Needs you and a typed answer survives the live refresh',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question');
  assert.equal(await page.getByRole('tab',{name:/^Needs you/}).getAttribute('aria-selected'),'true','something waits: Needs you opens');
  const route = page.locator('#panel-needs .need-item',{hasText:'Show entry count'});
  assert.match(await route.locator('.need-summary').innerText(),/^The Orchestrator asks: Suggested route/);
  await route.getByRole('button',{name:'Proceed'}).click();
  await recordedAction('reply');
  assert.deepEqual(recorded().map(item=>[item.kind,item.intake,item.text]),[['reply','q1','proceed']]);
  const grilling = page.locator('#panel-needs .need-item',{hasText:'Export the report as CSV'});
  assert.equal(await grilling.getByRole('button',{name:'Accept all'}).count(),1);
  await grilling.getByRole('button',{name:'Answer',exact:true}).click();
  const box = page.locator('#sheet-body').getByRole('textbox',{name:'Your reply to the Orchestrator'});
  await page.waitForFunction(()=>document.activeElement?.tagName==='TEXTAREA');
  await box.pressSequentially('Q1 yes, Q2 yes, Q3: always write to --out');
  await page.waitForTimeout(2600);
  assert.equal(await box.inputValue(),'Q1 yes, Q2 yes, Q3: always write to --out','typing survives a poll');
  assert.equal(await box.evaluate(element=>element===document.activeElement),true,'focus survives a poll');
  await box.press('Control+Enter');
  for (let attempt=0; attempt<100 && recorded().at(-1)?.intake!=='q2'; attempt++) await new Promise(resolve=>setTimeout(resolve,50));
  assert.deepEqual(recorded().at(-1),{kind:'reply',intake:'q2',text:'Q1 yes, Q2 yes, Q3: always write to --out'});
  await page.keyboard.press('Escape');
  const settled = page.locator('#panel-needs .need-item',{hasText:'Category totals'});
  await settled.getByRole('button',{name:'Start delivery'}).click();
  await recordedAction('start');
  assert.deepEqual(recorded().at(-1),{kind:'start',intake:'q3',revision:7});
  page.once('dialog',dialog=>void dialog.accept());
  await detail(page,/./,'History');
  await page.locator('#sheet-close').click();
  await tab(page,'Now');
  const drafts = page.locator('#panel-now details.fold',{hasText:'Drafts'});
  await drafts.locator(':scope > summary').click();
  await drafts.locator('.row-line').first().click();
  await fromMore(page.locator('#sheet-body .need'),'Discard');
  await recordedAction('discard');
  assert.equal(recorded().at(-1).kind,'discard');
  await shot(page,'question-wide');
  await page.close();
});

test('a running goal shows its live step and worker, ticks without reload, and can be paused or cancelled',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  const card = (await detail(page,'Add --version')).locator('article');
  assert.match(await card.innerText(),/Developer working/);
  assert.match(await card.locator('.tail').innerText(),/Developer\s*Editing src\/report\.js/);
  assert.equal(await card.locator('.step[aria-current=step] .step-name').innerText().then(text=>text.split('\n')[0]),'Developer');
  const elapsed = card.locator('.now .elapsed');
  const first = await elapsed.innerText();
  await page.waitForFunction(previous=>{
    const current=document.querySelector('#sheet-body .now .elapsed')?.textContent;
    return !!current&&current!==previous;
  },first,{timeout:5000});
  assert.notEqual(await elapsed.innerText(),first,'durations tick');
  await card.getByRole('button',{name:'Pause'}).click();
  await recordedAction('pause');
  page.once('dialog',dialog=>void dialog.dismiss());
  await fromMore(card.locator('.card-foot'),'Cancel goal');
  await page.waitForTimeout(300);
  assert.deepEqual(recorded().map(item=>item.kind),['pause'],'a dismissed confirmation cancels nothing');
  page.once('dialog',dialog=>void dialog.accept());
  await fromMore(card.locator('.card-foot'),'Cancel goal');
  await recordedAction('cancel');
  assert.deepEqual(recorded().map(item=>item.kind),['pause','cancel']);
  await shot(page,'running-wide');
  await page.close();
});

test('a multi-ticket goal shows a line per live ticket and, opened, each ticket with its own step and what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi');
  assert.match(await page.locator('#panel-now .live-row').first().innerText(),/#21[\s\S]*Checks · check 2 of 3 running/);
  await page.locator('#panel-now .live-row').first().click();
  assert.match(await page.locator('#sheet-body .in-request').innerText(),/In request:/);
  await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
  const card = page.locator('#sheet-body article.card');
  assert.match(await card.locator('.now').innerText(),/^1 of 3 delivered · 1 running · 1 queued/);
  assert.match(await card.locator('.outcome').nth(1).locator('.outcome-step').innerText(),/^Check 2 of 3 running/);
  const outcomes = card.locator('.outcome');
  assert.equal(await outcomes.count(),3);
  assert.match(await outcomes.nth(2).innerText(),/Queued[\s\S]*#22[\s\S]*Waiting for #21 Budgets file parser/);
  await shot(page,'multi-wide');
  await page.close();
});

test('repair, blocked and provider-limit states say what happened and what comes next',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  let body = await detail(page,'Summary statistics');
  assert.match(await body.locator('article').innerText(),/Developer repairing \(round 1\)[\s\S]*Verifier[\s\S]*Repair 1/);
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by the Factory: architecture invariant 1 violated/);
  await shot(page,'repair-wide');
  await page.close();
  page = await open('blocked');
  const item = page.locator('#panel-needs .need-item').first();
  assert.match(await item.locator('.need-summary').innerText(),/^The last review rejected it/);
  page.once('dialog',dialog=>void dialog.accept());
  await fromMore(item,'Dismiss');
  await page.locator('#toast button',{hasText:'Undo'}).waitFor();
  await page.clock.fastForward(10_000);
  await recordedAction('dismiss');
  assert.equal(recorded().at(-1).kind,'dismiss');
  body = await detail(page,'format json','Needs you');
  assert.match(await body.locator('.verdict-banner').innerText(),/^✕\s*Blocked after \d+ repair rounds?: the last review rejected it[\s\S]*Next:/);
  await shot(page,'blocked-wide');
  await page.close();
  page = await open('limit',{dark:true});
  const row = page.locator('#panel-now .live-row').first();
  assert.match(await row.locator('.row-state').innerText(),/Waiting/);
  body = await detail(page,/./);
  assert.match(await body.innerText(),/Waiting for provider limit, resumes ~\d\d:\d\d[\s\S]*Nothing to do: it resumes by itself\.[\s\S]*Provider limit[\s\S]*Factory resumes it automatically/);
  assert.equal(await body.locator('.step.waiting').count(),1);
  assert.equal(await body.locator('.need .action-bar').count(),0,'nothing to press for a wait outside the Factory');
  await shot(page,'limit-wide-dark');
  await page.close();
});

test('a blocked ticket names the finding and the contribution it concerns, not a generic aggregate sentence',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('contribution');
  const text = await (await detail(page,/./,'Needs you')).innerText();
  assert.match(text,/Blocked: Required contribution did not complete successfully: …\/team\/f5058004\/developer: Candidate capture is unresolved/);
  assert.doesNotMatch(text,/Aggregate review requires successful receipts/);
  await shot(page,'contribution-blocked');
  await page.close();
});

test('mixed permissions and the complete worker approval are visible in the dashboard',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page=await open('mixed-approval');
  try {
    const body = await detail(page,/./,'Needs you');
    assert.match(await body.locator('.mode.mixed').innerText(),/mixed/i);
    const text=await body.locator('.approval').innerText();
    for (const field of ['powershell.exe','Invoke-WebRequest','C:/work/owned','additionalPermissions','C:/outside','networkApprovalContext','example.invalid'])
      assert.ok(text.includes(field),field);
  } finally {await page.close();}
});

test('the browser drops the bootstrap and keeps the owner cookie off ordinary loopback hosts',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('approval');
  const first=await browser!.newPage(), second=await browser!.newPage(), link=fixtureLink();
  try {
    await first.goto(link);
    assert.equal(first.url(),base+'/');
    const cookies=await first.context().cookies(base);
    assert.equal(cookies.length,1);
    assert.equal(cookies[0]?.httpOnly,true);
    assert.equal(cookies[0]?.sameSite,'Strict');
    assert.deepEqual(await first.context().cookies('http://127.0.0.1:9999'),[]);
    assert.deepEqual(await first.context().cookies('http://localhost:9999'),[]);
    await second.goto(link);
    assert.deepEqual(await second.context().cookies(base),[]);
  } finally {await first.close();await second.close();}
});

test('a worker waiting for approval says what it asks under Needs you and answers through the dashboard',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('approval');
  const item = page.locator('#panel-needs .need-item').first();
  assert.equal(await item.locator('.need-summary').innerText(),'Developer on #24 asks to run a command.');
  assert.equal(await item.getByRole('button',{name:'Approve'}).count(),0,'the line never approves blind');
  await item.getByRole('button',{name:'Review',exact:true}).click();
  const body = page.locator('#sheet-body');
  const command = body.locator('.approval .command').first();
  await command.waitFor();
  // The exact command, whole: monospace, wrapped, not clipped; then Approve.
  assert.equal(await command.innerText(),`python -c "import urllib.request,json; urllib.request.urlopen('https://pypi.org/pypi/uv/0.10.12/json')"`);
  assert.ok(await command.evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono') && node.scrollHeight<=node.clientHeight+1 && node.scrollWidth<=node.clientWidth+1));
  const approve = body.getByRole('button',{name:'Approve',exact:true});
  assert.ok(await command.evaluate((node,button)=>!!(node.compareDocumentPosition(button!)&Node.DOCUMENT_POSITION_FOLLOWING),await approve.elementHandle()),'Approve comes after the command');
  const text = await body.innerText();
  assert.match(text,/Developer on #24 asks for approval[\s\S]*urlopen\('https:\/\/pypi\.org\/pypi\/uv\/0\.10\.12\/json'\)[\s\S]*Reason: May I retrieve the official PyPI artifact metadata/);
  assert.match(text,/Declined automatically at \d\d:\d\d if nobody answers/);
  await page.keyboard.press('Escape');
  await tab(page,'Now');
  assert.match(await page.locator('#panel-now .live-row').first().innerText(),/Developer · waits for your approval/,'the goal no longer reads as busy');
  await page.locator('#panel-now .live-row').first().click();
  assert.equal(await body.locator('.mode.sandboxed').innerText(),'sandboxed');
  await approve.click();
  await recordedAction('approve');
  assert.deepEqual(recorded().at(-1),{kind:'approve',intake:'a1',invocation:'inv-1',thread:'thread-1',request:0});
  await body.locator('.approval').getByRole('button',{name:'Decline'}).click();
  await recordedAction('decline');
  assert.equal(recorded().at(-1).kind,'decline');
  assert.equal(await body.getByRole('button',{name:'Approve'}).count(),1,'each action once in the sheet');
  await shot(page,'approval');
  await page.close();
  const running = await open('running');
  assert.equal(await (await detail(running,/./)).locator('.mode.yolo').innerText(),'full access');
  await running.close();
});

test('unavailable sources show a banner, and a project in the address shows only that project',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('down');
  assert.match(await page.locator('#banners').innerText(),/Temporal is not reachable/);
  await page.route('**/api/dashboard',route=>route.abort());
  await page.waitForFunction(()=>/not answering/.test(document.getElementById('banners')!.textContent!),undefined,{timeout:6000});
  await page.close();
  page = await open('busy',{width:800,path:'/?project=rust-workbench'});
  await tab(page,'Now');
  assert.equal(await page.locator('#panel-now .project-block').count(),1);
  assert.match(await page.locator('#panel-now').innerText(),/rust-workbench[\s\S]*idle/);
  assert.equal(await page.locator('#nav-page').getAttribute('href'),'/projects?project=rust-workbench','the Projects link keeps the project');
  await page.goto(base+'/');
  await page.locator('.panel:not([hidden]) > *').first().waitFor();
  assert.equal(await page.locator('#count-now').innerText(),'4');
  await shot(page,'busy-narrow');
  await page.close();
});

test('accessibility smoke: landmarks, one h1, labelled controls, keyboard reach and status colour contrast',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const dark of [false,true]) {
    const page = await open('busy',{dark});
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.locator('header').count(),1);
    assert.equal(await page.locator('main').count(),1);
    assert.equal(await page.locator('nav[aria-label]').count(),1);
    const unlabelled = await page.evaluate(()=>[...document.querySelectorAll('button,textarea,select')].filter(element=>{
      const control = element as HTMLButtonElement|HTMLTextAreaElement|HTMLSelectElement;
      const named = element.tagName==='BUTTON' ? !!element.textContent!.trim()||element.hasAttribute('aria-label') :
        !!(control as HTMLTextAreaElement).labels?.length||element.hasAttribute('aria-label');
      return !named;
    }).map(element=>element.outerHTML.slice(0,80)));
    assert.deepEqual(unlabelled,[]);
    const contrast = await page.evaluate(()=>{
      const rgb = (value:string) => value.match(/[\d.]+/g)!.slice(0,3).map(Number);
      const luminance = (value:string) => {const [r,g,b] = rgb(value).map(c=>{c/=255;return c<=0.03928?c/12.92:((c+0.055)/1.055)**2.4;});return 0.2126*r!+0.7152*g!+0.0722*b!;};
      return [...document.querySelectorAll('.chip,.row-state,.badge,.tabs .count')].map(element=>{
        const style = getComputedStyle(element);
        const [a,b] = [luminance(style.color),luminance(style.backgroundColor)].sort((x,y)=>y-x);
        return {text:element.textContent,ratio:(a!+0.05)/(b!+0.05)};
      }).filter(item=>item.ratio<4.5);
    });
    assert.deepEqual(contrast,[],'status chips keep at least 4.5:1 contrast');
    assert.equal(await page.locator('#updated').getAttribute('role'),'status');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Skip to content');
    let reached = false;
    for (let index=0; index<60 && !reached; index++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(()=>document.activeElement?.textContent==='Proceed');
    }
    assert.ok(reached,'the quick reply is reachable by keyboard');
    if (!dark) await shot(page,'busy-wide');
    else await shot(page,'busy-wide-dark');
    await page.close();
  }
});

test('actions read the same everywhere: one primary first, equal secondary buttons, the rare ones behind More',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430,1400]) for (const state of ['busy','repair-cap','approval','question'] as const) {
    const page = await open(state,{width});
    try {
      await tab(page,'Needs you');
      const bars = await page.locator('#panel-needs .action-bar').all();
      assert.ok(bars.length,state+' has actions');
      for (const bar of bars) {
        assert.ok(await bar.locator('.action-primary').count()<=1,'at most one primary');
        assert.equal(await bar.locator('button.primary').count(),1,'exactly one primary');
        const primary = await bar.locator('.action-primary > button').boundingBox(), whole = await bar.boundingBox();
        if (width<760) assert.ok(Math.abs(primary!.width-whole!.width)<1,'the primary spans the width on a phone');
        const boxes = await bar.locator('.action-secondary > button, .action-secondary > .more-menu > summary').evaluateAll(items=>items.map(item=>{
          const box = item.getBoundingClientRect();return {w:Math.round(box.width),h:Math.round(box.height),text:item.textContent};}));
        assert.equal(new Set(boxes.map(box=>box.w)).size<=1,true,`${state} at ${width}: equal widths ${JSON.stringify(boxes)}`);
        assert.equal(new Set(boxes.map(box=>box.h)).size<=1,true,`${state} at ${width}: equal heights ${JSON.stringify(boxes)}`);
        assert.ok(boxes.every(box=>box.h>=44),'44 px targets');
        assert.ok(boxes.filter(box=>!/More/.test(box.text??'')).length<=3,'at most three secondaries before More');
        const more = bar.locator('.more-menu');
        if (await more.count()) assert.ok(await more.evaluate(node=>!node.nextElementSibling),'More comes last');
        // Labels are never cut mid-word.
        assert.ok(await bar.locator('button, summary').evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)));
      }
      assert.equal(await overflow(page),0);
      if (state==='busy' && width===390) await shot(page,'needs-phone');
    } finally {await page.close();}
  }
});

test('a failed check reads as Checks rejected with its output, then the repair, in order',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('check-repair');
  const card = (await detail(page,/./,'History')).locator('article.card');
  const names = (await card.locator(':scope > .stepper .step-name').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(names,['Planning','Ticket filed','Developer','Verifier','Checks','Repair 1','Verifier','Checks','Merged']);
  const failed = card.locator('.story-item.failed');
  assert.match(await failed.locator(':scope > summary').innerText(),/^✕\s*Checks\s+failed[\s\S]*check 1 of 2 failed/);
  await failed.locator(':scope > summary').click();
  assert.match(await failed.innerText(),/not ok 7 - top report golden/);
  await shot(page,'check-repair-wide');
  await page.close();
});

test('a split request says what it is, runs its tickets in order with their own verdicts, and ends with a final review',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi-done');
  const card = (await detail(page,/./,'History')).locator('article.card');
  assert.match(await card.locator('.split-line').innerText(),/^1 request · 3 tickets · 3 of 3 delivered/);
  assert.match(await card.locator('.split-more').evaluate(node=>node.textContent??''),/Route: grill-with-docs, then architecture/);
  const steps = (await card.locator(':scope > .stepper .step-name').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(steps,['Planning','Tickets filed','Tickets','Final review']);
  const tickets = card.locator('.outcome');
  assert.deepEqual(await tickets.locator('.order').allInnerTexts(),['runs first','after #20','after #21']);
  assert.match(await tickets.nth(0).locator('.story-item').innerText(),/Passed: the module and the agreed documents are in place/);
  assert.equal(await tickets.nth(0).locator('.acceptance li.met').count(),2);
  assert.match(await card.locator(':scope > .story .story-item').innerText(),/Final review[\s\S]*the three tickets together deliver/);
  await card.locator(':scope > .stepper .step-link',{hasText:'Planning'}).click();
  const talk = card.locator('details.talk');
  assert.equal(await talk.evaluate(element=>(element as HTMLDetailsElement).open),true,'Planning opens what was asked and agreed');
  assert.match(await talk.innerText(),/Agreed\. Go: build it\./);
  await shot(page,'multi-done-wide');
  await page.close();
});

test('every pipeline step and the repair badge explain themselves, and the page has a legend',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy');
  // The request's own line opens the whole request, every ticket's pipeline in it.
  await tab(page,'Now');
  await page.locator('#panel-now .request-row').first().click();
  const body = page.locator('#sheet-body');
  await body.locator('article').first().waitFor();
  const titles = await body.locator('.stepper .step').evaluateAll(items=>items.map(item=>item.getAttribute('title')??''));
  assert.ok(titles.length>10 && titles.every(title=>title.trim().length>20),'each step has a plain explanation on hover');
  await page.keyboard.press('Escape');
  await page.locator('#help > summary').click();
  assert.match(await page.locator('#help .help-panel').innerText(),/Now[\s\S]*Needs you[\s\S]*Repair[\s\S]*Final review[\s\S]*Acceptance[\s\S]*Temporal run/);
  await page.close();
});

test('each project offers Start work, its Orchestrator and its graph from the project menu, and says why the Orchestrator cannot open',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle');
  const block = (name:string) => page.locator('#panel-now .project-block',{has:page.locator('.project-name',{hasText:name})});
  await fromMore(block('fixture-toolkit').locator('.project-head'),'Open Orchestrator');
  await page.waitForFunction(()=>document.getElementById('toast')!.classList.contains('show'));
  assert.deepEqual(recorded().at(-1),{kind:'orchestrator',project:'fixture-toolkit'});
  const rust = block('rust-workbench');
  await rust.locator('details.more-menu > summary').click();
  assert.match(await rust.getByRole('menuitem',{name:/^Open Orchestrator/}).innerText(),/claude CLI is not signed in/);
  await rust.getByRole('menuitem',{name:/^Open Orchestrator/}).click();
  await page.waitForFunction(()=>/claude CLI is not signed in/.test(document.getElementById('toast')!.textContent!));
  assert.equal(recorded().at(-1).project,'fixture-toolkit','nothing was sent for the blocked one');
  // Start work opens in the sheet for that project and sends to its Orchestrator.
  await fromMore(block('fixture-toolkit').locator('.project-head'),'Start work');
  await page.locator('#start-text').waitFor();
  assert.equal(await page.locator('#start-project').inputValue(),'fixture-toolkit');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'start-text');
  await page.locator('#start-text').fill('Add a --since option to the report');
  await page.getByRole('button',{name:'Send to the Orchestrator'}).click();
  await recordedAction('new');
  assert.deepEqual(recorded().at(-1),{kind:'new',project:'fixture-toolkit',text:'Add a --since option to the report'});
  await page.locator('#sheet').waitFor({state:'hidden'});
  assert.match(await block('fixture-toolkit').locator('.sending').innerText(),/Sending[\s\S]*Add a --since option/);
  await shot(page,'orchestrator-menu');
  await page.close();
});

test('an invariant rejection reads plainly, and a slow or flaky delivery shows its check time against the budget with the trend',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  const body = await detail(page,'Summary statistics');
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by the Factory: architecture invariant 1 violated/,'a Verifier pass the Factory overruled reads as the rejection');
  assert.match(await body.locator('.invariants').innerText(),/Architecture invariants[\s\S]*Invariant 1\s+violated[\s\S]*Invariant 6\s+held/i);
  await body.locator('details.invariant > summary').first().click();
  assert.match(await body.locator('.invariant-body').first().innerText(),/Evidence: src\/summary\.js:42[\s\S]*rule text this review received was not retained/);
  await shot(page,'invariant-rejection');
  await page.close();
  page = await open('idle');
  const time = await (await detail(page,/./,'History')).locator('.check-time').innerText();
  assert.match(time,/Check time: fast 3 min 10 s, full 5 min 40 s/);
  assert.match(time,/over budget: fast checks 3 min 10 s \(budget 2 min\)/);
  assert.match(time,/flaky: npm test failed, then passed on the identical candidate/);
  assert.match(time,/Recent deliveries: 48 s \/ 5 min · 1 min 1 s \/ 5 min 10 s · 1 min 35 s \/ 5 min 30 s · 3 min 10 s \/ 5 min 40 s/);
  await shot(page,'check-budget');
  await page.close();
});

test('on a phone, invariants read by number and title, broken first, all-held folds to one line, and a row opens to its evidence and rule',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('invariants-held',{width:390});
  const section = (await detail(page,/./)).locator('.invariants');
  const all = section.locator('.invariant-all > summary');
  assert.match(await all.innerText(),/^All 9 invariants held ✓ \(as of the last review \d\d:\d\d\)$/);
  assert.equal(await section.locator('details.invariant').first().isVisible(),false,'the list stays folded');
  await all.click();
  const rows = section.locator('details.invariant');
  assert.equal(await rows.count(),9);
  assert.match(await rows.nth(2).locator('summary').innerText(),/^✓\s*Invariant 3 · Availability controls every decision\s*held$/);
  await rows.nth(0).locator('summary').click();
  const body = await rows.nth(0).locator('.invariant-body').innerText();
  assert.match(body,/Evidence: adapter\.py:88 is still the only publisher of EUR equity\./);
  assert.equal(body.split('Copy positions and quantities').length-1,1);
  assert.doesNotMatch(await section.innerText(),/\*\*/);
  await page.close();
  page = await open('invariants-broken',{width:390});
  const broken = (await detail(page,/./)).locator('.invariants');
  assert.equal(await broken.locator('.invariant-all').count(),0,'a broken invariant never folds');
  const names = (await broken.locator('details.invariant > summary').allInnerTexts()).map(text=>text.replace(/\s+/g,' ').trim());
  assert.deepEqual(names.slice(0,3),['✕ Invariant 6 · One committed business effect per operation key violated',
    '↻ Invariant 7 · Workflows and financial decisions are deterministic changed','✓ Invariant 1 · One boundary publishes the financial result held']);
  await broken.locator('details.invariant > summary').first().click();
  assert.match(await broken.locator('.invariant-body').first().innerText(),/Evidence: store\.py:156 commits the receipt in a second transaction/);
  assert.equal(await overflow(page),0);
  for (const height of await broken.locator('details.invariant > summary').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height))) assert.ok(height>=44,'tap target '+height);
  const sizes = await broken.locator('.invariant-name, .invariant-status, .invariant-body p').evaluateAll(nodes=>nodes.filter(node=>(node as HTMLElement).offsetParent).map(node=>parseFloat(getComputedStyle(node).fontSize)));
  assert.ok(sizes.length && sizes.every(size=>size>=15),'text sizes '+sizes.join(','));
  await shot(page,'invariants-phone');
  await page.close();
});

test('a ticket stopped by the repair cap leads with its verdict and shows one row per review, the rule once',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('repair-cap');
  const item = page.locator('#panel-needs .need-item').first();
  assert.deepEqual(await item.locator('.action-bar button.primary').allInnerTexts(),['Re-plan'],'the same rule six times: re-plan, not another run');
  assert.equal(await item.locator('.need-findings li').count(),2);
  const body = await detail(page,/./,'Needs you');
  const card = body.locator('article').first();
  const banner = card.locator('.verdict-banner').first();
  assert.match(await banner.innerText(),/^✕\s*Blocked after 5 repair rounds: the Verifier rejected all 6 reviews for the same rule, Invariant 3 \(Availability controls every decision\)\. Last finding: registry_capture\.py:292 emits returned=false/);
  assert.match(await banner.innerText(),/Next: Amend the accepted requirement/);
  assert.ok(await banner.evaluate(node=>!!(node.compareDocumentPosition(node.parentElement!.querySelector('.stepper')!)&Node.DOCUMENT_POSITION_FOLLOWING)));
  const reviews = card.locator('details.review');
  assert.equal(await reviews.count(),6);
  const heads = await reviews.locator(':scope > summary').allInnerTexts();
  heads.forEach((text,index)=>assert.match(text,new RegExp('^✕\\s*Review '+(index+1)+'\\s+rejected\\s+· \\d\\d:\\d\\d')));
  assert.match(heads[1]!,/Repair 1.5 min 00 s · review.3 min 00 s/);
  assert.match(heads[5]!,/revalidating a legacy receipt still backdates/);
  assert.match(await card.locator('.repeated').innerText(),/Same rule rejected 6 times in a row: Invariant 3: Availability controls every decision/);
  assert.match(await card.locator('.step.gap').innerText(),/3 more rounds/);
  await card.locator('.step.gap button').click();
  const notes = await page.locator('#sheet-body article').first().locator(':scope > .stepper .step.failed .step-note').allInnerTexts();
  assert.equal(notes.length,6);
  assert.equal(new Set(notes).size,6);
  for (const note of notes) assert.doesNotMatch(note,/\*\*|Every decision pins/);
  const text = await card.innerText();
  assert.doesNotMatch(text,/\*\*/);
  assert.equal(text.split('Every decision pins').length-1,0,'the full rule text is folded away');
  await card.locator('details.rule > summary').click();
  assert.equal((await card.innerText()).split('Every decision pins').length-1,1,'and shown once on demand');
  await reviews.nth(5).locator(':scope > summary').click();
  assert.match(await reviews.nth(5).innerText(),/Rule: Invariant 3: Availability controls every decision[\s\S]*Evidence: registry_capture\.py:292/);
  assert.match(await card.locator('.acceptance .who').first().innerText(),/^ACCEPTANCE AS OF THE LAST REVIEW \(\d\d:\d\d\)$/i);
  assert.match(await card.locator('.invariants .who').innerText(),/AS OF THE LAST REVIEW/i);
  await shot(page,'repair-cap');
  await page.close();
});

test('a blocked ticket and the tickets that only wait for it read differently, and each ticket names what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-blocked');
  assert.equal(await page.locator('#count-needs').innerText(),'1','one root cause, not three');
  assert.equal(await page.locator('#panel-needs .need-item').count(),1);
  const item = page.locator('#panel-needs .need-item');
  assert.match(await item.locator('.more-menu .more-why').first().evaluate(node=>node.textContent??''),/^Runs #31 again unchanged;/,'Run again names exactly the ticket that runs');
  const card = (await detail(page,/./,'Needs you')).locator('article');
  assert.match(await card.locator('.verdict-banner').first().innerText(),/Blocked at #31 \(repair cap, Invariant 3\)\. #33 and #34 did not start\./);
  assert.match(await card.locator('.needs-ticket').innerText(),/In this request: #31 Registry adapter · #33 and #34 wait for it and did not start/);
  assert.match(await card.locator('.split-line').innerText(),/1 request · 5 tickets · 2 of 5 delivered · 1 blocked · 2 not started/);
  const children = card.locator('.outcomes > li');
  assert.equal(await children.count(),5);
  assert.deepEqual(await card.locator('.outcomes .order').allInnerTexts(),['runs first','after #30','after #30','after #31 and #32','after #33']);
  const chip = (index:number) => children.nth(index).locator('.chip').first();
  assert.match(await chip(1).innerText(),/✕\s*Blocked/);
  for (const index of [3,4]) {
    assert.match(await chip(index).innerText(),/◌\s*Not started/);
    assert.match(await children.nth(index).locator('.outcome-step').innerText(),/^Not started: waits for #31/);
    assert.notEqual(await chip(index).evaluate(node=>getComputedStyle(node).borderStyle),await chip(1).evaluate(node=>getComputedStyle(node).borderStyle));
  }
  assert.match(await children.nth(3).innerText(),/Not started: waits for #31, which is blocked\. Nothing is wrong with this ticket\./);
  await shot(page,'split-blocked');
  await page.close();
});

test('waiting on a running prerequisite, on something outside the Factory and on a stopped ticket are three different states',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-partly');
  const body = await detail(page,'Registry adapter');
  await body.getByRole('button',{name:'Open the whole request'}).click();
  const rows = body.locator('article .outcomes > li');
  assert.match(await rows.nth(1).locator('.chip').first().innerText(),/◐\s*Repairing/);
  assert.match(await rows.nth(3).locator('.chip').first().innerText(),/○\s*Queued/);
  assert.match(await rows.nth(3).locator('.outcome-step').innerText(),/^Waiting for #31 Registry adapter/);
  await page.keyboard.press('Escape');
  const external = page.locator('#panel-now .live-row',{hasText:'Validated dataset from the operator capture'});
  assert.match(await external.locator('.row-state').innerText(),/Waiting/);
  assert.match(await external.locator('.row-figure').innerText(),/^waits for the operator's capture/i);
  assert.doesNotMatch(await external.locator('.row-state').innerText(),/Queued|Not started|Blocked/);
  await shot(page,'split-partly');
  await page.close();
  const blocked = await open('split-blocked');
  assert.match(await (await detail(blocked,/./,'Needs you')).locator('.outcome.held .chip').first().innerText(),/◌\s*Not started/);
  await blocked.close();
});

test('runs of the same tickets fold under the newest in History, each still openable',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('reruns');
  await tab(page,'Now');
  const history = page.locator('#panel-now details.fold',{hasText:'History'}).first();
  await history.locator(':scope > summary').click();
  const earlier = history.locator('details.earlier');
  assert.equal(await earlier.count(),1);
  assert.equal(await earlier.locator(':scope > summary').innerText(),'2 earlier attempts');
  await earlier.locator(':scope > summary').click();
  assert.equal(await earlier.locator('.row-line').count(),2);
  await earlier.locator('.row-line').first().click();
  await page.locator('#sheet:not([hidden]) article').waitFor();
  await shot(page,'reruns');
  await page.close();
});

test('at phone widths nothing is wider than the screen, on the tabs and in a detail, and a split ticket states its step once',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) for (const state of ['repair-cap','split-partly','split-blocked','busy','approval','question'] as const) {
    const page = await open(state,{width,dark:width===390});
    for (const name of ['Now','Needs you'] as const) {
      await tab(page,name);
      for (const fold of await page.locator('.panel:not([hidden]) details:not(.more-menu)').all()) await fold.evaluate(node=>{(node as HTMLDetailsElement).open=true;});
      assert.equal(await overflow(page),0,`${state} ${name} at ${width} px overflows`);
      const sizes = await page.locator('.panel:not([hidden])').evaluate(root=>[...root.querySelectorAll('*')].filter(item=>[...item.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim())&&(item as HTMLElement).offsetParent)
        .map(item=>parseFloat(getComputedStyle(item).fontSize)));
      assert.ok(Math.min(...sizes)>=15,`${state} ${name} at ${width} px: text ${Math.min(...sizes)}`);
    }
    const first = page.locator('.panel:not([hidden]) .row-line').first();
    if (await first.count()) {
      await first.click();
      await page.locator('#sheet:not([hidden]) .sheet-detail').waitFor();
      assert.equal(await overflow(page),0,`${state} detail at ${width} px overflows`);
      await page.keyboard.press('Escape');
    }
    if (state==='split-partly') {
      await tab(page,'Now');
      await page.locator('#panel-now .live-row',{hasText:'Registry adapter'}).click();
      await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
      const text = await page.locator('#sheet-body article').innerText();
      assert.equal(text.split('Developer repairing (round 1)').length-1,1,'the repairing ticket says so once');
      assert.ok(await page.locator('#sheet-body .step-meta').evaluateAll(items=>items.every(item=>getComputedStyle(item).whiteSpace==='nowrap')));
      if (width===390) await shot(page,'split-partly-phone');
    }
    if (state==='repair-cap' && width===390) await shot(page,'repair-cap-phone');
    await page.close();
  }
});

test('a browser without a session is told plainly that it is signed out and how to get back in, at phone width',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  for (const query of ['','?signin=expired']) {
    const page = await browser!.newPage({viewport:{width:390,height:844},colorScheme:'dark'});
    await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
    await page.goto(base+'/'+query);
    const box = page.locator('#signedout');
    await box.waitFor();
    assert.match(await box.innerText(),/^You are signed out/);
    assert.match(await box.innerText(),query?/link was already used or has expired/:/no owner session here: it expired after 30 days unused/);
    assert.match(await box.innerText(),/crucible dashboard --origin http:\/\/hf-[0-9a-f]{16}\.localhost:\d+/);
    assert.equal(await page.locator('#home').isVisible(),false,'no empty tabs');
    assert.equal(await page.locator('#updated').innerText(),'Signed out');
    assert.doesNotMatch(await page.locator('#banners').innerText(),/crucible dashboard prints/);
    assert.equal(await overflow(page),0);
    if (!query) await shot(page,'signed-out-phone');
    await page.close();
  }
});

test('the owner signs out on this device from the header',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1200});
  const button = page.locator('#signout');
  await button.waitFor({state:'visible'});
  await button.click();
  await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
  await page.locator('#signedout').waitFor();
  await page.close();
});

test('session expiry after a successful poll stays signed out through later ticks and a failed poll',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy');
  try {
    const indicator = page.locator('#updated');
    assert.equal(await indicator.innerText(),'Online');
    let expired = false;
    await page.route('**/api/dashboard',route=>expired
      ? route.fulfill({status:503,json:{problem:'Temporarily unavailable'}})
      : route.fulfill({status:401,json:{signedOut:true}}));
    await page.waitForFunction(()=>document.getElementById('updated')?.textContent==='Signed out');
    await page.clock.fastForward(1_000);
    assert.equal(await indicator.innerText(),'Signed out');
    expired = true;
    const failed = page.waitForResponse(response=>response.url().endsWith('/api/dashboard')&&response.status()===503);
    await page.clock.fastForward(5_000);
    await failed;
    await page.clock.fastForward(30_000);
    assert.equal(await indicator.innerText(),'Signed out');
  } finally {await page.close();}
});

/** Arrows that pass behind a ticket they do not belong to, sampled along each path. */
const hiddenArrows = (graph:ReturnType<Page['locator']>, nodeSelector='.graph-node', edgeSelector='path.graph-edge') => graph.evaluate((root,[nodeSelector,edgeSelector])=>{
  const nodes = [...root.querySelectorAll(nodeSelector!)].map(node=>({key:(node as HTMLElement).dataset.node,box:node.getBoundingClientRect()}));
  return [...root.querySelectorAll(edgeSelector!)].flatMap(item=>{
    const path = item as SVGPathElement, [from,to] = path.dataset.edge ? path.dataset.edge.split('>') : [path.dataset.from,path.dataset.to];
    const length = path.getTotalLength(), matrix = path.getScreenCTM()!;
    return Array.from({length:60},(_,index)=>path.getPointAtLength(length*index/59)).map(point=>new DOMPoint(point.x,point.y).matrixTransform(matrix)).flatMap(point=>nodes
      .filter(node=>node.key!==from&&node.key!==to&&point.x>node.box.left+2&&point.x<node.box.right-2&&point.y>node.box.top+2&&point.y<node.box.bottom-2)
      .map(node=>from+'>'+to+' behind '+node.key));
  });
},[nodeSelector,edgeSelector]);

/** Opens the split request of the graph fixtures in the sheet and returns its card. */
async function stage2(page:Page) {
  const body = await detail(page,'Registry adapter');
  await body.getByRole('button',{name:'Open the whole request'}).click();
  const card = body.locator('article',{hasText:'Deliver the Stage 2 data path'});
  await card.waitFor();
  return card;
}

test('a split request shows its tickets as a list or a graph, the choice stays on this device, and the graph reads without colour',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph');
  let card = await stage2(page);
  const toggle = (name:string) => card.locator('.view-switch').getByRole('button',{name,exact:true});
  assert.equal(await toggle('List').getAttribute('aria-pressed'),'true','List is the default');
  const items = async () => (await card.locator('.outcomes > li').allInnerTexts()).map(text=>text.replace(/\d+ (h|min|s)\b/g,''));
  const listed = await items();
  assert.equal(listed.length,8);
  assert.equal(await card.locator('.graph').count(),0);
  await toggle('Graph').click();
  const graph = card.locator('.graph');
  assert.match(await graph.getAttribute('class') ?? '',/\b(across|down)\b/);
  const layers = await graph.locator('.graph-layer').evaluateAll(items=>items.map(item=>[...item.querySelectorAll('.graph-node')].map(node=>(node as HTMLElement).dataset.node)));
  assert.deepEqual(layers.flat().sort(),['base','capture','coverage','docs','feed','fx','registry','report']);
  const node = (key:string) => graph.locator(`.graph-node[data-node="${key}"]`);
  assert.deepEqual(await graph.locator('.graph-node:has(.graph-now)').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.node)),['registry','docs'],'NOW marks the running tickets');
  assert.match(await node('registry').innerText(),/◐\s*#41\s*↻3[\s\S]*Registry adapter[\s\S]*Repairing\s*Repair round 2/);
  assert.match(await node('base').innerText(),/✓\s*#40\s*↻2[\s\S]*Delivered\s*rejected by Verifier 1/);
  assert.match(await node('fx').innerText(),/✕\s*#43[\s\S]*Needs you\s*rejected by Verifier 6/,'the repairs per cause count the reviews that rejected');
  assert.match(await node('coverage').innerText(),/○\s*#45[\s\S]*Not started\s*waits for #41$/);
  assert.match(await node('report').innerText(),/◌\s*#46[\s\S]*Not started\s*waits for #45, #43$/);
  assert.match(await node('capture').innerText(),/⏸︎?\s*#44[\s\S]*External wait/);
  assert.match(await node('registry').getAttribute('aria-label') ?? '',/^#41 Registry adapter.*, Repairing, Repair round 2, 3 runs, running now$/);
  const border = (key:string) => node(key).evaluate(item=>getComputedStyle(item).borderTopStyle+' '+getComputedStyle(item).borderTopWidth);
  const borders = await Promise.all(['base','docs','fx','coverage','capture'].map(border));
  assert.equal(new Set(borders).size,5,'border styles: '+borders.join(', '));
  const edges = await graph.locator('path.graph-edge').evaluateAll(items=>items.map(item=>({edge:(item as SVGPathElement).dataset.edge,
    met:item.classList.contains('met'),length:(item as SVGPathElement).getTotalLength()})));
  assert.deepEqual(edges.map(edge=>edge.edge).sort(),['base>docs','base>feed','base>fx','base>registry','coverage>report','feed>coverage','fx>report','registry>coverage']);
  assert.deepEqual(edges.filter(edge=>edge.met).map(edge=>edge.edge).sort(),['base>docs','base>feed','base>fx','base>registry','feed>coverage']);
  assert.ok(edges.every(edge=>edge.length>20),'every arrow is drawn between its nodes');
  assert.deepEqual([...new Set(await hiddenArrows(graph))],[],'an arrow that skips a column runs between tickets, not behind one');
  const legend = await card.locator('.graph-legend').innerText();
  for (const word of ['Delivered','Running','Repairing','Blocked, needs you','Not started, waits for a ticket','Not started','Waits outside the Factory','↻3: run 3 of the ticket','B waits for A']) assert.ok(legend.includes(word),word);
  assert.equal(await card.locator('.graph-legend').count(),1,'one legend');
  await node('registry').click();
  assert.equal(await node('registry').getAttribute('aria-pressed'),'true');
  const opened = card.locator('.graph-detail .outcome');
  assert.match(await opened.innerText(),/#41[\s\S]*Developer repairing \(round 2\)/);
  assert.equal(await opened.locator('.stepper').count(),1,'the same detail as the list');
  await shot(page,'graph-desktop-detail');
  await node('registry').click();
  assert.equal(await card.locator('.graph-detail').count(),0);
  await page.waitForTimeout(2300);
  assert.equal(await card.locator('.graph').count(),1,'the graph survives the live refresh');
  await shot(page,'graph-desktop');
  // The choice stays on this device.
  await page.reload();
  await page.locator('.panel:not([hidden]) > *').first().waitFor();
  await page.keyboard.press('Escape');
  card = await stage2(page);
  assert.equal(await card.locator('.view-switch').getByRole('button',{name:'Graph',exact:true}).getAttribute('aria-pressed'),'true');
  await card.locator('.view-switch').getByRole('button',{name:'List',exact:true}).click();
  assert.deepEqual(await items(),listed,'List is the existing view, unchanged');
  await page.close();
});

test('at phone widths the graph runs top to bottom, three tickets a row at most, with readable text and full-size tap targets',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) {
    const page = await open('split-graph',{width,dark:width===390});
    await page.evaluate(()=>localStorage.setItem('hf-request-view','graph'));
    await page.reload();
    await page.locator('.panel:not([hidden]) > *').first().waitFor();
    const card = await stage2(page);
    await card.locator('.graph').waitFor();
    assert.match(await card.locator('.graph').getAttribute('class') ?? '',/\bdown\b/);
    const rows = await card.locator('.graph-layer').evaluateAll(items=>items.map(item=>item.querySelectorAll('.graph-node').length));
    assert.deepEqual(rows,[2,2,2,1,1],'four tickets in one layer wrap as two rows of two');
    for (const row of await card.locator('.graph-layer').all()) {
      const tops = await row.locator('.graph-node').evaluateAll(items=>items.map(item=>Math.round(item.getBoundingClientRect().top)));
      assert.equal(new Set(tops).size,1,`a row at ${width} px is one line of nodes: ${tops.join(', ')}`);
    }
    const flows = await card.locator('path.graph-edge').evaluateAll(items=>items.map(item=>{const path = item as SVGPathElement, length = path.getTotalLength();
      return path.getPointAtLength(length).y-path.getPointAtLength(0).y;}));
    assert.ok(flows.length===8 && flows.every(dy=>dy>0),'arrows run top to bottom: '+flows.join(', '));
    assert.deepEqual([...new Set(await hiddenArrows(card.locator('.graph')))],[],`at ${width} px an arrow that skips a row runs between tickets, not behind one`);
    const sizes = await card.locator('.graph-view, .view-switch').evaluateAll(roots=>roots.flatMap(root=>[...root.querySelectorAll('*')]
      .filter(item=>[...item.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim()))
      .map(item=>parseFloat(getComputedStyle(item).fontSize))));
    assert.ok(Math.min(...sizes)>=15,`text at ${width} px is at least 15 px: ${Math.min(...sizes)}`);
    const targets = await card.locator('.graph-node, .view-switch button').evaluateAll(items=>items.map(item=>{const box = item.getBoundingClientRect();return Math.min(box.width,box.height);}));
    assert.ok(Math.min(...targets)>=44,`tap targets at ${width} px: ${Math.min(...targets)}`);
    await card.locator('.tickets').scrollIntoViewIfNeeded();
    await shot(page,'graph-phone-'+width);
    await card.locator('.graph-node[data-node="registry"]').click();
    assert.match(await card.locator('.graph-detail').innerText(),/Developer repairing \(round 2\)/);
    if (width===390) {await card.locator('.graph-detail').scrollIntoViewIfNeeded();await shot(page,'graph-phone-390-detail');}
    assert.equal(await overflow(page),0,`the graph at ${width} px overflows`);
    await page.close();
  }
});

test('on a phone a ticket pipeline is the desktop stepper upright: joined dots, every time and label, the rejection opening its detail',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) {
    const page = await open('split-partly',{width});
    const ticket = (await stage2(page)).locator('.outcomes > li').nth(1);
    const strip = ticket.locator('.stepper').first();
    const steps = await strip.locator(':scope > .step').evaluateAll(items=>items.map(item=>{
      const style = (pseudo:string) => getComputedStyle(item,pseudo);
      const box = item.getBoundingClientRect(), dot = item.querySelector('.dot')!.getBoundingClientRect();
      return {name:item.querySelector('.step-name')!.childNodes[0]!.textContent,state:item.className.replace('step ',''),
        meta:(item.querySelector('.step-meta') as HTMLElement).innerText,note:(item.querySelector('.step-note') as HTMLElement|null)?.innerText??'',
        top:box.top,bottom:box.bottom,dot:dot.left+dot.width/2,
        into:style('::before').display==='none'?'':style('::before').backgroundImage!=='none'?'dashed':style('::before').backgroundColor,
        out:style('::after').display==='none'?'':style('::after').backgroundImage!=='none'?'dashed':style('::after').backgroundColor};
    }));
    assert.deepEqual(steps.map(step=>step.name),['Developer','Verifier','Repair 1','Verifier','Checks','Merged']);
    assert.deepEqual(steps.map(step=>step.state),['done','failed','current','todo','todo','todo']);
    assert.equal(new Set(steps.map(step=>Math.round(step.dot))).size,1,'the dots stand in one column');
    for (let index=1; index<steps.length; index++) assert.ok(Math.abs(steps[index]!.top-steps[index-1]!.bottom)<1,'the line runs on without a gap');
    const green = steps[0]!.out, grey = steps[3]!.out;
    assert.notEqual(green,grey);
    assert.deepEqual(steps.map(step=>[step.into,step.out]),[['',green],[green,'dashed'],['dashed',grey],[grey,grey],[grey,grey],[grey,'']],
      'green through the work done, dashed out of the rejection, grey ahead');
    assert.match(steps[0]!.meta,/^\d+ min \d\d s$/,'the Developer shows its time');
    assert.match(steps[1]!.meta,/^\d+ min \d\d s$/,'the Verifier shows its time');
    assert.match(steps[2]!.meta,/^\d+ min \d\d s$/,'the running repair ticks');
    assert.match(steps[1]!.note,/^rejected: /);
    const sizes = await strip.evaluate(root=>[...root.querySelectorAll('*')].filter(item=>[...item.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim())&&!item.closest('.visually-hidden'))
      .map(item=>parseFloat(getComputedStyle(item).fontSize)));
    assert.ok(Math.min(...sizes)>=15,`pipeline text at ${width} px: ${Math.min(...sizes)}`);
    const heights = await strip.locator('.step-name, .step-link').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height));
    assert.ok(Math.min(...heights)>=44,`pipeline targets at ${width} px: ${Math.min(...heights)}`);
    assert.equal(await overflow(page),0,`the pipeline at ${width} px overflows`);
    if (width===390) {await strip.scrollIntoViewIfNeeded();await shot(page,'stepper-phone-after');}
    await strip.locator('.step.failed .step-note').click();
    assert.ok(await ticket.locator('.story-item.failed').first().evaluate(node=>(node as HTMLDetailsElement).open),'the rejection label opens what was rejected');
    await page.close();
  }
});


test('the Projects page draws every ticket of the selected project as one graph; a tap opens the ticket and lights its arrows',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{path:'/'});
  try {
    await page.locator('#nav-page').click();
    await page.waitForURL(/\/projects/);
    await page.locator('.project-node').first().waitFor();
    assert.equal(await page.locator('#nav-page').innerText(),'‹ Main');
    assert.equal(await page.locator('#project-picker [aria-pressed=true]').innerText(),'FT\nfixture-toolkit');
    const graph = page.locator('.graph-viewport');
    // Every ticket once, with the run it was delivered or last ran in.
    const nodes = await graph.locator('.project-node').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.node));
    assert.deepEqual([...nodes].sort(),['#14','#15','#16','#40','#41','#42','#43','#44','#45','#46','#47','#9'],'the request\'s tickets and the project\'s finished ones');
    assert.match(await graph.locator('.project-node[data-node="#41"]').innerText(),/◐\s*#41\s*✕2\s*↻3[\s\S]*Registry adapter[\s\S]*Repairing\s*· round 2/);
    assert.equal(await graph.locator('.project-node:has(.graph-now)').count(),2,'NOW marks the running tickets');
    const borders = await Promise.all(['#40','#47','#43','#45','#44'].map(key=>graph.locator(`.project-node[data-node="${key}"]`).evaluate(item=>getComputedStyle(item).borderTopStyle+' '+getComputedStyle(item).borderTopWidth)));
    assert.equal(new Set(borders).size,5,'states read without colour: '+borders.join(', '));
    assert.deepEqual([...new Set(await hiddenArrows(graph,'.project-node','path.project-edge'))],[],'no arrow passes a ticket');
    const sizes = await graph.locator('.project-node').evaluateAll(items=>items.map(item=>(item as HTMLElement).style.width+'x'+(item as HTMLElement).style.height));
    assert.equal(new Set(sizes).size,1,'one node size');
    // Hover lights a ticket's arrows and dims the rest.
    await graph.locator('.project-node[data-node="#45"]').hover();
    assert.equal(await graph.locator('.project-edges path.project-edge.on').count(),3,'#45 waits for #41 and #42, and #46 waits for it');
    assert.ok(await graph.evaluate(node=>node.classList.contains('lit')));
    await graph.locator('.project-node[data-node="#41"]').click();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #41');
    assert.match(await page.locator('#sheet-body .outcome').innerText(),/Developer repairing \(round 2\)/);
    assert.equal(await page.locator('#sheet-body .stepper').count(),1,'the ticket\'s existing detail');
    await page.keyboard.press('Escape');
    // Drag pans the canvas only.
    const canvas = page.locator('.graph-canvas'), before = await canvas.evaluate(node=>node.style.transform);
    const box = (await graph.boundingBox())!;
    await page.mouse.move(box.x+box.width-60,box.y+box.height-40);await page.mouse.down();
    await page.mouse.move(box.x+box.width-360,box.y+box.height-140,{steps:8});await page.mouse.up();
    assert.notEqual(await canvas.evaluate(node=>node.style.transform),before);
    assert.equal(await page.evaluate(()=>scrollX),0);
    assert.equal(await page.locator('#sheet').isVisible(),false,'a drag is not a tap');
    assert.equal(await overflow(page),0);
    await shot(page,'projects-desktop');
  } finally {await page.close();}
});

test('the project graph fits a phone held upright with a rotate hint, and fills a phone on its side; the page never scrolls sideways',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[360,780],[390,844],[430,932],[844,390]] as const) {
    const page = await open('split-graph',{width,height,mobile:true,path:'/projects'});
    try {
      await page.locator('.project-node').first().waitFor();
      await page.waitForTimeout(200);
      const portrait = height>width;
      assert.equal(await page.locator('.graph-hint').innerText(),portrait?'⟲ Rotate for the wide view':'Drag to pan · pinch or Ctrl+wheel to zoom');
      const fitted = await page.evaluate(()=>{const canvas = document.querySelector('.graph-canvas')!.getBoundingClientRect(), view = document.querySelector('.graph-viewport')!.getBoundingClientRect();
        return canvas.width<=view.width+1;});
      assert.equal(fitted,true,'the first view fits the whole graph, upright and on its side');
      assert.equal(await overflow(page),0,`${width}x${height} overflows`);
      for (const box of await page.locator('.zoom-tools button').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height))) assert.ok(box>=44);
      assert.equal(await page.locator('#graph-full').isVisible(),true,'Full page is offered, also upright');
      await shot(page,'projects-'+width+'x'+height);
    } finally {await page.close();}
  }
});

test('Full page shows the graph alone with Exit in reach; a ticket opens over it; Esc, Exit and Back leave it',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[844,390],[1400,900]] as const) {
    const page = await open('split-graph',{width,height,mobile:width<1000,path:'/projects'});
    try {
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      const exit = page.locator('#graph-exit');
      await exit.waitFor();
      const box = (await exit.boundingBox())!;
      assert.ok(box.height>=44 && box.y<80 && box.x+box.width>width-80,'Exit sits in the top corner');
      assert.equal(await page.locator('header.top').isVisible(),false,'no chrome');
      const panel = (await page.locator('.graph-panel').boundingBox())!;
      assert.ok(panel.width>=width-1 && panel.height>=height-1,'the whole viewport');
      assert.equal(await overflow(page),0);
      if (width<1000) await shot(page,'projects-full-landscape');
      await page.locator('.project-node').first().click();
      await page.locator('#sheet:not([hidden])').waitFor();
      assert.ok(await page.locator('#sheet').isVisible(),'the ticket opens over the full-page graph');
      await page.keyboard.press('Escape');
      await page.locator('#sheet').waitFor({state:'hidden'});
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('graph-full')),'Esc closes the sheet first');
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      assert.equal(await page.locator('header.top').isVisible(),true);
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      await page.goBack();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      await page.locator('#graph-full').click();
      await page.locator('#graph-exit').click();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      assert.match(page.url(),/\/projects$/);
    } finally {await page.close();}
  }
});

test('a ticket amended and resumed reads in the order it ran; folded, its holds for the owner stay in view',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1400]) {
    const page = await open('resumed',{width});
    try {
      assert.match(await page.locator('#panel-now .live-row').first().locator('.row-figure').innerText(),/^Developer · repair round 5 · /);
      const card = (await detail(page,'Feed publication')).locator('article');
      const names = async () => (await card.locator(':scope > .stepper > .step .step-name').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
      assert.deepEqual(await names(),['Planning','Ticket filed','Developer','Verifier','3 more rounds','Waited for you','Waited for you','Repair 4','Verifier','Repair 5','Verifier','Checks','Merged'],
        'the first attempt, every hold and the last two rounds');
      assert.match(await card.locator('.step.owner').first().innerText(),/Waited for you[\s\S]*decided: re-planning/);
      assert.match(await card.locator('.badge').first().innerText(),/rejected by Verifier 5/);
      await card.locator('.step.gap button').click();
      const all = await (page.locator('#sheet-body article')).locator(':scope > .stepper > .step .step-name').allInnerTexts();
      assert.equal(all.filter(text=>/^Waited for you/.test(text)).length,2);
      assert.equal(all.filter(text=>/^Repair \d/.test(text)).length,5);
      assert.equal(await overflow(page),0);
      if (width===390) await shot(page,'resumed-phone');
    } finally {await page.close();}
  }
});

test('Start work keeps the chosen project and the draft when the page redraws, as on a phone turned sideways',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    // The graph preference makes a width change redraw open details.
    await page.evaluate(()=>localStorage.setItem('hf-request-view','graph'));
    await page.reload();
    await page.locator('.panel:not([hidden]) > *').first().waitFor();
    await tab(page,'Now');
    await fromMore(page.locator('#panel-now .project-block').first().locator('.project-head'),'Start work');
    await page.locator('#start-text').waitFor();
    assert.equal(await page.locator('#start-project').inputValue(),'fixture-toolkit');
    await page.locator('#start-project').selectOption('rust-workbench');
    await page.locator('#start-text').fill('Port the ledger to Rust');
    await page.setViewportSize({width:844,height:390});
    await page.waitForTimeout(600);
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(600);
    assert.equal(await page.locator('#start-project').inputValue(),'rust-workbench','the chosen project survives the redraw');
    assert.equal(await page.locator('#start-text').inputValue(),'Port the ledger to Rust');
    await page.getByRole('button',{name:'Send to the Orchestrator'}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().at(-1),{kind:'new',project:'rust-workbench',text:'Port the ledger to Rust'});
  } finally {await page.close();}
});

test('signing out closes an open detail and its focus trap; old #running, #needs and #history links land on the right tab',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    await tab(page,'Now');
    await page.locator('#panel-now .live-row').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    // The session ends while the detail is open.
    await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true,problem:'Open the dashboard with the link.',remote:true,tailscale:false,tailscaleLogin:false}}));
    await page.locator('#signedout').waitFor();
    assert.equal(await page.locator('#sheet').isVisible(),false,'the sheet does not cover the sign-in instructions');
    assert.equal(await page.locator('#sheet-body').innerHTML(),'');
    assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('sheet-open')),false);
    await page.keyboard.press('Tab');await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>!!document.getElementById('sheet')!.contains(document.activeElement)),false,'no focus trap left');
    await page.unroute('**/api/dashboard');
    for (const [fragment,name] of [['#needs','Needs you'],['#running','Now'],['#history','Now']] as const) {
      await page.goto(base+'/'+fragment);
      await page.locator('.panel:not([hidden]) > *').first().waitFor();
      assert.equal(await page.getByRole('tab',{name:new RegExp('^'+name)}).getAttribute('aria-selected'),'true',fragment);
      if (fragment==='#history') assert.ok(await page.locator('#panel-now details.fold',{has:page.locator(':scope > summary',{hasText:'History'})}).first()
        .evaluate(node=>(node as HTMLDetailsElement).open),'History opens');
    }
  } finally {await page.close();}
});

test('Run again sends the ticket that stopped',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked');
  try {
    const item = page.locator('#panel-needs .need-item').first();
    assert.equal(await item.locator('.action-why').first().innerText(),'Runs #18 again; nothing else runs with it.');
    page.once('dialog',dialog=>void dialog.accept());
    await item.getByRole('button',{name:'Run again',exact:true}).click();
    await recordedAction('retry');
    assert.equal(recorded().at(-1).outcome,'outcome','the blocked ticket\'s own outcome key');
  } finally {await page.close();}
});

test('Run again and Dismiss ask first, naming the ticket; a dismissal can be undone before it is sent',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked');
  try {
    const item = page.locator('#panel-needs .need-item').first();
    const asked:string[] = [];
    page.on('dialog',dialog=>{asked.push(dialog.message());void (asked.length===1 ? dialog.dismiss() : dialog.accept());});
    await item.getByRole('button',{name:'Run again',exact:true}).click();
    await page.waitForTimeout(300);
    assert.match(asked[0]!,/^Run #18 again\?/);
    assert.equal(recorded().length,0,'a declined confirmation runs nothing');
    await fromMore(item,'Dismiss');
    await page.locator('#toast button',{hasText:'Undo'}).waitFor();
    assert.match(asked[1]!,/^Dismiss #18 from Needs you\?/);
    await page.locator('#toast button',{hasText:'Undo'}).click();
    await page.clock.fastForward(10_000);
    await page.waitForTimeout(300);
    assert.equal(recorded().length,0,'an undone dismissal is never sent');
    await fromMore(item,'Dismiss');
    await page.locator('#toast button',{hasText:'Undo'}).waitFor();
    await page.clock.fastForward(10_000);
    await recordedAction('dismiss');
    assert.deepEqual(recorded().map(entry=>entry.kind),['dismiss']);
  } finally {await page.close();}
});

// ---------- the app shell: what shows before the first snapshot ----------
/** Holds /api/dashboard until released, as a slow network would. */
async function held(page:Page) {
  let release!:()=>void;
  const gate = new Promise<void>(resolve=>{release = resolve;});
  await page.route('**/api/dashboard',async route=>{await gate;await route.continue().catch(()=>{/* The page or the route went away. */});});
  return () => release();
}

test('on the first loaded mobile portrait frame, the tabs clear the header and first project card',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('running');
  const page = await browser!.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  try {
    // Model a pinned viewport whose status-bar inset changes as the first snapshot arrives.
    const css = readFileSync(join(root,'tools','dashboard','dashboard.css'),'utf8');
    await page.route('**/dashboard.css',route=>route.fulfill({
      contentType:'text/css',body:css+'\n.top { padding-top:var(--test-safe-area,48px); }'
    }));
    await page.addInitScript(()=>{
      const frame = () => {
        const root = document.documentElement;
        const header = document.querySelector('.top'), tabs = document.querySelector('#tabs');
        const card = document.querySelector('#panel-now .project-block:not(.skeleton-block)');
        if (!header || !tabs || !card || root.classList.contains('booting')) {
          requestAnimationFrame(frame);
          return;
        }
        root.style.setProperty('--test-safe-area','0px');
        const bar = tabs.getBoundingClientRect();
        root.dataset.firstLayout = JSON.stringify({headerBottom:header.getBoundingClientRect().bottom,
          tabsTop:bar.top,tabsBottom:bar.bottom,cardTop:card.getBoundingClientRect().top});
      };
      requestAnimationFrame(frame);
    });
    await page.goto(fixtureLink());
    const first = await page.waitForFunction(()=>document.documentElement.dataset.firstLayout,undefined,{timeout:6000});
    const layout = await first.jsonValue();
    assert.ok(layout);
    const {headerBottom,tabsTop,tabsBottom,cardTop} = JSON.parse(layout);
    assert.ok(tabsTop>=headerBottom && tabsBottom>tabsTop && tabsBottom<=cardTop,
      `first loaded frame has overlapping bounds: ${layout}`);
  } finally {await page.close();}
});

test('a dropped dashboard connection shows the startup animation until a fresh snapshot renders',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390,height:844,mobile:true});
  try {
    await page.route('**/api/dashboard',route=>route.abort('connectionreset'));
    const boot = page.locator('#boot');
    await boot.waitFor({timeout:6000});
    assert.equal(await boot.locator('#boot-status').innerText(),'Loading…');
    assert.equal(await boot.locator('.boot-bar').isVisible(),true);
    assert.equal(await page.getByText('Reconnecting…',{exact:true}).count(),0);
    const release = await held(page);
    const pending = page.waitForRequest('**/api/dashboard');
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await pending;
    assert.equal(await boot.isVisible(),true,'a pending refresh keeps the animation up');
    use('running');
    release();
    await boot.waitFor({state:'hidden',timeout:6000});
    assert.ok(await page.locator('#panel-now .live-row').first().isVisible(),'the fresh snapshot is visible');
    assert.equal(await page.locator('#updated').innerText(),'Online');
  } finally {await page.close();}
});

test('the shell paints at once: header, the two tabs, skeleton rows and the loading mark, in the right colours, before any data',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const dark of [false,true]) {
    use('busy');
    const page = await browser!.newPage({viewport:{width:390,height:844},colorScheme:dark?'dark':'light'});
    try {
      const release = await held(page);
      await page.goto(fixtureLink());
      await page.locator('#boot .boot-mark').waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('booting')),'no data yet');
      assert.equal(await page.locator('header .brand img').isVisible(),true);
      assert.deepEqual((await page.getByRole('tab').allInnerTexts()).map(text=>text.trim()),['Now','Needs you']);
      assert.ok(await page.locator('#panel-now .skeleton-row').count()>=3,'skeleton rows');
      const background = await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor);
      assert.equal(background,dark?'rgb(14, 16, 21)':'rgb(244, 245, 247)','no white flash in dark mode');
      assert.equal(await page.locator(`meta[name=theme-color][media*="${dark?'dark':'light'}"]`).getAttribute('content'),dark?'#0e1015':'#f4f5f7');
      // Where the skeleton put the tabs and the first project header is where the content puts them.
      const place = () => page.evaluate(()=>({tabs:document.getElementById('tabs')!.getBoundingClientRect().top,
        head:[...document.querySelectorAll('.panel .project-head')].find(node=>node.getClientRects().length)!.getBoundingClientRect().top}));
      const before = await place();
      await shot(page,dark?'shell-skeleton-dark':'shell-skeleton');
      release();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
      assert.equal(await page.locator('.skeleton-row, .skeleton-block').count(),0,'the skeleton is gone, also from the other tab');
      assert.equal(await page.locator('#boot').isVisible(),false);
      assert.deepEqual(await place(),before,'no layout shift');
    } finally {await page.close();}
  }
});

test('a slow first load says Still connecting; a failed one says Offline and retries on Retry',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('running');
  const page = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await page.clock.install({time:now});
    const release = await held(page);
    await page.goto(fixtureLink());
    await page.locator('#boot .boot-mark').waitFor();
    await page.clock.fastForward(4500);
    await page.waitForFunction(()=>document.getElementById('boot-status')!.textContent==='Still connecting…');
    await page.unroute('**/api/dashboard');
    release();
    await page.close();
  } catch (error) {await page.close();throw error;}
  const failing = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await failing.route('**/api/dashboard',route=>route.abort());
    await failing.goto(fixtureLink());
    await failing.waitForFunction(()=>document.documentElement.classList.contains('boot-failed'));
    assert.equal(await failing.locator('#boot-status').innerText(),'Offline: the dashboard is not answering.');
    const retry = failing.getByRole('button',{name:'Retry'});
    assert.equal(await retry.isVisible(),true);
    await shot(failing,'shell-offline');
    await failing.unroute('**/api/dashboard');
    await retry.click();
    await failing.waitForFunction(()=>!document.documentElement.classList.contains('boot-failed')&&!document.documentElement.classList.contains('booting'));
    assert.ok(await failing.locator('#panel-now .live-row').count()>0,'the content arrives after Retry');
  } finally {await failing.close();}
});

test('a browser signed out last time shows no skeleton on the way to the sign-in page',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const page = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
    await page.goto(base+'/');
    await page.locator('#signedout').waitFor();
    assert.equal(await page.locator('.skeleton-row:visible').count(),0);
    // The next open knows: only the loading mark until the answer, then the sign-in page.
    const release = await held(page);
    await page.reload();
    await page.locator('#boot .boot-mark').waitFor();
    assert.equal(await page.locator('.skeleton-row:visible').count(),0,'no skeleton that turns into the sign-in page');
    release();
    await page.locator('#signedout').waitFor();
    assert.equal(await page.locator('#boot').isVisible(),false);
  } finally {await page.close();}
});

test('reopening the pinned app shows the startup animation and refreshes at once',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390,height:844});
  try {
    const row = page.locator('#panel-now .live-row').first();
    assert.equal(await row.isVisible(),true);
    const release = await held(page);
    const pending = page.waitForRequest('**/api/dashboard');
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await pending;
    assert.equal(await page.locator('#boot-status').innerText(),'Loading…');
    assert.equal(await page.locator('#boot').isVisible(),true);
    assert.equal(await row.isVisible(),false);
    release();
    await page.locator('#boot').waitFor({state:'hidden',timeout:6000});
    assert.equal(await row.isVisible(),true,'an unchanged snapshot also clears the shell');
    assert.equal(await page.locator('#updated').innerText(),'Online');
  } finally {await page.close();}
});

test('the pinned web app starts on the Crucible launch image and its colours match the shell',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390,height:844});
  try {
    const meta = await page.evaluate(()=>Object.fromEntries(['apple-mobile-web-app-capable','mobile-web-app-capable','apple-mobile-web-app-status-bar-style']
      .map(name=>[name,document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')])));
    assert.deepEqual(meta,{'apple-mobile-web-app-capable':'yes','mobile-web-app-capable':'yes','apple-mobile-web-app-status-bar-style':'black-translucent'});
    assert.match(await page.locator('meta[name=viewport]').getAttribute('content') ?? '',/viewport-fit=cover/);
    const images = await page.locator('link[rel=apple-touch-startup-image]').evaluateAll(links=>links.map(link=>({href:link.getAttribute('href')!,media:link.getAttribute('media')!})));
    assert.ok(images.length>=16);
    assert.ok(images.some(item=>/device-width: 390px\) and \(device-height: 844px\) and \(-webkit-device-pixel-ratio: 3\).*dark/.test(item.media)),'an iPhone 14 in dark mode');
    // Fetched by the page itself: its owner origin is a *.localhost name only the browser resolves.
    const fetched = await page.evaluate(hrefs=>Promise.all(hrefs.map(href=>fetch(href).then(response=>[response.status,response.headers.get('content-type')]))),images.map(item=>item.href));
    assert.ok(fetched.every(([status,type])=>status===200&&type==='image/png'),JSON.stringify(fetched));
    const manifest = await page.evaluate(()=>fetch('/manifest.webmanifest').then(response=>response.json()));
    assert.deepEqual([manifest.background_color,manifest.theme_color],['#0e1015','#0e1015']);
    // The inline first-paint style is allowed by its hash only.
    const policy = await page.evaluate(()=>fetch('/').then(response=>response.headers.get('content-security-policy')!));
    assert.match(policy,/style-src 'self' 'sha256-[A-Za-z0-9+/]+=*'/);
    if (shots) {
      const splash = await browser!.newPage({viewport:{width:390,height:844}});
      await splash.goto(base+'/splash/splash-1170x2532-dark.png');
      await shot(splash,'shell-splash-dark');
      await splash.close();
    }
  } finally {await page.close();}
});

test('between checks and merge a ticket says what happens: the final review of the whole goal, on its line and in its steps',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('final-review',{width:390,height:844});
  try {
    await tab(page,'Now');
    const row = page.locator('#panel-now .live-row',{hasText:'#16'});
    assert.match(await row.locator('.row-figure').innerText(),/^Verifier · final review of the whole goal · \d+ min \d\d s$/);
    assert.equal(await row.locator('.tail-label').innerText(),'Verifier reading');
    assert.equal(await row.locator('.tail-what').innerText(),'src/report/activities.py');
    await row.click();
    const card = page.locator('#sheet-body .ticket-detail');
    await card.waitFor();
    const steps = await card.locator('.stepper > .step').evaluateAll(items=>items.map(item=>[item.querySelector('.step-name')!.childNodes[0]!.textContent,item.className.replace('step ','')]));
    assert.deepEqual(steps,[['Developer','done'],['Verifier','done'],['Checks','done'],['Waiting for sibling tickets','done'],['Final review of the whole goal','current'],['Merged','todo']]);
    assert.match(await card.locator('.outcome-step').innerText(),/^Final review of the whole goal/,'never just "Checks passed"');
    assert.match(await card.locator('.stepper').innerText(),/Fast check passed in 1 min 12 s · Full check passed in 2 min 42 s \(clean checkout\)/);
    await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
    await page.keyboard.press('Escape');
    await shot(page,'final-review-phone');
  } finally {await page.close();}
});

test('on the Now tab a split request has its own line with its phase, above its live tickets',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('final-review',{width:390,height:844});
  try {
    await tab(page,'Now');
    const request = page.locator('#panel-now .request-row',{hasText:'Budgets and activities'});
    assert.match(await request.locator('.row-figure').innerText(),/^2 of 2 checked · final review running$/);
    await request.click();
    await page.locator('#sheet-body article',{hasText:'Budgets and activities'}).waitFor();
    await page.keyboard.press('Escape');
  } finally {await page.close();}
  const multi = await open('multi',{width:390,height:844});
  try {
    await tab(multi,'Now');
    assert.match(await multi.locator('#panel-now .request-row .row-figure').first().innerText(),/^1 of 3 delivered · 1 waiting for #21$/);
  } finally {await multi.close();}
});

test('a ticket opened over the full-page graph closes with Close, the scrim and Esc after the phone turns, and the graph stays full page',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const fallback of [false,true]) for (const [first,second] of [[[844,390],[390,844]],[[390,844],[844,390]]] as const) {
    use('split-graph');
    const context = await browser!.newContext({viewport:{width:first[0],height:first[1]},isMobile:true,hasTouch:true});
    // An iPhone has no element full screen: the page falls back to its own full-viewport layer.
    if (fallback) await context.addInitScript(()=>{Object.defineProperty(Document.prototype,'fullscreenEnabled',{get:()=>false});});
    const page = await context.newPage();
    try {
      // Rotate the emulated phone without resizing a native fullscreen window.
      const session = await context.newCDPSession(page);
      const rotate = ([width,height]:readonly [number,number]) => session.send('Emulation.setDeviceMetricsOverride',{
        width,height,screenWidth:width,screenHeight:height,mobile:true,deviceScaleFactor:1,
        screenOrientation:width>height?{type:'landscapePrimary',angle:90}:{type:'portraitPrimary',angle:0}
      });
      await page.goto(fixtureLink());
      await page.goto(base+'/projects');
      await page.locator('.project-node').first().waitFor();
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      for (const how of ['Close','scrim','Esc','pull'] as const) {
        await rotate(first);
        await page.waitForTimeout(300);
        await page.locator('.project-node').first().click();
        await page.locator('#sheet:not([hidden])').waitFor();
        const title = await page.locator('#sheet-title').innerText();
        await rotate(second);
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#sheet-title').innerText(),title,'the same ticket after turning');
        if (how==='Close') await page.locator('#sheet-close').click();
        else if (how==='scrim') await page.mouse.click(second[0]/2,8);
        else if (how==='pull') {
          // Pulling the handle down past a quarter of the sheet closes it, also after turning and over the full page.
          const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
          await page.mouse.move(bar.x+bar.width/2,bar.y+8);await page.mouse.down();
          for (let step = 1; step<=8; step++) {await page.mouse.move(bar.x+bar.width/2,bar.y+8+panel.height*.4*step/8);await page.waitForTimeout(30);}
          await page.mouse.up();
        }
        else await page.keyboard.press('Escape');
        await page.locator('#sheet').waitFor({state:'hidden',timeout:3000});
        assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('graph-full')),`${how} (${first} to ${second}, fallback ${fallback}): still full page`);
      }
      await page.locator('#graph-exit').click();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
    } finally {await context.close();}
  }
});

test('on the project graph a wait reads without a tap, nodes carry no request number nor a cut status, and Fit shows every node',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[390,844],[844,390],[1400,900]] as const) {
    const page = await open('split-graph',{width,height,mobile:width<1000,path:'/projects'});
    try {
      const graph = page.locator('.graph-viewport');
      await graph.locator('.project-node').first().waitFor();
      // A waiting chain: #45 waits for #41, which is running and says what it holds up; the arrow between them stands out.
      assert.equal(await graph.locator('.project-node[data-node="#45"] .node-reason').innerText(),'waits for #41 →');
      assert.match(await graph.locator('.project-node[data-node="#41"] .node-reason').innerText(),/^holds up #45/);
      assert.equal(await graph.locator('path.project-edge.blocking[data-from="#41"][data-to="#45"]').count(),1);
      assert.match(await page.locator('.graph-legend').innerText(),/Amber dashed arrow: what a waiting ticket still waits for/);
      // No bare request number; counters instead of a cut "rejected by V…"; the status word whole.
      const texts = await graph.locator('.project-node').allInnerTexts();
      assert.ok(texts.every(text=>!/\bR\d+\b/.test(text)),'no R-number on a node');
      assert.match(await graph.locator('.project-node[data-node="#41"]').innerText(),/✕2[\s\S]*↻3/);
      assert.ok(await graph.locator('.graph-state').evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)),'no status cut mid-word');
      // Fit: every node wholly inside the view.
      await page.locator('.zoom-tools button',{hasText:'Fit'}).click();
      const outside = await page.evaluate(()=>{const view = document.querySelector('.graph-viewport')!.getBoundingClientRect();
        return [...document.querySelectorAll('.project-node')].filter(node=>{const box = node.getBoundingClientRect();
          return box.left<view.left-0.5||box.right>view.right+0.5||box.top<view.top-0.5||box.bottom>view.bottom+0.5;}).map(node=>(node as HTMLElement).dataset.node);});
      assert.deepEqual(outside,[],`${width}x${height}: nodes cut off after Fit`);
      if (width===390) assert.ok(await graph.locator('path.project-edge').evaluateAll(items=>items.every(item=>{const path = item as SVGPathElement, l = path.getTotalLength();
        return path.getPointAtLength(l).y>=path.getPointAtLength(0).y;})),'upright, the graph runs top to bottom');
      // The wait's blocker comes into view on a tap of its name.
      await page.locator('.zoom-tools button',{hasText:'+'}).click();
      await graph.locator('.project-node[data-node="#45"] .node-reason').click({force:true});
      await page.waitForFunction(()=>(document.activeElement as HTMLElement|null)?.dataset.node==='#41');
      assert.equal(await page.locator('#sheet').isVisible(),false,'the name pans; it does not open the sheet');
      await shot(page,'projects-waits-'+width+'x'+height);
    } finally {await page.close();}
  }
});

test('the worker\'s live line has four wrapped lines, with full text and recent activity in the detail',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390,height:844});
  try {
    const said = 'Said: The candidate keeps the report output stable and adds the --version option; I am now checking the README example against the real output before I submit, because the earlier review asked for it.';
    const changed = JSON.parse(JSON.stringify(states.running));
    const at = new Date(now-130_000).toISOString();
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:said,at};
    changed.running[0].outcomes[0].activity = [{role:'Developer',text:'Running npm test',at:new Date(now-400_000).toISOString()},
      {role:'Developer',text:'Editing src/report.js',at:new Date(now-300_000).toISOString()},{role:'Developer',text:said,at}];
    writeFileSync(fixture,JSON.stringify(changed));
    const tail = page.locator('.live-row .row-tail').first();
    await page.waitForFunction(()=>/candidate keeps/.test(document.querySelector('.live-row .row-tail')?.textContent??''),undefined,{timeout:6000});
    assert.equal(await tail.locator('.tail-who').innerText(),'Developer');
    assert.equal(await tail.locator('.tail-kind').innerText(),'said');
    assert.equal(await tail.locator('.tail-what').evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono')),false,'speech is not monospace');
    const box = await tail.evaluate(node=>{const style = getComputedStyle(node);return {height:node.getBoundingClientRect().height,line:parseFloat(style.lineHeight),size:parseFloat(style.fontSize)};});
    assert.ok(box.size===16 && box.height>=box.line*5,'four body lines and a header at reading size: '+JSON.stringify(box));
    const age = await tail.locator('.tail-age').boundingBox(), first = await tail.boundingBox();
    assert.ok(age!.y-first!.y<box.line && Math.abs(age!.x+age!.width-(first!.x+first!.width))<16,'the age sits at the right of the first line');
    const before = await page.locator('.live-row').first().boundingBox();
    // A command reads in monospace; the line keeps its height.
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:'Running git diff --stat src/report.js',at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(changed));
    await page.waitForFunction(()=>/git diff/.test(document.querySelector('.live-row .row-tail')?.textContent??''),undefined,{timeout:6000});
    assert.equal(await tail.locator('.tail-kind').innerText(),'running');
    assert.equal(await tail.locator('.tail-what').evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono')),true);
    assert.deepEqual(await page.locator('.live-row').first().boundingBox(),before,'no layout shift');
    // The detail starts with the full latest activity and the recent ones.
    writeFileSync(fixture,JSON.stringify({...changed,running:[{...changed.running[0],tail:{role:'Developer',text:said,at},outcomes:[{...changed.running[0].outcomes[0],tail:{role:'Developer',text:said,at}}]}]}));
    await page.waitForFunction(()=>/candidate keeps/.test(document.querySelector('.live-row .row-tail')?.textContent??''),undefined,{timeout:6000});
    await page.locator('.live-row').first().click();
    const recent = page.locator('#sheet-body .activity').first();
    await recent.waitFor();
    assert.ok((await recent.locator('.activity-latest').innerText()).includes('because the earlier review asked for it.'),'the whole text');
    assert.equal(await recent.locator('.activity-list li').count(),3);
    await shot(page,'live-line-phone');
  } finally {await page.close();}
});

test('the detail sheet pulls down to close: a short pull springs back, a long one closes, a pull on scrolled content does not move it',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('repair-cap',{width:390,height:844});
  try {
    const drag = async (fromY:number, toY:number, x=195) => {
      await page.mouse.move(x,fromY);await page.mouse.down();
      for (let step = 1; step<=8; step++) {await page.mouse.move(x,fromY+(toY-fromY)*step/8);await page.waitForTimeout(30);}
      await page.mouse.up();await page.waitForTimeout(350);
    };
    await page.locator('#panel-needs .row-line').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
    await drag(bar.y+8,bar.y+8+panel.height*.1);
    assert.equal(await page.locator('#sheet').isVisible(),true,'a short pull springs back');
    assert.deepEqual(await page.locator('.sheet-panel').boundingBox(),panel);
    // On content scrolled down, a downward drag is the content's, not a pull.
    await page.locator('#sheet-body').evaluate(node=>{node.scrollTop = 300;});
    const content = (await page.locator('#sheet-body').boundingBox())!;
    await drag(content.y+120,content.y+120+panel.height*.5);
    assert.equal(await page.locator('#sheet').isVisible(),true,'a drag on scrolled content does not close');
    assert.deepEqual(await page.locator('.sheet-panel').boundingBox(),panel,'nor move the sheet');
    // Scrolled to the top, the content pulls too; past a quarter of the sheet it closes.
    await page.locator('#sheet-body').evaluate(node=>{node.scrollTop = 0;});
    await drag(content.y+120,content.y+120+panel.height*.4);
    await page.locator('#sheet').waitFor({state:'hidden'});
    // The handle closes the sheet as well.
    await page.locator('#panel-needs .row-line').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    await drag(bar.y+8,bar.y+8+panel.height*.4);
    await page.locator('#sheet').waitFor({state:'hidden'});
    // With reduced motion a short pull snaps back without a spring.
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('#panel-needs .row-line').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.mouse.move(195,bar.y+8);await page.mouse.down();await page.mouse.move(195,bar.y+38);await page.mouse.up();
    assert.equal(await page.locator('.sheet-panel').evaluate(node=>getComputedStyle(node).transform),'none','back at once');
    assert.equal(await page.locator('#sheet').isVisible(),true);
  } finally {await page.close();}
});

test('a project can be archived from its menu, leaves the tabs, and comes back with Show archived; idle projects are one line below active ones',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    await tab(page,'Now');
    const blocks = page.locator('#panel-now .project-block');
    assert.deepEqual(await blocks.locator('.project-name').allInnerTexts(),['fixture-toolkit','rust-workbench'],'active first');
    const idle = blocks.filter({has:page.locator('.project-name',{hasText:'rust-workbench'})});
    assert.ok(await idle.evaluate(node=>node.classList.contains('compact')),'an idle project is compact');
    assert.equal(await idle.getByText('Nothing running.').count(),0);
    page.once('dialog',dialog=>{assert.match(dialog.message(),/^Archive rust-workbench\?/);void dialog.accept();});
    await fromMore(idle.locator('.project-head'),'Archive project');
    await recordedAction('archive');
    assert.deepEqual(recorded().at(-1),{kind:'archive',project:'rust-workbench'});
    // The archived project is gone from the tabs and the picker; Show archived brings it back.
    const archived = JSON.parse(JSON.stringify(states.busy));
    archived.projects = archived.projects.map((project:{id:string})=>project.id==='rust-workbench'?{...project,archived:true}:project);
    writeFileSync(fixture,JSON.stringify(archived));
    await page.waitForFunction(()=>![...document.querySelectorAll('#panel-now .project-name')].some(node=>node.textContent==='rust-workbench'),undefined,{timeout:6000});
    const link = page.locator('#panel-now .show-archived');
    assert.equal(await link.innerText(),'Show archived (1)');
    await link.click();
    await page.locator('#panel-now .project-block.archived').waitFor();
    await page.goto(base+'/projects');
    await page.locator('#project-picker button').first().waitFor();
    assert.equal(await page.locator('#project-picker .show-archived').innerText(),'Hide archived (1)','the choice holds on the Projects page');
  } finally {await page.close();}
});

test('at 390 px worker activity has a full-width four-line body and Projects stacks the name and status',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('orchestrator',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    const row = page.locator('#panel-now .live-row[data-goal="t2"]').first();
    const block = row.locator('.row-tail');
    assert.match(await block.innerText(),/Developer testing[\s\S]*pytest/);
    const layout = await block.evaluate(node=>{
      const body = node.querySelector('.tail-what')!;
      const who = node.querySelector('.tail-who')!.getBoundingClientRect();
      const age = node.querySelector('.tail-age')!.getBoundingClientRect();
      const text = body.getBoundingClientRect(), box = node.getBoundingClientRect();
      const style = getComputedStyle(body);
      return {whoTop:who.top,ageTop:age.top,whoRight:who.right,ageLeft:age.left,ageRight:age.right,boxRight:box.right,
        textTop:text.top,ageBottom:age.bottom,textWidth:text.width,boxWidth:box.width,textHeight:text.height,
        font:style.fontSize,line:parseFloat(style.lineHeight),clamp:style.webkitLineClamp};
    });
    assert.ok(Math.abs(layout.whoTop-layout.ageTop)<3&&layout.whoRight<layout.ageLeft&&layout.boxRight-layout.ageRight<16);
    assert.ok(layout.textTop>=layout.ageBottom&&layout.boxWidth-layout.textWidth<24);
    assert.equal(layout.font,'16px');
    assert.ok(layout.line>=22&&layout.textHeight>=4*layout.line-1);
    assert.equal(layout.clamp,'4');
    await page.goto(base+'/projects');
    const header = page.locator('#project-view .wide .project-text');
    await header.waitFor();
    const name = (await header.locator('.project-name').boundingBox())!;
    const line = (await header.locator('.project-line').boundingBox())!;
    assert.ok(line.y-(name.y+name.height)>=2&&Math.abs(name.x-line.x)<2);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

test('at phone width the Orchestrator\'s question is tapped by answer, a decision shows with Override, and a team ticket shows its contributors',async t=>{
  if (skip()) return t.skip(skip() as string);
  const scenario = states.orchestrator!;
  const page = await open('orchestrator',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    const decided = page.locator('#panel-now .decided-line');
    assert.match(await decided.locator('summary').innerText(),/^Orchestrator decided: One total market-data reader per record · overrules F4/);
    assert.deepEqual(await page.locator('#panel-now .live-row.sub-row .row-title').allInnerTexts(),['↳ developer-generated-tests','↳ developer-adr']);
    const team = page.locator('#panel-now .live-row[data-goal="t2"]');
    assert.equal(await team.count(),3,'the team has a lead and two contributors');
    const tails = await page.locator('#panel-now .live-row .row-tail').evaluateAll(nodes=>nodes.map(node=>({
      height:node.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(node).lineHeight)})));
    assert.equal(tails.length,4,'Now also shows the ticket waiting for the owner');
    assert.ok(tails.every(({height,lineHeight})=>Math.abs(height-tails[0]!.height)<1&&height>=5*lineHeight),
      'every live line, team rows included, reserves room for a header and four body lines');
    for (const row of await team.all()) {
      assert.equal(await row.locator('strong.tail-who').innerText(),'Developer');
      assert.match(await row.locator('.tail-kind').innerText(),/^(testing|editing)$/);
      assert.ok(await row.locator('code.tail-what').evaluate(node=>getComputedStyle(node).fontFamily.includes('monospace')));
      assert.equal(await row.locator('.tail-head').evaluate(node=>getComputedStyle(node).justifyContent),'space-between');
    }
    assert.equal(await overflow(page),0);
    await shot(page,'now-decided-team');
    await decided.locator('summary').click();
    assert.match(await decided.innerText(),/Now refused: booleans as amounts; timezone-free timestamps[\s\S]*Overrules earlier findings: F4/);
    assert.match(await decided.innerText(),/D-0123abcd · revoked/);
    assert.equal(await overflow(page),0);
    const changed = structuredClone(scenario);
    changed.running.find(goal=>goal.id==='t2')!.outcomes[0]!.team![0]!.tail!.text = 'Running pytest '+'tests/test_reader_shapes.py '.repeat(15);
    writeFileSync(fixture,JSON.stringify(changed));
    await team.nth(1).locator('.tail-kind').filter({hasText:'testing'}).waitFor();
    assert.equal(await decided.locator('details').evaluate(node=>(node as HTMLDetailsElement).open),true,'live activity keeps decision history open');
    assert.deepEqual(await team.locator('.row-tail').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height)),
      Array(3).fill(tails[0]!.height),'new contributor activity keeps the row height');
    await shot(page,'now-decision-detail');
    await decided.getByRole('button',{name:'Override'}).click();
    await recordedAction('revoke');
    assert.deepEqual(recorded().at(-1),{kind:'revoke',intake:'t2',outcome:'coverage',decision:'D-5e1f2a9c'});
    await tab(page,'Needs you');
    const need = page.locator('#panel-needs .need-item').first();
    assert.match(await need.innerText(),/the Orchestrator asks: Which Feed pubDate forms count as dated\?/);
    assert.deepEqual(await need.locator('.action-amendment').allInnerTexts(),scenario.needsYou[0]!.need!.suggestions
      .filter(item=>item.action==='amend').map(item=>item.text));
    await shot(page,'needs-question');
    await need.getByRole('button',{name:/^Keep the acceptance/}).tap();
    await recordedAction('amend');
    assert.deepEqual(recorded().at(-1),{kind:'amend',intake:'t1',outcome:'capture',hold:'H2',answer:'A1'});
    await tab(page,'Now');
    await page.locator('#panel-now .project-head').first().locator('details.more-menu > summary').last().click();
    assert.equal(await page.getByRole('menuitem',{name:/^Archive project/}).count(),1);
    await shot(page,'more-archive');
    await page.keyboard.press('Escape');
    await team.first().tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.getByText('Decision history',{exact:true}).tap();
    assert.match(await page.locator('#sheet .decision-history').innerText(),/D-0123abcd · revoked/);
    await shot(page,'sheet-open');
    await page.setViewportSize({width:844,height:390});
    await page.waitForTimeout(300);
    assert.match(await page.locator('#sheet-title').innerText(),/#8$/);
    assert.equal(await overflow(page),0);
    const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
    const x = bar.x+bar.width/2;
    await page.mouse.move(x,bar.y+8);await page.mouse.down();
    for (let step = 1; step<=8; step++) {await page.mouse.move(x,bar.y+8+panel.height*.4*step/8);await page.waitForTimeout(30);}
    await page.mouse.up();
    await page.locator('#sheet').waitFor({state:'hidden'});
    await shot(page,'sheet-pulled-closed');
  } finally {await page.close();}
});
