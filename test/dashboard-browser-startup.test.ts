import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {base,browser,fixture,fromMore,held,now,open,overflow,recorded,recordedAction,resizeDashboard,root,shot,shots,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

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
    await signIn(page);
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
      await signIn(page);
      await page.locator('#boot .boot-mark').waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('booting')),'no data yet');
      assert.equal(await page.locator('header .brand img').isVisible(),true);
      assert.equal(await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Superagent'}).isVisible(),true);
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
    await signIn(page);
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
    await signIn(failing);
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
    const steps = await card.locator('.stepper > .step').evaluateAll(items=>items.map(item=>[item.querySelector('.step-name')!.childNodes[0]!.textContent,item.getAttribute('data-marker')]));
    assert.deepEqual(steps,[['Developer','passed'],['Verifier','passed'],['Checks','passed'],['Waiting for sibling tickets','passed'],['Final review of the whole goal','running'],['Merged','unreached']]);
    assert.match(await card.locator('.outcome-step').innerText(),/^Final review of the whole goal/,'never just "Checks passed"');
    assert.deepEqual(await card.locator('.check-results li').allInnerTexts(),[
      'fast (clean checkout) · passed in 1 min 12 s','full (integration, clean checkout) · passed in 2 min 42 s',
    ]);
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
      await page.mouse.up();
    };
    await page.locator('#panel-needs .row-line').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
    await drag(bar.y+8,bar.y+8+panel.height*.1);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.sheet-panel')!).transform==='none');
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
    await resizeDashboard(page,844,390);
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
